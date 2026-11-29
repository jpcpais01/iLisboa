// Whole-map driving graph for the cascade simulator (detours and emergency times when a bridge, tunnel or street
// closes). The ambient cars' graph (public/live/net.bin) stops at ±16 km of the origin, which cuts the Vasco da Gama
// bridge's south end off: the 25 de Abril detour can't be routed on it. This one covers every area.
//   node pipeline/infra/roads.mjs   → public/infra/roads.bin
// roads.bin (little-endian): 'RDS1', u32 V, V × (i32 x, i32 y) junctions in half-metres; u32 E, per edge:
//   u32 a, u32 b, u8 cls (0 motorway … 5 residential/unclassified, 6 service), u8 flags (1 oneway a→b, 2 bridge,
//   4 tunnel), u8 lanes, u8 0, u32 way id, u16 name (names.json of this graph: public/infra/roadnames.json), u16 n,
//   n × (i16 dx, i16 dy) inner points as half-metre steps from the previous point.
import fs from 'node:fs';
import path from 'node:path';
import { loadOverpass, makeProjection } from '../lib/osm.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const proj = makeProjection(38.71375, -9.13975);
const CLS = { motorway: 0, motorway_link: 0, trunk: 1, trunk_link: 1, primary: 2, primary_link: 2, secondary: 3, secondary_link: 3, tertiary: 4, tertiary_link: 4, unclassified: 5, residential: 5, road: 5, living_street: 6 };
const onewayOf = (t) => {
  if (t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true') return 1;
  if (t.oneway === '-1' || t.oneway === 'reverse') return -1;
  if (t.oneway === 'no') return 0;
  return t.highway === 'motorway' || t.junction === 'roundabout' || t.junction === 'circular' ? 1 : 0;
};
const names = [''], nameIx = new Map([['', 0]]);
const nameId = (n) => { n = String(n).slice(0, 120); let i = nameIx.get(n); if (i == null) { i = names.length; names.push(n); nameIx.set(n, i); } return i; };
const ways = new Map();
for (const f of fs.readdirSync(path.join(ROOT, 'data/raw')).filter((f) => f.endsWith('.osm.json.gz'))) {
  for (const e of loadOverpass(path.join(ROOT, 'data/raw', f))) {
    if (e.type !== 'way' || !e.geometry || !e.nodes || e.nodes.length !== e.geometry.length) continue;
    const t = e.tags || {};
    const cls = CLS[t.highway] ?? (t.highway === 'service' && !t.service && t.access !== 'private' ? 6 : -1);
    if (cls < 0 || t.area === 'yes' || t.access === 'no' || t.motor_vehicle === 'no' || t.motorcar === 'no') continue;
    const old = ways.get(e.id); if (old && old.nodes.length >= e.nodes.length) continue;
    const ow = onewayOf(t);
    const nodes = ow < 0 ? e.nodes.slice().reverse() : e.nodes, geo = ow < 0 ? e.geometry.slice().reverse() : e.geometry;
    const bridge = !!t.bridge && t.bridge !== 'no', tunnel = t.tunnel === 'yes' || t.tunnel === 'building_passage' || (t.layer && +t.layer < 0 && !bridge && t.location === 'underground');
    ways.set(e.id, { id: e.id, nodes, geo, cls, oneway: ow !== 0, lanes: Math.min(15, parseInt(t.lanes, 10) || 0), bridge, tunnel, name: nameId(t.name || t.ref || '') });
  }
}
const uses = new Map();
for (const w of ways.values()) w.nodes.forEach((n, i) => uses.set(n, (uses.get(n) || 0) + (i === 0 || i === w.nodes.length - 1 ? 2 : 1)));
const vid = new Map(), V = [];
const vertex = (n, p) => { let i = vid.get(n); if (i == null) { i = V.length; vid.set(n, i); V.push(proj.fwd(p.lat, p.lon)); } return i; };
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) { const [a, b] = st.pop(); const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1; let best = -1, bi = -1; for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L; if (d > best) { best = d; bi = i; } } if (best > tol) { keep[bi] = 1; st.push([a, bi], [bi, b]); } }
  return pts.filter((_, i) => keep[i]);
}
const E = [];
for (const w of ways.values()) {
  let start = 0;
  for (let i = 1; i < w.nodes.length; i++) {
    if (i < w.nodes.length - 1 && (uses.get(w.nodes[i]) || 0) < 2) continue;
    const a = vertex(w.nodes[start], w.geo[start]), b = vertex(w.nodes[i], w.geo[i]);
    const pts = simplify(w.geo.slice(start, i + 1).map((p) => proj.fwd(p.lat, p.lon)), 1.5);
    if (a !== b || pts.length > 2) E.push({ w, a, b, pts });
    start = i;
  }
}
let bytes = 8 + V.length * 8 + 4; for (const e of E) bytes += 20 + (e.pts.length - 2) * 4;
const buf = Buffer.alloc(bytes); let o = 0;
buf.write('RDS1', o, 'latin1'); o += 4; buf.writeUInt32LE(V.length, o); o += 4;
for (const [x, y] of V) { buf.writeInt32LE(Math.round(x * 2), o); buf.writeInt32LE(Math.round(y * 2), o + 4); o += 8; }
buf.writeUInt32LE(E.length, o); o += 4;
for (const e of E) {
  const w = e.w;
  buf.writeUInt32LE(e.a, o); buf.writeUInt32LE(e.b, o + 4); buf.writeUInt8(w.cls, o + 8); buf.writeUInt8((w.oneway ? 1 : 0) | (w.bridge ? 2 : 0) | (w.tunnel ? 4 : 0), o + 9); buf.writeUInt8(w.lanes, o + 10); buf.writeUInt8(0, o + 11);
  buf.writeUInt32LE(w.id % 4294967296, o + 12); buf.writeUInt16LE(w.name, o + 16); buf.writeUInt16LE(e.pts.length - 2, o + 18); o += 20;
  let px = Math.round(V[e.a][0] * 2), py = Math.round(V[e.a][1] * 2);
  for (const [x, y] of e.pts.slice(1, -1)) { const qx = Math.round(x * 2), qy = Math.round(y * 2); buf.writeInt16LE(Math.max(-32768, Math.min(32767, qx - px)), o); buf.writeInt16LE(Math.max(-32768, Math.min(32767, qy - py)), o + 2); px = qx; py = qy; o += 4; }
}
if (o !== bytes) throw new Error(`roads.bin ${o} ≠ ${bytes}`);
fs.mkdirSync(path.join(ROOT, 'public/infra'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'public/infra/roads.bin'), buf);
fs.writeFileSync(path.join(ROOT, 'public/infra/roadnames.json'), JSON.stringify(names));
console.log(`roads: ${ways.size} ways → ${V.length} junctions, ${E.length} edges, ${names.length} names, ${(bytes / 1e6).toFixed(2)} MB`);
