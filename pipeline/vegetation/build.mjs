// Vegetation layer client files from the fetched data (data/veg, see fetch-vegetation.yml):
//   public/layers/veg/trees.bin + trees.json   every tree: CML inventory in Lisbon, OSM natural=tree elsewhere (and
//                                              where the city has none within 3 m); 16 bytes each (see src/layers/veg)
//   public/layers/veg/cos.png + cos.json        COS 2023 level-4 class index per 20 m texel on the vegetation grid
// Run: node pipeline/vegetation/osm-trees.mjs && node pipeline/vegetation/build.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { fromArrayBuffer } from 'geotiff';
import { BOX, RES, W, H, toXY } from './grid.mjs';

const OUT = 'public/layers/veg'; fs.mkdirSync(OUT, { recursive: true });
const rd = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const inBox = (x, y) => x >= BOX[0] && x < BOX[2] && y >= BOX[1] && y < BOX[3];

// ─── trees ───
const cml = rd('data/veg/cml-trees.json.gz'), osm = rd('data/veg/osm-trees.json.gz');
const F = Object.fromEntries(cml.fields.map((k, i) => [k, i])), O = Object.fromEntries(osm.fields.map((k, i) => [k, i]));
const idx = (arr, map) => (s) => { s = (s || '').trim(); if (!map.has(s)) { map.set(s, arr.length); arr.push(s); } return map.get(s); };
const species = [], spMap = new Map(), streets = [''], stMap = new Map([['', 0]]), sites = [''], siMap = new Map([['', 0]]), parishes = [''], frMap = new Map([['', 0]]);
const spIdx = (sci, pt) => { sci = (sci || '').replace(/\s+/g, ' ').trim(); if (/^(não identificada|desconhecida|indeterminada)$/i.test(sci)) sci = ''; const k = sci.toLowerCase(); if (!spMap.has(k)) { spMap.set(k, species.length); species.push([sci, (pt || '').trim()]); } else if (pt && !species[spMap.get(k)][1]) species[spMap.get(k)][1] = pt.trim(); return spMap.get(k); };
const stIdx = idx(streets, stMap), siIdx = idx(sites, siMap), frIdx = idx(parishes, frMap);
const rows = [];
const NOTREE = /^(vazia|eliminada|cepo|pavimentada|em atualização)$/i;
let dead = 0;
for (const r of cml.rows) {
  if (NOTREE.test(r[F.OCUPACAO] || '')) continue;
  const [x, y] = toXY(r[F.lat], r[F.lon]); if (!inBox(x, y)) continue;
  const site = [r[F.LOCAL], r[F.TIPOLOGIA]].filter((s) => s && !/^(outra|outro|não identificada|em atualização)$/i.test(s)).join(' · ');
  const isDead = /seca/i.test(r[F.OCUPACAO] || ''); if (isDead) dead++;
  const pap = parseFloat(String(r[F.PAP]).replace(',', '.')) || 0;
  rows.push({ x, y, sp: spIdx(r[F.ESPECIE_VA], r[F.NOME_VULGA]), st: stIdx(r[F.MORADA]), pap: pap > 3 && pap < 1500 ? Math.round(pap) : 0, site: Math.min(63, siIdx(site)) | (isDead ? 64 : 0), fr: frIdx(r[F.FREG_2012]) });
}
const nC = rows.length;
const grid = new Map(), gk = (x, y) => `${Math.floor(x / 10)},${Math.floor(y / 10)}`;
for (const t of rows) { const k = gk(t.x, t.y); (grid.get(k) || grid.set(k, []).get(k)).push(t); }
const cityNear = (x, y) => { for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const t of grid.get(`${Math.floor(x / 10) + a},${Math.floor(y / 10) + b}`) || []) if (Math.hypot(t.x - x, t.y - y) < 3) return true; return false; };
let nO = 0;
for (const r of osm.rows) {
  const [x, y] = toXY(r[O.lat], r[O.lon]); if (!inBox(x, y) || cityNear(x, y)) continue;
  const sci = r[O.species] || r[O.taxon] || r[O.genus] || '', pt = r[O.species_pt] || '';
  const circ = parseFloat(String(r[O.circumference]).replace(',', '.')) || 0, pap = circ > 0 && circ < 15 ? Math.round(circ * 100) : circ >= 15 && circ < 1500 ? Math.round(circ) : 0;   // OSM: metres
  const site = r[O.denotation] === 'avenue' ? 'Alinhamento' : r[O.denotation] === 'natural_monument' ? 'Monumento natural' : r[O.denotation] === 'landmark' ? 'Árvore notável' : '';
  rows.push({ x, y, sp: spIdx(sci, pt), st: r[O.name] ? stIdx(r[O.name]) : 0, pap, site: Math.min(63, siIdx(site)) | 128, fr: 0 });
  nO++;
}
if (species.length > 65535 || streets.length > 65535) throw new Error('index overflow');
// sorted along a coarse Morton order so neighbours sit together (better gzip, and nearby trees upload together)
const mort = (x, y) => { let a = Math.floor((x - BOX[0]) / 200), b = Math.floor((y - BOX[1]) / 200), m = 0; for (let i = 0; i < 10; i++) m |= ((a >> i) & 1) << (2 * i) | ((b >> i) & 1) << (2 * i + 1); return m; };
rows.sort((p, q) => mort(p.x, p.y) - mort(q.x, q.y));
const buf = Buffer.alloc(rows.length * 16);
rows.forEach((t, i) => { const o = i * 16; buf.writeFloatLE(t.x, o); buf.writeFloatLE(t.y, o + 4); buf.writeUInt16LE(t.sp, o + 8); buf.writeUInt16LE(t.st, o + 10); buf.writeUInt16LE(t.pap, o + 12); buf.writeUInt8(t.site, o + 14); buf.writeUInt8(Math.min(255, t.fr), o + 15); });
fs.writeFileSync(`${OUT}/trees.bin`, buf);
fs.writeFileSync(`${OUT}/trees.json`, JSON.stringify({ n: rows.length, cml: nC, osm: nO, dead, cmlDate: cml.fetched?.slice(0, 10), species, streets, sites, parishes }));
console.log(`trees: ${nC} city + ${nO} OSM = ${rows.length} (${dead} dead), ${species.length} species, ${(buf.length / 1e6).toFixed(1)} MB`);

// ─── COS 2023 ───
const tif = await fromArrayBuffer(fs.readFileSync('data/veg/cos2023.tif').buffer.slice(0));
const im = await tif.getImage(), [ras] = await im.readRasters();
if (im.getWidth() !== W || im.getHeight() !== H) throw new Error(`COS raster ${im.getWidth()}×${im.getHeight()}, grid ${W}×${H}`);
const labels = new Map(); { const t = fs.readFileSync('data/veg/cos2023-classes.txt', 'utf8'); let c = null; for (const l of t.split('\n')) { const m = l.match(/^\s+(c|l) \(String\) = (.*)$/); if (!m) continue; if (m[1] === 'c') c = m[2].trim(); else if (c) labels.set(+c.replace(/\./g, ''), { code: c, name: m[2].trim() }); } }
const codes = [...new Set(ras)].filter((v) => v > 0).sort((a, b) => a - b), ci = new Map(codes.map((c, i) => [c, i + 1]));
const px = Buffer.alloc(W * H), cnt = new Array(codes.length + 1).fill(0);
for (let k = 0; k < W * H; k++) { const v = ci.get(ras[k]) || 0; px[k] = v; cnt[v]++; }
await sharp(px, { raw: { width: W, height: H, channels: 1 } }).png({ compressionLevel: 9 }).toFile(`${OUT}/cos.png`);
const classes = codes.map((c, i) => ({ code: labels.get(c)?.code || String(c).split('').join('.'), name: labels.get(c)?.name || `COS ${c}`, ha: Math.round((cnt[i + 1] * RES * RES) / 1e4) }));
fs.writeFileSync(`${OUT}/cos.json`, JSON.stringify({ box: BOX, res: RES, w: W, h: H, year: 2023, source: 'DGT COS2023v1 (série 2), CC-BY 4.0', classes }));
console.log(`COS: ${classes.length} classes, ${fs.statSync(`${OUT}/cos.png`).size / 1e6} MB`);
