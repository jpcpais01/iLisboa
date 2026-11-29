// Ground for the seismic scenario: Vs30 (average shear-wave speed of the top 30 m, the standard measure of how much a
// site amplifies shaking) estimated from topography, the method behind the USGS global Vs30 map (Wald & Allen 2007,
// BSSA 97(5): slope of the ground at 30″ against Vs30 measured at thousands of sites, active-tectonic table).
// The Copernicus GLO-30 surface model carries buildings and trees, so the ground is its 150 m low envelope first.
// Then one refinement the 1 km slope can't see: narrow flat valley floors well below their surroundings (the Baixa,
// Alcântara, Arroios/Almirante Reis, Chelas) are Holocene alluvium and fill, so they are capped at soft-soil speeds, and higher ground keeps at least stiff-soil speeds (see below).
// Ground: the DGT LiDAR terrain model where we have it, else that envelope.
// Output public/layers/seismic/soil.bin (Uint8 = Vs30 / 4, 0 = water) on a 3″ grid + soil.json (grid) + soil.png (preview).
//   node pipeline/seismic/vs30.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fromFile } from 'geotiff';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const S = 38.40, N = 38.98, W = -9.53, E = -8.62;        // the whole map (areas.txt) and a margin
const OUT = path.join(ROOT, 'public/layers/seismic');

async function demTile(lat, lon) {
  const name = `Copernicus_DSM_COG_10_N${String(lat).padStart(2, '0')}_00_W${String(-lon).padStart(3, '0')}_00_DEM`;
  const file = path.join(ROOT, 'data/cache', `${name}.tif`);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    console.log('downloading', name);
    const r = await fetch(`https://copernicus-dem-30m.s3.amazonaws.com/${name}/${name}.tif`);
    if (!r.ok) throw new Error(`DEM ${r.status}`);
    const part = `${file}.${process.pid}.part`; fs.writeFileSync(part, Buffer.from(await r.arrayBuffer())); fs.renameSync(part, file);
  }
  return (await fromFile(file)).getImage();
}

// 1″ mosaic of the window (both 1° sheets: the map straddles −9°)
const R = 1 / 3600, cols = Math.round((E - W) / R), rows = Math.round((N - S) / R);
const z = new Float32Array(cols * rows).fill(-1);
for (const lo of [-10, -9]) {
  const t = await demTile(38, lo), [tx, ty] = t.getOrigin(), [rx, ry] = t.getResolution();
  const c0 = Math.max(0, Math.round((W - tx) / rx)), c1 = Math.min(t.getWidth(), Math.round((E - tx) / rx));
  const r0 = Math.max(0, Math.round((N - ty) / ry)), r1 = Math.min(t.getHeight(), Math.round((S - ty) / ry));
  if (c1 <= c0) continue;
  const [p] = await t.readRasters({ window: [c0, r0, c1, r1] });
  const dc = Math.round((tx + c0 * rx - W) / R), dr = Math.round((N - (ty + r0 * ry)) / R);
  for (let y = 0; y < r1 - r0; y++) for (let x = 0; x < c1 - c0; x++) {
    const X = x + dc, Y = y + dr; if (X < 0 || Y < 0 || X >= cols || Y >= rows) continue;
    z[Y * cols + X] = p[y * (c1 - c0) + x];
  }
}
const water = (v) => v < 0.5;   // Copernicus writes the sea and the Tagus as 0

// Where the DGT 2024 LiDAR terrain model exists (data/lidar/<area>_dtm.tif, bare earth, ~4 m, uint16 dm, 65535 = none),
// it replaces the Copernicus surface: Copernicus can't see the Baixa's valley floor under its 20 m Pombaline blocks.
const dSum = new Float64Array(cols * rows), dN = new Uint16Array(cols * rows);
{
  const dir = path.join(ROOT, 'data/lidar'); let nf = 0;
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith('_dtm.tif')) : []) {
    const img = await (await fromFile(path.join(dir, f))).getImage(), [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(), w = img.getWidth(), h = img.getHeight();
    const [r] = await img.readRasters();
    for (let y = 0; y < h; y++) { const la = oy + (y + 0.5) * ry, Y = Math.floor((N - la) / R); if (Y < 0 || Y >= rows) continue;
      for (let x = 0; x < w; x++) { const v = r[y * w + x]; if (v === 65535) continue; const X = Math.floor((ox + (x + 0.5) * rx - W) / R); if (X < 0 || X >= cols) continue; const k = Y * cols + X; dSum[k] += v / 10; dN[k]++; } }
    nf++;
  }
  console.log(`LiDAR DTM: ${nf} areas`);
}

// ground: low envelope (min over ±2 px = 150 m), which drops buildings and trees in all but the biggest blocks
function minFilter(a, w, h, r) {
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = Infinity; for (let k = -r; k <= r; k++) { const v = a[y * w + Math.min(w - 1, Math.max(0, x + k))]; if (!water(v) && v < m) m = v; } t[y * w + x] = m === Infinity ? 0 : m; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = Infinity; for (let k = -r; k <= r; k++) { const v = t[Math.min(h - 1, Math.max(0, y + k)) * w + x]; if (v > 0 && v < m) m = v; } o[y * w + x] = water(a[y * w + x]) ? 0 : (m === Infinity ? 0 : m); }
  return o;
}
const g = minFilter(z, cols, rows, 2);
let nL = 0; for (let k = 0; k < g.length; k++) if (dN[k] >= 8 && !water(z[k])) { g[k] = dSum[k] / dN[k]; nL++; }
console.log(`ground from LiDAR in ${(100 * nL / g.length).toFixed(0)} % of cells`);

// block mean onto a coarser grid (water excluded); returns grid + water fraction
function blocks(k) {
  const w = Math.floor(cols / k), h = Math.floor(rows / k), m = new Float32Array(w * h), wf = new Float32Array(w * h);
  for (let J = 0; J < h; J++) for (let I = 0; I < w; I++) {
    let s = 0, n = 0, nw = 0;
    for (let y = J * k; y < J * k + k; y++) for (let x = I * k; x < I * k + k; x++) { const v = g[y * cols + x]; if (water(z[y * cols + x])) nw++; else { s += v; n++; } }
    m[J * w + I] = n ? s / n : 0; wf[J * w + I] = nw / (k * k);
  }
  return { w, h, m, wf, k };
}
const mPerSec = { y: 30.87, x: 30.87 * Math.cos((38.7 * Math.PI) / 180) };   // metres per arcsecond
function slopeOf(B) {
  const { w, h, m, k } = B, s = new Float32Array(w * h), dx = mPerSec.x * k, dy = mPerSec.y * k;
  for (let J = 0; J < h; J++) for (let I = 0; I < w; I++) {
    const at = (i, j) => m[Math.min(h - 1, Math.max(0, j)) * w + Math.min(w - 1, Math.max(0, i))];
    const gx = (at(I + 1, J) - at(I - 1, J)) / (2 * dx), gy = (at(I, J + 1) - at(I, J - 1)) / (2 * dy);
    s[J * w + I] = Math.hypot(gx, gy);
  }
  return s;
}
// Wald & Allen (2007) Table 4, active tectonic regions: slope (m/m) bin edges → Vs30 (m/s), log-interpolated inside a bin
const SL = [3e-5, 1.0e-4, 2.2e-3, 6.3e-3, 0.018, 0.05, 0.10, 0.138, 0.30];
const VS = [150, 180, 240, 300, 360, 490, 620, 760, 900];
function vsOf(slope) {
  const s = Math.max(SL[0], Math.min(SL[SL.length - 1], slope));
  for (let i = 0; i < SL.length - 1; i++) if (s <= SL[i + 1]) { const f = (Math.log(s) - Math.log(SL[i])) / (Math.log(SL[i + 1]) - Math.log(SL[i])); return VS[i] + f * (VS[i + 1] - VS[i]); }
  return VS[VS.length - 1];
}

const C = blocks(30);                       // 30″, the scale the method was calibrated at
const sC = slopeOf(C);
const FK = 3, F = blocks(FK);                 // 3″ (~70 × 90 m), the output grid: Lisbon's alluvial valleys are 150–400 m wide
const sF = slopeOf(F);
const out = new Uint8Array(F.w * F.h);
// neighbourhood mean ground over ±700 m for the valley-floor test
const rad = Math.round(+(process.env.RAD || 700) / (mPerSec.y * FK));
const sat = new Float64Array((F.w + 1) * (F.h + 1)), cnt = new Float64Array((F.w + 1) * (F.h + 1));
for (let J = 0; J < F.h; J++) for (let I = 0; I < F.w; I++) {
  const q = (J + 1) * (F.w + 1) + I + 1, land = F.wf[J * F.w + I] < 0.5 ? 1 : 0;
  sat[q] = (land ? F.m[J * F.w + I] : 0) + sat[q - 1] + sat[q - F.w - 1] - sat[q - F.w - 2];
  cnt[q] = land + cnt[q - 1] + cnt[q - F.w - 1] - cnt[q - F.w - 2];
}
const boxMean = (I, J) => { const i0 = Math.max(0, I - rad), i1 = Math.min(F.w, I + rad + 1), j0 = Math.max(0, J - rad), j1 = Math.min(F.h, J + rad + 1); const A = (i, j) => j * (F.w + 1) + i; const n = cnt[A(i1, j1)] - cnt[A(i0, j1)] - cnt[A(i1, j0)] + cnt[A(i0, j0)]; return n ? (sat[A(i1, j1)] - sat[A(i0, j1)] - sat[A(i1, j0)] + sat[A(i0, j0)]) / n : 0; };
let nAll = 0, nCap = 0;
for (let J = 0; J < F.h; J++) for (let I = 0; I < F.w; I++) {
  const i = J * F.w + I;
  if (F.wf[i] > 0.5) { out[i] = 0; continue; }
  // the 30″ slope, bilinear at this cell's centre
  const u = ((I + 0.5) * FK) / 30 - 0.5, v = ((J + 0.5) * FK) / 30 - 0.5, i0 = Math.max(0, Math.min(C.w - 2, Math.floor(u))), j0 = Math.max(0, Math.min(C.h - 2, Math.floor(v))), fu = Math.min(1, Math.max(0, u - i0)), fv = Math.min(1, Math.max(0, v - j0));
  const L = (a, b) => Math.log(Math.max(1e-5, sC[b * C.w + a]));
  const ls = (L(i0, j0) * (1 - fu) + L(i0 + 1, j0) * fu) * (1 - fv) + (L(i0, j0 + 1) * (1 - fu) + L(i0 + 1, j0 + 1) * fu) * fv;
  let vs = vsOf(Math.exp(ls));
  // valley floors and riverside flats: near the local bottom, ≥ 14 m below the ground around them, or low by the water
  // valley floor: within 7 m of the lowest ground ±170 m around, or flat (a sloping floor still counts, its hillside does not)
  let lo = Infinity; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const q = Math.min(F.h - 1, Math.max(0, J + b)) * F.w + Math.min(F.w - 1, Math.max(0, I + a)); if (F.wf[q] < 0.5) lo = Math.min(lo, F.m[q]); }
  const el = F.m[i], below = boxMean(I, J) - el, flat = (el - lo < 7 && sF[i] < 0.2) || sF[i] < 0.06;
  const nearWater = F.wf[i] > 0.02 || [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([a, b]) => F.wf[Math.min(F.h - 1, Math.max(0, J + b)) * F.w + Math.min(F.w - 1, Math.max(0, I + a))] > 0.3);
  if (flat && (below > +(process.env.BELOW || 14) || (el < 6 && nearWater))) { const cap = el < 6 ? 175 : 200; if (vs > cap) { vs = cap; nCap++; } }
  // Around Lisbon soft soil is Holocene: alluvium in the valleys and the estuary flats, riverside fill. Everything else is
  // Miocene/Pliocene sands and clays, Cretaceous limestone or the Lisbon basalts (stiff soil to rock), so the flat
  // Miocene plateaus (Alvalade, Areeiro, the airport), which the slope alone mistakes for soft ground, keep at least 360 m/s.
  else if (el > 15) vs = Math.max(vs, 360);
  nAll++;
  out[i] = Math.max(1, Math.min(255, Math.round(vs / 4)));
}
// rows south → north (as the overlays store them)
const flip = new Uint8Array(out.length);
for (let J = 0; J < F.h; J++) flip.set(out.subarray(J * F.w, (J + 1) * F.w), (F.h - 1 - J) * F.w);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'soil.bin'), flip);
const meta = { S: N - F.h * FK * R, W, N, E: W + F.w * FK * R, w: F.w, h: F.h, unit: 'Vs30/4 m/s, 0 = water, rows south→north',
  method: 'Wald & Allen 2007 slope proxy (active tectonic) on Copernicus GLO-30 low envelope, 30″ slope; flat valley floors ≥14 m below a 700 m neighbourhood or riverside flats <6 m capped at 200/175 m/s; elsewhere above 15 m ≥360 m/s (soft soil around Lisbon is Holocene only)',
  built: new Date().toISOString().slice(0, 10) };
fs.writeFileSync(path.join(OUT, 'soil.json'), JSON.stringify(meta));
// preview in NEHRP site classes
const rgb = Buffer.alloc(F.w * F.h * 3);
const CL = [[0, [40, 80, 140]], [180, [200, 40, 40]], [240, [240, 120, 50]], [300, [245, 190, 70]], [360, [200, 220, 120]], [490, [120, 190, 120]], [620, [70, 150, 110]], [760, [60, 100, 90]]];
for (let k = 0; k < out.length; k++) { const vs = out[k] * 4; let c = CL[0][1]; for (const [t, cc] of CL) if (vs >= t && vs > 0) c = cc; rgb.set(c, k * 3); }
await sharp(rgb, { raw: { width: F.w, height: F.h, channels: 3 } }).png().toFile(path.join(ROOT, 'pipeline/seismic/soil-preview.png'));
console.log(`soil ${F.w}×${F.h}, ${nCap}/${nAll} land cells capped as valley floor/fill`);
const probe = (name, la, lo) => { const I = Math.floor((lo - W) / (FK * R)), J = Math.floor((N - la) / (FK * R)); console.log(name.padEnd(22), out[J * F.w + I] * 4, 'm/s'); };
for (const [n, la, lo] of [['Baixa (Rossio)', 38.7139, -9.1394], ['Praça do Comércio', 38.7077, -9.1365], ['Av. Liberdade', 38.7200, -9.1450], ['Alcântara vale', 38.7080, -9.1770],
  ['Almirante Reis', 38.7260, -9.1350], ['Castelo', 38.7139, -9.1335], ['Monsanto', 38.7300, -9.1880], ['Benfica', 38.7480, -9.2000], ['Campo Grande', 38.7560, -9.1540],
  ['Parque das Nações', 38.7680, -9.0950], ['Sintra serra', 38.7880, -9.3900], ['Almada', 38.6790, -9.1570], ['Seixal', 38.6400, -9.1000]]) probe(n, la, lo);
