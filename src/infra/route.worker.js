// Routing for the cascade simulator, off the main thread, on the same street graph the ambient cars drive
// (public/live/net.bin), so a diversion lands on exactly the streets the cars use.
//
// divert: where does the traffic of a closed street go? Selected-link analysis:
//   1. trees from the closed streets: who would have crossed them (origins up to 20 min before, destinations up to
//      20 min after), sampled where the street network is dense, nearer ones more often (trips are mostly short);
//   2. for each sampled trip, the fastest route today vs with the closure. A trip that loses time used the closure;
//      its old route sheds the flow, its new route takes it;
//   3. each closed street's real flow (veh/h, from the ambient cars' model / live speeds) is shared by its trips.
//   Everyone still travels (no one switches to the ferry or stays home): a worst case, labelled as such.
// emerg: fastest time from every street junction to the nearest source (fire stations, siren speeds) or from it to
//   the nearest target (A&E hospitals), before and after.
import { loadNetwork } from '../live/network.js';

let G = null, GP = null;
const QMAX = [1700, 1500, 900, 750, 600, 220, 70], FREE = [92, 70, 50, 45, 40, 30, 20].map((k) => k / 3.6);
const LANES1 = [3, 2, 2, 2, 1, 1, 1], LANES2 = [2, 2, 2, 1, 1, 1, 1];
async function graph() { return (GP ||= build()); }
async function build() {
  const b = await (await fetch('/infra/roads.bin')).arrayBuffer(), dv = new DataView(b);
  if (dv.getUint32(0, true) !== 0x31534452) throw new Error('roads.bin: bad magic');
  let o = 4; const nV = dv.getUint32(o, true); o += 4;
  const VX = new Float32Array(nV), VY = new Float32Array(nV);
  for (let i = 0; i < nV; i++, o += 8) { VX[i] = dv.getInt32(o, true) / 2; VY[i] = dv.getInt32(o + 4, true) / 2; }
  const E = dv.getUint32(o, true); o += 4;
  const ea = new Uint32Array(E), eb = new Uint32Array(E), cls = new Uint8Array(E), flags = new Uint8Array(E), lanes = new Uint8Array(E), name = new Uint16Array(E), L = new Float32Array(E), way = new Uint32Array(E);
  const ptsOff = new Uint32Array(E + 1), P = [];
  for (let e = 0; e < E; e++) {
    ea[e] = dv.getUint32(o, true); eb[e] = dv.getUint32(o + 4, true); cls[e] = dv.getUint8(o + 8); flags[e] = dv.getUint8(o + 9); lanes[e] = dv.getUint8(o + 10);
    way[e] = dv.getUint32(o + 12, true); name[e] = dv.getUint16(o + 16, true); const n = dv.getUint16(o + 18, true); o += 20;
    let x = VX[ea[e]], y = VY[ea[e]], len = 0; ptsOff[e] = P.length / 2; P.push(x, y);
    for (let j = 0; j < n; j++, o += 4) { const nx = x + dv.getInt16(o, true) / 2, ny = y + dv.getInt16(o + 2, true) / 2; len += Math.hypot(nx - x, ny - y); x = nx; y = ny; P.push(x, y); }
    len += Math.hypot(VX[eb[e]] - x, VY[eb[e]] - y); P.push(VX[eb[e]], VY[eb[e]]); L[e] = Math.max(1, len);
  }
  ptsOff[E] = P.length / 2;
  const pts = new Float32Array(P);
  const deg = new Uint32Array(nV + 1), rdeg = new Uint32Array(nV + 1);
  const ok = (e, d) => !(d && flags[e] & 1);
  for (let e = 0; e < E; e++) for (const d of [0, 1]) if (ok(e, d)) { deg[(d ? eb[e] : ea[e]) + 1]++; rdeg[(d ? ea[e] : eb[e]) + 1]++; }
  for (let i = 0; i < nV; i++) { deg[i + 1] += deg[i]; rdeg[i + 1] += rdeg[i]; }
  const arc = new Uint32Array(deg[nV]), rarc = new Uint32Array(rdeg[nV]), fill = deg.slice(), rfill = rdeg.slice();
  const from = new Uint32Array(E * 2), to = new Uint32Array(E * 2);
  for (let e = 0; e < E; e++) { from[e * 2] = ea[e]; to[e * 2] = eb[e]; from[e * 2 + 1] = eb[e]; to[e * 2 + 1] = ea[e]; for (const d of [0, 1]) if (ok(e, d)) { arc[fill[d ? eb[e] : ea[e]]++] = e * 2 + d; rarc[rfill[d ? ea[e] : eb[e]]++] = e * 2 + d; } }
  // segment grid (40 m) for snapping points and the cars' streets onto this graph
  const C = 40, grid = new Map();
  for (let e = 0; e < E; e++) for (let j = ptsOff[e]; j + 1 < ptsOff[e + 1]; j++) {
    const k = Math.floor((pts[j * 2] + pts[j * 2 + 2]) / 2 / C) * 100003 + Math.floor((pts[j * 2 + 1] + pts[j * 2 + 3]) / 2 / C);
    let c = grid.get(k); if (!c) grid.set(k, (c = [])); c.push(e, j);
  }
  function near(x, y, maxD, ux = 0, uy = 0, minCls = 0) {   // { e, j, d, dot }
    let best = null, bd = maxD; const r = Math.ceil(maxD / C) + 1, cx = Math.floor(x / C), cy = Math.floor(y / C);
    for (let gx = cx - r; gx <= cx + r; gx++) for (let gy = cy - r; gy <= cy + r; gy++) {
      const c = grid.get(gx * 100003 + gy); if (!c) continue;
      for (let i = 0; i < c.length; i += 2) {
        const e = c[i], j = c[i + 1]; if (cls[e] < minCls) continue;
        const ax = pts[j * 2], ay = pts[j * 2 + 1], dx = pts[j * 2 + 2] - ax, dy = pts[j * 2 + 3] - ay, L2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), d = Math.hypot(ax + dx * t - x, ay + dy * t - y);
        const dot = ux || uy ? (dx * ux + dy * uy) / Math.sqrt(L2) : 1;
        if ((ux || uy) && Math.abs(dot) < 0.8) continue;
        if (d < bd) { bd = d; best = { e, j, d, dot }; }
      }
    }
    return best;
  }
  const snap = (x, y) => { const s = near(x, y, 400); if (!s) return -1; const e = s.e; return Math.hypot(VX[ea[e]] - x, VY[ea[e]] - y) < Math.hypot(VX[eb[e]] - x, VY[eb[e]] - y) ? ea[e] : eb[e]; };
  G = { nV, E, deg, arc, rdeg, rarc, from, to, L, cls, flags, lanes, name, way, VX, VY, pts, ptsOff, near, snap };
  return G;
}
// the ambient cars' streets (net.bin) → this graph's arcs, once: car edge e, dir d ↔ road arc carMap[e*2+d] (-1 none)
let carMap = null;
async function cars() {
  if (carMap) return carMap;
  const g = await graph(), net = await loadNetwork();
  carMap = new Int32Array(net.edges.length * 2).fill(-1);
  net.edges.forEach((E0, e) => {
    if (E0.k === 2) return;
    const m = Math.floor(E0.pts.length / 2), p = E0.pts[Math.max(0, m - 1)], q = E0.pts[m];
    let ux = q[0] - p[0], uy = q[1] - p[1]; const Lp = Math.hypot(ux, uy) || 1; ux /= Lp; uy /= Lp;
    const s = g.near((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 10, ux, uy); if (!s) return;
    const same = s.dot > 0 ? 0 : 1;
    carMap[e * 2] = s.e * 2 + same; carMap[e * 2 + 1] = s.e * 2 + (1 - same);
  });
  return carMap;
}
// speed (m/s) of an arc: free flow × the hour's congestion for its class (k[cls], from the live cars' picture)
const arcSpeed = (g, a, k) => FREE[g.cls[a >> 1]] * (k?.[g.cls[a >> 1]] ?? 0.75);
const arcFlow = (g, a, demand) => { const e = a >> 1, ow = g.flags[e] & 1; if ((a & 1) && ow) return 0; const nl = ow ? Math.min(5, g.lanes[e] || LANES1[g.cls[e]]) : Math.min(4, g.lanes[e] ? Math.max(1, g.lanes[e] >> 1) : LANES2[g.cls[e]]); return QMAX[g.cls[e]] * demand * nl; };

// binary heap on (key, value)
function heap(n) {
  const k = new Float64Array(n), v = new Int32Array(n); let size = 0;
  return {
    get size() { return size; }, clear() { size = 0; },
    push(key, val) { let i = size++; while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; } k[i] = key; v[i] = val; },
    pop() { const rv = v[0], lk = k[--size], lv = v[size]; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= size) break; if (c + 1 < size && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; } k[i] = lk; v[i] = lv; return rv; },
    topKey: () => k[0],
  };
}
let H = null;
// multi-source Dijkstra. cost(arc) seconds (Infinity = closed). reverse: along arcs backwards (time TO the sources)
function dijkstra(g, sources, cost, { reverse = false, maxT = Infinity, stopAt = null } = {}) {
  const t = new Float64Array(g.nV).fill(Infinity), pred = new Int32Array(g.nV).fill(-1);
  H ||= heap(g.arc.length + g.nV + 16); H.clear();
  for (const [v, t0] of sources) if (v >= 0 && t0 < t[v]) { t[v] = t0; H.push(t0, v); }
  const D = reverse ? g.rdeg : g.deg, A = reverse ? g.rarc : g.arc, nxt = reverse ? g.from : g.to;
  let left = stopAt ? stopAt.size : 0;
  while (H.size) {
    const key = H.topKey(), u = H.pop();
    if (key > t[u]) continue;
    if (key > maxT) break;
    if (stopAt && stopAt.has(u) && --left <= 0) break;
    for (let i = D[u]; i < D[u + 1]; i++) {
      const a = A[i], c = cost(a); if (!(c < Infinity)) continue;
      const w = nxt[a], nt = key + c;
      if (nt < t[w]) { t[w] = nt; pred[w] = a; H.push(nt, w); }
    }
  }
  return { t, pred };
}
// arcs of the route from a source to v (forward tree)
function pathArcs(g, pred, v, out) { let n = 0; while (pred[v] >= 0 && n++ < 20000) { const a = pred[v]; out.push(a); v = g.from[a]; } return out; }

function mulberry(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function sample(cands, n, rnd) {   // weighted sampling with replacement of [v, w]
  let tw = 0; for (const c of cands) tw += c[1];
  const out = [];
  for (let k = 0; k < n && tw > 0; k++) { let x = rnd() * tw; for (const c of cands) if ((x -= c[1]) <= 0) { out.push(c[0]); break; } }
  return out;
}

async function divert({ closed, k, demand = 0.7, nO = 40, nD = 16 }) {
  const g = await graph(), shut = new Uint8Array(g.E);
  for (const e of closed) shut[e] = 1;
  const sp = new Float32Array(g.E * 2); for (let a = 0; a < sp.length; a++) sp[a] = arcSpeed(g, a, k);
  const base = (a) => g.L[a >> 1] / sp[a];
  const flow = []; for (const e of closed) for (const dir of [0, 1]) { const q = arcFlow(g, e * 2 + dir, demand); if (q > 0) flow.push({ e, dir, q }); }
  const cut = (a) => (shut[a >> 1] ? Infinity : base(a));
  // entry / exit junctions of the closed arcs with flow
  const flowArcs = flow.filter((f) => f.q > 1);
  if (!flowArcs.length) return { dq: new Float32Array(g.E * 2), trips: 0, note: 'closed streets carry no modelled traffic' };
  const ins = [], outs = [];
  for (const f of flowArcs) { ins.push([g.from[f.e * 2 + f.dir], 0]); outs.push([g.to[f.e * 2 + f.dir], 0]); }
  const before = dijkstra(g, ins, cut, { reverse: true, maxT: 1200 }), after = dijkstra(g, outs, cut, { maxT: 1200 });
  // candidate origins/destinations: junctions in reach, weighted by how near (trips are mostly short) and by the
  // length of street they sit on (more street, more homes and jobs)
  const deg = (v) => g.deg[v + 1] - g.deg[v];
  const oc = [], dc = [];
  for (let v = 0; v < g.nV; v++) {
    if (before.t[v] < 1200) oc.push([v, Math.exp(-before.t[v] / 420) * deg(v)]);
    if (after.t[v] < 1200) dc.push([v, Math.exp(-after.t[v] / 420) * deg(v)]);
  }
  const rnd = mulberry(closed.length * 7919 + closed[0]);
  const O = sample(oc, nO, rnd);
  const dq = new Float32Array(g.E * 2);
  const uses = new Map();   // closed arc → trips that used it
  const trips = [];
  let extra = 0, maxDet = 0, n = 0, lost = 0;
  for (const o of O) {
    const Dset = sample(dc, nD, rnd);
    const stop = new Set(Dset);
    const tb = dijkstra(g, [[o, 0]], base, { maxT: 3600, stopAt: stop }), tc = dijkstra(g, [[o, 0]], cut, { maxT: 5400, stopAt: stop });
    for (const d of Dset) {
      if (!(tb.t[d] < Infinity)) continue;
      if (!(tc.t[d] > tb.t[d] + 1)) continue;             // not affected: didn't use the closed streets
      const oldP = pathArcs(g, tb.pred, d, []);
      const usedA = oldP.filter((a) => shut[a >> 1]);
      if (!usedA.length) continue;
      const newP = tc.t[d] < Infinity ? pathArcs(g, tc.pred, d, []) : null;
      if (!newP) lost++;
      const tr = { oldP, newP, det: newP ? tc.t[d] - tb.t[d] : NaN, key: usedA[0] };
      trips.push(tr); n++;
      (uses.get(tr.key) || uses.set(tr.key, []).get(tr.key)).push(tr);
    }
  }
  // each closed arc's flow, shared by the trips that crossed it first
  for (const f of flowArcs) {
    const a = f.e * 2 + f.dir, ts = uses.get(a); if (!ts?.length) continue;
    const w = f.q / ts.length;
    for (const tr of ts) {
      for (const x of tr.oldP) dq[x] -= w;
      if (tr.newP) { for (const x of tr.newP) dq[x] += w; extra += (w * tr.det) / 3600; maxDet = Math.max(maxDet, tr.det); }
    }
  }
  const dets = trips.filter((t) => t.newP).map((t) => t.det).sort((a, b) => a - b);
  // onto the cars' streets: a flow multiplier per car edge and direction (1 + extra / its own flow), and the closure
  const cm = await cars(), carDq = new Float32Array(cm.length), carClosed = [];
  for (let i = 0; i < cm.length; i++) if (cm[i] >= 0) { carDq[i] = dq[cm[i]]; if ((i & 1) === 0 && shut[cm[i] >> 1]) carClosed.push(i >> 1); }
  return { dq, carDq, carClosed, trips: n, lost, vehHours: extra, medDetour: dets.length ? dets[dets.length >> 1] : 0, maxDetour: maxDet, flow: flowArcs.reduce((s, f) => s + f.q, 0) };
}

async function emerg({ closed, k, sources, targets }) {
  const g = await graph(), shut = new Uint8Array(g.E);
  for (const e of closed) shut[e] = 1;
  // siren: free flow ×1.1, congestion only half felt (v = v_free · (0.55 + 0.45 · r))
  const sir = (a) => g.L[a >> 1] / Math.max(3, FREE[g.cls[a >> 1]] * 1.1 * (0.55 + 0.45 * (k?.[g.cls[a >> 1]] ?? 0.75)));
  const base = sir, cut = (a) => (shut[a >> 1] ? Infinity : sir(a));
  const src = sources.map(([x, y, t0]) => [g.snap(x, y), t0 || 75]).filter(([v]) => v >= 0);
  const res = {};
  if (src.length) { const a = dijkstra(g, src, base, { maxT: 3600 }), b = dijkstra(g, src, cut, { maxT: 5400 }); res.fire = delta(a.t, b.t); }
  const tg = (targets || []).map(([x, y]) => [g.snap(x, y), 0]).filter(([v]) => v >= 0);
  if (tg.length) { const a = dijkstra(g, tg, base, { reverse: true, maxT: 3600 }), b = dijkstra(g, tg, cut, { reverse: true, maxT: 5400 }); res.hosp = delta(a.t, b.t); }
  res.VX = g.VX; res.VY = g.VY;
  return res;
}
function delta(a, b) {
  const d = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) d[i] = a[i] < 3600 && b[i] < Infinity ? b[i] - a[i] : 0;   // cut off (the closed deck itself) counts as unchanged
  return { d, base: a };
}

// bridges and tunnels worth closing: consecutive bridge (or tunnel) edges of class ≤ 4 that share a name, ≥ 120 m
let names = null;
async function structures() {
  const g = await graph(); names ||= await (await fetch('/infra/roadnames.json')).json();
  const groups = new Map();
  for (let e = 0; e < g.E; e++) {
    const f = g.flags[e]; if (!(f & 6) || g.cls[e] > 4) continue;
    const kind = f & 2 ? 'bridge' : 'tunnel', nm = names[g.name[e]] || '';
    if (!nm) continue;
    const key = kind + '|' + nm;
    let G0 = groups.get(key); if (!G0) groups.set(key, (G0 = { kind, name: nm, edges: [], L: 0, x: 0, y: 0, cls: 9 }));
    G0.edges.push(e); G0.L += g.L[e]; G0.cls = Math.min(G0.cls, g.cls[e]);
  }
  const out = [];
  for (const G0 of groups.values()) {
    if (G0.L < (G0.kind === 'bridge' ? 120 : 150)) continue;
    // split far-apart pieces that share a name (two "Viaduto" of the same avenue): cluster by 600 m
    const cl = [];
    const one = /^(Ponte|Túnel do Marquês)/i.test(G0.name);   // a named bridge is closed whole, approaches and all
    for (const e of G0.edges) { const m = (g.ptsOff[e] + g.ptsOff[e + 1]) >> 1, x = g.pts[m * 2], y = g.pts[m * 2 + 1]; let c = one ? cl[0] : cl.find((c) => Math.hypot(c.x - x, c.y - y) < 600 + c.L / 2); if (!c) cl.push((c = { ...G0, edges: [], L: 0, x, y, sx: 0, sy: 0, n: 0 })); c.edges.push(e); c.L += g.L[e]; c.sx += x * g.L[e]; c.sy += y * g.L[e]; }
    for (const c of cl) if (c.L >= (c.kind === 'bridge' ? 120 : 150)) { c.x = Math.round(c.sx / c.L); c.y = Math.round(c.sy / c.L); delete c.sx; delete c.sy; delete c.n; c.L = Math.round(c.L); out.push(c); }
  }
  out.sort((a, b) => a.cls - b.cls || b.L - a.L);
  return { list: out };
}
// the street under a point (for "close this street"): its whole named run within 400 m
async function pickAt({ x, y }) {
  const g = await graph(); names ||= await (await fetch('/infra/roadnames.json')).json();
  const s = g.near(x, y, 30); if (!s) return { none: true };
  const e0 = s.e, nm = g.name[e0], set = [e0];
  if (nm) { const seen = new Set(set); for (let q = 0; q < set.length; q++) { const e = set[q]; for (const v of [g.from[e * 2], g.to[e * 2]]) for (const D of [[g.deg, g.arc], [g.rdeg, g.rarc]]) for (let i = D[0][v]; i < D[0][v + 1]; i++) { const f = D[1][i] >> 1; if (!seen.has(f) && g.name[f] === nm && Math.hypot(g.VX[g.from[f * 2]] - x, g.VY[g.from[f * 2]] - y) < 400) { seen.add(f); set.push(f); } } } }
  return { edges: set, name: names[nm] || '', cls: g.cls[e0], kind: g.flags[e0] & 2 ? 'bridge' : g.flags[e0] & 4 ? 'tunnel' : 'street' };
}
// polylines of edges (for drawing): [[x,y,…]…]
async function geom({ edges }) { const g = await graph(); return { lines: edges.map((e) => Array.from(g.pts.subarray(g.ptsOff[e] * 2, g.ptsOff[e + 1] * 2))) }; }

self.onmessage = async (ev) => {
  const { id, op, args } = ev.data;
  try {
    const t0 = performance.now();
    const r = op === 'divert' ? await divert(args) : op === 'emerg' ? await emerg(args) : op === 'structures' ? await structures(args) : op === 'pick' ? await pickAt(args) : op === 'geom' ? await geom(args) : op === 'warm' ? (await graph(), {}) : null;
    r.ms = Math.round(performance.now() - t0);
    self.postMessage({ id, r });
  } catch (e) { self.postMessage({ id, err: String(e?.stack || e) }); }
};
// test hook (node)
export const __t = { graph, dijkstra };
