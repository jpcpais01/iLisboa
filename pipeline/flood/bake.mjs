// Cheias (flood runoff): the ground the water sees, baked once per area for the browser's shallow-water solver.
//   node pipeline/flood/bake.mjs [area …]        (no args = every area in public/tiles/index.json; ~2 s an area)
// → public/flood/<area>.fl : a 4 m lattice aligned to the city's local metres (cell i covers x ∈ [4i, 4i+4)), the same
//   lattice for every area so the viewer stitches any window of them without resampling. Per cell:
//   · z   ground height, DGT 2024 LiDAR terrain (MDT 4 m, the survey's own grid), holes under roofs filled from the street
//   · roof rain multiplier: buildings are walls; the rain that falls on a roof leaves by its downpipes onto the nearest
//     open cell, so a street cell beside a block receives its own rain plus a share of the roofs (m = catchment / own area)
//   · pervious fraction (parks, woods, fields soak; streets, yards and roofs do not), from OpenStreetMap land cover
//   · built fraction of open cells (narrows the flow, holds less water), and a river / sea flag (the tiles' 1 m masks)
// File: "FL1\n" + JSON header line + deflate(planes): z delta-coded (dm, int16 2-D predictor), then M, then K bytes.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { fromFile } from 'geotiff';
import { loadOverpass, makeProjection, extractPolygons, extractLines } from '../lib/osm.mjs';
import { Raster } from '../lib/raster.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = path.join(ROOT, 'public/flood');
fs.mkdirSync(OUT, { recursive: true });
const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/tiles/index.json')));
const proj = makeProjection(38.71375, -9.13975);
const C = 4;   // metres a cell

const want = process.argv.slice(2);
const areas = index.areas.filter((a) => !want.length || want.includes(a.area));

const GREEN = {
  landuse: { grass: 0.85, meadow: 0.9, farmland: 0.9, forest: 0.95, orchard: 0.9, vineyard: 0.85, allotments: 0.85, recreation_ground: 0.75,
    village_green: 0.85, greenfield: 0.9, cemetery: 0.45, farmyard: 0.3, plant_nursery: 0.85, flowerbed: 0.9, conservation: 0.9 },
  leisure: { park: 0.7, garden: 0.75, golf_course: 0.9, nature_reserve: 0.9, dog_park: 0.7, playground: 0.3, pitch: 0.35 },
  natural: { wood: 0.95, scrub: 0.9, grassland: 0.9, heath: 0.9, sand: 0.95, beach: 0.95, wetland: 0.6, fell: 0.8, bare_rock: 0.1, scree: 0.6 },
};
const GREY = { residential: 0.12, commercial: 0.05, retail: 0.05, industrial: 0.05, railway: 0.35, construction: 0.3, garages: 0, port: 0.02, military: 0.3, education: 0.2, religious: 0.15 };
const ROAD_W = { motorway: 22, trunk: 18, primary: 14, secondary: 12, tertiary: 10, residential: 7, unclassified: 6, living_street: 6, service: 4.5, pedestrian: 6,
  motorway_link: 8, trunk_link: 8, primary_link: 8, secondary_link: 7, tertiary_link: 7, footway: 2.5, cycleway: 2.5 };

for (const a of areas) {
  const t0 = Date.now();
  const b = a.bounds;
  const i0 = Math.floor(b.minX / C), i1 = Math.ceil(b.maxX / C), j0 = Math.floor(b.minY / C), j1 = Math.ceil(b.maxY / C);
  const W = i1 - i0, H = j1 - j0, N = W * H;
  const cx = (i) => (i0 + i + 0.5) * C, cy = (j) => (j0 + j + 0.5) * C;   // row j = south → north

  // ─── ground: LiDAR MDT, its holes (under roofs, over water) filled ring by ring from what surrounds them ───
  const f = path.join(ROOT, 'data/lidar', `${a.area}_dtm.tif`);
  const z = new Float32Array(N).fill(NaN);
  if (fs.existsSync(f)) {
    const img = await (await fromFile(f)).getImage(), [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution();
    const [r] = await img.readRasters(), w = img.getWidth(), h = img.getHeight();
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const [la, lo] = proj.inv(cx(i), cy(j));
      const fx = (lo - ox) / rx - 0.5, fy = (la - oy) / ry - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) continue;
      let s = 0, n = 0;
      for (const [dx, dy, wt] of [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]]) {
        const v = r[(y0 + dy) * w + x0 + dx]; if (v !== 65535 && wt > 0) { s += v * wt; n += wt; }
      }
      if (n > 0.2) z[j * W + i] = s / n / 10;
    }
  }

  // ─── river and sea: the tiles' own 1 m water masks ───
  const water = new Uint8Array(N);
  const wf = path.join(ROOT, 'public/tiles', a.area, 'water.png');
  if (fs.existsSync(wf)) {
    const { data, info } = await sharp(wf).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    const sx = info.width / (b.maxX - b.minX), sy = info.height / (b.maxY - b.minY);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let s = 0, n = 0;
      for (let v = 0; v < 4; v++) for (let u = 0; u < 4; u++) {
        const px = Math.floor((cx(i) - C / 2 + (u + 0.5) - b.minX) * sx), py = Math.floor((b.maxY - (cy(j) - C / 2 + (v + 0.5))) * sy);
        if (px < 0 || py < 0 || px >= info.width || py >= info.height) continue;
        n++; if (data[py * info.width + px] > 127) s++;
      }
      if (n && s / n > 0.5) water[j * W + i] = 1;
    }
  }

  // ─── OSM: buildings (1 m supersampled → built fraction), land cover, roads ───
  const els = loadOverpass(path.join(ROOT, 'data/raw', `${a.area}.osm.json.gz`));
  const under = (t) => t.location === 'underground' || (t.layer && +t.layer < 0) || t.tunnel;
  const blds = extractPolygons(els, proj, (t) => t.building && t.building !== 'no' && t.building !== 'roof' && !under(t));
  const fine = new Raster(i0 * C, j0 * C, i1 * C, j1 * C, 1);   // row 0 = north
  for (const p of blds) fine.fillRings([p.outer, ...p.holes], (k) => { fine.data[k] = 1; });
  const built = new Float32Array(N);
  for (let y = 0; y < fine.h; y++) for (let x = 0; x < fine.w; x++) if (fine.data[y * fine.w + x]) {
    const i = (x / C) | 0, j = H - 1 - ((y / C) | 0); built[j * W + i] += 1 / (C * C);
  }
  const coarse = new Raster(i0 * C, j0 * C, i1 * C, j1 * C, C);   // the lattice itself, row 0 = north
  const cell = (k) => (H - 1 - ((k / W) | 0)) * W + (k % W);
  const perv = new Float32Array(N).fill(0.35);   // undescribed land: half-paved yards and verges
  const covers = extractPolygons(els, proj, (t) => (t.landuse && (GREEN.landuse[t.landuse] != null || GREY[t.landuse] != null))
    || (t.leisure && GREEN.leisure[t.leisure] != null) || (t.natural && GREEN.natural[t.natural] != null) || t.amenity === 'parking' || t.area === 'yes' && t.highway)
    .sort((p, q) => q.area - p.area);   // big first, so a park inside a residential zone wins
  for (const p of covers) {
    const t = p.tags;
    let v = t.amenity === 'parking' || t.highway ? 0.02 : GREEN.landuse[t.landuse] ?? GREEN.leisure[t.leisure] ?? GREEN.natural[t.natural] ?? GREY[t.landuse];
    if (t.leisure === 'pitch' && /grass/.test(t.surface || '')) v = 0.75;
    if (t.leisure === 'pitch' && /artificial|asphalt|concrete|tartan|clay/.test(t.surface || '')) v = 0.05;
    coarse.fillRings([p.outer, ...p.holes], (k) => { perv[cell(k)] = v; });
  }
  for (const l of extractLines(els, proj, (t) => t.highway && ROAD_W[t.highway] && !under(t) && !t.bridge && t.area !== 'yes')) {
    if (/unpaved|dirt|ground|grass|gravel|earth/.test(l.tags.surface || '')) continue;
    coarse.strokeLine(l.pts, ROAD_W[l.tags.highway], (k) => { perv[cell(k)] = 0; });
  }

  // fill the ground's holes (under roofs, water) from the rim inwards; no survey at all → leave the area out
  let todo = [];
  for (let k = 0; k < N; k++) if (!Number.isFinite(z[k]) || water[k]) { if (water[k]) z[k] = NaN; todo.push(k); }
  let dryUnknown = 0; for (const k of todo) if (!water[k]) dryUnknown++;
  if (dryUnknown > N * 0.5) { console.log(`${a.area}: no LiDAR ground, skipped`); continue; }
  for (let guard = 0; todo.length && guard < 3000; guard++) {
    const next = [], vals = [];
    for (const k of todo) {
      const i = k % W, j = (k / W) | 0; let s = 0, n = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue; const v = z[jj * W + ii]; if (Number.isFinite(v)) { s += v; n++; } }
      vals.push(n ? s / n : NaN);
    }
    todo.forEach((k, q) => { if (Number.isFinite(vals[q])) z[k] = vals[q]; else next.push(k); });
    if (next.length === todo.length) break; todo = next;
  }
  for (const k of todo) z[k] = 0;
  for (let k = 0; k < N; k++) if (water[k]) z[k] = Math.min(z[k], 0);   // the river bed sits below the quays

  // ─── downpipes: every solid (≥ ½ built) cell sends its roof rain to the nearest open cell (multi-source BFS) ───
  const wall = new Uint8Array(N);
  for (let k = 0; k < N; k++) wall[k] = built[k] >= 0.5 && !water[k] ? 1 : 0;
  // courtyards: small open pockets walled in by buildings (not touching the area's edge) drain through the block to the
  // street, like their roofs; left open they would fill up like tanks
  {
    const lab = new Int32Array(N).fill(-1); let yards = 0;
    for (let s0 = 0; s0 < N; s0++) {
      if (wall[s0] || lab[s0] >= 0) continue;
      const comp = [s0]; lab[s0] = s0; let edge = false, wet = false;
      for (let q = 0; q < comp.length; q++) {
        const k = comp[q], i = k % W, j = (k / W) | 0;
        if (water[k]) wet = true;
        if (i === 0 || j === 0 || i === W - 1 || j === H - 1) edge = true;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue; const n = jj * W + ii; if (!wall[n] && lab[n] < 0) { lab[n] = s0; comp.push(n); } }
      }
      if (!edge && !wet && comp.length * C * C < 6000) { for (const k of comp) wall[k] = 1; yards += comp.length; }
    }
    if (yards) console.log(`${a.area}: ${(yards * C * C / 1e4).toFixed(1)} ha of courtyards drain through their blocks`);
  }
  // pits: a closed hollow in the survey deeper than 1 m below its spill point is an engineered one (underpass, railway
  // cutting, sunken pitch, building site) with its own drains or pumps; it keeps 1 m of its depth (priority flood,
  // Barnes et al. 2014, over the open cells; the area's edge and the river are the outlets)
  {
    const F = Float32Array.from(z), done = new Uint8Array(N), heap = [];
    const push = (k, v) => { heap.push([v, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
    for (let k = 0; k < N; k++) { const i = k % W, j = (k / W) | 0; if (!wall[k] && (water[k] || i === 0 || j === 0 || i === W - 1 || j === H - 1)) { done[k] = 1; push(k, F[k]); } }
    while (heap.length) {
      const [v, k] = pop(), i = k % W, j = (k / W) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue; const n = jj * W + ii; if (done[n] || wall[n]) continue; done[n] = 1; F[n] = Math.max(F[n], v); push(n, F[n]); }
    }
    let raised = 0;
    for (let k = 0; k < N; k++) if (!wall[k] && !water[k] && F[k] - z[k] > 1) { z[k] = F[k] - 1; raised++; }
    if (raised) console.log(`${a.area}: ${(raised * C * C / 1e4).toFixed(1)} ha of deep pits kept to 1 m`);
  }
  const solid = (k) => wall[k] === 1;
  const owner = new Int32Array(N).fill(-1); let q = [];
  for (let k = 0; k < N; k++) if (!solid(k)) { owner[k] = k; q.push(k); }
  while (q.length) {
    const nq = [];
    for (const k of q) {
      const i = k % W, j = (k / W) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue; const n = jj * W + ii; if (owner[n] < 0) { owner[n] = owner[k]; nq.push(n); } }
    }
    q = nq;
  }
  const catchA = new Float32Array(N);
  for (let k = 0; k < N; k++) if (owner[k] >= 0) catchA[owner[k]] += 1;   // itself + the roofs it drains
  const M = new Uint8Array(N), K = new Uint8Array(N);
  let roofCells = 0, open = 0, pervSum = 0;
  for (let k = 0; k < N; k++) {
    if (solid(k)) { roofCells++; M[k] = 0; K[k] = 0; continue; }
    open++;
    const bf = water[k] ? 0 : built[k];
    M[k] = Math.min(255, Math.round(catchA[k] * 16));   // rain caught, in cell areas (own roof share included)
    const p = Math.min(1, Math.max(0, perv[k])) * (1 - bf);
    pervSum += p;
    K[k] = Math.round(p * 15) | (Math.min(7, Math.round(bf * 14)) << 4) | (water[k] ? 128 : 0);
  }

  // ─── encode: z in dm, 2-D predictor (left + up − up-left) → int16 deltas, zig-zag into bytes with escapes ───
  const zd = new Int32Array(N);
  for (let k = 0; k < N; k++) zd[k] = Math.round(z[k] * 10);
  const enc = [];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i, l = i ? zd[k - 1] : j ? zd[k - W] : 0, u = j ? zd[k - W] : l, ul = i && j ? zd[k - W - 1] : u;
    const d = zd[k] - (l + u - ul), zz = d >= 0 ? d * 2 : -d * 2 - 1;
    if (zz < 255) enc.push(zz); else { enc.push(255, zd[k] & 255, (zd[k] >> 8) & 255, (zd[k] >> 16) & 255); }   // escape: absolute 24-bit
  }
  const body = zlib.deflateSync(Buffer.concat([Buffer.from([...new Uint32Array([enc.length])].flatMap((v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24])), Buffer.from(enc), Buffer.from(M), Buffer.from(K)]), { level: 9 });
  const head = { v: 1, area: a.area, cell: C, i0, j0, W, H, zUnit: 0.1 };
  fs.writeFileSync(path.join(OUT, `${a.area}.fl`), Buffer.concat([Buffer.from(`FL1\n${JSON.stringify(head)}\n`), body]));
  console.log(`${a.area}: ${W}×${H}, ${(body.length / 1024).toFixed(0)} KB, roofs ${(100 * roofCells / N).toFixed(0)} %, water ${(100 * water.reduce((s, v) => s + v, 0) / N).toFixed(0)} %, pervious ${(100 * pervSum / Math.max(1, open)).toFixed(0)} % of open, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

// the viewer's catalogue: which file holds which cells
const cat = {};
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.fl')) {
  const b = fs.readFileSync(path.join(OUT, f)); let p = 4; while (b[p] !== 10) p++;
  const h = JSON.parse(b.subarray(4, p).toString()); cat[h.area] = [h.i0, h.j0, h.W, h.H, b.length];
}
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ cell: C, areas: cat }));
