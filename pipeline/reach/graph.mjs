// Street graph for the travel-time maps (src/reach): every walkable and drivable way in data/raw, with the real climb
// of each step from the DGT LiDAR terrain (data/lidar/<area>_dtm.tif), cut into tiles the viewer loads only where the
// search actually spreads.
//   node pipeline/reach/graph.mjs   (~1 min) → public/reach/index.json, g/<i>_<j>.bin.gz, m/<i>_<j>.bin.gz, rail.json
//
// g/ (fine tiles, 2 km): every street, path, stair, lift; m/ (major tiles, 16 km): only roads a car crosses the region
// on (tertiary and up), so a 45-minute drive doesn't download every alley of the Setúbal peninsula.
// Node ids are global (sorted by fine tile), so an edge that crosses a tile edge joins the two halves; such edges are
// written into both tiles and the viewer keeps the first copy it sees.
// Tile file (little-endian, gzip): 'RCH1', u32 nNodes, u32 nEdges, nNodes × (u32 id, f32 x, f32 y),
//   nEdges × (u32 a, u32 b, u16 length dm, i16 climb a→b dm, u8 flags, u8 car class)
//   flags: 1 walk, 2 car a→b, 4 car b→a, 8 steps, 16 lift, 32 bridge/tunnel, 64 slip road, 128 ferry-free crossing (unused)
//   car class: 0 motorway, 1 trunk, 2 primary, 3 secondary, 4 tertiary, 5 residential/unclassified, 6 service/living, 15 none
// rail.json: commuter trains (CP, Fertagus) and the Metro Sul do Tejo from OSM route relations, with typical headways
// (no open timetable exists for them): read by pipeline/transit/reach.mjs.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fromFile } from 'geotiff';
import { loadOverpass, makeProjection } from '../lib/osm.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = path.join(ROOT, 'public/reach');
const proj = makeProjection(38.71375, -9.13975);
const TILE = 2000, MTILE = 16000, MAXSEG = 60;
const t0 = Date.now(), log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// ─── OSM ───
const CAR = { motorway: 0, motorway_link: 0, trunk: 1, trunk_link: 1, primary: 2, primary_link: 2, secondary: 3, secondary_link: 3, tertiary: 4, tertiary_link: 4, unclassified: 5, residential: 5, road: 5, living_street: 6, service: 6 };
const FOOT_ONLY = new Set(['footway', 'path', 'steps', 'pedestrian', 'track', 'cycleway', 'bridleway', 'corridor', 'elevator', 'platform']);
const no = (v) => v === 'no' || v === 'private';
function classify(t) {
  const h = t.highway; if (!h || t.area === 'yes' && h !== 'pedestrian') return null;
  let walk = false, car = -1;
  if (FOOT_ONLY.has(h) || h === 'living_street' || h === 'residential' || h === 'unclassified' || h === 'service' || h === 'road' || /^(primary|secondary|tertiary)(_link)?$/.test(h)) walk = true;
  if (/^trunk/.test(h)) walk = t.foot === 'yes' || t.foot === 'designated' || /^(both|left|right|yes)$/.test(t.sidewalk || '');
  if (no(t.foot) || (no(t.access) && !/yes|designated|permissive/.test(t.foot || ''))) walk = false;
  if (h in CAR) {
    car = CAR[h];
    if (no(t.access) || no(t.motor_vehicle) || no(t.motorcar) || t.access === 'destination' && car === 6) car = -1;
    if (h === 'service' && /parking_aisle|driveway|emergency_access/.test(t.service || '')) car = -1;
  }
  if (!walk && car < 0) return null;
  let ow = 0;
  if (car >= 0) {
    if (/^(yes|1|true)$/.test(t.oneway || '')) ow = 1; else if (/^(-1|reverse)$/.test(t.oneway || '')) ow = -1;
    else if (t.oneway !== 'no' && (h === 'motorway' || /^(roundabout|circular)$/.test(t.junction || ''))) ow = 1;
  }
  return { walk, car, ow, steps: h === 'steps', lift: h === 'elevator', link: /_link$/.test(h), raised: (!!t.bridge && t.bridge !== 'no') || t.tunnel === 'yes' || t.tunnel === 'building_passage' || (t.layer && +t.layer < 0) };
}
const ways = new Map(), rels = new Map(), tagged = new Map();
for (const f of fs.readdirSync(path.join(ROOT, 'data/raw')).filter((f) => f.endsWith('.osm.json.gz'))) {
  for (const e of loadOverpass(path.join(ROOT, 'data/raw', f))) {
    if (e.type === 'relation') { if (/^(train|light_rail)$/.test(e.tags?.route)) { const o = rels.get(e.id); if (!o || o.members.length < e.members.length) rels.set(e.id, e); } continue; }
    if (e.type === 'node') { if (e.tags) tagged.set(e.id, e); continue; }
    if (e.type !== 'way' || !e.geometry || !e.nodes || e.nodes.length !== e.geometry.length || !e.tags?.highway) continue;
    const c = classify(e.tags); if (!c) continue;
    const old = ways.get(e.id); if (old && old.nodes.length >= e.nodes.length) continue;
    ways.set(e.id, { ...c, nodes: e.nodes, geo: e.geometry });
  }
}
log(`${ways.size} ways`);

// ─── terrain: LiDAR DTM per area (u16 dm, 65535 = none) ───
const areas = fs.readFileSync(path.join(ROOT, 'pipeline/areas.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => { const [name, S, W, N, E] = l.trim().split(/\s+/); return { name, S: +S, W: +W, N: +N, E: +E }; }).filter((a) => isFinite(a.E));
const dtm = new Map();
async function loadDtm(a) {
  if (dtm.has(a.name)) return dtm.get(a.name);
  const f = path.join(ROOT, 'data/lidar', `${a.name}_dtm.tif`); let d = null;
  if (fs.existsSync(f)) { const img = await (await fromFile(f)).getImage(); const [r] = await img.readRasters(); const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(); d = { r, w: img.getWidth(), h: img.getHeight(), ox, oy, rx, ry }; }
  dtm.set(a.name, d); return d;
}
function sample(d, la, lo) {
  const fx = (lo - d.ox) / d.rx - 0.5, fy = (la - d.oy) / d.ry - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
  if (x0 < 0 || y0 < 0 || x0 + 1 >= d.w || y0 + 1 >= d.h) return NaN;
  const i = y0 * d.w + x0, a = d.r[i], b = d.r[i + 1], c = d.r[i + d.w], e = d.r[i + d.w + 1];
  if (a === 65535 || b === 65535 || c === 65535 || e === 65535) return NaN;
  return (a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + e * tx * ty) / 10;
}
// a rough grid of areas so each point finds its DTM quickly
const areaOf = (la, lo) => areas.find((a) => la >= a.S && la < a.N && lo >= a.W && lo < a.E);

// ─── nodes and edges ───
const uses = new Map();
for (const w of ways.values()) w.nodes.forEach((n, i) => uses.set(n, (uses.get(n) || 0) + (i === 0 || i === w.nodes.length - 1 ? 2 : 1)));
const ll = new Map();   // osm node → [lat, lon]
for (const w of ways.values()) w.nodes.forEach((n, i) => { if (!ll.has(n)) ll.set(n, [w.geo[i].lat, w.geo[i].lon]); });
// heights of every node used (grouped by area so each DTM is read once)
const z = new Map(), byArea = new Map();
for (const [n, [la, lo]] of ll) { const a = areaOf(la, lo); if (!a) continue; (byArea.get(a) || byArea.set(a, []).get(a)).push(n); }
let zHit = 0;
for (const [a, list] of byArea) {
  const d = await loadDtm(a); if (!d) continue;
  for (const n of list) { const [la, lo] = ll.get(n), v = sample(d, la, lo); if (isFinite(v)) { z.set(n, v); zHit++; } }
  dtm.set(a.name, null);   // free it
}
log(`heights for ${zHit} of ${ll.size} nodes`);

// Douglas–Peucker keep-flags on projected points
function dp(pts, tol) {
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); if (b - a < 2) continue; const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L; if (d > best) { best = d; bi = i; } }
    if (best > tol) { keep[bi] = 1; st.push([a, bi], [bi, b]); }
  }
  return keep;
}
const nodeIx = new Map(), NX = [], NY = [];
const nodeOf = (key, x, y) => { let i = nodeIx.get(key); if (i == null) { i = NX.length; nodeIx.set(key, i); NX.push(x); NY.push(y); } return i; };
const E = [];   // [a, b, len, dz, flags, cls]
let synth = 0;
for (const [wid, w] of ways) {
  const n = w.nodes.length, P = w.geo.map((g) => proj.fwd(g.lat, g.lon));
  // heights along the way: a bridge or tunnel runs straight between its two ends (the terrain under it is not its level)
  const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  let Z = w.nodes.map((id) => z.get(id) ?? NaN);
  if (w.raised || w.lift) { const za = Z[0], zb = Z[n - 1], L = cum[n - 1] || 1; Z = Z.map((_, i) => (isFinite(za) && isFinite(zb) ? za + ((zb - za) * cum[i]) / L : NaN)); }
  const keep = dp(P, 3);
  for (let i = 1; i < n - 1; i++) if ((uses.get(w.nodes[i]) || 0) >= 2) keep[i] = 1;
  const flags0 = (w.walk ? 1 : 0) | (w.steps ? 8 : 0) | (w.lift ? 16 : 0) | (w.raised ? 32 : 0) | (w.link ? 64 : 0);
  const carF = w.car < 0 ? 0 : w.ow > 0 ? 2 : w.ow < 0 ? 4 : 6;
  let prev = 0;
  for (let i = 1; i < n; i++) {
    if (!keep[i]) continue;
    const ia = prev, ib = i, len = cum[ib] - cum[ia];
    if (len < 0.05 && w.nodes[ia] === w.nodes[ib]) { prev = i; continue; }
    const za = Z[ia], zb = Z[ib];
    // split long runs so the map draws them where they really go, every ≤ 60 m along the way
    const parts = Math.max(1, Math.ceil(len / MAXSEG));
    let last = nodeOf(w.nodes[ia], ...P[ia]), lastS = cum[ia], lastZ = za;
    for (let k = 1; k <= parts; k++) {
      let id, s, zz;
      if (k === parts) { id = nodeOf(w.nodes[ib], ...P[ib]); s = cum[ib]; zz = zb; }
      else {
        s = cum[ia] + (len * k) / parts; let j = ia; while (j < ib - 1 && cum[j + 1] < s) j++;
        const f = (s - cum[j]) / (cum[j + 1] - cum[j] || 1), x = P[j][0] + (P[j + 1][0] - P[j][0]) * f, y = P[j][1] + (P[j + 1][1] - P[j][1]) * f;
        id = nodeOf(`s${synth++}`, x, y); zz = isFinite(Z[j]) && isFinite(Z[j + 1]) ? Z[j] + (Z[j + 1] - Z[j]) * f : NaN;
      }
      const dz = isFinite(zz) && isFinite(lastZ) ? zz - lastZ : 0;
      E.push([last, id, s - lastS, w.lift ? 0 : dz, flags0 | carF, w.car < 0 ? 15 : w.car]);
      last = id; lastS = s; lastZ = zz;
    }
    prev = i;
  }
}
log(`${NX.length} nodes, ${E.length} edges (${E.filter((e) => e[4] & 1).length} walk, ${E.filter((e) => e[4] & 6).length} car)`);

// ─── tiles ───
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
for (let i = 0; i < NX.length; i++) { minX = Math.min(minX, NX[i]); maxX = Math.max(maxX, NX[i]); minY = Math.min(minY, NY[i]); maxY = Math.max(maxY, NY[i]); }
const gx0 = Math.floor(minX / TILE) * TILE, gy0 = Math.floor(minY / TILE) * TILE;
const gnx = Math.ceil((maxX - gx0) / TILE), gny = Math.ceil((maxY - gy0) / TILE);
const tileOf = (i) => Math.min(gny - 1, Math.floor((NY[i] - gy0) / TILE)) * gnx + Math.min(gnx - 1, Math.floor((NX[i] - gx0) / TILE));
const R = MTILE / TILE, mnx = Math.ceil(gnx / R);
const mtileOfT = (t) => Math.floor(Math.floor(t / gnx) / R) * mnx + Math.floor((t % gnx) / R);
// renumber nodes by tile
const tl = new Int32Array(NX.length); for (let i = 0; i < NX.length; i++) tl[i] = tileOf(i);
const order = [...Array(NX.length).keys()].sort((a, b) => tl[a] - tl[b] || a - b);
const newId = new Int32Array(NX.length); order.forEach((o, k) => { newId[o] = k; });
const tiles = new Map();   // tile → { nodes: [], edges: [] }
const T = (m, k) => m.get(k) || m.set(k, { nodes: [], edges: [] }).get(k);
for (const o of order) T(tiles, tl[o]).nodes.push(o);
for (const e of E) { const ta = tl[e[0]], tb = tl[e[1]]; T(tiles, ta).edges.push(e); if (tb !== ta) T(tiles, tb).edges.push(e); }
const mtiles = new Map();
for (const e of E) {
  if (e[5] > 4) continue;
  const ma = mtileOfT(tl[e[0]]), mb = mtileOfT(tl[e[1]]);
  for (const m of ma === mb ? [ma] : [ma, mb]) { const t = T(mtiles, m); t.edges.push(e); t.nset ??= new Set(); t.nset.add(e[0]); t.nset.add(e[1]); }
}
for (const t of mtiles.values()) { t.nodes = [...t.nset].sort((a, b) => newId[a] - newId[b]); delete t.nset; }

function write(file, t) {
  const buf = Buffer.alloc(12 + t.nodes.length * 12 + t.edges.length * 14); let o = 0;
  buf.write('RCH1', 0, 'latin1'); buf.writeUInt32LE(t.nodes.length, 4); buf.writeUInt32LE(t.edges.length, 8); o = 12;
  for (const n of t.nodes) { buf.writeUInt32LE(newId[n], o); buf.writeFloatLE(NX[n], o + 4); buf.writeFloatLE(NY[n], o + 8); o += 12; }
  for (const [a, b, len, dz, fl, cls] of t.edges) {
    buf.writeUInt32LE(newId[a], o); buf.writeUInt32LE(newId[b], o + 4); buf.writeUInt16LE(Math.min(65535, Math.round(len * 10)), o + 8);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(dz * 10))), o + 10); buf.writeUInt8(fl, o + 12); buf.writeUInt8(cls, o + 13); o += 14;
  }
  const gz = zlib.gzipSync(buf, { level: 9 }); fs.writeFileSync(file, gz); return gz.length;
}
fs.rmSync(path.join(OUT, 'g'), { recursive: true, force: true }); fs.rmSync(path.join(OUT, 'm'), { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'g'), { recursive: true }); fs.mkdirSync(path.join(OUT, 'm'), { recursive: true });
const idx = { built: new Date().toISOString().slice(0, 10), tile: TILE, mtile: MTILE, x0: gx0, y0: gy0, nx: gnx, ny: gny, mnx, nodes: NX.length, base: {}, major: [] };
let bytesG = 0, bytesM = 0, base = 0;
for (const t of [...tiles.keys()].sort((a, b) => a - b)) {
  const tt = tiles.get(t); idx.base[t] = [base, tt.nodes.length]; base += tt.nodes.length;
  bytesG += write(path.join(OUT, 'g', `${t % gnx}_${Math.floor(t / gnx)}.bin.gz`), tt);
}
for (const [m, tt] of mtiles) { bytesM += write(path.join(OUT, 'm', `${m % mnx}_${Math.floor(m / mnx)}.bin.gz`), tt); idx.major.push(m); }
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(idx));
log(`${tiles.size} fine tiles ${(bytesG / 1e6).toFixed(1)} MB, ${mtiles.size} major tiles ${(bytesM / 1e6).toFixed(1)} MB; largest fine tile ${Math.max(...[...tiles.values()].map((t) => t.nodes.length))} nodes`);

// ─── commuter rail (typical service: there is no open timetable for CP or Fertagus) ───
// headways in minutes [weekday peak, weekday off-peak, weekend], service hours, running speed and dwell per mode
const SERVICE = [
  [/Cascais: Cais do Sodré → Cascais|Cascais: Cascais → Cais do Sodré/, [12, 20, 20]],
  [/Cascais: (Cais do Sodré → Oeiras|Oeiras → Cais do Sodré)/, [12, 20, 0]],
  [/Sintra: (Lisboa Rossio → Sintra|Sintra → Lisboa Rossio)/, [15, 20, 20]],
  [/Sintra: (Lisboa Rossio → Mira|Mira Sintra-Meleças → Lisboa Rossio)/, [15, 0, 0]],
  [/Sintra: (Sintra → Lisboa Oriente|Lisboa Oriente → Sintra)/, [20, 30, 30]],
  [/Sintra: (Sintra → Alverca|Alverca → Sintra)/, [30, 60, 60]],
  [/Azambuja: (Lisboa Santa Apolónia → Azambuja|Azambuja → Lisboa Santa Apolónia)/, [20, 30, 60]],
  [/Azambuja: (Alcântara-Terra → Castanheira|Castanheira do Ribatejo → Alcântara)/, [20, 30, 30]],
  [/Azambuja: (Alcântara-Terra → Azambuja|Azambuja → Alcântara)/, [60, 60, 0]],
  [/Sado: (Barreiro → Setúbal|Setúbal → Barreiro)/, [30, 60, 60]],
  [/Sado: (Barreiro → Praias|Praias do Sado-A → Barreiro)/, [60, 60, 60]],
  [/Fertagus: (Setúbal → Roma|Roma-Areeiro → Setúbal)/, [20, 30, 30]],
  [/Fertagus: (Coina → Roma|Roma-Areeiro → Coina)/, [20, 30, 30]],
  [/Linha [13]:/, [10, 15, 20]],
  [/Linha 2:/, [15, 20, 20]],
];
const COLOUR = { 'CP Lisboa': '#2E7D32', Fertagus: '#1565C0', 'Metropolitano Sul do Tejo': '#00897B' };
const rail = [];
for (const r of [...rels.values()].sort((a, b) => a.id - b.id)) {
  const t = r.tags, name = t.name || '';
  const svc = SERVICE.find(([re]) => re.test(name)); if (!svc) continue;
  const stops = [];
  for (const m of r.members) {
    if (m.type !== 'node' || !/^stop/.test(m.role)) continue;
    const nd = tagged.get(m.ref); if (!nd) continue;
    const [x, y] = proj.fwd(nd.lat, nd.lon);
    const nm = (nd.tags.name || '').replace(/^(Estação|Apeadeiro)( de| do| da)? /, '');
    if (stops.length && Math.hypot(stops[stops.length - 1].x - x, stops[stops.length - 1].y - y) < 30) continue;
    stops.push({ name: nm, x: Math.round(x), y: Math.round(y) });
  }
  if (stops.length < 2) continue;
  const light = t.route === 'light_rail';
  rail.push({ name, line: light ? name.split(':')[0].replace('Linha ', 'MTS ') : t.network === 'Fertagus' ? 'Fertagus' : name.split(':')[0].replace('Linha de ', '').replace('Linha da ', '').replace('Linha do ', ''), op: t.network, mode: light ? 'lightrail' : 'train', colour: t.colour || COLOUR[t.network] || '#555', hw: svc[1], hours: light ? [6, 25.5] : [5.5, 25.5], v: light ? 7.5 : 22, dwell: light ? 20 : 35, loss: light ? 15 : 38, stops });
}
fs.writeFileSync(path.join(OUT, 'rail.json'), JSON.stringify({ src: 'OSM route relations; typical headways (no open CP/Fertagus timetable)', lines: rail }));
log(`rail: ${rail.length} patterns: ${rail.map((l) => `${l.line} ${l.stops.length}`).join(', ')}`);
