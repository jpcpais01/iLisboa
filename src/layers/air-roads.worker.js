// Traffic exposure field for the Ar layer: every street of the road graph laid down as a line source (lanes × the class's
// rush-hour volume per lane), then spread by two Gaussian kernels — a near one (σ ≈ 35 m, the kerbside plume that fades
// within a block) and a wide one (σ ≈ 300 m, the neighbourhood's built-up increment). Each Gaussian is three box blurs.
// The result is in "vehicles·h⁻¹ seen through the plume" units, normalised so a busy avenue's kerb reads ≈ 1.
// in: { box, W, H, seg: Float32Array [x0, y0, x1, y1, w, …] }  out: { R: Float32Array W·H }
self.onmessage = ({ data: { box, W, H, seg } }) => {
  const cw = (box[2] - box[0]) / W, ch = (box[3] - box[1]) / H, c = (cw + ch) / 2;
  const E = new Float32Array(W * H);
  // splat each segment every half cell, bilinear, weight = emission per metre × step
  for (let s = 0; s < seg.length; s += 5) {
    const x0 = seg[s], y0 = seg[s + 1], x1 = seg[s + 2], y1 = seg[s + 3], w = seg[s + 4], L = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(L / (c * 0.5))), st = (L / n) * w;
    for (let k = 0; k < n; k++) {
      const f = (k + 0.5) / n, fx = (x0 + (x1 - x0) * f - box[0]) / cw - 0.5, fy = (y0 + (y1 - y0) * f - box[1]) / ch - 0.5;
      const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
      if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) continue;
      const q = j * W + i;
      E[q] += st * (1 - tx) * (1 - ty); E[q + 1] += st * tx * (1 - ty); E[q + W] += st * (1 - tx) * ty; E[q + W + 1] += st * tx * ty;
    }
  }
  for (let q = 0; q < E.length; q++) E[q] /= cw * ch;   // emission per m² of cell
  const near = gauss(E, W, H, 35 / c), wide = gauss(E, W, H, 300 / c);
  const R = new Float32Array(W * H);
  for (let q = 0; q < R.length; q++) R[q] = near[q] + 0.6 * wide[q];
  // normalise: the 99.5th percentile of cells that carry traffic → 1
  const smp = [];
  for (let q = 0; q < R.length; q += 7) if (E[q] > 0) smp.push(R[q]);
  smp.sort((a, b) => a - b);
  const ref = smp[Math.floor(smp.length * 0.995)] || 1;
  for (let q = 0; q < R.length; q++) R[q] /= ref;
  self.postMessage({ R }, [R.buffer]);
};

// Gaussian of std-dev s cells ≈ three successive box blurs (widths from Kovesi's "fast almost-Gaussian filtering")
function gauss(src, W, H, s) {
  const n = 3, wIdeal = Math.sqrt((12 * s * s) / n + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const m = Math.round((12 * s * s - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let k = 0; k < n; k++) {
    const r = ((k < m ? wl : wl + 2) - 1) / 2;
    if (r < 0.5) continue;
    boxH(a, b, W, H, r); boxV(b, a, W, H, r);
  }
  return a;
}
function boxH(s, d, W, H, r) {
  const k = 1 / (2 * r + 1);
  for (let j = 0; j < H; j++) {
    const o = j * W; let acc = 0;
    for (let i = -r - 1; i < r; i++) acc += i >= 0 && i < W ? s[o + i] : 0;
    for (let i = 0; i < W; i++) {
      const add = i + r, sub = i - r - 1;
      acc += (add < W ? s[o + add] : 0) - (sub >= 0 ? s[o + sub] : 0);
      d[o + i] = acc * k;
    }
  }
}
function boxV(s, d, W, H, r) {
  const k = 1 / (2 * r + 1);
  for (let i = 0; i < W; i++) {
    let acc = 0;
    for (let j = -r - 1; j < r; j++) acc += j >= 0 && j < H ? s[j * W + i] : 0;
    for (let j = 0; j < H; j++) {
      const add = j + r, sub = j - r - 1;
      acc += (add < H ? s[add * W + i] : 0) - (sub >= 0 ? s[sub * W + i] : 0);
      d[j * W + i] = acc * k;
    }
  }
}
