// Plant vigour (NDVI) from Sentinel-2 L2A (ESA Copernicus, free; COGs on AWS via the Element 84 STAC): the newest
// cloud-free look at every 20 m of the map, composited from the last ~6 weeks of passes (newest clear pixel wins, the
// scene classification masks clouds, cirrus and their shadows) → public/layers/veg/ndvi.png (8-bit) + ndvi.json.
// Runs weekly in the fetch-vegetation Action.
import fs from 'node:fs';
import { fromUrl } from 'geotiff';
import sharp from 'sharp';
import { LLBOX, W, H, BOX, RES, toLL } from './grid.mjs';

const DAYS = +(process.env.NDVI_DAYS || 45), MAXC = 60;
const end = new Date(), start = new Date(end - DAYS * 864e5);
const body = { collections: ['sentinel-2-l2a'], bbox: LLBOX, datetime: `${start.toISOString()}/${end.toISOString()}`, limit: 100, query: { 'eo:cloud_cover': { lt: MAXC } }, sortby: [{ field: 'properties.datetime', direction: 'desc' }] };
const st = await (await fetch('https://earth-search.aws.element84.com/v1/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const items = (st.features || []).filter((f) => f.assets?.red && f.assets?.nir && f.assets?.scl);
console.log('scenes', items.length, items.map((f) => `${f.id} ${f.properties['eo:cloud_cover'].toFixed(0)}%`).join(' | '));

// WGS84 → UTM (Krüger series, good to mm in a zone)
function utm(lat, lon, zone) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, n = f / (2 - f), A = (a / (1 + n)) * (1 + n * n / 4 + n ** 4 / 64);
  const al = [n / 2 - (2 / 3) * n * n + (5 / 16) * n ** 3, (13 / 48) * n * n - (3 / 5) * n ** 3, (61 / 240) * n ** 3];
  const phi = (lat * Math.PI) / 180, lam = ((lon - (zone * 6 - 183)) * Math.PI) / 180, e = Math.sqrt(f * (2 - f));
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi))), xi = Math.atan2(t, Math.cos(lam)), eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let E = eta, N = xi; for (let j = 1; j <= 3; j++) { E += al[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta); N += al[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta); }
  return [500000 + k0 * A * E, k0 * A * N];
}

const ndvi = new Float32Array(W * H).fill(NaN), date = new Uint8Array(W * H);   // date: 1 + index into used scenes
const used = [];
// pixel centres in lon/lat, once
const LAT = new Float64Array(H), LON = new Float64Array(W);
for (let j = 0; j < H; j++) LAT[j] = toLL(0, BOX[3] - (j + 0.5) * RES)[0];   // row 0 = north
for (let i = 0; i < W; i++) LON[i] = toLL(BOX[0] + (i + 0.5) * RES, 0)[1];
let left = W * H;
for (const it of items) {
  if (left < W * H * 0.002) break;
  const zone = it.properties['mgrs:utm_zone'] || 29;
  try {
    const [red, nir, scl] = await Promise.all(['red', 'nir', 'scl'].map((b) => fromUrl(it.assets[b].href)));
    // 20 m: the first overview of the 10 m bands, the SCL as is
    // overviews carry no geotransform of their own: pick by width (10 m band → its 2× overview; SCL is 20 m already)
    const pick = async (tif, res) => { const im0 = await tif.getImage(0), r0 = Math.abs(im0.getResolution()[0]), want = Math.round((im0.getWidth() * r0) / res), n = await tif.getImageCount(); for (let k = 0; k < n; k++) { const im = await tif.getImage(k); if (Math.abs(im.getWidth() - want) <= 2) return im; } throw new Error(`no ${res} m image`); };
    const [ir, in_, is] = await Promise.all([pick(red, 20), pick(nir, 20), pick(scl, 20)]);
    const [x0, y1] = (await red.getImage(0)).getOrigin(), w = ir.getWidth(), h = ir.getHeight();
    // the window of this tile that our grid touches
    let ex0 = Infinity, ex1 = -Infinity, ey0 = Infinity, ey1 = -Infinity;
    for (const [la, lo] of [[LAT[0], LON[0]], [LAT[0], LON[W - 1]], [LAT[H - 1], LON[0]], [LAT[H - 1], LON[W - 1]], [LAT[H >> 1], LON[0]], [LAT[H >> 1], LON[W - 1]]]) { const [E, N] = utm(la, lo, zone); ex0 = Math.min(ex0, E); ex1 = Math.max(ex1, E); ey0 = Math.min(ey0, N); ey1 = Math.max(ey1, N); }
    const c0 = Math.max(0, Math.floor((ex0 - x0) / 20) - 2), c1 = Math.min(w, Math.ceil((ex1 - x0) / 20) + 2), r0 = Math.max(0, Math.floor((y1 - ey1) / 20) - 2), r1 = Math.min(h, Math.ceil((y1 - ey0) / 20) + 2);
    if (c1 <= c0 || r1 <= r0) continue;
    const win = [c0, r0, c1, r1], ww = c1 - c0;
    const [R] = await ir.readRasters({ window: win }), [N] = await in_.readRasters({ window: win }), [S] = await is.readRasters({ window: win });
    // L2A processing baseline ≥ 04.00 adds a 1000 offset to reflectances
    const off = it.properties['earthsearch:boa_offset_applied'] === true ? 0 : parseFloat(it.properties['s2:processing_baseline'] || '0') >= 4 ? 1000 : 0;
    const di = used.length + 1; let got = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i; if (!Number.isNaN(ndvi[k])) continue;
      const [E, Nn] = utm(LAT[j], LON[i], zone), c = Math.floor((E - x0) / 20) - c0, r = Math.floor((y1 - Nn) / 20) - r0;
      if (c < 0 || r < 0 || c >= ww || r >= r1 - r0) continue;
      const q = r * ww + c, s = S[q];
      if (!(s === 4 || s === 5 || s === 6 || s === 7)) continue;   // vegetation, bare, water, unclassified; not cloud/shadow/cirrus/snow/defective
      const rr = R[q] - off, nn = N[q] - off; if (rr + nn <= 0) continue;
      ndvi[k] = (nn - rr) / (nn + rr); date[k] = di; got++; left--;
    }
    if (got) used.push({ id: it.id, date: it.properties.datetime, cloud: +it.properties['eo:cloud_cover'].toFixed(1), px: got });
    console.log(it.id, 'filled', got, 'left', left);
  } catch (e) { console.log('skip', it.id, e.message); }
}
// 0 = no data, 1…255 = NDVI −0.2…1 (linear)
const out = Buffer.alloc(W * H), dts = Buffer.alloc(W * H);
for (let k = 0; k < W * H; k++) { const v = ndvi[k]; out[k] = Number.isNaN(v) ? 0 : 1 + Math.round(Math.min(1, Math.max(0, (v + 0.2) / 1.2)) * 254); dts[k] = date[k]; }
fs.mkdirSync('public/layers/veg', { recursive: true });
await sharp(out, { raw: { width: W, height: H, channels: 1 } }).png({ compressionLevel: 9 }).toFile('public/layers/veg/ndvi.png');
await sharp(dts, { raw: { width: W, height: H, channels: 1 } }).png({ compressionLevel: 9, palette: false }).toFile('public/layers/veg/ndvi-date.png');
fs.writeFileSync('public/layers/veg/ndvi.json', JSON.stringify({ box: BOX, res: RES, w: W, h: H, enc: 'v=(p-1)/254*1.2-0.2, 0 none', built: new Date().toISOString(), days: DAYS, scenes: used, cover: +(1 - left / (W * H)).toFixed(4) }, null, 1));
console.log('cover', 1 - left / (W * H));
