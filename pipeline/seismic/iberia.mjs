// Inset map of the seismic panel: Iberia, Madeira and the Azores as SVG paths (Natural Earth 1:50m, public domain).
//   npm i --no-save world-atlas@2 topojson-client && node pipeline/seismic/iberia.mjs public/layers/seismic/iberia.json
import fs from 'node:fs';
import { feature, mesh } from 'topojson-client';
const B = { W: -32.5, E: 1.0, S: 29.5, N: 44.5 }, K = Math.cos(37 * Math.PI / 180), SC = 10;   // 10 svg units per degree of latitude
const X = (lo) => +((lo - B.W) * K * SC).toFixed(1), Y = (la) => +((B.N - la) * SC).toFixed(1);
const w = X(B.E), h = Y(B.S);
function path(geom, minArea = 0) {
  const out = [];
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  for (const poly of polys) for (const ring of poly) {
    const inB = ring.some(([lo, la]) => lo > B.W - 2 && lo < B.E + 2 && la > B.S - 2 && la < B.N + 2); if (!inB) continue;
    let d = '', px, py, n = 0;
    for (const [lo, la] of ring) { const x = X(Math.max(B.W - 3, Math.min(B.E + 3, lo))), y = Y(Math.max(B.S - 3, Math.min(B.N + 3, la))); if (n && Math.abs(x - px) < 0.35 && Math.abs(y - py) < 0.35) continue; d += (n ? 'L' : 'M') + x + ' ' + y; px = x; py = y; n++; }
    if (n > 2) out.push(d + 'Z');
  }
  return out.join('');
}
const land = JSON.parse(fs.readFileSync('node_modules/world-atlas/land-50m.json'));
const ctr = JSON.parse(fs.readFileSync('node_modules/world-atlas/countries-50m.json'));
const L = feature(land, land.objects.land).features.map((f) => path(f.geometry)).join('');
const pt = feature(ctr, ctr.objects.countries).features.find((f) => f.properties.name === 'Portugal');
const borders = mesh(ctr, ctr.objects.countries, (a, b) => a !== b);
let bd = '';
for (const line of borders.coordinates) { if (!line.some(([lo, la]) => lo > B.W && lo < B.E && la > B.S && la < B.N)) continue; bd += line.map(([lo, la], i) => (i ? 'L' : 'M') + X(lo) + ' ' + Y(la)).join(''); }
const o = { box: B, k: K, sc: SC, w, h, land: L, pt: path(pt.geometry), borders: bd, src: 'Natural Earth 1:50m via world-atlas (public domain)' };
fs.writeFileSync(process.argv[2], JSON.stringify(o));
console.log(w, h, JSON.stringify(o).length);
