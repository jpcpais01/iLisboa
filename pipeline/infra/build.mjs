// Critical infrastructure from OpenStreetMap: the power grid as a graph, plus the water, telecom, fuel, health and
// emergency assets that hang off it. Local, from the extracts already in data/raw (no network).
//   node pipeline/infra/build.mjs   (~40 s)  → public/infra/infra.json, public/infra/svc.bin
//
// The grid model (what the cascade simulator runs on, src/infra/model.js):
//  · Substations (REN transmission, E-Redes HV/MV, IP/Metro traction, industrial) are graph nodes.
//  · Every overhead line and underground cable ≥ 30 kV is split where it enters a substation; the pieces that share an
//    OSM node (a tower, a junction) are one "circuit group". A group joins every substation it touches.
//  · The grid is fed from outside the map: a ≥ 150 kV group that runs off the edge of the data is a grid entry
//    (the REN backbone from Rio Maior, Carregado, Sines…). Local plants are not sources: they trip with the grid.
//  · OSM misses many underground 60 kV cables in the city. A substation the mapped wires can't reach gets an
//    INFERRED feed from the two nearest energised substations that carry its incoming voltage (E-Redes plans its
//    60 kV grid N-1: two feeds). Inferred links are flagged and drawn dashed.
//  · Service areas: each primary (HV/MV) substation serves the built-up cells closer to it than to any other
//    (Voronoi on a 100 m grid, only where there are buildings). E-Redes publishes no feeder maps: an estimate.
//  · Residents per cell: building footprint × the parish's Censos 2021 population per m² of footprint.
import fs from 'node:fs';
import path from 'node:path';
import { loadOverpass, makeProjection } from '../lib/osm.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const proj = makeProjection(38.71375, -9.13975);
const OUT = path.join(ROOT, 'public/infra');
fs.mkdirSync(OUT, { recursive: true });
const R = Math.round, r1 = (v) => Math.round(v * 10) / 10;

// ─── the data's own edge (union of the areas, as fetched with their 0.004° margin) ───
const areas = fs.readFileSync(path.join(ROOT, 'pipeline/areas.txt'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/)).map(([n, s, w, nn, e]) => ({ n, s: +s, w: +w, N: +nn, e: +e }));
const areaBoxes = areas.map((a) => { const [x0, y0] = proj.fwd(a.s - 0.004, a.w - 0.004), [x1, y1] = proj.fwd(a.N + 0.004, a.e + 0.004); return [x0, y0, x1, y1]; });
const inData = (x, y, m = 0) => areaBoxes.some(([x0, y0, x1, y1]) => x > x0 + m && x < x1 - m && y > y0 + m && y < y1 - m);
const box = areaBoxes.reduce((b, a) => [Math.min(b[0], a[0]), Math.min(b[1], a[1]), Math.max(b[2], a[2]), Math.max(b[3], a[3])], [1e9, 1e9, -1e9, -1e9]).map(R);

// ─── read every extract once ───
const seen = new Set(), els = [];
const ways = new Map();   // id → way (for relation members with no geometry)
const fpCells = new Map();   // building footprint per 100 m cell (m²)
const CELL = 100;
let nBld = 0;
function polyArea(p) { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] - p[i][0]) * (p[j][1] + p[i][1]); return Math.abs(a / 2); }
const want = (t) => t.power || t.man_made || t.telecom || t.amenity === 'hospital' || t.amenity === 'fire_station' || t.amenity === 'fuel' || t.building === 'data_center' || t.industrial || t.highway === 'traffic_signals' || t.emergency === 'ambulance_station' || t.aeroway === 'aerodrome';
for (const f of fs.readdirSync(path.join(ROOT, 'data/raw')).filter((f) => f.endsWith('.osm.json.gz')).sort()) {
  for (const e of loadOverpass(path.join(ROOT, 'data/raw', f))) {
    const k = e.type[0] + e.id;
    if (seen.has(k)) continue; seen.add(k);
    const t = e.tags || {};
    if (e.type === 'way' && t.building && e.geometry?.length > 3) {
      const p = e.geometry.map((g) => proj.fwd(g.lat, g.lon)), a = polyArea(p);
      if (a > 12 && a < 60000) {
        let cx = 0, cy = 0; for (const q of p) { cx += q[0]; cy += q[1]; } cx /= p.length; cy /= p.length;
        const lv = Math.min(30, Math.max(1, parseFloat(t['building:levels']) || 0));
        const c = `${Math.floor(cx / CELL)},${Math.floor(cy / CELL)}`; fpCells.set(c, (fpCells.get(c) || 0) + a); nBld++;
      }
    }
    if (want(t)) els.push(e);
    if (e.type === 'way') ways.set(e.id, e);
  }
  process.stdout.write('.');
}
console.log(`\n${els.length} tagged elements, ${nBld} buildings`);

// ─── helpers ───
const kvs = (t) => String(t.voltage || '').split(/[;,]/).map((v) => parseFloat(v)).filter((v) => v > 0).filter((v) => v >= 1000).sort((a, b) => b - a);
const mw = (s) => { const m = /([\d.]+)\s*(k|M|G)?W/i.exec(String(s || '')); if (!m) return 0; return +m[1] * ({ k: 1e-3, M: 1, G: 1000 }[m[2]?.[0]?.toUpperCase() === 'K' ? 'k' : m[2]?.toUpperCase()] ?? 1e-6); };
function geomOf(e) {   // → { pts (ring or point), cx, cy, area }
  if (e.type === 'node') { const [x, y] = proj.fwd(e.lat, e.lon); return { pts: null, cx: x, cy: y, area: 0 }; }
  let g = e.geometry;
  if (e.type === 'relation') { const outer = (e.members || []).find((m) => m.type === 'way' && (m.role === 'outer' || !m.role) && (m.geometry || ways.get(m.ref)?.geometry)); g = outer && (outer.geometry || ways.get(outer.ref).geometry); }
  if (!g || !g.length) return null;
  const p = g.map((q) => proj.fwd(q.lat, q.lon));
  let cx = 0, cy = 0; for (const q of p) { cx += q[0]; cy += q[1]; } cx /= p.length; cy /= p.length;
  const closed = p.length > 3 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) < 1;
  return { pts: closed ? p : null, line: closed ? null : p, cx, cy, area: closed ? polyArea(p) : 0 };
}
function inPoly(p, x, y) { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; }
function distPoly(p, x, y) { let d = Infinity; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const ax = p[j][0], ay = p[j][1], dx = p[i][0] - ax, dy = p[i][1] - ay, L = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)); d = Math.min(d, Math.hypot(ax + dx * t - x, ay + dy * t - y)); } return inPoly(p, x, y) ? 0 : d; }
const clean = (s) => (s ? String(s).replace(/\s+/g, ' ').trim().slice(0, 90) : '');

// ─── substations ───
const SUBKIND = { transmission: 'T', distribution: 'D', switching: 'S', traction: 'R', industrial: 'I', generation: 'G', transition: 'X', converter: 'S', minor_distribution: 'm' };
const subs = [];
for (const e of els) {
  const t = e.tags || {};
  if (t.power !== 'substation') continue;
  let kind = SUBKIND[t.substation] || '', kv = kvs(t);
  if (kind === 'm') continue;                                     // street transformer kiosks: thousands, no grid role here
  const g = geomOf(e); if (!g) continue;
  if (!kind) {
    if (!kv.length && !t.name) continue;
    kind = kv[0] >= 150000 ? 'T' : kv[0] >= 30000 && kv.some((v) => v <= 30000 && v >= 6000) ? 'D' : kv[0] >= 30000 ? 'S' : '';
    if (!kind) continue;
  }
  if (!kv.length && kind !== 'R' && kind !== 'G') continue;       // nameless, voltage-less: can't place it in the grid
  if (kind === 'D' && kv[0] < 30000) continue;                    // MV/LV posts (10/0.4 kV) are kiosks, not primaries
  if (/^Zona Neutra/i.test(t.name || '')) continue;               // a catenary neutral section, not a supply point
  subs.push({ id: e.type[0] + e.id, kind, kv, name: clean(t.name), op: clean(t.operator), x: g.cx, y: g.cy, poly: g.pts, r: g.pts ? Math.sqrt(g.area / Math.PI) : 25, links: new Set() });
}
const isPrimary = (s) => (s.kind === 'D' && s.kv[0] >= 30000 && s.kv.some((v) => v <= 30000)) || (s.kind === 'D' && s.kv.length === 1 && s.kv[0] <= 30000);
console.log('substations', subs.length, Object.entries(subs.reduce((m, s) => ((m[s.kind] = (m[s.kind] || 0) + 1), m), {})), 'primary', subs.filter(isPrimary).length);
// spatial index
const SI = new Map(), SIC = 400;
for (const [i, s] of subs.entries()) { const k = `${Math.floor(s.x / SIC)},${Math.floor(s.y / SIC)}`; (SI.get(k) || SI.set(k, []).get(k)).push(i); }
function subAt(x, y, tol) {   // substation containing (x,y) within tol metres (polygon) or near a node-mapped one
  const cx = Math.floor(x / SIC), cy = Math.floor(y / SIC); let best = -1, bd = Infinity;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const k of SI.get(`${cx + i},${cy + j}`) || []) {
    const s = subs[k], d = s.poly ? distPoly(s.poly, x, y) : Math.max(0, Math.hypot(s.x - x, s.y - y) - 35);
    if (d <= tol && d < bd) { bd = d; best = k; }
  }
  return best;
}

// ─── lines ≥ 30 kV → circuit groups ───
const lines = [];
for (const e of els) {
  const t = e.tags || {};
  if (e.type !== 'way' || !['line', 'cable', 'minor_line'].includes(t.power) || !e.nodes || e.nodes.length !== e.geometry?.length) continue;
  if (t.line === 'busbar' || t.line === 'bay') continue;
  const kv = kvs(t)[0] || (t.power === 'line' ? 60000 : 0);       // an unlabelled overhead line on towers: HV at least
  if (kv < 30000) continue;
  lines.push({ id: e.id, kv, cable: t.power === 'cable' || t.location === 'underground', nodes: e.nodes, pts: e.geometry.map((g) => proj.fwd(g.lat, g.lon)), op: clean(t.operator), name: clean(t.name || t.ref), circ: +t.circuits || 1 });
}
console.log('lines ≥30 kV', lines.length);
// nodes inside a substation belong to it; the rest are joints
const nodeSub = new Map();
for (const L of lines) L.nodes.forEach((n, i) => { if (!nodeSub.has(n)) nodeSub.set(n, subAt(L.pts[i][0], L.pts[i][1], 12)); });
// pieces: runs of joint nodes between substations
const pieces = [];
for (const [li, L] of lines.entries()) {
  let cur = null;
  for (let i = 0; i < L.nodes.length; i++) {
    const s = nodeSub.get(L.nodes[i]);
    if (s >= 0) { if (cur) { cur.subs.add(s); cur.end = i; pieces.push(cur); cur = null; } else if (i + 1 < L.nodes.length && nodeSub.get(L.nodes[i + 1]) < 0) cur = { li, subs: new Set([s]), nodes: [], start: i }; continue; }
    if (!cur) cur = { li, subs: new Set(), nodes: [], start: i };
    cur.nodes.push(L.nodes[i]);
  }
  if (cur) { cur.end = L.nodes.length - 1; pieces.push(cur); }
}
// union by shared joint nodes
const par = pieces.map((_, i) => i), find = (i) => (par[i] === i ? i : (par[i] = find(par[i]))), uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[a] = b; };
const byNode = new Map();
pieces.forEach((p, i) => { for (const n of p.nodes) { const o = byNode.get(n); if (o != null) uni(o, i); else byNode.set(n, i); } });
// loose ends: a piece end on no substation and shared with no other piece. Near a node-mapped substation → attach;
// near another group's wire (a mapping gap) → join; off the edge of the data → a grid entry
const nodeUse = new Map(); for (const L of lines) L.nodes.forEach((n, i) => nodeUse.set(n, (nodeUse.get(n) || 0) + (i === 0 || i === L.nodes.length - 1 ? 1 : 2)));
const looseIx = [];
pieces.forEach((p, i) => {
  const L = lines[p.li];
  for (const end of [p.start, p.end]) {
    const n = L.nodes[end];
    if (nodeSub.get(n) >= 0 || (nodeUse.get(n) || 0) > 1) continue;
    const [x, y] = L.pts[end];
    const s = subAt(x, y, 90);
    if (s >= 0) { p.subs.add(s); continue; }
    looseIx.push({ i, x, y, kv: L.kv });
  }
});
// wire index for gap joins
const WI = new Map(), WC = 200;
pieces.forEach((p, i) => { const L = lines[p.li]; for (let j = p.start; j <= p.end; j++) { const [x, y] = L.pts[j]; const k = `${Math.floor(x / WC)},${Math.floor(y / WC)}`; (WI.get(k) || WI.set(k, []).get(k)).push(i, x, y); } });
let joins = 0, entries = 0;
const entry = new Set();
for (const l of looseIx) {
  if (!inData(l.x, l.y, 1500)) { if (l.kv >= 150000 || !inData(l.x, l.y, 400)) { entry.add(l.i); entries++; } continue; }
  let best = -1, bd = 160;
  const cx = Math.floor(l.x / WC), cy = Math.floor(l.y / WC);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const c = WI.get(`${cx + a},${cy + b}`) || []; for (let k = 0; k < c.length; k += 3) if (find(c[k]) !== find(l.i) && lines[pieces[c[k]].li].kv === l.kv) { const d = Math.hypot(c[k + 1] - l.x, c[k + 2] - l.y); if (d < bd) { bd = d; best = c[k]; } } }
  if (best >= 0) { uni(best, l.i); joins++; }
}
// groups
const gmap = new Map();
pieces.forEach((p, i) => {
  const r = find(i); let g = gmap.get(r);
  if (!g) gmap.set(r, (g = { subs: new Set(), lines: new Set(), kv: 0, entry: false, cable: true, len: 0 }));
  for (const s of p.subs) g.subs.add(s);
  g.lines.add(p.li); g.kv = Math.max(g.kv, lines[p.li].kv); if (entry.has(i)) g.entry = true; if (!lines[p.li].cable) g.cable = false;
});
const groups = [...gmap.values()].filter((g) => g.subs.size >= 2 || (g.entry && g.subs.size >= 1));
for (const g of groups) for (const L of g.lines) { const P = lines[L].pts; for (let j = 1; j < P.length; j++) g.len += Math.hypot(P[j][0] - P[j - 1][0], P[j][1] - P[j - 1][1]); }
console.log('pieces', pieces.length, 'groups', groups.length, 'gap joins', joins, 'grid-entry ends', entries, 'entry groups', groups.filter((g) => g.entry).length);

// ─── energise from the entries; infer the feeds the map is missing ───
const gridSubs = subs.map((s, i) => i).filter((i) => 'TDSRIGX'.includes(subs[i].kind));
function energise(extra) {
  const on = new Uint8Array(subs.length), q = [];
  const adj = subs.map(() => []);
  groups.forEach((g, gi) => { for (const s of g.subs) adj[s].push(gi); });
  const ex = subs.map(() => []); for (const [a, b] of extra) { ex[a].push(b); ex[b].push(a); }
  const gOn = new Uint8Array(groups.length);
  groups.forEach((g, gi) => { if (g.entry) { gOn[gi] = 1; for (const s of g.subs) if (!on[s]) { on[s] = 1; q.push(s); } } });
  while (q.length) {
    const s = q.pop();
    for (const gi of adj[s]) if (!gOn[gi]) { gOn[gi] = 1; for (const t of groups[gi].subs) if (!on[t]) { on[t] = 1; q.push(t); } }
    for (const t of ex[s]) if (!on[t]) { on[t] = 1; q.push(t); }
  }
  return on;
}
const inferred = [];
let on = energise(inferred);
console.log('energised by mapped wires', gridSubs.filter((i) => on[i]).length, '/', gridSubs.length);
// highest voltage first, so a 220/60 kV node is wired in before the 60/10 kV substations that hang off it
const orphans = gridSubs.filter((i) => !on[i]).sort((a, b) => subs[b].kv[0] - subs[a].kv[0] || 0);
for (let pass = 0; pass < 3; pass++) {
  for (const i of orphans) {
    if (on[i]) continue;
    const s = subs[i], top = s.kv[0] || 60000, inKv = top >= 150000 ? top : 60000;
    const cand = gridSubs.filter((j) => j !== i && on[j] && (subs[j].kv.includes(inKv) || subs[j].kv.includes(top)) && 'TDS'.includes(subs[j].kind) && (top > 60000 || subs[j].kv.some((v) => v === 60000)))
      .map((j) => [j, Math.hypot(subs[j].x - s.x, subs[j].y - s.y)]).filter(([, d]) => d < 16000).sort((a, b) => a[1] - b[1]);
    if (!cand.length) continue;
    const k = s.kind === 'D' || s.kind === 'R' || s.kind === 'S' ? 2 : 1;
    for (const [j] of cand.slice(0, k)) inferred.push([i, j]);
    on = energise(inferred);
  }
}
console.log('inferred feeds', inferred.length, 'still unfed', gridSubs.filter((i) => !on[i]).map((i) => subs[i].name || subs[i].id).slice(0, 30));

// ─── plants ───
const plants = [];
for (const e of els) {
  const t = e.tags || {};
  if (t.power !== 'plant') continue;
  const m = mw(t['plant:output:electricity']); if (m < 1) continue;
  const g = geomOf(e); if (!g) continue;
  plants.push({ id: e.type[0] + e.id, name: clean(t.name), op: clean(t.operator), src: t['plant:source'] || '', mw: r1(m), x: g.cx, y: g.cy });
}

// ─── other assets ───
// k: category · s: sub-type. Categories: w water, t telecom, f fuel, h health, e emergency, a airport
const assets = [];
const tank = [];
function add(e, k, s, extra = {}) { const g = geomOf(e); if (!g) return; const t = e.tags || {}; assets.push({ id: e.type[0] + e.id, k, s, name: clean(t.name || t['name:pt']), op: clean(t.operator), x: g.cx, y: g.cy, area: R(g.area), ...extra }); }
for (const e of els) {
  const t = e.tags || {};
  const mm = t.man_made, cont = t.content || t.substance || '';
  if (t.amenity === 'hospital' && (e.type !== 'node' || t.name)) add(e, 'h', t.emergency === 'yes' ? 'urg' : 'hosp');
  else if (t.amenity === 'fire_station') add(e, 'e', 'fire');
  else if (t.emergency === 'ambulance_station') add(e, 'e', 'amb');
  else if (mm === 'water_works' || mm === 'water_treatment') add(e, 'w', /reserv/i.test(t.name || '') ? 'res' : 'eta');
  else if (mm === 'wastewater_plant') add(e, 'w', 'etar');
  else if (mm === 'pumping_station' && t.substance !== 'sewage' && t.pumping_station !== 'sewage') add(e, 'w', 'pump');
  else if (mm === 'pumping_station') add(e, 'w', 'epump');
  else if (mm === 'water_tower') add(e, 'w', 'tower');
  else if ((mm === 'reservoir_covered' || mm === 'covered_reservoir') && t.name && /reserv/i.test(t.name)) add(e, 'w', 'res');
  else if ((mm === 'mast' || mm === 'tower' || mm === 'communications_tower') && (t['tower:type'] === 'communication' || mm === 'communications_tower')) add(e, 't', 'mast', { h: parseFloat(t.height) || 0 });
  else if (t.telecom === 'exchange' && e.type !== 'node') add(e, 't', 'exch');
  else if (t.telecom === 'data_center' || t.building === 'data_center') add(e, 't', 'dc');
  else if (t.telecom === 'internet_exchange') add(e, 't', 'ix');
  else if (t.telecom === 'cable_landing_station') add(e, 't', 'cls');
  else if (mm === 'storage_tank' && /fuel|oil|petrol|diesel|gas|lpg|lng|propane|kerosene|jet/i.test(cont)) { const g = geomOf(e); if (g) tank.push({ x: g.cx, y: g.cy, area: g.area, gas: /gas|lpg|lng|propane/i.test(cont), op: clean(t.operator), name: clean(t.name) }); }
  else if (t.industrial === 'fuel_depot' || t.industrial === 'oil' || t.industrial === 'gas' || (t.landuse === 'industrial' && /fuel|oil|petrol/i.test(t.industrial || ''))) add(e, 'f', 'depot');
  else if (t.amenity === 'fuel' && (e.type === 'node' || t.name || t.brand)) add(e, 'f', 'station', { name: clean(t.name || t.brand) });
  else if (t.aeroway === 'aerodrome' && /Lisboa|Humberto|Montijo|Cascais/i.test(t.name || '')) add(e, 'a', 'airport');
}
// tank farms: tanks within 150 m of each other are one depot
{
  const used = new Uint8Array(tank.length);
  for (let i = 0; i < tank.length; i++) {
    if (used[i]) continue;
    const grp = [i]; used[i] = 1;
    for (let q = 0; q < grp.length; q++) for (let j = 0; j < tank.length; j++) if (!used[j] && Math.hypot(tank[j].x - tank[grp[q]].x, tank[j].y - tank[grp[q]].y) < 150) { used[j] = 1; grp.push(j); }
    const area = grp.reduce((a, j) => a + tank[j].area, 0); if (area < 300 && grp.length < 3) continue;
    const x = grp.reduce((a, j) => a + tank[j].x, 0) / grp.length, y = grp.reduce((a, j) => a + tank[j].y, 0) / grp.length;
    const gas = grp.filter((j) => tank[j].gas).length > grp.length / 2;
    assets.push({ id: `tank${i}`, k: 'f', s: gas ? 'gas' : 'tanks', name: tank[grp.find((j) => tank[j].name)]?.name || '', op: tank[grp.find((j) => tank[j].op)]?.op || '', x, y, area: R(area), n: grp.length });
  }
}
// masts: one per 60 m (a hill-top cluster is one site)
{
  const masts = assets.filter((a) => a.s === 'mast'), keep = new Set();
  const g = new Map();
  for (const m of masts) { const k = `${Math.floor(m.x / 60)},${Math.floor(m.y / 60)}`; if (!g.has(k)) { g.set(k, m); keep.add(m); } else g.get(k).n = (g.get(k).n || 1) + 1; }
  for (let i = assets.length - 1; i >= 0; i--) if (assets[i].s === 'mast' && !keep.has(assets[i])) assets.splice(i, 1);
}
// traffic lights (they go dark in a blackout)
const signals = [];
for (const e of els) if (e.type === 'node' && e.tags?.highway === 'traffic_signals') { const [x, y] = proj.fwd(e.lat, e.lon); signals.push(R(x), R(y)); }
console.log('assets', assets.length, Object.entries(assets.reduce((m, a) => ((m[a.k + ':' + a.s] = (m[a.k + ':' + a.s] || 0) + 1), m), {})), 'signals', signals.length / 2, 'plants', plants.length);

// ─── service areas + residents ───
const prim = subs.map((s, i) => i).filter((i) => isPrimary(subs[i]) && on[i]);
const GX0 = Math.floor(box[0] / CELL), GY0 = Math.floor(box[1] / CELL), GW = Math.ceil(box[2] / CELL) - GX0, GH = Math.ceil(box[3] / CELL) - GY0;
// residents per m² of footprint, per parish (Censos 2021, public/layers/freguesias.json)
let ppm = [];
try {
  const fr = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/layers/freguesias.json'), 'utf8'));
  const regs = (fr.regions || fr).filter((r) => r.lvl === 8 && r.pop > 0);
  for (const r of regs) { const outer = r.rings.filter((q) => !q.hole).map((q) => { const p = []; for (let i = 0; i < q.p.length; i += 2) p.push([q.p[i], q.p[i + 1]]); return p; }); ppm.push({ outer, pop: r.pop, fp: 0, name: r.name }); }
} catch (e) { console.log('freguesias: none', e.message); }
const cellParish = new Map();
for (const [c, a] of fpCells) {
  const [i, j] = c.split(',').map(Number), x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
  const p = ppm.find((r) => r.outer.some((o) => inPoly(o, x, y)));
  if (p) { p.fp += a; cellParish.set(c, p); }
}
const ratios = ppm.filter((p) => p.fp > 1e4).map((p) => p.pop / p.fp).sort((a, b) => a - b), medRatio = ratios[ratios.length >> 1] || 0.05;
console.log('parishes', ppm.length, 'median residents per m² footprint', medRatio.toFixed(4));
const svc = new Uint16Array(GW * GH).fill(0xffff), popC = new Float32Array(GW * GH);
const subPop = new Float64Array(subs.length), subFp = new Float64Array(subs.length);
// nearest primary: brute force over a coarse bucket grid
const PB = new Map(), PBC = 2000;
for (const i of prim) { const k = `${Math.floor(subs[i].x / PBC)},${Math.floor(subs[i].y / PBC)}`; (PB.get(k) || PB.set(k, []).get(k)).push(i); }
function nearestPrim(x, y) {
  const cx = Math.floor(x / PBC), cy = Math.floor(y / PBC);
  for (let r = 1; r <= 6; r++) {
    let best = -1, bd = Infinity;
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (const i of PB.get(`${cx + a},${cy + b}`) || []) { const d = Math.hypot(subs[i].x - x, subs[i].y - y); if (d < bd) { bd = d; best = i; } }
    if (best >= 0 && bd < r * PBC) return [best, bd];
  }
  return [-1, Infinity];
}
// a cell is served if it, or a neighbour within 200 m, has buildings (so streets and squares darken with their blocks)
const built = new Uint8Array(GW * GH);
for (const [c, a] of fpCells) { const [i, j] = c.split(',').map(Number), gi = i - GX0, gj = j - GY0; if (gi < 0 || gj < 0 || gi >= GW || gj >= GH || a < 40) continue; for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) { const p = gi + u, q = gj + v; if (p >= 0 && q >= 0 && p < GW && q < GH && u * u + v * v <= 5) built[q * GW + p] = 1; } }
for (let gj = 0; gj < GH; gj++) for (let gi = 0; gi < GW; gi++) {
  const c = gj * GW + gi; if (!built[c]) continue;
  const x = (GX0 + gi + 0.5) * CELL, y = (GY0 + gj + 0.5) * CELL;
  const [s, d] = nearestPrim(x, y); if (s < 0 || d > 9000) continue;
  svc[c] = prim.indexOf(s);
  const key = `${GX0 + gi},${GY0 + gj}`, a = fpCells.get(key) || 0;
  if (a) { const p = cellParish.get(key), pop = a * (p && p.fp > 1e4 ? p.pop / p.fp : medRatio); popC[c] = pop; subPop[s] += pop; subFp[s] += a; }
}
// RLE (u16 value, u16 run) of the service raster
const rle = [];
for (let i = 0; i < svc.length;) { const v = svc[i]; let n = 1; while (i + n < svc.length && svc[i + n] === v && n < 65535) n++; rle.push(v, n); i += n; }
const head = Buffer.alloc(16); head.write('SVC1', 0); head.writeInt32LE(GX0 * CELL, 4); head.writeInt32LE(GY0 * CELL, 8); head.writeUInt16LE(GW, 12); head.writeUInt16LE(GH, 14);
fs.writeFileSync(path.join(OUT, 'svc.bin'), Buffer.concat([head, Buffer.from(new Uint16Array(rle).buffer)]));
console.log('service raster', GW, 'x', GH, 'rle', rle.length / 2, 'runs', 'residents', R(subPop.reduce((a, b) => a + b, 0)));

// which primary serves each asset (the one whose area it sits in), and the population per primary
const svcAt = (x, y) => { const gi = Math.floor(x / CELL) - GX0, gj = Math.floor(y / CELL) - GY0; if (gi < 0 || gj < 0 || gi >= GW || gj >= GH) return -1; const v = svc[gj * GW + gi]; if (v !== 0xffff) return prim[v]; const [s, d] = nearestPrim(x, y); return d < 9000 ? s : -1; };
for (const a of assets) a.sub = svcAt(a.x, a.y);
// own supply: an asset inside or beside an industrial/traction substation's fence runs off that substation
for (const a of assets) { const s = subAt(a.x, a.y, 120); if (s >= 0 && 'IR'.includes(subs[s].kind)) a.sub = s; }

// ─── write ───
const subIx = new Map(subs.map((s, i) => [i, i]));
const simplify = (pts, tol) => { if (pts.length < 3) return pts; const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1; const st = [[0, pts.length - 1]]; while (st.length) { const [a, b] = st.pop(); const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1; let md = -1, mi = -1; for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L; if (d > md) { md = d; mi = i; } } if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); } } return pts.filter((_, i) => keep[i]); };
const groupOfLine = new Map(); groups.forEach((g, gi) => { for (const l of g.lines) groupOfLine.set(l, gi); });
const out = {
  v: 1, built: new Date().toISOString().slice(0, 10), src: 'OpenStreetMap contributors (ODbL), Censos 2021 (INE)', box,
  subs: subs.map((s) => ({ id: s.id, k: s.kind, kv: s.kv.map((v) => v / 1000), n: s.name, op: s.op, x: R(s.x), y: R(s.y), r: R(s.r), p: isPrimary(s) ? 1 : 0, pop: R(subPop[subIx.get(subs.indexOf(s))] || 0), on: on[subs.indexOf(s)] })),
  prim,
  groups: groups.map((g) => ({ s: [...g.subs], kv: g.kv / 1000, e: g.entry ? 1 : 0, c: g.cable ? 1 : 0, len: R(g.len), l: [...g.lines] })),
  inferred,
  // overhead lines keep every tower (the vertices are the pylons); cables are simplified (they're drawn flat)
  lines: lines.map((L, li) => ({ id: L.id, kv: L.kv / 1000, c: L.cable ? 1 : 0, g: groupOfLine.get(li) ?? -1, n: L.name, op: L.op, p: (L.cable ? simplify(L.pts, 3) : L.pts).flat().map(R) })),
  plants: plants.map((p) => ({ ...p, x: R(p.x), y: R(p.y), sub: subAt(p.x, p.y, 400) })),
  assets: assets.map((a) => ({ ...a, x: R(a.x), y: R(a.y) })),
  signals,
};
fs.writeFileSync(path.join(OUT, 'infra.json'), JSON.stringify(out));
console.log('wrote infra.json', (fs.statSync(path.join(OUT, 'infra.json')).size / 1e6).toFixed(2), 'MB, svc.bin', (fs.statSync(path.join(OUT, 'svc.bin')).size / 1e3).toFixed(0), 'KB');
