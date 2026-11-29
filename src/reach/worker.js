// Travel-time engine (a Web Worker, so the map never stutters): how long from one place to everywhere else, on foot,
// by public transport or by car, and the grid of minutes the map paints. Everything is computed here, in the browser,
// from open data: no routing API.
//
//   streets  public/reach/g|m/*.bin.gz (pipeline/reach/graph.mjs): every walkable and drivable way with its LiDAR climb,
//            in 2 km tiles (all streets) and 16 km tiles (roads tertiary and up), loaded only where the search spreads
//   transit  public/reach/pt.json + pt.bin.gz (pipeline/transit/reach.mjs): Carris + Carris Metropolitana GTFS, Metro,
//            CP / Fertagus / MTS (typical headways), TTSL ferries; RAPTOR (Delling et al. 2012), 4 transfers
//   car      class speeds × live TomTom relative speed per edge and direction (or a typical rush-hour profile)
//   walking  Tobler's hiking function on the measured slope of every street, stairs and lifts priced on their own
//
// Messages in: { id, type: 'reach', mode: 'walk'|'transit'|'car', sources: [[x, y, t0?]…], reverse?, maxT (s), sec (departure,
//   s after Lisbon midnight), day ('YYYYMMDD'), flow?, siren?, live?, closed?: { polys: [[[x, y]…]…], lines: ['Azul', 'metro'…] } }
//   sources: several = multi-source (each cell's label says which won); t0 = a head start (e.g. turnout); reverse = time TO the sources.
//   → { id, type: 'grid', box, W, H, cell, t: Float32Array (s; Infinity = not reached), label: Uint16Array (winning source + 1),
//       stats }, and { id, type: 'progress', stage } on the way.
//   { id, type: 'explain', x, y } → { id, type: 'path', total, legs: [...], line: [{ kind, pts: [[x, y]…] }] } for the last result.
const WALK = 1.33;   // m/s on the flat (4.8 km/h)
const BOARD = { bus: 45, tram: 45, lift: 30, metro: 90, train: 120, lightrail: 45, ferry: 150 };   // s from the street to the vehicle (stairs down, gates, platforms; a bus a minute early)
const ALIGHT = { bus: 0, tram: 0, lift: 0, metro: 60, train: 60, lightrail: 0, ferry: 60 };
const CAR_V = [27, 19.5, 11, 9.5, 8.3, 6.4, 3.6];   // m/s, running average with junctions by road class (motorway → service)
const PARK = 120;    // s to park at the far end (said on the legend)
const ROUNDS = 5;    // RAPTOR rounds: up to 4 transfers

let IDX = null, N = 0, X, Y, NF, head, tStart, tTile, fineDone, majorDone, hash = new Map(), hashed;
let H = 0, hFrom, hTo, hNext, hLen, hDz, hFl, hCls, hRel;
const loading = new Map();
const ready = (async () => {
  IDX = await (await fetch('/reach/index.json')).json();
  N = IDX.nodes;
  X = new Float32Array(N).fill(NaN); Y = new Float32Array(N).fill(NaN); NF = new Uint8Array(N); head = new Int32Array(N).fill(-1); hashed = new Uint8Array(N);
  const ent = Object.entries(IDX.base).map(([t, [b, n]]) => [+t, b, n]).sort((a, b) => a[1] - b[1]);
  tStart = Int32Array.from(ent.map((e) => e[1])); tTile = Int32Array.from(ent.map((e) => e[0]));
  fineDone = new Uint8Array(IDX.nx * IDX.ny); majorDone = new Uint8Array(IDX.mnx * Math.ceil(IDX.ny / (IDX.mtile / IDX.tile)));
  grow(1 << 20);
})();
function grow(n) {
  const cp = (A, T) => { const B = new T(n); if (A) B.set(A); return B; };
  hFrom = cp(hFrom, Int32Array); hTo = cp(hTo, Int32Array); hNext = cp(hNext, Int32Array); hLen = cp(hLen, Float32Array); hDz = cp(hDz, Float32Array);
  hFl = cp(hFl, Uint8Array); hCls = cp(hCls, Uint8Array); const r = cp(hRel, Float32Array); if (!hRel) r.fill(NaN); else r.fill(NaN, hRel.length); hRel = r;
}
const tileOf = (id) => { let lo = 0, hi = tStart.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tStart[m] <= id) lo = m; else hi = m - 1; } return tTile[lo]; };
const R = () => IDX.mtile / IDX.tile;
const majorOf = (t) => Math.floor(Math.floor(t / IDX.nx) / R()) * IDX.mnx + Math.floor((t % IDX.nx) / R());
const tileAt = (x, y) => { const i = Math.floor((x - IDX.x0) / IDX.tile), j = Math.floor((y - IDX.y0) / IDX.tile); return i < 0 || j < 0 || i >= IDX.nx || j >= IDX.ny ? -1 : j * IDX.nx + i; };
const tileCentre = (t) => [IDX.x0 + ((t % IDX.nx) + 0.5) * IDX.tile, IDX.y0 + (Math.floor(t / IDX.nx) + 0.5) * IDX.tile];

async function bytes(url) {
  const r = await fetch(url); if (!r.ok) return null;
  const b = new Uint8Array(await r.arrayBuffer());
  if (b[0] !== 0x1f || b[1] !== 0x8b) return b.buffer;   // the server already unzipped it
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
function addHalf(a, b, len, dz, fl, cls) {
  if (H >= hFrom.length) grow(hFrom.length * 2);
  hFrom[H] = a; hTo[H] = b; hLen[H] = len; hDz[H] = dz; hFl[H] = fl; hCls[H] = cls; hNext[H] = head[a]; head[a] = H; H++;
}
const majorKeys = new Set();
function ingest(buf, t, major) {
  const dv = new DataView(buf); const nN = dv.getUint32(4, true), nE = dv.getUint32(8, true); let o = 12;
  for (let k = 0; k < nN; k++, o += 12) {
    const id = dv.getUint32(o, true); X[id] = dv.getFloat32(o + 4, true); Y[id] = dv.getFloat32(o + 8, true);
  }
  for (let k = 0; k < nE; k++, o += 14) {
    const a = dv.getUint32(o, true), b = dv.getUint32(o + 4, true), len = dv.getUint16(o + 8, true) / 10, dz = dv.getInt16(o + 10, true) / 10, fl = dv.getUint8(o + 12), cls = dv.getUint8(o + 13);
    const ta = tileOf(a), tb = tileOf(b);
    if (!major) { if (ta !== tb && fineDone[ta === t ? tb : ta]) continue; }
    else { if (fineDone[ta] && fineDone[tb]) continue; const key = `${a},${b}`; if (majorKeys.has(key)) continue; majorKeys.add(key); }
    const walk = fl & 1, st = fl & (8 | 16 | 32 | 64);
    // half-edges come in pairs (h, h ^ 1), so a reverse search can ask whether the way back is allowed
    if (H & 1) H++;
    addHalf(a, b, len, dz, walk | (fl & 2) | st, cls);
    addHalf(b, a, len, -dz, walk | ((fl & 4) ? 2 : 0) | st, cls);
    NF[a] |= walk | (fl & 6 ? 2 : 0); NF[b] |= walk | (fl & 6 ? 2 : 0);
    for (const n of [a, b]) if (!hashed[n] && Number.isFinite(X[n])) hashNode(n);
  }
  if (!major) fineDone[t] = 1; else majorDone[t] = 1;
}
const hkey = (cx, cy) => (cx + 20000) * 40000 + (cy + 20000);
function hashNode(n) {
  hashed[n] = 1; const k = hkey(Math.floor(X[n] / 100), Math.floor(Y[n] / 100));
  let a = hash.get(k); if (!a) hash.set(k, (a = [])); a.push(n);
}
function loadFine(t) {
  if (t < 0 || fineDone[t]) return null;
  if (!IDX.base[t]) { fineDone[t] = 1; return null; }
  const key = 'g' + t; if (loading.has(key)) return loading.get(key);
  const p = bytes(`/reach/g/${t % IDX.nx}_${Math.floor(t / IDX.nx)}.bin.gz`).then((b) => { if (b && !fineDone[t]) ingest(b, t, false); fineDone[t] = 1; loading.delete(key); });
  loading.set(key, p); return p;
}
function loadMajor(m) {
  if (majorDone[m]) return null;
  if (!IDX.major.includes(m)) { majorDone[m] = 1; return null; }
  const key = 'm' + m; if (loading.has(key)) return loading.get(key);
  const p = bytes(`/reach/m/${m % IDX.mnx}_${Math.floor(m / IDX.mnx)}.bin.gz`).then((b) => { if (b && !majorDone[m]) ingest(b, m, true); majorDone[m] = 1; loading.delete(key); });
  loading.set(key, p); return p;
}
const tilesAround = (x, y, r) => {
  const out = [];
  for (let j = Math.floor((y - r - IDX.y0) / IDX.tile); j <= Math.floor((y + r - IDX.y0) / IDX.tile); j++)
    for (let i = Math.floor((x - r - IDX.x0) / IDX.tile); i <= Math.floor((x + r - IDX.x0) / IDX.tile); i++)
      if (i >= 0 && j >= 0 && i < IDX.nx && j < IDX.ny) out.push(j * IDX.nx + i);
  return out;
};
function nearest(x, y, r, need) {
  let best = -1, bd = r;
  const c0 = Math.floor((x - r) / 100), c1 = Math.floor((x + r) / 100), d0 = Math.floor((y - r) / 100), d1 = Math.floor((y + r) / 100);
  for (let cx = c0; cx <= c1; cx++) for (let cy = d0; cy <= d1; cy++) {
    const a = hash.get(hkey(cx, cy)); if (!a) continue;
    for (const n of a) { if (!(NF[n] & need)) continue; const d = Math.hypot(X[n] - x, Y[n] - y); if (d < bd) { bd = d; best = n; } }
  }
  return best < 0 ? null : { n: best, d: bd };
}

// every node within r (sorted by distance): seeding several of them means a stray footpath stub never strands a search
function nearby(x, y, r, need, max = 12) {
  const out = [];
  for (let cx = Math.floor((x - r) / 100); cx <= Math.floor((x + r) / 100); cx++) for (let cy = Math.floor((y - r) / 100); cy <= Math.floor((y + r) / 100); cy++)
    for (const n of hash.get(hkey(cx, cy)) || []) { if (!(NF[n] & need)) continue; const d = Math.hypot(X[n] - x, Y[n] - y); if (d <= r) out.push([n, d]); }
  out.sort((a, b) => a[1] - b[1]);
  return out.slice(0, max);
}
const around = (x, y, need, r0 = 60) => { let a = nearby(x, y, r0, need); if (a.length < 3) a = nearby(x, y, r0 * 4, need, 6); return a; };

// ─── costs ───
// Tobler (1993): v = 6 e^(−3.5 |slope + 0.05|) km/h, scaled so the flat is 4.8 km/h; stairs and lifts on their own terms
function walkCost(h) {
  const L = hLen[h], dz = hDz[h], f = hFl[h];
  if (f & 16) return 45 + L / WALK;                                   // lift: wait + ride
  if (f & 8) return L / 0.95 + Math.max(0, dz) * 1.5 + Math.max(0, -dz) * 0.45;   // stairs: ~0.65 m of climb a second
  const g = Math.max(-0.45, Math.min(0.45, dz / Math.max(L, 6)));
  return L / ((6 * Math.exp(-3.5 * Math.abs(g + 0.05)) * 0.952) / 3.6);
}
let flow = null, live = false, pressure = 0, siren = false;
function carCost(h) {
  const c = hCls[h]; if (c > 6) return -1;
  let v = CAR_V[c] * (hFl[h] & 64 ? 0.75 : 1);
  let r = hRel[h];
  if (Number.isNaN(r)) r = hRel[h] = relOf(h);
  if (r < 0) r = Math.max(0.12, 1 - pressure * (c <= 2 ? 0.62 : c <= 4 ? 0.5 : 0.3));   // no live reading: the typical profile for this hour
  v *= siren ? 1.1 * (0.55 + 0.45 * r) : r;
  return hLen[h] / Math.max(0.7, v);
}
// TomTom relative speed for one half-edge: samples within 14 m that run the same way (−1 = none)
function relOf(h) {
  if (!live || !flow) return -1;
  const a = hFrom[h], b = hTo[h], mx = (X[a] + X[b]) / 2, my = (Y[a] + Y[b]) / 2, L = Math.hypot(X[b] - X[a], Y[b] - Y[a]) || 1;
  const ux = (X[b] - X[a]) / L, uy = (Y[b] - Y[a]) / L;
  let s = 0, w = 0, sb = 0, wb = 0;
  for (let cx = Math.floor(mx / 40) - 1; cx <= Math.floor(mx / 40) + 1; cx++) for (let cy = Math.floor(my / 40) - 1; cy <= Math.floor(my / 40) + 1; cy++) {
    const a2 = flow.get(hkey(cx, cy)); if (!a2) continue;
    for (let i = 0; i < a2.length; i += 5) {
      const d = Math.hypot(a2[i] - mx, a2[i + 1] - my); if (d > 14 + L / 2) continue;
      const dot = a2[i + 2] * ux + a2[i + 3] * uy;
      if (dot > 0.75) { s += a2[i + 4]; w++; } else if (dot < -0.75) { sb += a2[i + 4]; wb++; }
    }
  }
  if (w) return Math.max(0.06, s / w);
  if (wb && hFl[h ^ 1] & 2) return Math.max(0.06, sb / wb);   // TomTom often draws one line for a two-way street
  return -1;
}
function setFlow(segs) {
  flow = new Map();
  if (!segs) return;
  for (const s of segs) {
    const lvl = s[0] / 100;
    for (let i = 2; i + 3 < s.length; i += 2) {
      const ax = s[i], ay = s[i + 1], bx = s[i + 2], by = s[i + 3], L = Math.hypot(bx - ax, by - ay); if (L < 0.5) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L;
      for (let t = Math.min(6, L / 2); t < L; t += 12) {
        const x = ax + ux * t, y = ay + uy * t, k = hkey(Math.floor(x / 40), Math.floor(y / 40));
        let a = flow.get(k); if (!a) flow.set(k, (a = [])); a.push(x, y, ux, uy, lvl);
      }
    }
  }
}
// typical weekday congestion by hour (0 free … 1 jammed): morning and evening peaks, a lighter lunch bump
const typical = (h, weekend) => (weekend ? 0.18 * Math.exp(-(((h - 13) / 4) ** 2)) : 0.6 * Math.exp(-(((h - 8.6) / 1.1) ** 2)) + 0.68 * Math.exp(-(((h - 18.4) / 1.4) ** 2)) + 0.2 * Math.exp(-(((h - 13.2) / 1.6) ** 2)));

// ─── closures (what-if): streets crossing or inside any polygon are cut; transit lines by name ───
let CUT = null, cutC = null, cutLines = null;
function setClosed(c) {
  CUT = c?.polys?.length ? c.polys.map((p) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return { p, x0, y0, x1, y1 }; }) : null;
  cutC = CUT ? new Uint8Array(hFrom.length) : null;
  cutLines = c?.lines?.length ? new Set(c.lines) : null;
}
const inPoly = (p, x, y) => { let inside = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const [xi, yi] = p[i], [xj, yj] = p[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; } return inside; };
const segX = (ax, ay, bx, by, cx, cy, dx, dy) => { const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx); if (!d) return false; const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d, u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d; return t >= 0 && t <= 1 && u >= 0 && u <= 1; };
function cut(h) {
  if (h >= cutC.length) { const c2 = new Uint8Array(hFrom.length); c2.set(cutC); cutC = c2; }
  if (cutC[h]) return cutC[h] === 2;
  const ax = X[hFrom[h]], ay = Y[hFrom[h]], bx = X[hTo[h]], by = Y[hTo[h]]; let hit = false;
  for (const P of CUT) {
    if (Math.max(ax, bx) < P.x0 || Math.min(ax, bx) > P.x1 || Math.max(ay, by) < P.y0 || Math.min(ay, by) > P.y1) continue;
    if (inPoly(P.p, ax, ay) || inPoly(P.p, bx, by)) { hit = true; break; }
    for (let i = 0, j = P.p.length - 1; i < P.p.length && !hit; j = i++) hit = segX(ax, ay, bx, by, P.p[j][0], P.p[j][1], P.p[i][0], P.p[i][1]);
    if (hit) break;
  }
  cutC[h] = hit ? 2 : 1; return hit;
}

// ─── Dijkstra (binary heap), tiles fetched as the frontier reaches them ───
class Heap {
  constructor() { this.k = new Float64Array(1 << 16); this.v = new Int32Array(1 << 16); this.n = 0; }
  push(k, v) {
    if (this.n >= this.k.length) { const k2 = new Float64Array(this.n * 2), v2 = new Int32Array(this.n * 2); k2.set(this.k); v2.set(this.v); this.k = k2; this.v = v2; }
    let i = this.n++; const K = this.k, V = this.v;
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  pop() {
    const K = this.k, V = this.v, top = V[0], tk = K[0]; this.n--;
    if (this.n > 0) {
      const k = K[this.n], v = V[this.n]; let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= this.n) break; if (c + 1 < this.n && K[c + 1] < K[c]) c++; if (K[c] >= k) break; K[i] = K[c]; V[i] = V[c]; i = c; }
      K[i] = k; V[i] = v;
    }
    this.lastK = tk; return top;
  }
}
// seeds: [[node, t, label]]; returns { d, par (half-edge, or −2 − seed), lab, settled[] }
async function dijkstra(seeds, { mode, maxT, reverse = false, ensure }) {
  const d = new Float64Array(N).fill(Infinity), par = new Int32Array(N).fill(-1), lab = new Uint16Array(N), settled = [];
  const heap = new Heap();
  seeds.forEach(([n, t, l], i) => { if (t < d[n]) { d[n] = t; par[n] = -2 - i; lab[n] = l; heap.push(t, n); } });
  const done = new Uint8Array(N);
  while (heap.n) {
    const u = heap.pop(), du = heap.lastK;
    if (done[u] || du > d[u]) continue;
    if (du > maxT) break;
    const p = ensure(u); if (p) { await p; }
    done[u] = 1; settled.push(u);
    for (let h = head[u]; h >= 0; h = hNext[h]) {
      const v = hTo[h]; if (done[v]) continue;
      if (CUT && cut(h)) continue;
      let c;
      if (mode === 'car') { const e = reverse ? h ^ 1 : h; if (!(hFl[e] & 2)) continue; c = carCost(e); }
      else { if (!(hFl[h] & 1)) continue; c = walkCost(reverse ? h ^ 1 : h); }
      if (c < 0) continue;
      const nd = du + c;
      if (nd < d[v]) { d[v] = nd; par[v] = h; lab[v] = lab[u]; heap.push(nd, v); }
    }
  }
  return { d, par, lab, settled };
}
const ensureWalk = (u) => (fineDone[tileOf(u)] ? null : loadFine(tileOf(u)));
const ensureCar = (srcs, fineR) => (u) => {
  const t = tileOf(u); if (fineDone[t]) return null;
  const [cx, cy] = tileCentre(t);
  return srcs.some((s) => Math.hypot(cx - s.x, cy - s.y) < fineR) ? loadFine(t) : majorDone[majorOf(t)] ? null : loadMajor(majorOf(t));
};

// ─── transit (RAPTOR) ───
let PT = null;
const ptReady = () => PT || (PT = (async () => {
  const [meta, buf] = await Promise.all([fetch('/reach/pt.json').then((r) => r.json()), bytes('/reach/pt.bin.gz')]);
  const dv = new DataView(buf), nP = dv.getUint32(4, true); let o = 8;
  const S = meta.stops.length, sx = new Float32Array(S), sy = new Float32Array(S), smode = meta.stops.map((s) => s[3]);
  meta.stops.forEach((s, i) => { sx[i] = s[1]; sy[i] = s[2]; });
  const pats = [];
  for (let p = 0; p < nP; p++) {
    const n = dv.getUint16(o, true), nPr = dv.getUint16(o + 2, true), nT = dv.getUint32(o + 4, true); o += 8;
    const stops = new Int32Array(buf.slice(o, o + n * 4)); o += n * 4;
    const prof = new Uint16Array(nPr * n); for (let k = 0; k < nPr * n; k++, o += 2) prof[k] = dv.getUint16(o, true);
    const t0 = new Uint32Array(nT), sv = new Uint16Array(nT), pi = new Uint16Array(nT);
    for (let k = 0; k < nT; k++, o += 8) { t0[k] = dv.getUint32(o, true); sv[k] = dv.getUint16(o + 4, true); pi[k] = dv.getUint16(o + 6, true); }
    const minO = new Int32Array(n).fill(1e9), maxO = new Int32Array(n);
    for (let q = 0; q < nPr; q++) for (let i = 0; i < n; i++) { const v = prof[q * n + i]; if (v < minO[i]) minO[i] = v; if (v > maxO[i]) maxO[i] = v; }
    const [line, colour, mode, headsign, op] = meta.pats[p];
    pats.push({ n, stops, prof, t0, sv, pi, minO, maxO, line, colour, mode, headsign, op });
  }
  // stop → (pattern, position)
  const cnt = new Int32Array(S + 1);
  for (const p of pats) for (const s of p.stops) cnt[s + 1]++;
  for (let s = 0; s < S; s++) cnt[s + 1] += cnt[s];
  const spP = new Int32Array(cnt[S]), spI = new Int32Array(cnt[S]), fill = cnt.slice(0, S);
  pats.forEach((p, pi) => p.stops.forEach((s, i) => { spP[fill[s]] = pi; spI[fill[s]] = i; fill[s]++; }));
  // walking transfers between stops ≤ 400 m apart (straight line × 1.25 detour)
  const g = new Map(); for (let s = 0; s < S; s++) { const k = hkey(Math.floor(sx[s] / 400), Math.floor(sy[s] / 400)); (g.get(k) || g.set(k, []).get(k)).push(s); }
  const fpS = [], fpT = [], fpStart = new Int32Array(S + 1);
  for (let s = 0; s < S; s++) {
    fpStart[s] = fpS.length;
    for (let cx = Math.floor(sx[s] / 400) - 1; cx <= Math.floor(sx[s] / 400) + 1; cx++) for (let cy = Math.floor(sy[s] / 400) - 1; cy <= Math.floor(sy[s] / 400) + 1; cy++)
      for (const q of g.get(hkey(cx, cy)) || []) { if (q === s) continue; const dd = Math.hypot(sx[q] - sx[s], sy[q] - sy[s]); if (dd <= 400) { fpS.push(q); fpT.push(30 + (dd * 1.25) / WALK); } }
  }
  fpStart[S] = fpS.length;
  return { meta, S, sx, sy, smode, pats, cnt, spP, spI, fpS: Int32Array.from(fpS), fpT: Float32Array.from(fpT), fpStart };
})());
function activeFor(meta, ymd) {
  const st = Date.UTC(+meta.start.slice(0, 4), +meta.start.slice(4, 6) - 1, +meta.start.slice(6, 8));
  const day = Math.round((Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) - st) / 864e5);
  const at = (d) => Uint8Array.from(meta.svc, (b) => (d >= 0 && d < b.length ? +b[d] : 0));
  return [at(day), at(day - 1)];
}
// earliest trip of pattern p leaving position i at or after `ready` (s after today's midnight): [trip, shift, time] or null
function earliest(p, i, ready, act) {
  let best = Infinity, bj = -1, bs = 0;
  for (let k = 0; k < 2; k++) {
    const shift = k * 86400, A = act[k], target = ready + shift, n = p.n;
    if (k === 1 && target > 30 * 3600 + p.maxO[i]) continue;   // yesterday's service is over
    let lo = 0, hi = p.t0.length; const lim = target - p.maxO[i];
    while (lo < hi) { const m = (lo + hi) >> 1; if (p.t0[m] < lim) lo = m + 1; else hi = m; }
    for (let j = lo, c = 0; j < p.t0.length && c < 600; j++, c++) {
      if (p.t0[j] + p.minO[i] - shift >= best) break;
      if (!A[p.sv[j]]) continue;
      const tt = p.t0[j] + p.prof[p.pi[j] * n + i];
      if (tt >= target && tt - shift < best) { best = tt - shift; bj = j; bs = shift; }
    }
  }
  return bj < 0 ? null : [bj, bs, best];
}
function raptor(P, access, T0, maxArr, act) {
  const S = P.S, K = ROUNDS;
  const tau = new Float64Array((K + 1) * S).fill(Infinity), best = new Float64Array(S).fill(Infinity), bestK = new Int8Array(S).fill(-1);
  const rPat = new Int32Array((K + 1) * S).fill(-1), rB = new Int16Array((K + 1) * S), rA = new Int16Array((K + 1) * S), rTrip = new Int32Array((K + 1) * S), rShift = new Int32Array((K + 1) * S), wFrom = new Int32Array((K + 1) * S).fill(-1);
  let marked = new Uint8Array(S), list = [];
  for (const [s, t] of access) if (t < tau[s]) { tau[s] = t; best[s] = t; bestK[s] = 0; if (!marked[s]) { marked[s] = 1; list.push(s); } }
  const qIdx = new Int32Array(P.pats.length).fill(-1);
  for (let k = 1; k <= K && list.length; k++) {
    const queue = [];
    for (const s of list) { marked[s] = 0; for (let q = P.cnt[s]; q < P.cnt[s + 1]; q++) { const p = P.spP[q], i = P.spI[q]; if (qIdx[p] < 0) { queue.push(p); qIdx[p] = i; } else if (i < qIdx[p]) qIdx[p] = i; } }
    list = [];
    const prev = (k - 1) * S, cur = k * S;
    for (const pIx of queue) {
      const p = P.pats[pIx], i0 = qIdx[pIx]; qIdx[pIx] = -1;
      if (cutLines && (cutLines.has(p.line) || cutLines.has(p.mode))) continue;
      let trip = -1, shift = 0, bI = 0;
      const board = BOARD[p.mode] ?? 45, off = ALIGHT[p.mode] ?? 0;
      for (let i = i0; i < p.n; i++) {
        const s = p.stops[i];
        if (trip >= 0) {
          const arr = p.t0[trip] + p.prof[p.pi[trip] * p.n + i] - shift + off;
          if (arr < best[s] && arr < maxArr) {
            tau[cur + s] = arr; best[s] = arr; bestK[s] = k; rPat[cur + s] = pIx; rB[cur + s] = bI; rA[cur + s] = i; rTrip[cur + s] = trip; rShift[cur + s] = shift; wFrom[cur + s] = -1;
            if (!marked[s]) { marked[s] = 1; list.push(s); }
          }
        }
        const tp = tau[prev + s];
        if (tp < Infinity) {
          const ready = tp + board;
          const curT = trip >= 0 ? p.t0[trip] + p.prof[p.pi[trip] * p.n + i] - shift : Infinity;
          if (ready < curT) { const e = earliest(p, i, ready, act); if (e && e[2] < curT) { trip = e[0]; shift = e[1]; bI = i; } }
        }
      }
    }
    // walking transfers from the stops this round reached
    const rode = list.slice();
    for (const s of rode) {
      const t = tau[cur + s];
      for (let q = P.fpStart[s]; q < P.fpStart[s + 1]; q++) {
        const s2 = P.fpS[q], a = t + P.fpT[q];
        if (a < best[s2] && a < maxArr) { tau[cur + s2] = a; best[s2] = a; bestK[s2] = k; wFrom[cur + s2] = s; rPat[cur + s2] = -1; if (!marked[s2]) { marked[s2] = 1; list.push(s2); } }
      }
    }
  }
  return { tau, best, bestK, rPat, rB, rA, rTrip, rShift, wFrom, T0 };
}

// ─── water mask (public/water/river.png, R = water) ───
let WATER = null;
const waterReady = (async () => {
  try {
    const meta = await (await fetch('/water/ships.json')).json(), g = meta.grid;
    const img = await createImageBitmap(await (await fetch('/water/river.png')).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const cv = new OffscreenCanvas(img.width, img.height), cx = cv.getContext('2d'); cx.drawImage(img, 0, 0);
    const px = cx.getImageData(0, 0, img.width, img.height).data;
    WATER = { minX: g.minX, maxY: g.maxY, R: g.R, W: img.width, H: img.height, px };
  } catch (e) { WATER = null; }
})();
const isWater = (x, y) => {
  if (!WATER) return false;
  const i = Math.floor((x - WATER.minX) / WATER.R), j = Math.floor((WATER.maxY - y) / WATER.R);
  return i >= 0 && j >= 0 && i < WATER.W && j < WATER.H && WATER.px[(j * WATER.W + i) * 4] > 127;
};

// ─── the minutes grid: streets drawn with their times, then a short walk (or slow drive) off them ───
function raster(res, { mode, maxT, reverse, near, fixed, park }) {
  const { d, lab, settled } = res;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const u of settled) if (d[u] <= maxT) { const x = X[u], y = Y[u]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (!(x1 > x0)) return null;
  const pad = 700; x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  let cell = Math.max(8, Math.ceil(Math.max(x1 - x0, y1 - y0) / (mode === 'car' ? 2000 : 1500)));
  if (fixed?.box) { [x0, y0, x1, y1] = fixed.box; cell = fixed.res || Math.max(8, Math.ceil(Math.max(x1 - x0, y1 - y0) / 1500)); }   // the caller's own grid
  const W = Math.ceil((x1 - x0) / cell), Hh = Math.ceil((y1 - y0) / cell);
  const T = new Float32Array(W * Hh).fill(Infinity), D = new Float32Array(W * Hh).fill(Infinity), L = new Uint16Array(W * Hh), V = new Float32Array(W * Hh);
  const cost = (h) => (mode === 'car' ? (hFl[reverse ? h ^ 1 : h] & 2 ? carCost(reverse ? h ^ 1 : h) : -1) : hFl[h] & 1 ? walkCost(reverse ? h ^ 1 : h) : -1);
  const offV = (x, y) => (mode === 'car' && !near(x, y) ? 6 : WALK);   // beyond the full street tiles only main roads are loaded: minor streets are driven at ~20 km/h
  const put = (x, y, t, l) => {
    const i = Math.floor((x - x0) / cell), j = Math.floor((y - y0) / cell); if (i < 0 || j < 0 || i >= W || j >= Hh) return;
    const k = j * W + i; if (t < T[k]) { T[k] = t; D[k] = 0; L[k] = l; V[k] = offV(x, y); }
  };
  for (const u of settled) {
    const tu = d[u];
    for (let h = head[u]; h >= 0; h = hNext[h]) {
      const v = hTo[h], tv = d[v];
      if (!(tv < Infinity) || Math.min(tu, tv) > maxT || (tv <= maxT && v < u)) continue;   // each street once (from its lower node when both are reached)
      const c1 = cost(h), c2 = cost(h ^ 1), len = hLen[h]; if (c1 < 0 && c2 < 0) continue;
      const ax = X[u], ay = Y[u], bx = X[v], by = Y[v], steps = Math.max(1, Math.ceil(len / (cell * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const f = s / steps, t = Math.min(c1 >= 0 ? tu + f * c1 : Infinity, c2 >= 0 ? tv + (1 - f) * c2 : Infinity);
        put(ax + (bx - ax) * f, ay + (by - ay) * f, t, t === tu + f * c1 ? lab[u] : lab[v]);
      }
    }
  }
  // chamfer (3-4) spread off the streets, never across water, at most 160 m on foot (700 m by car beyond the full tiles)
  const wet = new Uint8Array(W * Hh);
  if (WATER) for (let j = 0; j < Hh; j++) for (let i = 0; i < W; i++) wet[j * W + i] = isWater(x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell) ? 1 : 0;
  const ORTH = cell, DIAG = cell * Math.SQRT2;
  const relax = (k, n, step) => {
    if (wet[k] || !(T[n] < Infinity)) return;
    const dd = D[n] + step, cap = V[n] > 2 ? 700 : 160; if (dd > cap) return;
    const t = T[n] + step / V[n];
    if (t < T[k]) { T[k] = t; D[k] = dd; L[k] = L[n]; V[k] = V[n]; }
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < Hh; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i;
      if (i > 0) relax(k, k - 1, ORTH);
      if (j > 0) { relax(k, k - W, ORTH); if (i > 0) relax(k, k - W - 1, DIAG); if (i < W - 1) relax(k, k - W + 1, DIAG); }
    }
    for (let j = Hh - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
      const k = j * W + i;
      if (i < W - 1) relax(k, k + 1, ORTH);
      if (j < Hh - 1) { relax(k, k + W, ORTH); if (i < W - 1) relax(k, k + W + 1, DIAG); if (i > 0) relax(k, k + W - 1, DIAG); }
    }
  }
  if (mode === 'car' && park) for (let k = 0; k < T.length; k++) if (T[k] < Infinity) T[k] += PARK;
  return { box: [x0, y0, x0 + W * cell, y0 + Hh * cell], W, H: Hh, cell, t: T, label: L };
}

// ─── one request ───
let last = null;
async function reach(q, post) {
  await ready;
  const { mode, maxT = 2700, reverse = false } = q, park = mode === 'car' && !q.siren && q.park !== false;
  siren = !!q.siren; live = !!q.live; setClosed(q.closed);
  if (q.flow !== undefined) setFlow(q.flow);
  hRel.fill(NaN);   // speeds follow this request's hour and flow
  const h = (q.sec ?? 0) / 3600, dt = new Date(Date.UTC(+q.day.slice(0, 4), +q.day.slice(4, 6) - 1, +q.day.slice(6, 8))), weekend = dt.getUTCDay() === 0 || dt.getUTCDay() === 6;
  pressure = typical(h, weekend);
  const sources = q.sources.map(([x, y, t0 = 0], i) => ({ x, y, t0, i }));
  const ox = sources[0].x, oy = sources[0].y;
  // fetch the tiles the search will need first, in parallel
  post({ stage: 'ruas' });
  const many = sources.length > 3;   // e.g. every fire station: full streets only around each, main roads between
  const fineR = mode === 'car' ? (many ? 3000 : 6500) : Math.min(many ? 2500 : 9000, maxT * 1.45 + 400);
  const pre = [];
  for (const s of sources) for (const t of tilesAround(s.x, s.y, mode === 'car' ? fineR : fineR)) pre.push(loadFine(t));
  if (mode === 'car') for (const m of IDX.major) pre.push(loadMajor(m));
  await Promise.all(pre);
  const need = mode === 'car' ? 2 : 1;
  const seeds = [];
  const snapV = siren ? 10 : WALK;   // a crew already in the vehicle rolls out of the station; everyone else walks to the street
  for (const s of sources) for (const [n, dd] of around(s.x, s.y, need)) seeds.push([n, s.t0 + dd / snapV, s.i + 1]);
  if (!seeds.length) return { error: 'sem ruas perto deste ponto' };
  const near = (x, y) => sources.some((s) => Math.hypot(x - s.x, y - s.y) < fineR - 1500);
  let res, rap = null, stopSeeds = [];
  if (mode === 'car') res = await dijkstra(seeds, { mode, maxT: park ? maxT - PARK : maxT, reverse, ensure: ensureCar(sources, fineR) });
  else if (mode === 'walk') res = await dijkstra(seeds, { mode, maxT, reverse, ensure: ensureWalk });
  else {
    const P = await ptReady();
    post({ stage: 'horários' });
    const acc = await dijkstra(seeds, { mode: 'walk', maxT: Math.min(maxT, 1500), ensure: ensureWalk });
    const T0 = q.sec, act = activeFor(P.meta, q.day), access = [];
    for (let s = 0; s < P.S; s++) {
      if (Math.abs(P.sx[s] - ox) > 2500 || Math.abs(P.sy[s] - oy) > 2500) continue;
      let a = Infinity; for (const [n, dd] of nearby(P.sx[s], P.sy[s], 120, 1, 8)) a = Math.min(a, acc.d[n] + dd / WALK);
      if (a < Infinity) access.push([s, T0 + a]);
    }
    rap = raptor(P, access, T0, T0 + maxT, act);
    // walk on from every stop reached in time
    post({ stage: 'a pé desde as paragens' });
    const reached = []; for (let s = 0; s < P.S; s++) if (rap.best[s] < T0 + maxT && rap.bestK[s] > 0) reached.push(s);
    await Promise.all([...new Set(reached.map((s) => tileAt(P.sx[s], P.sy[s])))].map(loadFine));
    const all = seeds.slice();
    for (const s of reached) for (const [n, dd] of nearby(P.sx[s], P.sy[s], 120, 1, 6)) { all.push([n, rap.best[s] - T0 + dd / WALK, 1]); stopSeeds.push(s); }
    res = await dijkstra(all, { mode: 'walk', maxT, ensure: ensureWalk });
    rap.acc = acc; rap.seeds = all; rap.stopSeeds = stopSeeds; rap.P = P;
  }
  await waterReady;
  post({ stage: 'mapa' });
  const grid = raster(res, { mode, maxT: park ? maxT - PARK : maxT, reverse, near, park, fixed: q.box ? { box: q.box, res: q.res } : null });
  if (!grid) return { error: 'nada ao alcance' };
  last = { q, mode, res, rap, seeds, sources, reverse, park };
  let reachedStops = 0; if (rap) for (let s = 0; s < rap.P.S; s++) if (rap.best[s] < q.sec + maxT && rap.bestK[s] > 0) reachedStops++;
  return { ...grid, stats: { nodes: res.settled.length, edges: H, stops: reachedStops, live: live && !!flow?.size } };
}

// ─── how to get to one point of the last result ───
function chain(res, n) {   // nodes back to a seed: [nodes…], seed index
  const out = [n]; let g = 0;
  while (res.par[n] >= 0 && g++ < 200000) { n = hFrom[res.par[n]]; out.push(n); }
  return { nodes: out.reverse(), seed: -2 - res.par[n] };
}
const climbOf = (nodes, res) => { let up = 0; for (let i = 1; i < nodes.length; i++) { const h = res.par[nodes[i]]; if (h >= 0 && hDz[h] > 0) up += hDz[h]; } return up; };
const fmt = (s) => { s = Math.round(s / 60) * 60; const h = Math.floor(s / 3600) % 24, m = Math.floor((s % 3600) / 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
function explain(x, y) {
  if (!last) return null;
  const { res, mode, rap, q } = last;
  // the reached street node that gets you here soonest (with the last few metres on foot)
  let best = -1, bt = Infinity;
  for (let r = 60; r <= 480 && best < 0; r *= 2) {
    for (let cx = Math.floor((x - r) / 100); cx <= Math.floor((x + r) / 100); cx++) for (let cy = Math.floor((y - r) / 100); cy <= Math.floor((y + r) / 100); cy++)
      for (const n of hash.get(hkey(cx, cy)) || []) { if (!(res.d[n] < Infinity)) continue; const t = res.d[n] + Math.hypot(X[n] - x, Y[n] - y) / WALK; if (t < bt) { bt = t; best = n; } }
  }
  if (best < 0) return { total: null };
  const tail = Math.hypot(X[best] - x, Y[best] - y) / WALK;
  const { nodes, seed } = chain(res, best);
  const pts = (ns) => ns.map((n) => [X[n], Y[n]]);
  const legs = [], line = [];
  if (mode === 'car') {
    const km = nodes.reduce((s, n, i) => (i ? s + Math.hypot(X[n] - X[nodes[i - 1]], Y[n] - Y[nodes[i - 1]]) : 0), 0) / 1000;
    legs.push({ kind: 'car', min: (res.d[best]) / 60, km, live: last.q.live && !!flow?.size });
    if (last.park) legs.push({ kind: 'park', min: PARK / 60 });
    line.push({ kind: 'car', pts: pts(nodes) });
    return { total: (res.d[best] + (last.park ? PARK : 0) + tail) / 60, legs, line, source: last.seeds[seed]?.[2] - 1 };
  }
  if (mode === 'walk' || !rap || seed < last.seeds.length) {
    const km = nodes.reduce((s, n, i) => (i ? s + Math.hypot(X[n] - X[nodes[i - 1]], Y[n] - Y[nodes[i - 1]]) : 0), 0) / 1000;
    legs.push({ kind: 'walk', min: (res.d[best] + tail) / 60, km, up: climbOf(nodes, res) });
    line.push({ kind: 'walk', pts: pts(nodes) });
    return { total: (res.d[best] + tail) / 60, legs, line, source: (last.seeds[seed]?.[2] ?? 1) - 1 };
  }
  // transit: egress walk from a stop, back through the rides and transfers, to the walk from the start
  const P = rap.P, s0 = rap.stopSeeds[seed - last.seeds.length];
  const egress = { kind: 'walk', min: (res.d[best] + tail - (rap.best[s0] - rap.T0)) / 60, km: 0, up: climbOf(nodes, res), to: 'destino' };
  line.push({ kind: 'walk', pts: pts(nodes) });
  const rides = [];
  let s = s0, k = rap.bestK[s0], guard = 0;
  while (k > 0 && guard++ < 20) {
    const o = k * P.S + s;
    if (rap.wFrom[o] >= 0) {
      const f = rap.wFrom[o]; rides.push({ kind: 'transfer', min: (rap.tau[o] - rap.tau[k * P.S + f]) / 60, from: P.meta.stops[f][0], to: P.meta.stops[s][0] });
      line.push({ kind: 'walk', pts: [[P.sx[f], P.sy[f]], [P.sx[s], P.sy[s]]] });
      s = f; continue;
    }
    const p = P.pats[rap.rPat[o]], bI = rap.rB[o], aI = rap.rA[o], j = rap.rTrip[o], sh = rap.rShift[o];
    const dep = p.t0[j] + p.prof[p.pi[j] * p.n + bI] - sh, arr = p.t0[j] + p.prof[p.pi[j] * p.n + aI] - sh;
    rides.push({ kind: p.mode, line: p.line, colour: p.colour, head: p.headsign, op: p.op, from: P.meta.stops[p.stops[bI]][0], to: P.meta.stops[p.stops[aI]][0], dep: fmt(dep), arr: fmt(arr), min: (arr - dep) / 60, stops: aI - bI, estimated: /metro|train|lightrail/.test(p.mode) });
    const lp = []; for (let i = bI; i <= aI; i++) lp.push([P.sx[p.stops[i]], P.sy[p.stops[i]]]);
    line.push({ kind: p.mode, colour: p.colour, pts: lp });
    s = p.stops[bI]; k--;
  }
  // first leg: walk from the start to the first stop (the access search)
  const n0 = nearest(P.sx[s], P.sy[s], 120, 1);
  if (n0 && rap.acc.d[n0.n] < Infinity) {
    const c = chain(rap.acc, n0.n);
    legs.push({ kind: 'walk', min: (rap.acc.d[n0.n] + n0.d / WALK) / 60, km: 0, up: climbOf(c.nodes, rap.acc), to: P.meta.stops[s][0] });
    line.push({ kind: 'walk', pts: pts(c.nodes) });
    const first = rides[rides.length - 1];
    if (first && first.dep) legs.push({ kind: 'wait', min: Math.max(0, (hm(first.dep) - (q.sec + rap.acc.d[n0.n])) / 60) });
  }
  legs.push(...rides.reverse(), egress);
  return { total: (res.d[best] + tail) / 60, legs, line, depart: fmt(q.sec), arrive: fmt(q.sec + res.d[best] + tail) };
}
function hm(s) { const [h, m] = s.split(':').map(Number); return h * 3600 + m * 60 + (h * 3600 < (last?.q.sec ?? 0) - 6 * 3600 ? 86400 : 0); }

self.onmessage = async (e) => {
  const q = e.data;
  try {
    if (q.type === 'reach') {
      const out = await reach(q, (p) => self.postMessage({ id: q.id, type: 'progress', ...p }));
      if (out.error) return self.postMessage({ id: q.id, type: 'error', error: out.error });
      self.postMessage({ id: q.id, type: 'grid', ...out }, [out.t.buffer, out.label.buffer]);
    } else if (q.type === 'explain') self.postMessage({ id: q.id, type: 'path', ...(explain(q.x, q.y) || {}) });
  } catch (err) { self.postMessage({ id: q.id, type: 'error', error: String(err?.stack || err) }); }
};
