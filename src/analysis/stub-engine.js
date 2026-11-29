// TEMPORARY stand-in for the shared router (src/reach/worker.js, isochrones thread): same call shape, built on
// public/live/net.bin (±16 km only, no live traffic). Replaced as soon as reach lands.
const FREE = [92, 70, 50, 45, 40, 30, 20, 30].map((k) => k / 3.6);
let G = null;
async function load() {
  const b = await (await fetch('/live/net.bin')).arrayBuffer(), dv = new DataView(b); let o = 4;
  const nV = dv.getUint32(o, true); o += 4; const VX = new Float32Array(nV), VY = new Float32Array(nV);
  for (let i = 0; i < nV; i++, o += 4) { VX[i] = dv.getInt16(o, true) / 2; VY[i] = dv.getInt16(o + 2, true) / 2; }
  const nE = dv.getUint32(o, true); o += 4; const E = [];
  for (let e = 0; e < nE; e++) {
    const a = dv.getUint32(o, true), bb = dv.getUint32(o + 4, true), k = dv.getUint8(o + 8), cls = dv.getUint8(o + 9), fl = dv.getUint8(o + 10), n = dv.getUint16(o + 14, true); o += 16;
    const pts = [VX[a], VY[a]]; for (let j = 0; j < n; j++, o += 4) pts.push(dv.getInt16(o, true) / 2, dv.getInt16(o + 2, true) / 2); pts.push(VX[bb], VY[bb]);
    if (fl & 8) o += (n + 2) * 2;
    if (k === 2) continue;
    let L = 0; for (let j = 2; j < pts.length; j += 2) L += Math.hypot(pts[j] - pts[j - 2], pts[j + 1] - pts[j - 1]);
    E.push({ a, b: bb, cls, ow: !!(fl & 1), skip: !!(fl & 6), pts, L });
  }
  const adj = Array.from({ length: nV }, () => []); E.forEach((x, i) => { adj[x.a].push(i); adj[x.b].push(i); });
  G = { VX, VY, E, adj, nV };
}
function nearestV(x, y) { let b = -1, bd = 400; for (let i = 0; i < G.nV; i++) { const d = Math.hypot(G.VX[i] - x, G.VY[i] - y); if (d < bd) { bd = d; b = i; } } return [b, bd]; }
let last = null;
function run({ sources, reverse, siren, box, res, maxT = 3600, cap = 220 }) {
  const T = new Float64Array(G.nV).fill(Infinity), lab = new Int32Array(G.nV).fill(-1), pred = new Int32Array(G.nV).fill(-1);
  const heap = []; const push = (v, d) => { heap.push([d, v]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { const a = 2 * i + 1, c = a + 1; let m = i; if (a < heap.length && heap[a][0] < heap[m][0]) m = a; if (c < heap.length && heap[c][0] < heap[m][0]) m = c; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  sources.forEach(([x, y, t0], si) => { const [v, d] = nearestV(x, y); if (v < 0) return; const t = t0 + d / 4; if (t < T[v]) { T[v] = t; lab[v] = si; push(v, t); } });
  const vOf = (e) => FREE[e.cls] * (siren ? 1.1 : 1);
  while (heap.length) {
    const [d, v] = pop(); if (d > T[v] || d > maxT) continue;
    for (const ei of G.adj[v]) {
      const e = G.E[ei], fwd = v === e.a; if (e.ow && (fwd === !!reverse)) continue;
      const w = fwd ? e.b : e.a, nd = d + e.L / vOf(e);
      if (nd < T[w]) { T[w] = nd; lab[w] = lab[v]; pred[w] = ei; push(w, nd); }
    }
  }
  // raster: paint edges, then chamfer spill off the street (on foot, 1.4 m/s) up to `cap` metres
  const W = Math.ceil((box[2] - box[0]) / res), H = Math.ceil((box[3] - box[1]) / res);
  const t = new Float32Array(W * H).fill(Infinity), dist = new Float32Array(W * H).fill(Infinity), label = new Int16Array(W * H).fill(-1);
  for (const e of G.E) {
    if (e.skip) continue;
    const ta = T[e.a], tb = T[e.b]; if (!isFinite(ta) && !isFinite(tb)) continue;
    const v = vOf(e); let s = 0;
    for (let j = 2; j < e.pts.length; j += 2) {
      const ax = e.pts[j - 2], ay = e.pts[j - 1], bx = e.pts[j], by = e.pts[j + 1], l = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(l / (res * 0.5)));
      for (let q = 0; q <= n; q++) {
        const f = q / n, x = ax + (bx - ax) * f, y = ay + (by - ay) * f, ss = s + l * f;
        const okA = !e.ow || !reverse, okB = !e.ow || reverse;   // forward: reach a point from a (always) or from b (two-way)
        const fa = okA ? ta + ss / v : Infinity, fb = (e.ow ? (reverse ? tb + (e.L - ss) / v : Infinity) : tb + (e.L - ss) / v);
        const tt = Math.min(reverse && e.ow ? Infinity : fa, fb), L = tt === fb ? lab[e.b] : lab[e.a];
        const i = Math.floor((x - box[0]) / res), jj = Math.floor((y - box[1]) / res); if (i < 0 || jj < 0 || i >= W || jj >= H) continue;
        const k = jj * W + i; if (tt < t[k]) { t[k] = tt; dist[k] = 0; label[k] = L; }
      }
      s += l;
    }
  }
  const D = [[-1, 0, 1], [0, -1, 1], [-1, -1, 1.414], [1, -1, 1.414]];
  for (let pass = 0; pass < 2; pass++) {
    const sg = pass ? -1 : 1;
    for (let jj = pass ? H - 1 : 0; pass ? jj >= 0 : jj < H; jj += sg) for (let i = pass ? W - 1 : 0; pass ? i >= 0 : i < W; i += sg) {
      const k = jj * W + i;
      for (const [di, dj, c] of D) {
        const ni = i + di * sg, nj = jj + dj * sg; if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const n = nj * W + ni, nd = dist[n] + c * res; if (nd > cap) continue;
        const nt = t[n] + (c * res) / 1.4; if (nt < t[k]) { t[k] = nt; dist[k] = nd; label[k] = label[n]; }
      }
    }
  }
  last = { T, pred, lab, reverse, sources };
  return { W, H, box, res, t, label };
}
function path(x, y) {
  if (!last) return null; const [v] = nearestV(x, y); if (v < 0 || !isFinite(last.T[v])) return null;
  const out = [[G.VX[v], G.VY[v]]]; let u = v;
  for (let g = 0; g < 20000 && last.pred[u] >= 0; g++) { const e = G.E[last.pred[u]]; const p = e.pts, fw = u === e.b; const seq = []; for (let j = 0; j < p.length; j += 2) seq.push([p[j], p[j + 1]]); if (fw) seq.reverse(); out.push(...seq.slice(1)); u = fw ? e.a : e.b; }
  return { pts: out, t: last.T[v], src: last.lab[v] };
}
self.onmessage = async ({ data: m }) => {
  if (!G) await load();
  if (m.cmd === 'run') { const r = run(m); self.postMessage({ id: m.id, ...r }, [r.t.buffer, r.label.buffer]); }
  else if (m.cmd === 'path') self.postMessage({ id: m.id, ...(path(m.x, m.y) || {}) });
};
