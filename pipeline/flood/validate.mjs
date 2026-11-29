// Cheias, checked against reality: run the flood solver (the CPU twin of the viewer's GPU one) over central Lisbon
// for a design storm and list where the water gathers on the streets, next to the places Lisbon is known to flood.
//   node pipeline/flood/validate.mjs [mm/h=50] [minutes=60] [level=8|16 m cells, default 8] [drain mm/h=30]
// Baseline for fairness: the "bathtub" ranking — the lowest open ground in the same window — which needs no physics.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { decodeFl, gather, dtMax, PHYS } from '../../src/layers/flood-data.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const [I = 50, MIN = 60, CELL = 8, DRAIN = 30] = process.argv.slice(2).map(Number);
const L = Math.log2(CELL / 4), N = +process.env.N || 1280, dx = CELL;
const LAT0 = 38.71375, LON0 = -9.13975, P = (LAT0 * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * P) + 1.175 * Math.cos(4 * P), M_LON = 111412.84 * Math.cos(P) - 93.5 * Math.cos(3 * P);
const fwd = (lat, lon) => [(lon - LON0) * M_LON, (lat - LAT0) * M_LAT], inv = (x, y) => [LAT0 + y / M_LAT, LON0 + x / M_LON];
const [cx, cy] = (process.env.C || '-2200,2600').split(',').map(Number);
const I0 = Math.floor(cx / dx) - N / 2, J0 = Math.floor(cy / dx) - N / 2;

const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/flood/index.json')));
const areas = [];
for (const [name, [i0, j0, W, H]] of Object.entries(cat.areas)) {
  const s = 1 << L;
  if (i0 + W < I0 * s || i0 > (I0 + N) * s || j0 + H < J0 * s || j0 > (J0 + N) * s) continue;
  areas.push(await decodeFl(new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/flood', name + '.fl'))), (b) => zlib.inflateSync(b)));
}
const S = gather(areas, { N, L, I0, J0 });
console.log(`${areas.length} areas, window ${N}×${N} at ${dx} m (${(N * dx / 1000).toFixed(1)} km), storm ${I} mm/h × ${MIN} min, drains ${DRAIN} mm/h`);

// ─── the solver, flattened for speed (same scheme as flood-data.js stepCPU) ───
const NN = N * N, h = new Float32Array(NN), qx = new Float32Array(NN), qy = new Float32Array(NN), hmax = new Float32Array(NN);
const z = new Float32Array(NN), phi = new Float32Array(NN), ox = new Float32Array(NN), oy = new Float32Array(NN), src = new Float32Array(NN), loss = new Float32Array(NN);
const level = 0.0;   // Tagus at mean sea level
for (let c = 0; c < NN; c++) { z[c] = S[c * 4]; phi[c] = S[c * 4 + 3]; }
const op = (a, b) => (phi[a] === -1 && phi[b] === -1 ? 0 : Math.min(phi[a] < 0 ? 1 : phi[a], phi[b] < 0 ? 1 : phi[b]));
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
  const c = j * N + i;
  ox[c] = i + 1 < N ? op(c, c + 1) : 0; oy[c] = j + 1 < N ? op(c, c + N) : 0;
  if (ox[c] < 0.05) ox[c] = 0; if (oy[c] < 0.05) oy[c] = 0;
  const tide = Math.min(1, Math.max(0, (z[c] - level - 0.5) / 1.5));
  src[c] = S[c * 4 + 1];
  loss[c] = (S[c * 4 + 2] * 10 + DRAIN * Math.max(0, S[c * 4 + 1] - S[c * 4 + 2]) * tide) / 3.6e6;
}
const g = PHYS.g, n2 = PHYS.n ** 2, dt = dtMax(dx), T = (MIN + 30) * 60;
// ─── SEWER=1: the drains lead somewhere. Pipes follow the ground downhill (priority-flood receivers: every cell drains to the
// river or the window's edge), sized for the design rate over the catchment they serve; what they can't carry surcharges
// out of the manholes; the outfalls are shut when the Tagus stands above them. ───
const SEWER = !!+process.env.SEWER;
const rcv = new Int32Array(NN).fill(-1), Aup = new Float32Array(NN), Qcap = new Float32Array(NN), V = new Float32Array(NN), Vin = new Float32Array(NN), drainF = new Float32Array(NN);
if (SEWER) {
  const order = [], done = new Uint8Array(NN), heap = [];
  const push = (k, v) => { heap.push([v, k]); let c = heap.length - 1; while (c > 0) { const q = (c - 1) >> 1; if (heap[q][0] <= heap[c][0]) break; [heap[q], heap[c]] = [heap[c], heap[q]]; c = q; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  for (let c = 0; c < NN; c++) { const i = c % N, j = (c / N) | 0; if (phi[c] < 0 || i === 0 || j === 0 || i === N - 1 || j === N - 1) { done[c] = 1; if (phi[c] === -1 || phi[c] >= 0) push(c, z[c]); } }
  while (heap.length) {
    const [v, k] = pop(), i = k % N, j = (k / N) | 0; if (phi[k] >= 0) order.push(k);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue; const n = jj * N + ii; if (done[n]) continue; done[n] = 1; rcv[n] = k; push(n, Math.max(z[n], v)); }
  }
  for (let q = order.length - 1; q >= 0; q--) { const c = order[q]; Aup[c] += src[c]; if (rcv[c] >= 0 && phi[rcv[c]] >= 0) Aup[rcv[c]] += Aup[c]; }
  for (let c = 0; c < NN; c++) {
    if (phi[c] < 0) continue;
    const r = rcv[c], out = r < 0 || phi[r] < 0;   // an outfall: to the river (tide-gated) or off the window
    const tide = out && r >= 0 && phi[r] === -1 ? Math.min(1, Math.max(0, (z[c] - level - 0.5) / 1.5)) : 1;
    Qcap[c] = DRAIN / 3.6e6 * Math.max(Aup[c], 1) * dx * dx * tide;
  }
  // inlets: every open cell's gullies take up to the design rate of their own catchment (the pipes decide the rest)
  for (let c = 0; c < NN; c++) if (phi[c] > 0) { const d = DRAIN * Math.max(0, src[c] - S[c * 4 + 2]); loss[c] = (S[c * 4 + 2] * 10 + d) / 3.6e6; drainF[c] = loss[c] > 0 ? d / 3.6e6 / loss[c] : 0; }
  console.log(`sewers: ${order.length} cells routed; largest trunk serves ${(Aup.reduce((a, b) => Math.max(a, b), 0) * dx * dx / 1e6).toFixed(1)} km² (${Qcap.reduce((a, b) => Math.max(a, b), 0).toFixed(1)} m³/s)`);
}
let surch = 0;
function flux(q, a, b, o, dt) {
  const za = z[a], zb = z[b], ha = h[a], hb = h[b], ea = za + ha, eb = zb + hb, hf = (ea > eb ? ea : eb) - (za > zb ? za : zb);
  if (hf < 1e-3) return 0;
  let qn = (q - g * hf * dt * (eb - ea) / dx) / (1 + g * dt * n2 * Math.abs(q) / Math.pow(hf, 7 / 3));
  const qm = hf * Math.sqrt(g * hf); if (qn > qm) qn = qm; else if (qn < -qm) qn = -qm;
  if (qn > 0) { const lim = ha * (phi[a] < 0 ? 1 : phi[a]) * dx / (4 * dt * o); if (qn > lim) qn = lim; }
  else { const lim = hb * (phi[b] < 0 ? 1 : phi[b]) * dx / (4 * dt * o); if (qn < -lim) qn = -lim; }
  return qn;
}
const t0 = Date.now();
for (let t = 0, step = 0; t < T; t += dt, step++) {
  const r = t < MIN * 60 ? I / 3.6e6 : 0;
  for (let c = 0; c < NN; c++) {
    qx[c] = ox[c] ? flux(qx[c], c, c + 1, ox[c], dt) : 0;
    qy[c] = oy[c] ? flux(qy[c], c, c + N, oy[c], dt) : 0;
  }
  for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
    const c = j * N + i, p = phi[c];
    if (p === -2 || p === 0) continue;
    if (p === -1) { h[c] = Math.max(0, level - z[c]); continue; }
    const div = (qx[c - 1] * ox[c - 1] - qx[c] * ox[c] + qy[c - N] * oy[c - N] - qy[c] * oy[c]) / dx;
    const avail = h[c] + dt * (div + r * src[c]) / p, want = dt * loss[c] / p, take = Math.min(Math.max(avail, 0), want);
    h[c] = Math.max(0, avail - take);
    if (SEWER) V[c] += take * drainF[c] * p * dx * dx;
    if (h[c] > hmax[c]) hmax[c] = h[c];
  }
  if (SEWER) {   // one hop downhill a step, at most the pipe's capacity; the excess comes up the manholes
    Vin.fill(0);
    for (let c = 0; c < NN; c++) { if (!(V[c] > 0)) continue; const o = Math.min(V[c], Qcap[c] * dt); V[c] -= o; const r = rcv[c]; if (r >= 0 && phi[r] >= 0) Vin[r] += o; }
    for (let c = 0; c < NN; c++) {
      V[c] += Vin[c];
      const cap = Qcap[c] * 20;   // what the pipe holds: ~20 s of full flow
      if (V[c] > cap && phi[c] > 0) { const ex = V[c] - cap; V[c] = cap; h[c] += ex / (phi[c] * dx * dx); surch += ex; if (h[c] > hmax[c]) hmax[c] = h[c]; }
    }
  }
  if (step % 500 === 0) process.stdout.write(`\r t ${(t / 60).toFixed(0)} min, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
console.log(`\nsurcharged ${(surch / 1000).toFixed(0)} k m³`);
console.log(`\nsimulated ${T / 60} min in ${((Date.now() - t0) / 1000).toFixed(0)} s (dt ${dt.toFixed(2)} s)`);

// ─── where it gathered: connected pools of peak depth > 0.25 m on open land ───
function pools(depth, thr) {
  const seen = new Uint8Array(NN), out = [];
  for (let c = 0; c < NN; c++) {
    if (seen[c] || !(phi[c] > 0) || depth[c] < thr) continue;
    let st = [c], vol = 0, n = 0, dm = 0, mx = 0, my = 0, deep = c; seen[c] = 1;
    while (st.length) {
      const k = st.pop(), i = k % N, j = (k / N) | 0, d = depth[k];
      vol += d * dx * dx * phi[k]; n++; if (d > dm) { dm = d; deep = k; } mx += i; my += j;
      for (const nb of [k - 1, k + 1, k - N, k + N]) if (nb >= 0 && nb < NN && !seen[nb] && phi[nb] > 0 && depth[nb] >= thr) { seen[nb] = 1; st.push(nb); }
    }
    const i = deep % N, j = (deep / N) | 0, [la, lo] = inv((I0 + i + 0.5) * dx, (J0 + j + 0.5) * dx);
    out.push({ vol, area: n * dx * dx, dmax: dm, lat: +la.toFixed(5), lon: +lo.toFixed(5) });
  }
  return out.sort((a, b) => b.vol - a.vol);
}
const KNOWN = [   // documented flood spots (CML Plano Geral de Drenagem, Dec 2022 / Oct 2014 / Feb 2008 floods)
  ['Alcântara (Av. de Ceuta / Calvário)', 38.7045, -9.1785], ['Baixa (Rossio / Rua do Ouro)', 38.7125, -9.1385], ['Av. Almirante Reis (Anjos / Intendente)', 38.7240, -9.1355],
  ['Martim Moniz', 38.7160, -9.1360], ['Praça de Espanha / Sete Rios', 38.7380, -9.1600], ['Av. da Liberdade / Restauradores', 38.7160, -9.1420],
  ['Santa Apolónia', 38.7135, -9.1230], ['Algés', 38.7020, -9.2290], ['Campolide (Av. de Ceuta norte)', 38.7280, -9.1720],
];
const near = (p, R = 400) => KNOWN.filter(([, la, lo]) => Math.hypot(...(([x1, y1], [x2, y2]) => [x1 - x2, y1 - y2])(fwd(la, lo), fwd(p.lat, p.lon))) < R).map((k) => k[0]);
const sim = pools(hmax, 0.25).slice(0, 15);
console.log('\nTop pools (simulated peak depth > 0.25 m):');
sim.forEach((p, k) => console.log(`${String(k + 1).padStart(2)}. ${(p.vol / 1000).toFixed(1)} k m³, ${(p.area / 1e4).toFixed(2)} ha, max ${p.dmax.toFixed(2)} m @ ${p.lat},${p.lon}  ${near(p).join(', ')}`));
// baseline: the lowest open land, same total area as the simulated pools
const totA = sim.reduce((s, p) => s + p.area, 0) / (dx * dx), idx = [];
for (let c = 0; c < NN; c++) if (phi[c] > 0) idx.push(c);
idx.sort((a, b) => z[a] - z[b]);
const bath = new Float32Array(NN); for (const c of idx.slice(0, totA)) bath[c] = 1;
const base = pools(bath, 0.5).slice(0, 15);
console.log('\nBaseline (bathtub, lowest open ground of the same area):');
base.forEach((p, k) => console.log(`${String(k + 1).padStart(2)}. ${(p.area / 1e4).toFixed(2)} ha @ ${p.lat},${p.lon}  ${near(p).join(', ')}`));
const hits = (list) => new Set(list.slice(0, 10).flatMap((p) => near(p)));
console.log(`\nKnown spots in the top 10: simulation ${hits(sim).size}/${KNOWN.length} (${[...hits(sim)].join('; ')}), bathtub ${hits(base).size}/${KNOWN.length} (${[...hits(base)].join('; ')})`);
// depth at each known spot (max within 150 m)
for (const [nm, la, lo] of KNOWN) {
  const [x, y] = fwd(la, lo), i = Math.round(x / dx - I0), j = Math.round(y / dx - J0); let m = 0;
  for (let b = -19; b <= 19; b++) for (let a = -19; a <= 19; a++) { const ii = i + a, jj = j + b; if (ii < 0 || jj < 0 || ii >= N || jj >= N || a * a + b * b > (150 / dx) ** 2) continue; m = Math.max(m, phi[jj * N + ii] > 0 ? hmax[jj * N + ii] : 0); }
  console.log(`  ${nm}: peak ${m.toFixed(2)} m`);
}
// fair test: how do the known spots rank among 2000 random open-land points, on the same statistic (max within 150 m)?
// simulation: peak depth; bathtub baseline: how low the ground is (−min z within 150 m)
function stat(i, j, f) { let m = -Infinity; const r = Math.round(150 / dx); for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const ii = i + a, jj = j + b; if (ii < 0 || jj < 0 || ii >= N || jj >= N || a * a + b * b > r * r) continue; const c = jj * N + ii; if (phi[c] > 0) m = Math.max(m, f(c)); } return m; }
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pts = []; while (pts.length < 2000) { const i = 20 + Math.floor(rnd() * (N - 40)), j = 20 + Math.floor(rnd() * (N - 40)); if (phi[j * N + i] > 0) pts.push([i, j]); }
const F = { sim: (c) => hmax[c], bath: (c) => -z[c] };
const dist = {}; for (const k in F) dist[k] = pts.map(([i, j]) => stat(i, j, F[k])).sort((a, b) => a - b);
const pct = (k, v) => { let n = 0; for (const x of dist[k]) if (x < v) n++; return Math.round(100 * n / dist[k].length); };
console.log('\nPercentile of each known spot among 2000 random places (higher = more flood-prone):');
const PC = { sim: [], bath: [] };
for (const [nm, la, lo] of KNOWN) {
  const [x, y] = fwd(la, lo), i = Math.round(x / dx - I0), j = Math.round(y / dx - J0);
  if (i < 20 || j < 20 || i >= N - 20 || j >= N - 20) { console.log(`  ${nm}: outside the window`); continue; }
  const r = {}; for (const k in F) { r[k] = pct(k, stat(i, j, F[k])); PC[k].push(r[k]); }
  console.log(`  ${nm}: simulation p${r.sim}, bathtub p${r.bath}`);
}
const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
console.log(`Median percentile: simulation p${med(PC.sim)}, bathtub p${med(PC.bath)}  (win: simulation ≥ p80 and above bathtub)`);
fs.writeFileSync((process.env.OUT || '/tmp/claude-0/flood-check.png') + '.hmax.bin', Buffer.from(hmax.buffer));
// picture: peak depth over hillshade
const img = Buffer.alloc(NN * 3);
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
  const c = j * N + i, o = ((N - 1 - j) * N + i) * 3;
  if (phi[c] === -1) { img[o] = 40; img[o + 1] = 70; img[o + 2] = 110; continue; }
  const sh = i > 0 && j > 0 ? Math.max(0, Math.min(1, 0.6 + (z[c - 1] - z[c] + z[c - N] - z[c]) * 0.15)) : 0.6, base = phi[c] === 0 ? 120 : 200;
  let r = base * sh, gg = base * sh, b = base * sh;
  const d = hmax[c];
  if (phi[c] > 0 && d > 0.03) { const k = Math.min(1, d / 1); r = r * (1 - k) * 0.5 + 10 * k; gg = gg * (1 - k) * 0.6 + 90 * k; b = b * (1 - k) * 0.7 + 220 * k; }
  img[o] = r; img[o + 1] = gg; img[o + 2] = b;
}
const outF = process.env.OUT || '/tmp/claude-0/flood-check.png';
await sharp(img, { raw: { width: N, height: N, channels: 3 } }).png().toFile(outF);
console.log('picture', outF);
