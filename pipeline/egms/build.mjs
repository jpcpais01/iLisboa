// EGMS ground motion for CORVO's "Solo" layer: downloads the Copernicus European Ground Motion Service Level-3 Ortho
// products (100 m grid, vertical Up and East-West components, calibrated to GNSS) for the 100 km tile that holds the
// Lisbon region (E26N19), keeps the points in the CORVO box, and writes one compact binary as release asset egms/egms.bin.gz.
// Needs EGMS_TOKEN (free EU Login account at egms.land.copernicus.eu → the download token shown in the portal).
//
// egms.bin: u32 header length, header JSON { release, dates: [YYYY-MM-DD quarterly], n, scale }, then per point:
//   i32 lat·1e6, i32 lon·1e6, i16 vU (mm/yr ×100), i16 sdU (×100), i16 accU (mm/yr² ×100), i16 vE (×100, −32768 none),
//   i16 rmse (mm ×10); then, for the ns points that move (|vU| ≥ 1.5 mm/yr: the stable ones' series carry nothing and
//   would blow the 4.5 MB function limit), u32 point index + dates.length × i16 displacement U (mm ×10, from epoch 0).
import { execSync } from 'node:child_process';
import { createReadStream, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
import { fromLAEA } from './laea.mjs';

const TOKEN = process.env.EGMS_TOKEN, OUT = process.env.OUT || 'egms-out', TILE = 'E26N19';
const BB = { s: 38.55, n: 38.95, w: -9.5, e: -9.0 };
const RELEASES = ['2020_2024_1', '2019_2023_1', '2018_2022_1'];
if (!TOKEN) { console.error('EGMS_TOKEN is not set: add the EGMS download token as a repository secret (Settings → Secrets → Actions). Nothing built.'); process.exit(0); }
mkdirSync(OUT, { recursive: true });

function download(comp) {
  for (const rel of RELEASES) {
    const f = `EGMS_L3_${TILE}_100km_${comp}_${rel}`, zip = `${OUT}/${f}.zip`;
    if (!existsSync(zip)) {
      let code = '000'; try { code = execSync(`curl -sS -L -o ${zip} -w '%{http_code}' 'https://egms.land.copernicus.eu/insar-api/archive/download/${f}.zip?id=${TOKEN}'`).toString(); } catch (e) { console.warn(f, 'download failed', e.message.split('\n')[0]); }
      console.log(f, code);
      if (code !== '200') { execSync(`rm -f ${zip}`); continue; }
    }
    execSync(`unzip -o -q ${zip} -d ${OUT}/${f}`);
    const csv = readdirSync(`${OUT}/${f}`, { recursive: true }).find((n) => String(n).endsWith('.csv'));
    if (csv) return { rel, csv: `${OUT}/${f}/${csv}` };
  }
  return null;
}

async function read(path, withSeries) {
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let H = null, ix = {}, dcols = [];
  const pts = new Map();
  for await (const line of rl) {
    const c = line.split(',');
    if (!H) { H = c.map((s) => s.trim().toLowerCase()); H.forEach((h, i) => { ix[h] = i; if (/^\d{8}$/.test(h)) dcols.push(i); }); continue; }
    const E = +c[ix.easting], N = +c[ix.northing]; if (!isFinite(E)) continue;
    const [lon, lat] = fromLAEA(E, N);
    if (lat < BB.s || lat > BB.n || lon < BB.w || lon > BB.e) continue;
    const p = { lat, lon, v: +c[ix.mean_velocity], sd: +c[ix.mean_velocity_std], acc: +c[ix.acceleration], rmse: +c[ix.rmse] };
    if (withSeries) p.ts = dcols.map((i) => +c[i]);
    pts.set(`${Math.round(E)},${Math.round(N)}`, p);
  }
  return { pts, dates: dcols.map((i) => H[i]) };
}

const U = download('U'); if (!U) { console.error('no EGMS U release downloadable (token? release names?)'); process.exit(1); }
const Ed = download('E');
const u = await read(U.csv, true), ew = Ed ? await read(Ed.csv, false) : { pts: new Map() };
// quarterly epochs: the acquisition closest to each quarter start
const all = u.dates.map((d) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)));
const pick = []; for (let y = +u.dates[0].slice(0, 4); y <= +u.dates.at(-1).slice(0, 4); y++) for (const m of [0, 3, 6, 9]) { const t = Date.UTC(y, m, 1); let b = -1, bd = 1e15; all.forEach((a, i) => { if (Math.abs(a - t) < bd) { bd = Math.abs(a - t); b = i; } }); if (bd < 40 * 864e5 && !pick.includes(b)) pick.push(b); }
const dates = pick.map((i) => new Date(all[i]).toISOString().slice(0, 10));
const n = u.pts.size, buf = Buffer.alloc(n * 18), ser = [];
const i16 = (v) => (isFinite(v) ? Math.max(-32767, Math.min(32767, Math.round(v))) : -32768);
let o = 0, k = 0, stats = { up: 0, down: 0 };
for (const [key, p] of u.pts) {
  buf.writeInt32LE(Math.round(p.lat * 1e6), o); buf.writeInt32LE(Math.round(p.lon * 1e6), o + 4);
  buf.writeInt16LE(i16(p.v * 100), o + 8); buf.writeInt16LE(i16(p.sd * 100), o + 10); buf.writeInt16LE(i16(p.acc * 100), o + 12);
  const e = ew.pts.get(key); buf.writeInt16LE(e ? i16(e.v * 100) : -32768, o + 14); buf.writeInt16LE(i16(p.rmse * 10), o + 16);
  if (Math.abs(p.v) >= 1.5) { const b = Buffer.alloc(4 + 2 * dates.length), t0 = p.ts[pick[0]] || 0; b.writeUInt32LE(k, 0); pick.forEach((i, j) => b.writeInt16LE(i16((p.ts[i] - t0) * 10), 4 + 2 * j)); ser.push(b); }
  if (p.v < -2) stats.down++; else if (p.v > 2) stats.up++;
  o += 18; k++;
}
const head = Buffer.from(JSON.stringify({ release: U.rel.replace(/_1$/, '').replace('_', '–'), tile: TILE, product: 'EGMS L3 Ortho (100 m, Up + East)', dates, n, ns: ser.length, built: new Date().toISOString().slice(0, 10) }));
const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
writeFileSync(`${OUT}/egms.bin.gz`, gzipSync(Buffer.concat([len, head, buf, ...ser]), { level: 9 }));
console.log(`points ${n} (series ${ser.length}) · epochs ${dates.length} (${dates[0]} → ${dates.at(-1)}) · subsiding >2 mm/yr ${stats.down} · rising ${stats.up} · E matched ${ew.pts.size ? 'yes' : 'no'}`);
