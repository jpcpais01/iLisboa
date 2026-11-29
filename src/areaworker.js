// Area loading off the main thread (see farLoad in main.js). An area's base used to cost the main thread its 11 Mpx water mask
// (decode, a 44 MB getImageData, a per-pixel loop), the far level's meshopt decode, dequantising, baking into world space,
// merging and the wet/dry sort, and the ground atlas drawn on a canvas: with 420 areas that was minutes of a frozen page. Here
// all of it happens in a worker, and the main thread receives ready typed arrays and ImageBitmaps to hand to the GPU.
//
// Textures come at a requested level: level L is the full image halved L times (box filtered, so it is the very mip the GPU
// would sample at that distance). The main thread asks for the coarsest level it can draw identically and a finer one as the
// camera comes closer, so an area 30 px wide no longer holds a 1937 px ground atlas and an 11 Mpx mask in video memory.
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const masks = new Map();   // url → { uniform } | { W, H, r: Uint8Array (full res) }, kept while the area may ask again

// ─── water mask ───
async function decodeMask(url) {
  if (masks.has(url)) return masks.get(url);
  const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`);
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const W = bmp.width, H = bmp.height, cv = new OffscreenCanvas(W, H), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0); bmp.close();
  const px = cx.getImageData(0, 0, W, H).data, m = new Uint8Array(W * H);
  let lo = 255, hi = 0;
  for (let y = 0; y < H; y++) { const src = (H - 1 - y) * W * 4, dst = y * W; for (let x = 0; x < W; x++) { const v = px[src + x * 4]; m[dst + x] = v; if (v < lo) lo = v; if (v > hi) hi = v; } }   // rows bottom-up, as an image texture with flipY
  // the wet grid (any water within 16 px), from the full-resolution mask: the main thread sorts ground triangles with it
  const C = 16, gw = Math.ceil(W / C), gh = Math.ceil(H / C), g = new Uint8Array(gw * gh);
  if (hi) for (let y = 0; y < H; y++) { const row = y * W, gr = ((y / C) | 0) * gw; for (let x = 0; x < W; x++) if (m[row + x]) g[gr + ((x / C) | 0)] = 1; }
  const e = lo === hi ? { uniform: lo, W, H, wet: { g, gw, gh } } : { W, H, r: m, wet: { g, gw, gh } };
  masks.set(url, e);
  return e;
}
// level L: halve L times with a 2×2 box (odd edges repeat their last texel), as a mip chain would
function halve(src, W, H) {
  const w = Math.max(1, W >> 1), h = Math.max(1, H >> 1), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(H - 1, y * 2), y1 = Math.min(H - 1, y * 2 + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(W - 1, x * 2), x1 = Math.min(W - 1, x * 2 + 1);
      out[y * w + x] = (src[y0 * W + x0] + src[y0 * W + x1] + src[y1 * W + x0] + src[y1 * W + x1] + 2) >> 2;
    }
  }
  return { r: out, W: w, H: h };
}
function maskLevel(e, L) {
  let cur = { r: e.r, W: e.W, H: e.H };
  for (let k = 0; k < L && (cur.W > 1 || cur.H > 1); k++) cur = halve(cur.r, cur.W, cur.H);
  return cur.r === e.r ? { r: e.r.slice(), W: cur.W, H: cur.H } : cur;
}

// ─── far.glb: just enough glTF for the far level (meshopt, quantised attributes, TRS nodes, WebP images) ───
const COMP = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NORM = { 5120: (v) => Math.max(v / 127, -1), 5121: (v) => v / 255, 5122: (v) => Math.max(v / 32767, -1), 5123: (v) => v / 65535 };
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
async function parseGlb(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`);
  const ab = await r.arrayBuffer(), dv = new DataView(ab);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a glb');
  let o = 12, json = null, bin = null;
  while (o < ab.byteLength) {
    const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, o + 8, len)));
    else if (type === 0x004e4942) bin = new Uint8Array(ab, o + 8, len);
    o += 8 + len;
  }
  return { j: json, bin };
}
async function views(j, bin) {   // bufferView index → Uint8Array of its (decoded) bytes
  await MeshoptDecoder.ready;
  const out = new Map();
  return (i) => {
    if (out.has(i)) return out.get(i);
    const v = j.bufferViews[i], mo = v.extensions?.EXT_meshopt_compression;
    let u;
    if (mo) {
      if (mo.buffer !== 0) throw new Error('meshopt buffer ≠ 0');
      const src = bin.subarray(mo.byteOffset || 0, (mo.byteOffset || 0) + mo.byteLength);
      u = new Uint8Array(mo.count * mo.byteStride);
      MeshoptDecoder.decodeGltfBuffer(u, mo.count, mo.byteStride, src, mo.mode, mo.filter);
    } else {
      if ((v.buffer || 0) !== 0) throw new Error('buffer ≠ 0');
      u = bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
    }
    out.set(i, u); return u;
  };
}
function accessor(j, view, i, asFloat = true) {   // → { a: typed array (tightly packed), n, s }
  const A = j.accessors[i], s = SIZE[A.type], T = COMP[A.componentType], bv = j.bufferViews[A.bufferView];
  const u = view(A.bufferView), stride = bv.extensions?.EXT_meshopt_compression?.byteStride || bv.byteStride || s * T.BYTES_PER_ELEMENT;
  const n = A.count, base = A.byteOffset || 0, dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[A.componentType];
  const norm = A.normalized ? NORM[A.componentType] : null;
  const out = asFloat ? new Float32Array(n * s) : new T(n * s);
  for (let k = 0; k < n; k++) for (let c = 0; c < s; c++) {
    const v = dv[get](base + k * stride + c * T.BYTES_PER_ELEMENT, true);
    out[k * s + c] = asFloat && norm ? norm(v) : v;
  }
  return { a: out, n, s };
}
function trs(node) {   // → (p) => world point, (n) => world normal
  const t = node.translation || [0, 0, 0], sc = node.scale || [1, 1, 1], q = node.rotation || [0, 0, 0, 1];
  if (node.matrix) throw new Error('node matrix');
  const [qx, qy, qz, qw] = q;
  const rot = (x, y, z) => {   // v' = q v q*
    const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
    return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
  };
  return {
    p: (x, y, z) => { const v = rot(x * sc[0], y * sc[1], z * sc[2]); return [v[0] + t[0], v[1] + t[1], v[2] + t[2]]; },
    n: (x, y, z) => { const v = rot(x / sc[0], y / sc[1], z / sc[2]), l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; },
  };
}
function bake(j, view, node, keep, tile) {
  const prim = j.meshes[node.mesh].primitives[0], X = trs(node), at = prim.attributes;
  const P = accessor(j, view, at.POSITION), n = P.n, pos = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) pos.set(X.p(P.a[k * 3], P.a[k * 3 + 1], P.a[k * 3 + 2]), k * 3);
  const g = { n, pos, tile };
  if (keep.includes('normal')) { const N = accessor(j, view, at.NORMAL); g.nor = new Float32Array(n * 3); for (let k = 0; k < n; k++) g.nor.set(X.n(N.a[k * 3], N.a[k * 3 + 1], N.a[k * 3 + 2]), k * 3); }
  if (keep.includes('uv')) g.uv = accessor(j, view, at.TEXCOORD_0).a;
  if (keep.includes('color')) { const C = accessor(j, view, at.COLOR_0, false); g.col = C.a instanceof Uint8Array ? C.a : Uint8Array.from(C.a, (v) => Math.round(v * 255)); }
  g.idx = prim.indices != null ? accessor(j, view, prim.indices, false).a : Uint32Array.from({ length: n }, (_, k) => k);
  return g;
}
function merge(list) {   // concatenated attributes, indices offset, the tile id per vertex
  let nv = 0, ni = 0; for (const g of list) { nv += g.n; ni += g.idx.length; }
  const out = { pos: new Float32Array(nv * 3), tile: new Uint8Array(nv), index: new Uint32Array(ni) };
  if (list[0].nor) out.nor = new Float32Array(nv * 3);
  if (list[0].uv) out.uv = new Float32Array(nv * 2);
  if (list[0].col) out.col = new Uint8Array(nv * 3);
  let v = 0, i = 0;
  for (const g of list) {
    out.pos.set(g.pos, v * 3); out.tile.fill(g.tile, v, v + g.n);
    if (out.nor) out.nor.set(g.nor, v * 3); if (out.uv) out.uv.set(g.uv, v * 2); if (out.col) out.col.set(g.col, v * 3);
    for (let k = 0; k < g.idx.length; k++) out.index[i + k] = g.idx[k] + v;
    v += g.n; i += g.idx.length;
  }
  return out;
}
function splitWet(geo, wet, b) {   // the same sort as main.js splitWet: dry triangles first, then those within 16 m of water
  const { g, gw, gh } = wet.grid, sx = wet.sx, sy = wet.sy, P = geo.pos, idx = geo.index, n = P.length / 3;
  const cx = new Float32Array(n), cy = new Float32Array(n);
  for (let k = 0; k < n; k++) { cx[k] = (P[k * 3] - b.minX) * sx; cy[k] = (-P[k * 3 + 2] - b.minY) * sy; }
  const out = new Uint32Array(idx.length); let d = 0;
  const wetTris = [];
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const x0 = Math.max(0, Math.floor(Math.min(cx[i0], cx[i1], cx[i2])) - 1), x1 = Math.min(gw - 1, Math.floor(Math.max(cx[i0], cx[i1], cx[i2])) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(cy[i0], cy[i1], cy[i2])) - 1), y1 = Math.min(gh - 1, Math.floor(Math.max(cy[i0], cy[i1], cy[i2])) + 1);
    let isW = x0 > x1 || y0 > y1;
    for (let y = y0; y <= y1 && !isW; y++) for (let x = x0; x <= x1; x++) if (g[y * gw + x]) { isW = true; break; }
    if (isW) wetTris.push(t); else { out[d++] = i0; out[d++] = i1; out[d++] = i2; }
  }
  const dry = d; for (const t of wetTris) { out[d++] = idx[t]; out[d++] = idx[t + 1]; out[d++] = idx[t + 2]; }
  geo.index = out; geo.groups = [dry, idx.length - dry];
}
// the ground atlas: the tiles' images edge to edge at size·S (rows north → south); level L is that layout scaled by 2^-L, so the
// uv of every level is the same and an area can change level without touching its geometry
async function atlas(j, bin, parts, S, L) {
  const ims = await Promise.all(parts.map(async (p) => {
    const tex = j.textures[j.materials[j.meshes[p.node.mesh].primitives[0].material].pbrMetallicRoughness.baseColorTexture.index];
    const im = j.images[tex.extensions?.EXT_texture_webp?.source ?? tex.source], bv = j.bufferViews[im.bufferView];
    const blob = new Blob([bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength)], { type: im.mimeType });
    return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  }));
  const colW = new Map(), rowH = new Map();
  parts.forEach((p, q) => { colW.set(p.i, Math.round(ims[q].width * S)); rowH.set(p.j, Math.round(ims[q].height * S)); });
  const cols = [...colW.keys()].sort((p, q) => p - q), rows = [...rowH.keys()].sort((p, q) => q - p);
  const x0 = new Map(), y0 = new Map(); let W = 0, H = 0;
  for (const i of cols) { x0.set(i, W); W += colW.get(i); }
  for (const jj of rows) { y0.set(jj, H); H += rowH.get(jj); }
  const cv = new OffscreenCanvas(W, H), cx = cv.getContext('2d', { willReadFrequently: L > 0 });
  parts.forEach((p, q) => { cx.drawImage(ims[q], x0.get(p.i), y0.get(p.j), colW.get(p.i), rowH.get(p.j)); ims[q].close(); });
  if (!L) return { bitmap: cv.transferToImageBitmap(), W, H, WL: W, HL: H, x0, y0, colW, rowH };
  // level L: the mip chain the GPU would build (2×2 boxes, averaged in linear light as for an sRGB texture)
  let d = cx.getImageData(0, 0, W, H).data, w = W, h = H;
  cv.width = cv.height = 1;
  for (let k = 0; k < L && (w > 1 || h > 1); k++) { const r = halveRGBA(d, w, h); d = r.d; w = r.w; h = r.h; }
  const bitmap = await createImageBitmap(new ImageData(d, w, h), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  return { bitmap, W, H, WL: w, HL: h, x0, y0, colW, rowH };
}
const S2L = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const L2S = Uint8Array.from({ length: 4096 }, (_, i) => { const c = i / 4095, v = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055; return Math.round(Math.min(1, Math.max(0, v)) * 255); });
function halveRGBA(src, W, H) {
  const w = Math.max(1, W >> 1), h = Math.max(1, H >> 1), out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(H - 1, y * 2), y1 = Math.min(H - 1, y * 2 + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(W - 1, x * 2), x1 = Math.min(W - 1, x * 2 + 1), a = (y0 * W + x0) * 4, b = (y0 * W + x1) * 4, c = (y1 * W + x0) * 4, e = (y1 * W + x1) * 4, o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) out[o + k] = L2S[Math.round(((S2L[src[a + k]] + S2L[src[b + k]] + S2L[src[c + k]] + S2L[src[e + k]]) / 4) * 4095)];
      out[o + 3] = (src[a + 3] + src[b + 3] + src[c + 3] + src[e + 3] + 2) >> 2;
    }
  }
  return { d: out, w, h };
}

async function far({ url, area, bounds, ni, S, L, maskUrl, valid }) {
  const { j, bin } = await parseGlb(url);
  const view = await views(j, bin);
  const parts = { t: [], b: [], x: [] };
  for (const ni_ of j.scenes[j.scene || 0].nodes) {
    const node = j.nodes[ni_], m = /^f([tbx])_(\d+)_(\d+)$/.exec(node.name || '');
    if (!m || node.mesh == null || !valid.includes(`${m[2]}_${m[3]}`)) continue;
    parts[m[1]].push({ node, i: +m[2], j: +m[3] });
  }
  const out = { area }, tr = [];
  if (parts.t.length) {
    const A = await atlas(j, bin, parts.t, S, L);
    const geos = parts.t.map((p) => {
      const g = bake(j, view, p.node, ['normal', 'uv'], p.i + p.j * ni);
      const x0 = A.x0.get(p.i), y0 = A.y0.get(p.j), w = A.colW.get(p.i), h = A.rowH.get(p.j);
      for (let k = 0; k < g.n; k++) { g.uv[k * 2] = (x0 + g.uv[k * 2] * w) / A.W; g.uv[k * 2 + 1] = (y0 + g.uv[k * 2 + 1] * h) / A.H; }
      return g;
    });
    const fg = merge(geos);
    const M = await decodeMask(maskUrl);
    splitWet(fg, { grid: M.wet, sx: M.W / (bounds.maxX - bounds.minX) / 16, sy: M.H / (bounds.maxY - bounds.minY) / 16 }, bounds);
    out.t = fg; out.atlas = { bitmap: A.bitmap, W: A.WL, H: A.HL, L, fullPx: A.W * A.H };
    tr.push(fg.pos.buffer, fg.nor.buffer, fg.uv.buffer, fg.tile.buffer, fg.index.buffer, A.bitmap);
  }
  for (const k of ['b', 'x']) if (parts[k].length) {
    const g = merge(parts[k].map((p) => bake(j, view, p.node, ['color'], p.i + p.j * ni)));
    out[k] = g; tr.push(g.pos.buffer, g.col.buffer, g.tile.buffer, g.index.buffer);
  }
  return [out, tr];
}
async function atlasOnly({ url, S, L }) {   // a new level of an area's ground atlas (the glb comes from the HTTP cache)
  const { j, bin } = await parseGlb(url);
  const parts = [];
  for (const ni_ of j.scenes[j.scene || 0].nodes) { const node = j.nodes[ni_], m = /^ft_(\d+)_(\d+)$/.exec(node.name || ''); if (m && node.mesh != null) parts.push({ node, i: +m[1], j: +m[2] }); }
  const A = await atlas(j, bin, parts, S, L);
  return [{ atlas: { bitmap: A.bitmap, W: A.WL, H: A.HL, L, fullPx: A.W * A.H } }, [A.bitmap]];
}
async function mask({ url, L }) {
  const e = await decodeMask(url);
  const wet = { g: e.wet.g, gw: e.wet.gw, gh: e.wet.gh, W: e.W, H: e.H };
  if (e.uniform != null) return [{ uniform: e.uniform, wet, W: e.W, H: e.H }, []];
  const m = maskLevel(e, L);
  return [{ r: m.r, W: m.W, H: m.H, fullW: e.W, fullH: e.H, L, wet }, [m.r.buffer]];
}

const OPS = { far, atlas: atlasOnly, mask, forget: async ({ url }) => { masks.delete(url); return [{}, []]; } };
// Sub-pixel parts of a tile's buildings (main.js SUBTRI): the triangles are welded into parts (same position, same surface kind:
// a chimney, a trim, a dormer, a monument's carving) and each part measured (its box diagonal). Parts of 16 m and more keep
// their order at the front; the smaller ones follow, largest first, so a draw range that stops early leaves out exactly the
// parts under a given size. Returns the new index, the sizes of the small part's triangles (descending) and where they start.
function orderParts({ pos: P, ps, po, style, ss, so, index, k }) {
  const n = Math.floor((P.length - po) / ps), nt = index.length / 3;
  const pos = new Float64Array(n * 3); for (let i = 0; i < n; i++) { pos[i * 3] = P[po + i * ps]; pos[i * 3 + 1] = P[po + i * ps + 1]; pos[i * 3 + 2] = P[po + i * ps + 2]; }
  const par = new Int32Array(n); for (let i = 0; i < n; i++) par[i] = i;
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) par[a] = b; };
  const kindOf = (i) => Math.round((style[so + i * ss] / 65535) * 8);
  const seen = new Map();
  for (let i = 0; i < n; i++) {
    const key = kindOf(i) * 281474976710656 + (pos[i * 3] + 32768) * 4294967296 + (pos[i * 3 + 1] + 32768) * 65536 + (pos[i * 3 + 2] + 32768);
    const j = seen.get(key); if (j === undefined) seen.set(key, i); else join(i, j);
  }
  for (let t = 0; t < nt; t++) { join(index[t * 3], index[t * 3 + 1]); join(index[t * 3], index[t * 3 + 2]); }
  const lo = new Map(), hi = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i); let a = lo.get(r), b = hi.get(r);
    if (!a) { lo.set(r, (a = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]])); hi.set(r, (b = [...a])); continue; }
    for (let c = 0; c < 3; c++) { const v = pos[i * 3 + c]; if (v < a[c]) a[c] = v; if (v > b[c]) b[c] = v; }
  }
  const size = new Float32Array(nt);
  // parts that light up after dark (mansard dormers' windows, floodlit stonework) stay whatever their size: a lit point reads
  // from much further than its size suggests
  for (let t = 0; t < nt; t++) {
    const kd = kindOf(index[t * 3]);
    if (kd === 5 || kd >= 6) { size[t] = 1e9; continue; }
    const r = find(index[t * 3]), a = lo.get(r), b = hi.get(r); size[t] = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * k;
  }
  const big = [], small = [];
  for (let t = 0; t < nt; t++) (size[t] >= 16 ? big : small).push(t);
  small.sort((p, q) => size[q] - size[p] || p - q);
  const out = new Uint32Array(index.length), sz = new Float32Array(small.length);
  let w = 0;
  for (const t of big) { out[w++] = index[t * 3]; out[w++] = index[t * 3 + 1]; out[w++] = index[t * 3 + 2]; }
  small.forEach((t, j) => { out[w++] = index[t * 3]; out[w++] = index[t * 3 + 1]; out[w++] = index[t * 3 + 2]; sz[j] = size[t]; });
  return [{ index: out, sz, nBig: big.length }, [out.buffer, sz.buffer]];
}
OPS.order = orderParts;

self.onmessage = async ({ data }) => {
  try { const [res, tr] = await OPS[data.op](data); self.postMessage({ id: data.id, res }, tr); }
  catch (e) { self.postMessage({ id: data.id, err: String(e?.message || e) }); }
};
