// Cheias: the baked flood ground (pipeline/flood/bake.mjs → public/flood/<area>.fl), decoded and gathered into one
// simulation window. Pure JS, shared by the viewer (src/layers/flood.js) and the Node check (pipeline/flood/validate.mjs).
//
// A window is N×N cells of c = 4·2^L metres, its south-west corner at cell (I0, J0) of that level's lattice. Each cell:
//   z      ground (m), the mean of its open 4 m cells (walls don't count)
//   catch  rain caught, in cell areas (its own ground + the roofs whose downpipes empty into it)
//   perv   pervious fraction (soaks up rain)
//   phi    open fraction: 1 street, < 1 partly built (narrower flow, less storage), 0 solid block; −1 river/sea; −2 no data

// decode one .fl file (bytes: Uint8Array) with an inflate(Uint8Array) → Promise<Uint8Array> | Uint8Array
export async function decodeFl(bytes, inflate) {
  let p = 4; while (bytes[p] !== 10) p++;
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, p)));
  const body = await inflate(bytes.subarray(p + 1));
  const { W, H } = head, N = W * H;
  const L = body[0] | (body[1] << 8) | (body[2] << 16) | (body[3] << 24);
  const enc = body.subarray(4, 4 + L), M = body.subarray(4 + L, 4 + L + N), K = body.subarray(4 + L + N, 4 + L + 2 * N);
  const zd = new Int32Array(N);
  for (let k = 0, e = 0; k < N; k++) {
    const i = k % W, j = (k / W) | 0;
    const b = enc[e++];
    if (b === 255) { let v = enc[e] | (enc[e + 1] << 8) | (enc[e + 2] << 16); if (v & 0x800000) v -= 0x1000000; e += 3; zd[k] = v; continue; }
    const l = i ? zd[k - 1] : j ? zd[k - W] : 0, u = j ? zd[k - W] : l, ul = i && j ? zd[k - W - 1] : u;
    zd[k] = (b & 1 ? -((b + 1) >> 1) : b >> 1) + (l + u - ul);
  }
  const z = new Float32Array(N);
  for (let k = 0; k < N; k++) z[k] = zd[k] * head.zUnit;
  return { ...head, z, M: M.slice(), K: K.slice() };
}

// gather decoded areas into a window: { N, L, I0, J0 } → Float32Array N·N·4 (z, catch, perv, phi), row 0 = south.
// Streaming: add() one area at a time (the viewer drops each fine area after adding it), finish() once.
export function createGather({ N, L, I0, J0 }) {
  const s = 1 << L, NN = N * N;
  const zs = new Float64Array(NN), zw = new Float32Array(NN), zall = new Float64Array(NN), cnt = new Float32Array(NN);
  const cat = new Float32Array(NN), pv = new Float32Array(NN), ph = new Float32Array(NN), wat = new Float32Array(NN);
  return {
    add(a) {
      const { W, H, i0, j0, z, M, K } = a;
      const gi0 = Math.max(i0, I0 * s), gi1 = Math.min(i0 + W, (I0 + N) * s), gj0 = Math.max(j0, J0 * s), gj1 = Math.min(j0 + H, (J0 + N) * s);
      for (let gj = gj0; gj < gj1; gj++) {
        const J = Math.floor(gj / s) - J0, row = (gj - j0) * W;
        for (let gi = gi0; gi < gi1; gi++) {
          const k = row + gi - i0, c = J * N + Math.floor(gi / s) - I0, m = M[k], kk = K[k];
          cnt[c]++; zall[c] += z[k];
          if (kk & 128) { wat[c]++; ph[c] += 1; continue; }
          if (!m) continue;                                // solid: a wall, its rain already sent to the street
          const open = 1 - ((kk >> 4) & 7) / 14;
          ph[c] += open; zs[c] += z[k] * open; zw[c] += open; cat[c] += m / 16; pv[c] += (kk & 15) / 15;
        }
      }
    },
    finish() {
      const out = new Float32Array(NN * 4);
      for (let c = 0; c < NN; c++) {
        const n = cnt[c], o = c * 4;
        if (!n) { out[o] = -50; out[o + 3] = -2; continue; }
        if (wat[c] > n / 2) { out[o] = Math.min(0, zall[c] / n); out[o + 3] = -1; continue; }
        out[o] = zw[c] > 0 ? zs[c] / zw[c] : zall[c] / n;
        out[o + 1] = cat[c] / n; out[o + 2] = pv[c] / n;
        const phi = ph[c] / n;
        out[o + 3] = phi < 0.15 ? 0 : phi;
      }
      return out;
    },
  };
}
export function gather(areas, win) { const g = createGather(win); for (const a of areas) g.add(a); return g.finish(); }

// the scheme, on the CPU (the viewer runs the same on the GPU, src/layers/flood.js): local-inertial shallow water
// (Bates, Horritt & Fewtrell 2010; de Almeida et al. 2012 — LISFLOOD-FP's urban solver) on a staggered grid.
//   q ← (q − g·hf·dt·∂η/∂x) / (1 + g·dt·n²·|q| / hf^(7/3)),  hf = max(η) − max(z) across the face
//   h ← h + dt·(Σq_in − Σq_out)/(φ·dx) + dt·(rain·catch − infiltration − drains)/φ
export const PHYS = { g: 9.81, n: 0.03 };
export function stepCPU(st, S, N, dx, dt, f) {
  const { h, qx, qy } = st, { g, n } = PHYS, n2 = n * n;
  const face = (q, a, b) => {
    const pa = S[a * 4 + 3], pb = S[b * 4 + 3];
    if (pa === -1 && pb === -1) return 0;
    const oa = pa < 0 ? 1 : pa, ob = pb < 0 ? 1 : pb, open = Math.min(oa, ob);
    if (open < 0.05) return 0;
    const za = S[a * 4], zb = S[b * 4], ea = za + h[a], eb = zb + h[b], hf = Math.max(ea, eb) - Math.max(za, zb);
    if (hf < 1e-3) return 0;
    let qn = (q - g * hf * dt * (eb - ea) / dx) / (1 + g * dt * n2 * Math.abs(q) / hf ** (7 / 3));
    const qm = hf * Math.sqrt(g * hf); qn = Math.max(-qm, Math.min(qm, qn));
    if (qn > 0) qn = Math.min(qn, h[a] * oa * dx / (4 * dt * open)); else qn = Math.max(qn, -h[b] * ob * dx / (4 * dt * open));
    return qn;   // per metre of open face
  };
  const open = (a, b) => { const pa = S[a * 4 + 3], pb = S[b * 4 + 3]; return pa === -1 && pb === -1 ? 0 : Math.min(pa < 0 ? 1 : pa, pb < 0 ? 1 : pb); };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = j * N + i;
    qx[c] = i + 1 < N ? face(qx[c], c, c + 1) : 0;
    qy[c] = j + 1 < N ? face(qy[c], c, c + N) : 0;
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = j * N + i, o = c * 4, phi = S[o + 3];
    if (phi === -2 || i === 0 || j === 0 || i === N - 1 || j === N - 1) { h[c] = 0; continue; }   // the rim drains away
    if (phi === -1) { h[c] = Math.max(0, f.level - S[o]); continue; }                              // river: held at the Tagus level
    if (phi === 0) { h[c] = 0; continue; }
    const div = (qx[c - 1] * open(c - 1, c) - qx[c] * open(c, c + 1) + qy[c - N] * open(c - N, c) - qy[c] * open(c, c + N)) / dx;
    const rain = f.rain(c) * S[o + 1], tide = Math.min(1, Math.max(0, (S[o] - f.level - 0.5) / 1.5));
    const loss = S[o + 2] * f.infil + f.drain * Math.max(0, S[o + 1] - S[o + 2]) * tide;
    h[c] = Math.max(0, h[c] + dt * (div + rain - loss) / phi);
  }
}
export const dtMax = (dx) => 0.5 * dx / Math.sqrt(PHYS.g * 3);

// ─── the sewers: where the drains lead ───
// Pipes follow the ground downhill: every land cell drains to the neighbour it was reached from in a priority flood seeded
// at the river and the window's edge (Barnes et al. 2014), so every pipe reaches an outfall, through hollows too. Returns
// RGBA float N·N·4: r = direction to the receiver (1…8, 0 none), g = catchment served (cells of rain catch, own included),
// b = 1 if it empties into the river (a tide-gated outfall), 2 off the window, 0 into another pipe.
export const DIRS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const REV = [0, 2, 1, 4, 3, 8, 7, 6, 5];
export function sewerNet(S, N) {
  const NN = N * N, key = new Float32Array(NN), done = new Uint8Array(NN), from = new Uint8Array(NN), order = new Int32Array(NN);
  const hk = new Float32Array(NN), hv = new Int32Array(NN); let hn = 0, on = 0;   // binary heap of (height, cell)
  const push = (k, v) => { let c = hn++; while (c > 0) { const p = (c - 1) >> 1; if (hk[p] <= v) break; hk[c] = hk[p]; hv[c] = hv[p]; c = p; } hk[c] = v; hv[c] = k; };
  const pop = () => {
    const top = hv[0], v = hk[--hn], k = hv[hn]; let c = 0;
    for (;;) { const l = 2 * c + 1; if (l >= hn) break; const m = l + 1 < hn && hk[l + 1] < hk[l] ? l + 1 : l; if (hk[m] >= v) break; hk[c] = hk[m]; hv[c] = hv[m]; c = m; }
    hk[c] = v; hv[c] = k; return top;
  };
  for (let c = 0; c < NN; c++) {
    const i = c % N, j = (c / N) | 0, p = S[c * 4 + 3];
    if (p < 0 || i === 0 || j === 0 || i === N - 1 || j === N - 1) { done[c] = 1; if (p > -1.5) { key[c] = S[c * 4]; push(c, key[c]); } }
  }
  while (hn) {
    const k = pop(), i = k % N, j = (k / N) | 0, v = key[k];
    if (S[k * 4 + 3] >= 0) order[on++] = k;
    for (let d = 1; d <= 8; d++) {
      const ii = i + DIRS[d][0], jj = j + DIRS[d][1]; if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
      const n = jj * N + ii; if (done[n]) continue;
      done[n] = 1; from[n] = REV[d];   // the reverse direction: n drains back to k
      key[n] = Math.max(S[n * 4], v); push(n, key[n]);
    }
  }
  const out = new Float32Array(NN * 4);
  for (let q = on - 1; q >= 0; q--) {
    const c = order[q], d = from[c]; out[c * 4] = d; out[c * 4 + 1] += S[c * 4 + 1];
    if (!d) { out[c * 4 + 2] = 2; continue; }
    const r = c + DIRS[d][0] + DIRS[d][1] * N, pr = S[r * 4 + 3];
    if (pr >= 0) out[r * 4 + 1] += out[c * 4 + 1]; else out[c * 4 + 2] = pr > -1.5 ? 1 : 2;
  }
  return out;
}
