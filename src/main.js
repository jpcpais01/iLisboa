import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { initTouch } from './touch.js';
import { initMeasure } from './measure.js';
import { createChase } from './chase.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addOcean } from './water.js';
import { initCountry } from './country.js';
import { buildingMaterial, farBuildingMaterial, waterMaterial, terrainMaterial, waterUniformTime, cityUniforms, overlayUniforms, balconyGeometry, railingMaterial, waterUniforms } from './materials.js';
import { initNight } from './nightlights.js';
import { sunDirection } from './sun.js';
import { createSky, AO } from './sky.js';
import { createRain } from './weatherfx.js';
import { initLive } from './live/index.js';
import { initLayers } from './layers/index.js';
import { registerLayer } from './layers/registry.js';
import { initSight } from './layers/sight.js';
import { initGnss } from './intel/gnss.js';
import { initAnalysis } from './analysis/index.js';
import { carGeometries, carPaint } from './cars.js';
import { initDrive } from './drive/index.js';
import { initLandmarks } from './landmarks.js';
import { initStations } from './stations/index.js';
import { initEvents } from './events/index.js';
import { initReach } from './reach/index.js';
import { initInfra } from './infra/index.js';
import { initCameras } from './cameras/index.js';
import { lmReady, lmFile, restyle } from './lmdetail.js';
import { initHud } from './ui/hud.js';
import { initDock } from './ui/dock.js';
import { initAssistant } from './ui/assistant.js';
import { initCoords } from './ui/coords.js';
import { initPhoto } from './ui/photo.js';
import { beaconUniforms } from './live/beacons.js';

const isMobile = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;
const BENCH = new URLSearchParams(location.search).has('bench');   // ?bench: fixed-view benchmark (src/bench.js); pins dpr + detail
const SHOW_STATS = BENCH || new URLSearchParams(location.search).has('stats');

// ─── renderer ───────────────────────────────────────────────────────────
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
const MAX_PR = Math.min(devicePixelRatio, isMobile ? 1.5 : 2);
let pixelRatio = +new URLSearchParams(location.search).get('dpr') || MAX_PR;   // phones: 1.5 is sharp at arm's length and costs half the pixels of 2
renderer.setPixelRatio(pixelRatio);
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;   // re-rendered only when needed (see fitShadow)
renderer.setClearColor(0x000000, 0);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 4, 150000);   // (near follows the zoom, see the loop: depth stays precise from the street to the whole region)

// Sky, sun, ambient light and haze all come from one physical atmosphere (src/sky.js), re-solved when the clock moves.
const Q = new URLSearchParams(location.search);
const sky = createSky(renderer, scene, { mobile: isMobile });
if (Q.has('clouds')) sky.clouds = +Q.get('clouds');
renderer.toneMapping = THREE.CustomToneMapping;   // the grade in src/sky.js
if (Q.get('tm')) renderer.toneMapping = { neutral: THREE.NeutralToneMapping, agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping, custom: THREE.CustomToneMapping }[Q.get('tm')];

// The sun casts two shadow cascades: a sharp map around the view (follows it closely) and a wide, coarse one out to the
// horizon (re-drawn only every few hundred metres of travel or when the sun moves), so the far city keeps its form at a
// low sun instead of going flat. The twin light lends its map only; it adds no light (see sky.js).
const sun = new THREE.DirectionalLight(0xffffff, 3.0);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(+Q.get('shadow') || (isMobile ? 2048 : 4096));
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 1.0;
sun.shadow.radius = 2;
const sunFar = new THREE.DirectionalLight(0x000000, 1);   // never shaded: its colour carries the cloud deck (cover, drift) for sky.js's cloud shadows
sunFar.castShadow = true;
sunFar.shadow.mapSize.setScalar(isMobile ? 1024 : 2048);
sunFar.shadow.bias = -0.0004;
sunFar.shadow.normalBias = 2.5;
sunFar.shadow.camera.layers.set(1);   // only buildings and ground cast into it (trees, cars, lamps are below its texel)
for (const l of [sun, sunFar]) l.shadow.autoUpdate = false;
// ambient occlusion: a black light straight overhead lends its depth map of the city's heights (see sky.js)
const aoLight = new THREE.DirectionalLight(0x000000, 0);
aoLight.castShadow = true; aoLight.shadow.autoUpdate = false;
aoLight.shadow.mapSize.setScalar(AO.size); aoLight.shadow.bias = 0; aoLight.shadow.normalBias = 0;
aoLight.shadow.camera.layers.set(1); aoLight.shadow.camera.up.set(0, 0, -1);
{ const sc = aoLight.shadow.camera; sc.left = -AO.R; sc.right = AO.R; sc.top = AO.R; sc.bottom = -AO.R; sc.near = 0; sc.far = AO.range; sc.updateProjectionMatrix(); }
scene.add(sun, sun.target, sunFar, sunFar.target, aoLight, aoLight.target);
const BIG = 1;   // layer for far-cascade casters
const bigCaster = (o) => { o.layers.enable(BIG); return o; };

const controls = new MapControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = false;
controls.minDistance = 60;
controls.maxDistance = 100000;   // up to 100 km: the whole country (src/country.js) rolls away under the view
controls.maxPolarAngle = 1.32;
controls.zoomToCursor = true;
// fingers get their own maps-style navigation (pan / pinch / twist / tilt, fling); MapControls keeps the mouse
// third-person chase camera (follow a plane / bus / tram; drive mode): one finger orbits instead of panning while it is on
const chase = createChase({ camera, controls, ground: (x, y) => (live ? live.ground.at(x, y) : 0), roofs: (x, y) => (live ? live.ground.roofAt(x, y) : -Infinity) });
const touch = initTouch({ camera, controls, canvas, onStart: () => { introT = 1; }, orbit: () => chase.active, exclude: (e) => chase.exclude(e) || !!measure?.exclude(e), noDoubleTap: () => !!measure?.on });   // (Medir: two quick taps are two points)
let measure = null;
window.__chase = chase;


// ─── load: the city is several areas of 500 m tiles; tiles stream in and out around the view ───
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const progressEl = document.getElementById('progress');
const ok = (r) => { if (!r.ok) throw new Error(`${r.status} ${r.url}`); return r; };
const index = await (await fetch('/tiles/index.json', { cache: 'no-cache' })).json();
const AREAS = index.areas;
const manifest = AREAS[0];   // origin, water level and attribution are shared by every area
const oceanP = addOcean(scene, manifest.waterY);   // the open sea out to the horizon, past the areas (src/water.js)
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
for (const a of AREAS) { minX = Math.min(minX, a.bounds.minX); minY = Math.min(minY, a.bounds.minY); maxX = Math.max(maxX, a.bounds.maxX); maxY = Math.max(maxY, a.bounds.maxY); }
const center = new THREE.Vector3((minX + maxX) / 2, 0, -(minY + maxY) / 2);
const size = Math.hypot(maxX - minX, maxY - minY);
// the rest of Portugal round the city: streamed terrain + satellite placeholder (src/country.js)
const country = initCountry({ scene, camera, origin: manifest.origin, areas: AREAS, mobile: isMobile, invalidate: () => invalidate(), focal: () => px.f });
window.__country = country;
oceanP.then((m) => { country.bend(m); invalidate(); });   // (on the Earth's curve with the country)

const matBuildings = buildingMaterial();
const matDetail = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
matDetail.onBeforeCompile = (s) => { Object.assign(s.uniforms, overlayUniforms); };   // façade relief takes the map overlays too (line of sight, temperature…)
const maxAniso = renderer.capabilities.getMaxAnisotropy();
let done = 0, total = 1;
const tick = () => { progressEl.style.width = `${Math.min(1, ++done / total) * 100}%`; };

// every asset URL carries its area's build stamp, so a new deploy never mixes with cached tiles
const url = (a, f) => `/tiles/${a.area}/${f}?v=${encodeURIComponent(a.built)}`;
// street lighting after dusk: the ground lit by the lamps, the lamps as seen, their reflections in the river (src/nightlights.js)
const night = initNight({ renderer, camera, isMobile, uNight: cityUniforms.uNight, url, onChange: () => invalidate() }); window.__night = night;
const balconyParts = (() => { let g = null; return () => g || (g = (() => { const { slab, rail } = balconyGeometry(); return { slab, rail: mergeGeometries(rail), slabMat: new THREE.MeshStandardMaterial({ color: 0xe9e4d8, roughness: 0.8 }), railMat: railingMaterial() }; })()); })();
const balconyChunks = [];
const solidRailMat = new THREE.MeshStandardMaterial({ color: 0xeeebe4, roughness: 0.85, side: THREE.DoubleSide });
// iron balconies (positive width) and modern concrete ones with a solid parapet (negative width, twice as deep)
function balconies(buf) {
  const d = new Float32Array(buf), n = d.length / 5, B = balconyParts();
  let nm = 0; for (let i = 4; i < d.length; i += 5) if (d[i] < 0) nm++;
  const ni = n - nm;
  const a = new THREE.InstancedMesh(B.slab, B.slabMat, n), b = new THREE.InstancedMesh(B.rail, B.railMat, Math.max(1, ni)), s = new THREE.InstancedMesh(B.rail, solidRailMat, Math.max(1, nm));
  b.count = ni; s.count = nm;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Vector3();
  for (let j = 0, i = 0, jb = 0, js = 0; j < n; j++, i += 5) {
    q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, d[i + 3]);
    const w = d[i + 4], mod = w < 0;
    m.compose(p.set(d[i], d[i + 1], d[i + 2]), q, sc.set(Math.abs(w), 1, mod ? 2 : 1));
    a.setMatrixAt(j, m); if (mod) s.setMatrixAt(js++, m); else b.setMatrixAt(jb++, m); c.add(p);
  }
  a.computeBoundingSphere(); b.computeBoundingSphere(); s.computeBoundingSphere();
  a.castShadow = true; a.receiveShadow = true; s.castShadow = true; s.receiveShadow = true;
  const g = new THREE.Group(); g.add(a, b, s); g.userData.c = c.divideScalar(Math.max(1, n));
  return g;
}

// The water mask (1 m a pixel over a whole area, ~11 Mpx) is one channel: uploaded as R8 it takes 14 MB of video memory instead of
// the 57 MB an RGBA image costs, and every visible area holds one
async function loadMask(u) {
  const bmp = await createImageBitmap(await (await fetch(u).then(ok)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const W = bmp.width, H = bmp.height, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0); bmp.close?.();
  const px = cx.getImageData(0, 0, W, H).data, r = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) { const src = (H - 1 - y) * W * 4, dst = y * W; for (let x = 0; x < W; x++) r[dst + x] = px[src + x * 4]; }   // rows bottom-up, as an image texture with flipY
  cv.width = cv.height = 1;
  const t = new THREE.DataTexture(r, W, H, THREE.RedFormat, THREE.UnsignedByteType);
  t.unpackAlignment = 1; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  t.userData.px = W * H / 4;   // (for the memory check: one byte a pixel)
  return t;
}
const freeMat = (m, map = true) => { for (const x of [].concat(m)) { if (x === matBuildings) continue; if (map) { x.map?.image?.close?.(); x.map?.dispose(); } x.dispose(); } };   // (ground meshes carry a [dry, wet] pair)
// Ground triangles nowhere near the water mask are drawn by a variant of the ground material without the mask test: one that
// may discard costs the GPU its early depth test (measured: ~40 % of the far ground's cost). Triangles are sorted into two
// groups, dry then wet, against a coarse "any water within 16 m" grid of the mask; the wet ones keep the per-pixel shoreline.
function wetGrid(a) {
  if (a.wet) return a.wet;
  const img = a.mask.image, W = img.width, H = img.height, d = img.data, C = 16, gw = Math.ceil(W / C), gh = Math.ceil(H / C), g = new Uint8Array(gw * gh);
  for (let y = 0; y < H; y++) { const row = y * W, gr = ((y / C) | 0) * gw; for (let x = 0; x < W; x++) if (d[row + x]) g[gr + ((x / C) | 0)] = 1; }
  return (a.wet = { g, gw, gh, sx: W / (a.bounds.maxX - a.bounds.minX) / C, sy: H / (a.bounds.maxY - a.bounds.minY) / C });
}
const _wv = new THREE.Vector3();
function splitWet(geo, a, mw) {   // → [dry, wet] triangle counts; the index is reordered in place (dry first) and two groups set
  if (LEGACY) { geo.clearGroups(); geo.addGroup(0, Infinity, 1); return; }
  const G = wetGrid(a), P = geo.attributes.position, n = P.count, idx = geo.index ? geo.index.array : Uint32Array.from({ length: n }, (_, i) => i);
  const cx = new Float32Array(n), cy = new Float32Array(n);
  for (let i = 0; i < n; i++) { _wv.fromBufferAttribute(P, i); if (mw) _wv.applyMatrix4(mw); cx[i] = (_wv.x - a.bounds.minX) * G.sx; cy[i] = (-_wv.z - a.bounds.minY) * G.sy; }
  const dry = [], wet = [];
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const x0 = Math.max(0, Math.floor(Math.min(cx[i0], cx[i1], cx[i2])) - 1), x1 = Math.min(G.gw - 1, Math.floor(Math.max(cx[i0], cx[i1], cx[i2])) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(cy[i0], cy[i1], cy[i2])) - 1), y1 = Math.min(G.gh - 1, Math.floor(Math.max(cy[i0], cy[i1], cy[i2])) + 1);
    let w = x0 > x1 || y0 > y1;   // (outside the mask: keep the test)
    for (let y = y0; y <= y1 && !w; y++) for (let x = x0; x <= x1; x++) if (G.g[y * G.gw + x]) { w = true; break; }
    (w ? wet : dry).push(i0, i1, i2);
  }
  const out = new (n > 65535 ? Uint32Array : Uint16Array)(dry.length + wet.length); out.set(dry); out.set(wet, dry.length);
  geo.setIndex(new THREE.BufferAttribute(out, 1)); geo.clearGroups(); geo.addGroup(0, dry.length, 0); geo.addGroup(dry.length, wet.length, 1);
  return [dry.length / 3, wet.length / 3];
}
// every area starts with its water, its skirt and its far level of detail (a coarse terrain and plain blocks per tile)
// static things (tiles, far level, trees, cars, lamps…: thousands of objects, most of them hidden) are placed once: their world
// matrices are computed when they arrive and the per-frame scene walk skips them (it used to recompose ~8,000 matrices a frame)
const still = (o) => { o.updateMatrixWorld(true); o.traverse((x) => { x.matrixAutoUpdate = false; x.matrixWorldAutoUpdate = false; }); return o; };
const tileAt = new Map();

// The far level of detail is one draw per area and kind, not ~100 small meshes: every tile's far ground goes into one mesh over an
// area-wide atlas of its ground images, its far blocks into another, bridges into a third. A tile that is showing its own version
// is hidden by a per-tile flag the vertex shader reads (its vertices collapse to a point), so nothing is re-uploaded as tiles come
// and go. Three thousand-odd draw calls become about a hundred, and the per-tile ground images are freed once in the atlas.
const deq = (g) => {   // meshopt-quantised attributes → float, so geometries can be baked into world space and merged
  for (const [k, at] of Object.entries(g.attributes)) {
    if (at.array instanceof Float32Array || k === 'color') continue;
    const n = at.count, s = at.itemSize, f = new Float32Array(n * s);
    for (let i = 0; i < n; i++) for (let c = 0; c < s; c++) f[i * s + c] = at.getComponent(i, c);
    g.setAttribute(k, new THREE.BufferAttribute(f, s));
  }
  return g;
};
function hideable(mat, U) {   // collapse the vertices of tiles whose flag is set
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.onBeforeCompile = (s, r) => {
    prev.call(mat, s, r); s.uniforms.uHide = U;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aTile; uniform vec4 uHide[16];')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n{ int k = int(aTile + .5); if (uHide[k >> 2][k & 3] > .5) transformed = vec3(0.); }');
  };
  mat.customProgramCacheKey = () => key + '-hide';
  return mat;
}
const flags = () => ({ value: Array.from({ length: 16 }, () => new THREE.Vector4()) });
function mergeFar(a, root) {
  root.updateMatrixWorld(true);
  const parts = { t: [], b: [], x: [] };
  for (const o of root.children) {
    const m = /^f([tbx])_(\d+)_(\d+)$/.exec(o.name);
    if (!m || !o.isMesh || !tileAt.get(`${a.area}:${m[2]}_${m[3]}`)) continue;
    parts[m[1]].push({ o, i: +m[2], j: +m[3] });
  }
  const ni = Math.max(...a.tiles.map((t) => t.i)) + 1, nj = Math.max(...a.tiles.map((t) => t.j)) + 1;
  if (ni * nj > 64) throw new Error(`${a.area}: ${ni}×${nj} tiles, the far flags hold 64`);
  const H = { t: flags(), b: flags(), ni };
  const bake = ({ o, i, j }, keep) => {
    const g = deq(o.geometry.clone()); g.applyMatrix4(o.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (!keep.includes(k)) g.deleteAttribute(k);
    g.setAttribute('aTile', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(i + j * ni), 1));
    if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
    return g;
  };
  const free = (list) => { for (const { o } of list) { o.geometry.dispose(); const map = o.material.map; if (map) { map.image?.close?.(); map.dispose(); } o.material.dispose(); } };
  const add = (geo, mat, name, U) => { const mesh = new THREE.Mesh(geo, mat);
    mesh.customDepthMaterial = hideable(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), U);   // hidden tiles cast no shadow either
    mesh.userData.hideU = U;   // (src/layers/sight.js draws the far level with the same per-tile flags)
    mesh.name = name; mesh.receiveShadow = true; mesh.castShadow = true; bigCaster(mesh); mesh.userData.farMerged = true; scene.add(still(mesh)); return mesh; };
  // ground: lay the tile images out edge to edge (each keeps its own size, so the atlas is simply the area's ground image)
  if (parts.t.length) {
    const colW = new Map(), rowH = new Map();
    const S = isMobile ? 0.5 : 1;   // phones: ~4 m a pixel (a quarter of the video memory); this ground is only seen past ~1 km
    for (const { o, i, j } of parts.t) { const im = o.material.map.image; colW.set(i, Math.round(im.width * S)); rowH.set(j, Math.round(im.height * S)); }
    const cols = [...colW.keys()].sort((p, q) => p - q), rows = [...rowH.keys()].sort((p, q) => q - p);   // atlas rows run north → south
    const x0 = new Map(), y0 = new Map(); let W = 0, Hh = 0;
    for (const i of cols) { x0.set(i, W); W += colW.get(i); }
    for (const j of rows) { y0.set(j, Hh); Hh += rowH.get(j); }
    const cv = document.createElement('canvas'); cv.width = W; cv.height = Hh;
    const cx = cv.getContext('2d');
    const geos = parts.t.map((p) => {
      cx.drawImage(p.o.material.map.image, x0.get(p.i), y0.get(p.j), colW.get(p.i), rowH.get(p.j));
      const g = bake(p, ['position', 'normal', 'uv']), uv = g.attributes.uv, w = colW.get(p.i), h = rowH.get(p.j);
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (x0.get(p.i) + uv.getX(k) * w) / W, (y0.get(p.j) + uv.getY(k) * h) / Hh);
      return g;
    });
    const tex = new THREE.CanvasTexture(cv);
    tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = maxAniso; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.userData.px = W * Hh; tex.onUpdate = () => { cv.width = cv.height = 1; };   // uploaded: let the canvas go
    const fg = mergeGeometries(geos); splitWet(fg, a);
    const ftm = add(fg, [hideable(terrainMaterial(tex, a.mask, a.bounds, false, false, night.lightU(a)), H.t), hideable(terrainMaterial(tex, a.mask, a.bounds, false, true, night.lightU(a)), H.t)], `ft_${a.area}`, H.t);
    ftm.renderOrder = LEGACY ? 0 : 1;   // ground after the buildings: whatever they cover is rejected by the depth test before it is shaded
    free(parts.t);
  }
  if (parts.b.length) { add(mergeGeometries(parts.b.map((p) => bake(p, ['position', 'color']))), hideable(farBuildingMaterial(), H.b), `fb_${a.area}`, H.b); free(parts.b); }
  if (parts.x.length) { add(mergeGeometries(parts.x.map((p) => bake(p, ['position', 'color']))), hideable(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }), H.b), `fx_${a.area}`, H.b); free(parts.x); }
  a.farHide = H;   // from here on tiles flag themselves
  for (const t of tiles) if (t.a === a) showFar(t);
}
// ─── area loading in workers (src/areaworker.js) ───
// The worker decodes the water mask, parses and merges the far level and draws the ground atlas; this thread only wraps the
// arrays and bitmaps it sends back. Textures come at the coarsest level that draws identically from where the camera is (see
// texLevel) and step finer as it comes closer. ?farw=0: the old main-thread path, for comparison.
const FARW = Q.get('farw') !== '0' && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && 'transferToImageBitmap' in OffscreenCanvas.prototype;
const workers = [], wcalls = new Map(); let wid = 0;
if (FARW) for (let k = 0; k < (isMobile ? 2 : Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 2))); k++) {
  const w = new Worker(new URL('./areaworker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }) => { const c = wcalls.get(data.id); if (!c) return; wcalls.delete(data.id); if (data.err) c.no(new Error(data.err)); else c.ok(data.res); };
  workers.push(w);
}
const abs = (u) => new URL(u, location.href).href;
const work = (a, op, args) => new Promise((ok, no) => { const id = ++wid; wcalls.set(id, { ok, no }); workers[AREAS.indexOf(a) % workers.length].postMessage({ id, op, ...args }); });
// Texture level for an area: level L is the full image halved L times, i.e. the mip the GPU itself samples where one texel spans
// 2^L screen pixels or more. Anisotropic filtering picks its mip from the pixel's short axis, which on the ground is never shorter
// than d / f (d: distance to the area's nearest point, f: focal length in pixels); one level finer than that leaves margin for
// slopes and the 2×2 derivative quads. So what the GPU samples is the same either way, without holding mips it never reads.
const ATLAS_S = isMobile ? 0.5 : 1;   // phones: ~4 m a pixel (a quarter of the video memory); this ground is only seen past ~1 km
const areaReach = (a) => { const b = a.bounds, c = camera.position; const dx = Math.max(b.minX - c.x, 0, c.x - b.maxX), dy = Math.max(b.minY + c.z, 0, -c.z - b.maxY), dz = Math.max(0, c.y - 650, -40 - c.y); return Math.hypot(dx, dy, dz); };
const texLevel = (a, dens) => THREE.MathUtils.clamp(Math.floor(Math.log2(Math.max(1e-6, (areaReach(a) * dens) / px.f))) - 1, 0, 9);
const atlasDens = (a) => (256 / 500) * ATLAS_S, maskDens = (a, W) => W / (a.bounds.maxX - a.bounds.minX);
const MASK0 = [0, 255].map((v) => { const t = new THREE.DataTexture(new Uint8Array([v]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType); t.needsUpdate = true; return t; });
function maskTex(M, prev) {   // a mask level as an R8 texture (an all-land or all-sea area: one shared texel)
  if (M.uniform != null) return MASK0[M.uniform > 127 ? 1 : 0];
  const t = prev || new THREE.DataTexture(null, 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  if (prev) prev.dispose();   // (a new size needs new storage)
  t.image = { data: M.r, width: M.W, height: M.H };
  t.unpackAlignment = 1; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  t.userData.px = (M.W * M.H) / 4; t.userData.L = M.L;
  return t;
}
function atlasTex(A, prev) {
  const t = prev || new THREE.Texture();
  if (prev) { prev.dispose(); prev.image?.close?.(); }
  t.image = A.bitmap; t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.userData.px = A.W * A.H; t.userData.L = A.L; t.needsUpdate = true;
  return t;
}
// uploads wait their turn: at most ~6 Mpx of new textures a frame (a big atlas or mask is several ms of driver time each)
const uploads = [];
const upload = (fn, px) => new Promise((ok) => uploads.push({ fn, px, ok }));
function pumpUploads() {
  let budget = isMobile ? 3e6 : 6e6;
  while (uploads.length && budget > 0) { const u = uploads.shift(); budget -= u.px; u.ok(u.fn()); }
}
const geo = (o, keep) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(o.pos, 3));
  if (keep.includes('normal')) g.setAttribute('normal', new THREE.BufferAttribute(o.nor, 3));
  if (keep.includes('uv')) g.setAttribute('uv', new THREE.BufferAttribute(o.uv, 2));
  if (keep.includes('color')) g.setAttribute('color', new THREE.BufferAttribute(o.col, 3, true));
  g.setAttribute('aTile', new THREE.BufferAttribute(o.tile, 1));
  g.setIndex(new THREE.BufferAttribute(o.index, 1));
  if (o.groups) { g.addGroup(0, o.groups[0], 0); g.addGroup(o.groups[0], o.groups[1], 1); }
  g.computeBoundingSphere();
  return g;
};
async function baseW(a) {
  const { minX, minY, maxX, maxY } = a.bounds;
  const mUrl = abs(url(a, 'water.png'));
  const M = await work(a, 'mask', { url: mUrl, L: 0 });   // (level 0 is cheap to ask for: the first answer decodes the image anyway)
  const L0 = texLevel(a, maskDens(a, M.W));
  const M2 = M.uniform == null && L0 > 0 ? await work(a, 'mask', { url: mUrl, L: L0 }) : M;
  a.wet = { g: M.wet.g, gw: M.wet.gw, gh: M.wet.gh, sx: M.W / (maxX - minX) / 16, sy: M.H / (maxY - minY) / 16 };
  a.maskW = M.W; a.mUrl = mUrl;
  a.mask = await upload(() => { const t = maskTex(M2); if (t.image.data) renderer.initTexture(t); return t; }, M2.uniform == null ? M2.W * M2.H / 4 : 0);
  if (a.stats.water !== 0) {
    const water = new THREE.Mesh(new THREE.PlaneGeometry(maxX - minX, maxY - minY, 1, 1).rotateX(-Math.PI / 2), waterMaterial(a.mask));
    water.position.set((minX + maxX) / 2, a.waterY, -(minY + maxY) / 2);
    water.receiveShadow = true;
    a.waterMesh = water; scene.add(still(water));
  }
  const baseP = loader.loadAsync(url(a, 'base.glb')).then((g) => { g.scene.traverse((o) => { if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }); }); return g.scene; }).catch(() => null);
  try {
    if (a.far) {
      const ni = Math.max(...a.tiles.map((t) => t.i)) + 1, nj = Math.max(...a.tiles.map((t) => t.j)) + 1;
      if (ni * nj > 64) throw new Error(`${a.area}: ${ni}×${nj} tiles, the far flags hold 64`);
      const L = texLevel(a, atlasDens(a));
      const R = await work(a, 'far', { url: abs(url(a, 'far.glb')), area: a.area, bounds: a.bounds, ni, S: ATLAS_S, L, maskUrl: mUrl, valid: a.tiles.map((t) => `${t.i}_${t.j}`) });
      await upload(() => addFar(a, R, ni), R.atlas ? R.atlas.W * R.atlas.H : 0);
    }
  } finally {
    const b = await baseP; if (b) scene.add(still(b));
    country.reveal(a);
  }
}
function addFar(a, R, ni) {
  const H = { t: flags(), b: flags(), ni };
  const add = (g, mat, name, U) => { const mesh = new THREE.Mesh(g, mat);
    mesh.customDepthMaterial = hideable(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), U);
    mesh.userData.hideU = U;
    mesh.name = name; mesh.receiveShadow = true; mesh.castShadow = true; bigCaster(mesh); mesh.userData.farMerged = true; scene.add(still(mesh)); return mesh; };
  if (R.t) {
    const tex = atlasTex(R.atlas); renderer.initTexture(tex); a.atlas = tex;
    const ftm = add(geo(R.t, ['normal', 'uv']), [hideable(terrainMaterial(tex, a.mask, a.bounds, false, false, night.lightU(a)), H.t), hideable(terrainMaterial(tex, a.mask, a.bounds, false, true, night.lightU(a)), H.t)], `ft_${a.area}`, H.t);
    ftm.renderOrder = LEGACY ? 0 : 1;
  }
  if (BATCH) { for (const k of ['b', 'x']) if (R[k]) batchAppend(a, k, R[k]); }
  else {
    if (R.b) add(geo(R.b, ['color']), hideable(farBuildingMaterial(), H.b), `fb_${a.area}`, H.b);
    if (R.x) add(geo(R.x, ['color']), hideable(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }), H.b), `fx_${a.area}`, H.b);
  }
  a.farHide = H;
  for (const t of tiles) if (t.a === a) showFar(t);
}
// ─── far blocks and bridges, batched across areas ───
// Each area used to draw its far blocks and its bridges as two meshes of their own, each with its own material: from high up that
// was ~700 draws, each re-sending the whole light/shadow/fog uniform set. Now they go into a few dozen shared meshes (one per
// 2×2 block of areas and kind) with one material for all, and a tile's "my own buildings are in" flag lives in one small texture
// (a texel per tile, read in the vertex shader) instead of per-area uniform arrays. Same triangles, same shading. (2×2 areas a
// batch: bigger ones cost the shadow cascades triangles they then cull per pixel.)
// ?batch=0: one mesh per area as before.
const BATCH = Q.get('batch') !== '0';
let hideTex = null, hideDirty = false;
const hideT = () => hideTex || (hideTex = (() => {
  const W = 256, H = Math.ceil(tiles.length / W), t = new THREE.DataTexture(new Uint8Array(W * H * 2), W, H, THREE.RGFormat, THREE.UnsignedByteType);
  t.unpackAlignment = 1; t.needsUpdate = true; return t;
})());
const hideTU = { value: null };
function hideGlobal(mat, ch) {   // collapse the vertices of tiles whose flag (texel channel ch) is set
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  hideTU.value = hideT();
  mat.onBeforeCompile = (s, r) => {
    prev.call(mat, s, r); s.uniforms.uHideT = hideTU;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aGid; uniform sampler2D uHideT;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n{ int g = int(aGid + .5); if (texelFetch(uHideT, ivec2(g & 255, g >> 8), 0).${ch} > .5) transformed = vec3(0.); }`);
  };
  mat.customProgramCacheKey = () => key + '-hideT' + ch;
  return mat;
}
let batchMats = null;
const batchMat = () => batchMats || (batchMats = {
  b: hideGlobal(farBuildingMaterial(), 'g'), x: hideGlobal(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }), 'g'),
  depth: hideGlobal(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), 'g'),
});
const batches = new Map();
const _bb = new THREE.Box3(), _bs = new THREE.Sphere();
function batchAppend(a, kind, o) {
  const a0 = AREAS[0].bounds, cw = a0.maxX - a0.minX, ch = a0.maxY - a0.minY;
  const key = `${kind}${Math.floor(Math.round((a.bounds.minX - a0.minX) / cw) / 2)},${Math.floor(Math.round((a.bounds.minY - a0.minY) / ch) / 2)}`;
  let B = batches.get(key);
  const nv = o.pos.length / 3, ni = o.index.length;
  const ni_ = Math.max(...a.tiles.map((q) => q.i)) + 1, gids = new Uint16Array(nv), base = a.tl[0].gid, H = new Map(a.tl.map((t) => [t.t.i + t.t.j * ni_, t.gid]));
  for (let k = 0; k < nv; k++) gids[k] = H.get(o.tile[k]) ?? base;
  const make = (cv, ci) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cv * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(cv * 3), 3, true));
    g.setAttribute('aGid', new THREE.BufferAttribute(new Uint16Array(cv), 1));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(ci), 1));
    g.userData.ver = 0;
    return g;
  };
  if (!B) {
    const M = batchMat(), mesh = new THREE.Mesh(make(Math.max(nv * 6, 1 << 16), Math.max(ni * 6, 1 << 17)), RUNS ? [M[kind]] : M[kind]);
    mesh.customDepthMaterial = M.depth; mesh.userData.hideT = { tex: hideTU, ch: 'g' };
    mesh.name = `f${kind}_batch_${key}`; mesh.receiveShadow = true; mesh.castShadow = true; bigCaster(mesh); mesh.userData.farMerged = true;
    B = { mesh, nv: 0, ni: 0, box: new THREE.Box3(), runs: [] }; batches.set(key, B);
    scene.add(still(mesh));
  }
  let g = B.mesh.geometry;
  if (B.nv + nv > g.attributes.position.count || B.ni + ni > g.index.count) {   // grow ×2 (amortised: a batch is re-sent a few times in all)
    const n = make(Math.max((B.nv + nv) * 2, g.attributes.position.count * 2), Math.max((B.ni + ni) * 2, g.index.count * 2));
    for (const k of ['position', 'color', 'aGid']) n.attributes[k].array.set(g.attributes[k].array.subarray(0, B.nv * g.attributes[k].itemSize));
    n.index.array.set(g.index.array.subarray(0, B.ni));
    n.userData.ver = g.userData.ver + 1;
    g.dispose(); B.mesh.geometry = g = n;
  } else {
    for (const k of ['position', 'color', 'aGid']) { const at = g.attributes[k]; at.addUpdateRange(B.nv * at.itemSize, nv * at.itemSize); }
    g.index.addUpdateRange(B.ni, ni);
    g.userData.ver++;
  }
  g.attributes.position.array.set(o.pos, B.nv * 3); g.attributes.color.array.set(o.col, B.nv * 3); g.attributes.aGid.array.set(gids, B.nv);
  const ix = g.index.array; for (let k = 0; k < ni; k++) ix[B.ni + k] = o.index[k] + B.nv;
  { // runs of consecutive triangles that belong to one tile (the merge keeps each tile's triangles together)
    let r = null;
    for (let k = 0; k < ni; k += 3) { const gid = gids[o.index[k]]; if (r && r.gid === gid) r.count += 3; else B.runs.push((r = { gid, start: B.ni + k, count: 3 })); }
    runsDirty = true;
  }
  for (const k of ['position', 'color', 'aGid']) g.attributes[k].needsUpdate = true;
  g.index.needsUpdate = true;
  B.nv += nv; B.ni += ni; g.setDrawRange(0, B.ni);
  B.box.union(_bb.setFromArray(o.pos)); g.boundingBox = B.box.clone(); g.boundingSphere = B.box.getBoundingSphere(_bs).clone();
  g.boundsTree = undefined;   // (measure/drive rebuild their BVH from the grown geometry)
}
// Hidden runs left out of the draw (?runs=0: off): a far block whose tile has its real buildings in is collapsed by the vertex
// shader, but its vertices were still fetched and shaded, every frame, for every tile around the view. Each batch now draws only
// its runs of tiles still showing a far block (a few ranges each); the collapse stays for anything in between.
const RUNS = Q.get('runs') !== '0';
let runsDirty = false;
function regroup() {
  runsDirty = false;
  const H = hideT().image.data;
  for (const B of batches.values()) {
    const g = B.mesh.geometry; g.clearGroups();
    let cur = null;
    for (const r of B.runs) {
      if (H[r.gid * 2 + 1]) { cur = null; continue; }
      if (cur && cur.start + cur.count === r.start) cur.count += r.count; else { g.addGroup(r.start, r.count, 0); cur = g.groups[g.groups.length - 1]; }
    }
    B.mesh.visible = g.groups.length > 0;
  }
}
// texture levels follow the camera: finer as it comes closer (at once), coarser when it has moved well away (frees video memory)
let relevelN = 0;
function relevel() {
  if (!workers.length || relevelN > 1) return;
  const order = [];
  for (const a of AREAS) {
    if (a.atlas && !a.lvBusy) { const need = texLevel(a, atlasDens(a)), cur = a.atlas.userData.L; if (need < cur || need >= cur + 2) order.push([need < cur ? need - cur : 1, a, 'atlas', need]); }
    if (a.mask && a.mask.image?.data && a.mask.userData.L != null && !a.lvBusy) { const need = texLevel(a, maskDens(a, a.maskW)), cur = a.mask.userData.L; if (need < cur || need >= cur + 2) order.push([need < cur ? need - cur : 1, a, 'mask', need]); }
  }
  order.sort((p, q) => p[0] - q[0] || areaReach(p[1]) - areaReach(q[1]));
  for (const [, a, kind, L] of order) {
    if (relevelN > 1) break;
    if (a.lvBusy) continue;
    a.lvBusy = true; relevelN++;
    const done = () => { a.lvBusy = false; relevelN--; };
    if (kind === 'atlas') work(a, 'atlas', { url: abs(url(a, 'far.glb')), S: ATLAS_S, L }).then((R) => upload(() => { atlasTex(R.atlas, a.atlas); renderer.initTexture(a.atlas); invalidate(); }, R.atlas.W * R.atlas.H)).catch((e) => console.warn('atlas level', a.area, e.message)).finally(done);
    else work(a, 'mask', { url: a.mUrl, L }).then((M) => upload(() => { maskTex(M, a.mask); renderer.initTexture(a.mask); invalidate(); }, M.W * M.H / 4)).catch((e) => console.warn('mask level', a.area, e.message)).finally(done);
  }
}
window.__levels = () => AREAS.filter((a) => a.atlas).map((a) => `${a.area}:${a.atlas.userData.L}/${a.mask?.userData?.L ?? 'u'}`);
function base(a) {
  if (a.base) return a.base;
  if (workers.length) return (a.base = baseW(a).catch((e) => { console.warn('area worker', a.area, e.message); if (a.waterMesh) { scene.remove(a.waterMesh); a.waterMesh = null; } a.base = null; return baseOld(a); }));
  return baseOld(a);
}
function baseOld(a) {
  if (a.base) return a.base;
  return (a.base = (async () => {
    a.mask = await loadMask(url(a, 'water.png'));
    const { minX, minY, maxX, maxY } = a.bounds;
    if (a.stats.water !== 0) {
      const water = new THREE.Mesh(new THREE.PlaneGeometry(maxX - minX, maxY - minY, 1, 1).rotateX(-Math.PI / 2), waterMaterial(a.mask));
      water.position.set((minX + maxX) / 2, a.waterY, -(minY + maxY) / 2);
      water.receiveShadow = true;
      scene.add(still(water));
    }
    const baseP = loader.loadAsync(url(a, 'base.glb')).then((g) => { g.scene.traverse((o) => { if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }); }); return g.scene; }).catch(() => null);
    try {
      if (a.far) {
        const g = await loader.loadAsync(url(a, 'far.glb'));
        mergeFar(a, g.scene);
      }
    } finally {   // the base goes in with the far ground, not before it: until then the country's satellite placeholder stands in
      const b = await baseP; if (b) scene.add(still(b));
      country.reveal(a);
    }
  })());
}
// near the view an area also gets its trees, parked cars and street lamps
function wake(a) {
  if (a.ready) return a.ready;
  return (a.ready = (async () => {
    await base(a);
    const get = (f) => fetch(url(a, f)).then((r) => (r.ok ? r.arrayBuffer() : new ArrayBuffer(0)));
    get('trees.bin').then(addTrees); get('cars.bin').then(addCars); night.load(a).then(() => addLamps(a));
  })());
}

const tiles = AREAS.flatMap((a) => a.tiles.map((t) => ({ a, t, b: t.bounds, state: 0, mode: null, obj: null, bal: null })));
tiles.forEach((t, k) => { t.gid = k; });   // (the far batches' hide texture: a texel per tile)   // state 0 idle, 1 loading, 2 shown; mode 'full' (own ground) or 'mid' (buildings over the far ground)
for (const t of tiles) tileAt.set(`${t.a.area}:${t.t.i}_${t.t.j}`, t);
for (const a of AREAS) { a.tl = tiles.filter((t) => t.a === a); a.busy = true; }   // (busy: stream visits it once at least)
// tiles that arrived before the landmark table: restyle them now
lmReady.then(() => { for (const t of tiles) t.obj?.traverse((o) => { if (o.isMesh && o.name.startsWith('buildings')) restyle(o); }); try { invalidate(); } catch { /* not yet: the first frame draws it */ } });
const areaDist = (a) => rectDist([a.bounds.minX, a.bounds.minY, a.bounds.maxX, a.bounds.maxY], controls.target.x, -controls.target.z);
let farReady = null;   // started once the camera is placed: nearest area first, the loading screen waits only for the one under the view
const startFar = () => { const order = [...AREAS].sort((p, q) => areaDist(p) - areaDist(q)); farReady = base(order[0]).catch((e) => console.error(e)); const rest = order.slice(1); for (let w = 0; w < (isMobile ? 2 : 4); w++) (async () => { while (rest.length) await base(rest.shift()).catch((e) => console.error(e)); })(); };   // (a few at a time: from 100 km up all 200-odd areas are in view at once)
// a tile's far ground hides under its own full ground; its far blocks hide once its real buildings are in
const showFar = (t) => { const H = t.a.farHide; if (!H) return; const k = t.t.i + t.t.j * H.ni;
  H.t.value[k >> 2].setComponent(k & 3, t.state === 2 && t.mode === 'full' ? 1 : 0); H.b.value[k >> 2].setComponent(k & 3, t.state === 2 ? 1 : 0);
  if (BATCH) { const d = hideT().image.data; d[t.gid * 2] = t.state === 2 && t.mode === 'full' ? 255 : 0; d[t.gid * 2 + 1] = t.state === 2 ? 255 : 0; hideDirty = true; } };
function adopt(tile, gltf, mode) {
  const { a } = tile, strip = [];
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    if (mode === 'mid' && o.name.startsWith('terrain')) { strip.push(o); return; }
    if (o.name.startsWith('buildings')) {
      const g = o.geometry;
      if (!g.attributes._info || !g.attributes._style) throw new Error(`stale tile ${o.name}`);
      g.setAttribute('surf', g.attributes.uv); g.deleteAttribute('uv');
      g.setAttribute('aInfo', g.attributes._info); g.deleteAttribute('_info');
      g.setAttribute('aStyle', g.attributes._style); g.deleteAttribute('_style');
      if (g.attributes._gene) { g.setAttribute('aGene', g.attributes._gene); g.deleteAttribute('_gene'); }   // façade genome (pipeline/lib/genome.mjs); absent = old façades
      o.material = matBuildings;
      o.castShadow = o.receiveShadow = true; bigCaster(o);
      restyle(o);   // landmarks the generic rules drew as houses: palatial window grid, known colours (src/lmdetail.js)
    } else if (o.name.startsWith('terrain')) {
      const map = o.material.map;
      map.anisotropy = maxAniso; map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping; map.needsUpdate = true;   // glTF defaults to REPEAT: tile edges bled the opposite edge in
      o.updateWorldMatrix(true, false); splitWet(o.geometry, a, o.matrixWorld);
      o.material = [terrainMaterial(map, a.mask, a.bounds, !!a.surf, false, night.lightU(a)), terrainMaterial(map, a.mask, a.bounds, !!a.surf, true, night.lightU(a))]; o.renderOrder = LEGACY ? 0 : 1;
      o.receiveShadow = true; o.castShadow = true; bigCaster(o);   // hills shade the valleys at a low sun (back faces only: no acne)
    }
  });
  // a mid-distance tile keeps only its buildings: the ground there is the far level's (its 0.5 m texture would cost ~4 MB of
  // video memory per tile for a few hundred pixels on screen)
  for (const o of strip) { o.parent.remove(o); o.geometry.dispose(); o.material.map?.image?.close?.(); o.material.map?.dispose(); o.material.dispose(); }
  return gltf.scene;
}
function dispose(tile) {
  for (const o of [tile.obj, tile.bal]) {
    if (!o) continue;
    scene.remove(o);
    o.traverse((m) => {
      if (m.isInstancedMesh) { m.dispose(); return; }
      if (!m.isMesh) return;
      m.geometry.dispose();
      freeMat(m.material);
    });
  }
  const i = balconyChunks.indexOf(tile.bal); if (i >= 0) balconyChunks.splice(i, 1);
  dropDetail(tile);
  tile.obj = tile.bal = null; tile.state = 0; tile.mode = null; showFar(tile);
}
// Sub-pixel parts (?subtri=0.35 to test; off by default). A tile's building triangles come back from a worker grouped into parts
// (a chimney, a trim, a carving: welded by position and surface kind) with the small parts last, largest first. Each frame a
// tile draws only the parts whose size spans at least SUBTRI pixels at its nearest point. Tested 2026-11-29 (8 km up, night):
// 0.35 px leaves out 13 % of the triangles but ~80 pixels of 717k change by >32/255 (a trim in front of a lit window), so it
// stays off until its GPU saving on a real device is known and it is judged invisible.
const SUBTRI = +Q.get('subtri') || 0;
const subParts = []; window.__parts = subParts;   // (checks)
async function orderParts(tile, obj) {
  const ms = [], out = []; obj.traverse((o) => { if (o.isMesh && o.name.startsWith('buildings') && o.geometry.index && o.geometry.attributes.aStyle) ms.push(o); });
  for (const o of ms) {
    try {
      const g = o.geometry, P = g.attributes.position;
      o.updateWorldMatrix(true, false);
      const sc = new THREE.Vector3(); o.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
      const unit = P.normalized ? (P.array instanceof Int16Array ? 32767 : P.array instanceof Uint16Array ? 65535 : P.array instanceof Int8Array ? 127 : 255) : 1;
      const St = g.attributes.aStyle;
      const r = await work(tile.a, 'order', { pos: P.array, ps: P.isInterleavedBufferAttribute ? P.data.stride : 3, po: P.offset || 0,
        style: St.array, ss: St.isInterleavedBufferAttribute ? St.data.stride : 4, so: St.offset || 0, index: g.index.array, k: Math.max(sc.x, sc.y, sc.z) / unit });
      g.setIndex(new THREE.BufferAttribute(r.index, 1));
      out.push({ mesh: o, obj, tile, sz: r.sz, nBig: r.nBig, n: -1 });
    } catch (e) { console.warn('parts', e?.message || e); }
  }
  return out;
}
function subDraw() {   // every frame: how much of each tile's parts list is worth a pixel from here
  let w = 0;
  for (const e of subParts) {
    if (e.obj.parent !== scene) continue;   // (gone: its tile was dropped or replaced)
    subParts[w++] = e;
    const thr = (SUBTRI * camDist(e.tile.b)) / px.f, sz = e.sz;
    let a = 0, b = sz.length; while (a < b) { const m = (a + b) >> 1; if (sz[m] >= thr) a = m + 1; else b = m; }
    const n = (e.nBig + a) * 3;
    if (n !== e.n) { e.n = n; e.mesh.geometry.setDrawRange(0, n); }
  }
  subParts.length = w;
}
// any other view (line of sight, sun analysis, the sky bake, photo cameras) draws every part: the ranges are the main camera's
{ const r0 = renderer.render.bind(renderer);
  renderer.render = (sc, cam) => {
    if (cam === camera || !subParts.length) return r0(sc, cam);
    for (const e of subParts) e.mesh.geometry.setDrawRange(0, Infinity);
    try { return r0(sc, cam); } finally { for (const e of subParts) e.mesh.geometry.setDrawRange(0, e.n); }
  };
}
async function load(tile, mode) {
  const upgrade = tile.state === 2;   // mid → full: the mid copy stays on screen until the full one is in
  tile.state = upgrade ? 2 : 1; tile.loading = mode; const gen = (tile.gen = (tile.gen || 0) + 1);
  const drop = (o) => o.traverse((m) => { if (m.isMesh) { m.geometry.dispose(); freeMat(m.material); } });
  try {
    await wake(tile.a);
    const gltf = await loader.loadAsync(url(tile.a, tile.t.file));
    if (tile.gen !== gen || tile.state === 0) { drop(gltf.scene); return; }   // dropped or superseded while in flight
    const obj = adopt(tile, gltf, mode);
    // its ground image goes to the GPU in the upload queue's turn (a 0.5 m tile ground is 4 MB: several ms of driver time)
    const texs = new Set(); obj.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m.map?.image) texs.add(m.map); });
    if (texs.size) await upload(() => { for (const t of texs) renderer.initTexture(t); }, [...texs].reduce((n, t) => n + t.image.width * t.image.height, 0));
    if (tile.gen !== gen || tile.state === 0) { drop(obj); return; }   // (dropped while it waited its turn)
    const parts = SUBTRI && workers.length ? await orderParts(tile, obj) : null;
    if (tile.gen !== gen || tile.state === 0) { drop(obj); return; }
    if (WARMADD) { await warm(obj); obj.userData.warmed = true; if (tile.gen !== gen || tile.state === 0) { drop(obj); return; } }
    if (tile.obj) { scene.remove(tile.obj); drop(tile.obj); }
    tile.obj = obj; scene.add(still(obj));
    if (parts) { subParts.push(...parts); subDraw(); }
    tile.state = 2; tile.mode = mode; showFar(tile);
  } catch (e) { console.error(e); if (tile.gen === gen && !upgrade) tile.state = 0; tile.failed = (tile.failed || 0) + 1; }
  finally { if (tile.gen === gen) tile.loading = null; }
}
// full → mid when the view moves away: drop the ground and its texture, keep the buildings
function downgrade(tile) {
  const strip = []; tile.obj.traverse((o) => { if (o.isMesh && o.name.startsWith('terrain')) strip.push(o); });
  for (const o of strip) { o.parent.remove(o); o.geometry.dispose(); freeMat(o.material); }
  tile.mode = 'mid'; showFar(tile); invalidate(true);
}
// façade relief (cornices, string courses, cunhais) and balconies: separate files per tile, only within ~900 m of the camera
function dropDetail(t) { if (t.detail) { scene.remove(t.detail); t.detail.traverse((m) => m.isMesh && m.geometry.dispose()); } t.detail = null; t.dstate = 0; }
let DR = 900;   // façade relief and balconies: set per frame from the camera height (see stream)
function detail(t, d) {
  if (t.state !== 2) return;   // (first: this runs for all 20,000-odd tiles every stream)
  const lm = lmFile(t.a.area, t.t.i, t.t.j);   // landmark stonework (window surrounds, balconies, ridge and eave tiles): same range
  if (!(t.t.detail || t.t.balconies || lm)) return;
  if (!ready || inflight > 1) { if (d > DR + 400 && t.dstate) dropDetail(t); return; }   // near-only detail waits until the city is on screen and its tiles are in
  if (d > DR + 400) { if (t.dstate) dropDetail(t); return; }
  if (d > DR || t.dstate || (t.dfail || 0) >= 3) return;   // (three failed fetches: given up on, until a photo asks again)
  t.dstate = 1; const gen = t.gen, req = (t.dreq = (t.dreq || 0) + 1);
  Promise.all([t.t.detail ? loader.loadAsync(url(t.a, t.t.detail)) : null,
    t.t.balconies && !t.bal ? fetch(url(t.a, t.t.balconies)).then(ok).then((r) => r.arrayBuffer()) : null,
    lm ? loader.loadAsync(lm).catch(() => null) : null]).then(([g, bal, lg]) => {
    if (t.dreq !== req || t.dstate !== 1 || t.gen !== gen || t.state !== 2) {
      for (const x of [g, lg]) x?.scene.traverse((m) => m.isMesh && m.geometry.dispose());
      // the tile was swapped under it (mid → full reloads it): ask again for the new copy. Leaving dstate at 1 here used to strand
      // the tile without its relief for good, and photo mode waited on it forever
      if (t.dreq === req && t.dstate === 1) t.dstate = 0;
      return;
    }
    if (lg) { lg.scene.traverse((m) => { if (m.isMesh) { m.material = matDetail; m.receiveShadow = true; m.castShadow = !isMobile; } }); if (g) g.scene.add(lg.scene); else g = lg; }
    if (g) { g.scene.traverse((m) => { if (m.isMesh && m.material !== matDetail) { m.material = matDetail; m.receiveShadow = true; } }); t.detail = g.scene; scene.add(still(g.scene)); }
    if (bal && !t.bal) { t.bal = balconies(bal); scene.add(still(t.bal)); balconyChunks.push(t.bal); }
    t.dstate = 2;
  }).catch((e) => { if (t.dreq === req && t.dstate === 1) { t.dstate = 0; t.dfail = (t.dfail || 0) + 1; console.warn('relief', t.a.area, t.t.i, t.t.j, e?.message || e); } });
}
// keep the tiles near the view loaded, nearest first; let go of those well outside it
// tiles with their own 0.5 m ground (4 MB of video memory each). Phones keep fewer: past ~1 km a phone pixel covers 2 m or more of
// ground, which the far ground already holds
const nearR = (dist) => isMobile ? THREE.MathUtils.clamp(dist * 0.25 + 500, 700, 1000) : THREE.MathUtils.clamp(dist * 0.4 + 600, 900, 1450);
// beyond that, out to ~3× as far, tiles keep their full buildings (window grids, roofs, colours) over the far ground; only past
// this do the plain far blocks stand in. Phones get 60 % of it.
const midR = (dist) => THREE.MathUtils.clamp(dist * 1.3 + 700, 1450, 5600) * (isMobile ? 0.6 : 1);
// Screen-space limits: a tier is worth drawing only while it holds detail a pixel can show. px.f is the focal length in pixels at
// the still pixel ratio, so d / px.f is the ground one pixel covers at distance d. The 0.5 m ground of a full tile beats the far
// ground (~2 m a texel, 4 m on phones) only while a pixel covers less than that; a full building (pitched roofs, window grids,
// exact outlines) beats its far block only while a pixel covers less than ~2.5 m (?lodpx= to tune). Bigger screens keep more.
const px = { f: 1000 }, LOD_PX = +Q.get('lodpx') || 2.5, FAST = (() => { try { return localStorage.getItem('ilisboa.fast') === '1'; } catch { return false; } })(), OLDLOD = Q.get('lodv') !== '2' && (!FAST || Q.has('lodv')), LEGACY = Q.get('lodv') === '1';   // (full detail by default, João 2026-11-27: the far blocks read too plain; ?lodv=2 = screen-space LOD test, ?lodv=1 = all as before 2026-11-27. Was: ?lodv=0 = distance LOD only, ?lodv=1 = all as before 2026-11-27)
// Sub-pixel cap (2026-11-29): past where one pixel spans SUB_PX metres (12: a whole house is a pixel or less) a tile's own buildings
// and ground draw the same pixels as the far level under them, so they are not loaded there (from 60 km up the view used to hold
// ~90 tiles, 8 M triangles, at the target alone). ?subpx=12 to test.
const SUB_PX = +Q.get('subpx') || Infinity;   // off by default: tested 2026-11-29 at 16 km, the far blocks read lighter than the real roofs (Baixa), so not invisible
const fullCap = () => OLDLOD ? px.f * SUB_PX : px.f * (isMobile ? 3.2 : 1.6), midCap = () => OLDLOD ? px.f * SUB_PX : px.f * LOD_PX;
const camDist = (b) => Math.hypot(rectDist(b, camera.position.x, -camera.position.z), Math.max(0, camera.position.y - 40));   // (−40: ground is rarely lower; errs towards detail)
const _fwd = new THREE.Vector3();
window.__stream = () => stream(true);   // for checks: stream without waiting for frames
window.__tileStats = () => tiles.reduce((o, t) => { const k = t.state === 2 ? t.mode : t.state ? 'loading' : 'idle'; o[k] = (o[k] || 0) + 1; return o; }, {});
const rectDist = (b, x, y) => Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3]));
const LOD_PIN = +new URLSearchParams(location.search).get('lod') || (BENCH ? 1 : 0);   // ?lod=1 pins it, for checks on slow test machines
let inflight = 0, lodK = LOD_PIN || 1;   // lodK scales detail distances; drops on devices that stay slow at dpr 1
function stream(force) {
  // following something: stream around where it will be in a few seconds, at a range that counts its height above the ground
  const f = chase.focus();
  const x = f ? f.x : controls.target.x, y = f ? f.y : -controls.target.z, dist = f ? f.d : camera.position.distanceTo(controls.target);
  const R = nearR(dist) * (0.75 + 0.25 * lodK), M = midR(dist) * (0.5 + 0.5 * lodK);
  DR = THREE.MathUtils.clamp(700 + camera.position.y * 0.9, 900, 2700) * lodK;   // relief and balconies reach further as the view rises
  camera.getWorldDirection(_fwd); const fl = Math.hypot(_fwd.x, _fwd.z) || 1, fx = _fwd.x / fl, fy = -_fwd.z / fl, cx = camera.position.x, cy = -camera.position.z;
  if (!OLDLOD) DR = Math.min(DR, px.f * 1.2 * lodK);   // (relief: cornices and balconies are sub-pixel past this)
  const FC = fullCap(), MC = midCap();
  // an area's trees, parked cars and lamps come with its first tile; past the tiles' reach (far views draw only the far level)
  // they are woken by distance instead, so a forest seen from afar still stands
  for (const a of AREAS) if (!a.ready && a.far && rectDist([a.bounds.minX, a.bounds.minY, a.bounds.maxX, a.bounds.maxY], x, y) <= M + 900) wake(a).catch((e) => console.error(e));   // (also where the sub-pixel cap keeps tiles away: forests must stand)
  const want = [];
  for (const a of AREAS) {
  // an area well out of reach with nothing loaded has nothing to do: skip its tiles (20,000-odd of them, every stream)
  if (!a.busy && rectDist([a.bounds.minX, a.bounds.minY, a.bounds.maxX, a.bounds.maxY], x, y) > M + 900) continue;
  let busy = false; const w0 = want.length;
  for (const t of a.tl) {
    busy ||= t.state !== 0 || !!t.detail || !!t.bal;
    const d = rectDist(t.b, x, y), dc = camDist(t.b);
    detail(t, rectDist(t.b, camera.position.x, -camera.position.z));
    if (t.state === 2 && (d > M + 900 || dc > MC * 1.2)) { dispose(t); continue; }
    if (t.state === 1 && (d > M + 900 || dc > MC * 1.2)) { t.state = 0; t.gen = (t.gen || 0) + 1; t.loading = null; continue; }
    if (t.state === 2 && t.mode === 'full' && !t.loading && (d > R + 900 || dc > FC * 1.2)) downgrade(t);
    if ((t.failed || 0) >= 3 || t.loading) continue;
    if (d <= R && dc <= FC && (t.state === 0 || (t.state === 2 && t.mode === 'mid'))) want.push([d, t, 'full']);
    else if (d <= M && dc <= MC && t.state === 0 && ((t.b[0] + t.b[2]) / 2 - cx) * fx + ((t.b[1] + t.b[3]) / 2 - cy) * fy > -400) want.push([d + 400, t, 'mid']);   // mid tiles only ahead of the camera
  }
  a.busy = busy || want.length > w0;
  }
  want.sort((p, q) => p[0] - q[0]);
  for (const [, t, mode] of want) {
    if (inflight >= (force ? 8 : 4)) break;
    inflight++; load(t, mode).finally(() => { inflight--; tick(); });
  }
  lastWant = want;
  return want.length;
}
let lastWant = [];
// what a photo still waits for: tiles wanted or loading and relief in flight, counted only where the camera can see them
const _fr = new THREE.Frustum(), _bx = new THREE.Box3(), _m4 = new THREE.Matrix4();
function photoPending() {
  stream(true);
  camera.updateMatrixWorld(); _fr.setFromProjectionMatrix(_m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const seen = (t) => { _bx.min.set(t.b[0], -60, -t.b[3]); _bx.max.set(t.b[2], 1000, -t.b[1]); return _fr.intersectsBox(_bx); };
  const wait = new Set();
  for (const [, t] of lastWant) if (seen(t)) wait.add(t);
  for (const t of tiles) if ((t.loading || t.dstate === 1) && seen(t)) wait.add(t);
  const list = [...wait].map((t) => `${t.a.area}:${t.t.i}_${t.t.j} ${t.loading ? 'tile ' + t.loading : t.dstate === 1 ? 'relief' : 'queued'}`);
  for (const a of AREAS) {   // textures still coarser than the photo's resolution asks for
    const cur = (tx) => tx?.userData?.L;
    if ((cur(a.atlas) ?? 0) > texLevel(a, atlasDens(a)) || (a.mask?.image?.data && (cur(a.mask) ?? 0) > texLevel(a, maskDens(a, a.maskW)))) list.push(`${a.area} texture level`);
  }
  relevel();
  return { n: list.length, list };
}
window.__photoPending = photoPending;
if (SHOW_STATS) window.__tiles = tiles;   // (checks)
// tiles near the view that are not on screen yet (the loading screen waits for these)
const pending = () => { const x = controls.target.x, y = -controls.target.z, R = Math.min(nearR(camera.position.distanceTo(controls.target)), 2000);
  const FC = fullCap(); return tiles.filter((t) => !(t.state === 2 && t.mode === 'full') && (t.failed || 0) < 3 && rectDist(t.b, x, y) <= R && camDist(t.b) <= FC).length; };

// trees: instanced, in chunks with three levels of detail (sculpted near 230 m, lobed to 760 m, a single lobe beyond)
const treeChunks = [], treeHi = [], treeAreas = [];
let KINDS = null;
function addTrees(buf) {
  const d = new Float32Array(buf), n = d.length / 4;
  if (!KINDS) KINDS = treeKinds();
  // chunked (per kind) so each patch of the city swaps detail by camera distance and frustum-culls on its own
  const cellsOf = (CH) => { const cells = new Map(); for (let i = 0; i < n; i++) { const kind = Math.min(3, Math.floor(d[i * 4 + 3] / 10)), k = kind + ':' + Math.floor(d[i * 4] / CH) + ',' + Math.floor(d[i * 4 + 2] / CH); if (!cells.has(k)) cells.set(k, { kind, ids: [] }); cells.get(k).ids.push(i); } return cells.values(); };
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  const place = (meshes, K, ids, mul = 1) => ids.forEach((i, j) => {
    const r = Math.sin(i * 12.9898) * 43758.5453 % 1;
    q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, r * 6.28);
    const k = d[i * 4 + 3] - Math.min(3, Math.floor(d[i * 4 + 3] / 10)) * 10;
    s.set(k * mul, k * mul * (0.9 + Math.abs(r) * 0.3), k * mul);
    m.compose(p.set(d[i * 4], d[i * 4 + 1] - 0.2, d[i * 4 + 2]), q, s);
    for (const mesh of meshes) { mesh.setMatrixAt(j, m); mesh.setColorAt(j, col.setHex(K.greens[Math.floor(Math.abs(r) * K.greens.length) % K.greens.length])); }
  });
  const fin = (mesh) => { mesh.castShadow = true; mesh.receiveShadow = true; mesh.computeBoundingSphere(); scene.add(still(mesh)); return mesh; };
  const chunks = [];
  for (const { kind, ids } of cellsOf(600)) {
    const K = KINDS[kind], near = new THREE.InstancedMesh(K.near, K.mat, ids.length), lo = new THREE.InstancedMesh(K.far, K.mat, ids.length);
    place([near, lo], K, ids); fin(near); fin(lo);
    // a few pixels across, a tree is its crown: six vertices instead of 78, on the same instance buffers
    const min = new THREE.InstancedMesh(K.min, K.mat, ids.length); min.instanceMatrix = lo.instanceMatrix; min.instanceColor = lo.instanceColor; fin(min);
    chunks.push({ near, lo, min, c: near.boundingSphere.center.clone(), r: near.boundingSphere.radius });
  }
  // a whole area seen from afar: its crowns in one draw per kind, not one per 600 m chunk (~1000 draws for the city);
  if (chunks.length) {
    // and further still, every second tree at √2 the size, then every fourth at twice: the same canopy cover in a half, a quarter of the work
    const hs = (i) => Math.abs(Math.sin(i * 78.233) * 12543.17 % 1);
    const lv = (OLDLOD ? [1] : [1, 0.5, 0.25]).map((f) => [...cellsOf(1e7)].map(({ kind, ids }) => { ids = f < 1 ? ids.filter((i) => hs(i) < f) : ids; const K = KINDS[kind], a = new THREE.InstancedMesh(K.min, K.mat, Math.max(1, ids.length)); place([a], K, ids, 1 / Math.sqrt(f)); a.count = ids.length; fin(a).castShadow = false; a.visible = false; return a; }));
    const agg = lv[0];
    const b = new THREE.Box3(); for (const a of agg) b.union(new THREE.Box3().setFromCenterAndSize(a.boundingSphere.center, new THREE.Vector3().setScalar(a.boundingSphere.radius * 2)));
    const sph = b.getBoundingSphere(new THREE.Sphere());
    const A = { lv, chunks, c: sph.center, r: sph.radius, far: false, at: -1 }; for (const t of chunks) t.area = A; treeAreas.push(A);
  }
  treeChunks.push(...chunks);
  for (const { kind, ids } of cellsOf(160)) {
    const K = KINDS[kind], hi = new THREE.InstancedMesh(K.hi, K.matHi, ids.length);
    place([hi], K, ids); fin(hi).visible = false; hi.castShadow = false;
    treeHi.push({ hi, c: hi.boundingSphere.center.clone(), r: hi.boundingSphere.radius });
  }
}
function treeKinds() {
  const paint = (g, hex) => { const c = new THREE.Color(hex); g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: g.attributes.position.count }, () => [c.r, c.g, c.b]).flat(), 3)); return g; };
  // foliage normals bend outwards from the crown centre, so a clump of lobes shades like one soft canopy
  const soften = (g, cx, cy, cz, k = 0.6) => {
    const P = g.attributes.position, N = g.attributes.normal, v = new THREE.Vector3(), n = new THREE.Vector3();
    for (let i = 0; i < P.count; i++) { v.set(P.getX(i) - cx, (P.getY(i) - cy) * 1.4, P.getZ(i) - cz).normalize(); n.fromBufferAttribute(N, i).lerp(v, k).normalize(); N.setXYZ(i, n.x, n.y, n.z); }
    return g;
  };
  // lumpy lobe: icosphere with each vertex pushed in or out (deterministic), so no two clumps share a silhouette
  const lumpy = (r, det, x, y, z, shade, seed, sy = 1) => {
    const g = new THREE.IcosahedronGeometry(r, det), P = g.attributes.position;
    for (let i = 0; i < P.count; i++) { const h = Math.sin(P.getX(i) * 7.1 + P.getY(i) * 3.7 + P.getZ(i) * 5.3 + seed * 11.3) * 43758.5453 % 1; const f = 1 + 0.17 * h; P.setXYZ(i, P.getX(i) * f, P.getY(i) * f * sy, P.getZ(i) * f); }
    g.rotateY(seed).translate(x, y, z); const ng = g.toNonIndexed(); ng.computeVertexNormals(); return paint(ng, shade);
  };
  const lobe = (r, x, y, z, shade, ry) => paint(new THREE.IcosahedronGeometry(r, 0).rotateY(ry).rotateX(ry * 0.7).translate(x, y, z).toNonIndexed(), shade);
  const limbG = (x0, y0, z0, x1, y1, z1, r0, r1, sides) => { const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1), L = a.distanceTo(b); const g = new THREE.CylinderGeometry(r1, r0, L, sides, 1, true); g.translate(0, L / 2, 0); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize())); g.translate(x0, y0, z0); return paint(g.toNonIndexed(), 0x5e4636); };
  const trunk = new THREE.CylinderGeometry(0.2, 0.34, 4.2, 5, 1, true).translate(0, 2.1, 0).toNonIndexed();
  // near (≈760 m): five lobes, ~110 triangles
  const geo = mergeGeometries([lobe(2.45, 0, 5.4, 0, 0xe6e6e6, 0), lobe(1.8, 1.35, 6.3, 0.55, 0xffffff, 0.7), lobe(1.7, -1.15, 6.1, -0.75, 0xf2f2f2, 1.3), lobe(1.6, -0.3, 5.9, 1.3, 0xeeeeee, 2.1), lobe(1.4, 0.2, 7.3, -0.2, 0xffffff, 2.9), paint(trunk, 0x5e4636)]);
  geo.computeVertexNormals(); soften(geo, 0, 6, 0, 0.45);
  // hi (≈230 m): a forked trunk and nine lumpy clumps, darker underneath, ~900 triangles
  const hi = mergeGeometries([
    limbG(0, 0, 0, 0.1, 3.4, 0, 0.36, 0.26, 7), limbG(0.1, 3.3, 0, 1.3, 5.6, 0.5, 0.2, 0.1, 5), limbG(0.1, 3.3, 0, -1.1, 5.4, -0.7, 0.19, 0.1, 5), limbG(0.1, 3.4, 0, -0.2, 6.6, 0.9, 0.18, 0.08, 5),
    lumpy(1.75, 1, 0, 5.2, 0, 0xc4c4c4, 0.3), lumpy(1.55, 1, 1.5, 5.9, 0.6, 0xe8e8e8, 1.1), lumpy(1.5, 1, -1.35, 5.7, -0.8, 0xdedede, 2.2), lumpy(1.45, 1, -0.4, 5.6, 1.5, 0xe2e2e2, 3.1),
    lumpy(1.35, 1, 0.8, 5.3, -1.4, 0xd6d6d6, 4.4), lumpy(1.4, 1, 0.3, 7.0, -0.2, 0xffffff, 5.2), lumpy(1.15, 1, -1.0, 6.8, 0.7, 0xf6f6f6, 6.0), lumpy(1.1, 1, 1.2, 6.9, 1.0, 0xfafafa, 6.9), lumpy(0.95, 1, -0.2, 8.0, 0.3, 0xffffff, 7.7),
  ]);
  soften(hi, 0, 6.2, 0, 0.55);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), matHi = mat.clone();
  leafy(mat, -1); leafy(matHi, 1);
  // far LOD: one squat lobe on a stub trunk, ~26 triangles
  const far = mergeGeometries([lobe(2.7, 0, 5.9, 0, 0xf0f0f0, 0.4).scale(1, 0.85, 1), paint(new THREE.CylinderGeometry(0.25, 0.32, 4.2, 3, 1, true).translate(0, 2.1, 0).toNonIndexed(), 0x5e4636)]);
  far.computeVertexNormals(); soften(far, 0, 5.9, 0, 0.5);
  // palms: slim ringed trunk under two layers of drooping fronds (open cones, seen from both sides)
  const palmTrunk = (sides, segs) => paint(new THREE.CylinderGeometry(0.17, 0.27, 7.4, sides, segs, true).translate(0, 3.7, 0).toNonIndexed(), 0x8a7558);
  // a star of arched, tapering blades: rises from the crown, then droops to the tip (hi: split along the rib, with a folded midrib)
  const blades = (count, len, y0, rot, fine = false) => {
    const pos = [];
    for (let f = 0; f < count; f++) {
      const a = rot + (f / count) * Math.PI * 2 + (f % 2) * 0.12, c = Math.cos(a), sn = Math.sin(a), w = 0.32 + (f % 3) * 0.06;
      const droop = 1.1 + (f % 2) * 0.5;
      const pt = (t, off) => { const y = y0 + Math.sin(t * Math.PI * 0.8) * 0.7 - t * t * droop * 1.3; const ww = w * Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5) * (1 - t * 0.85) * 1.4; return [c * len * t - sn * ww * off, y - Math.abs(off) * ww * 0.35, sn * len * t + c * ww * off]; };
      const steps = fine ? 5 : 2;
      for (let k = 0; k < steps; k++) { const t0 = k / steps, t1 = (k + 1) / steps; const A0 = pt(t0, 0), A1 = pt(t1, 0), L0 = pt(t0, -1), L1 = pt(t1, -1), R0 = pt(t0, 1), R1 = pt(t1, 1); pos.push(...A0, ...L0, ...L1, ...A0, ...L1, ...A1, ...A0, ...A1, ...R1, ...A0, ...R1, ...R0); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); return g;
  };
  const bare = (g) => { g.deleteAttribute('normal'); g.deleteAttribute('uv'); return g; };   // blades carry position + colour only
  const palm = mergeGeometries([palmTrunk(6, 2), paint(blades(11, 3.2, 7.4, 0), 0xffffff), paint(blades(7, 2.3, 7.7, 0.4), 0xe6e6e6), paint(new THREE.IcosahedronGeometry(0.5, 0).translate(0, 7.45, 0).toNonIndexed(), 0x9a8a70)].map(bare));
  palm.computeVertexNormals();
  const palmHi = mergeGeometries([palmTrunk(8, 8), paint(blades(16, 3.4, 7.4, 0, true), 0xffffff), paint(blades(10, 2.5, 7.75, 0.3, true), 0xe0e0e0), paint(new THREE.IcosahedronGeometry(0.55, 1).translate(0, 7.45, 0).toNonIndexed(), 0x9a8a70)].map(bare));
  palmHi.computeVertexNormals();
  const palmFar = mergeGeometries([palmTrunk(3, 1), paint(blades(6, 3.0, 7.4, 0), 0xffffff)].map(bare)); palmFar.computeVertexNormals();
  const palmMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true, side: THREE.DoubleSide }), palmHiMat = palmMat.clone();
  leafy(palmMat, -1, false); leafy(palmHiMat, 1, false);
  // stone pines (pinheiro-manso): tall bare trunk, flat umbrella crown
  const flat = (r, x, y, z, shade, ry, sy) => paint(new THREE.IcosahedronGeometry(r, 0).rotateY(ry).rotateX(ry * 0.6).scale(1, sy, 1).translate(x, y, z).toNonIndexed(), shade);
  const pineTrunk = (sides) => paint(new THREE.CylinderGeometry(0.22, 0.38, 6.8, sides, 1, true).translate(0, 3.4, 0).toNonIndexed(), 0x6a5240);
  const pine = mergeGeometries([pineTrunk(5), flat(3.4, 0, 7.6, 0, 0xe4e4e4, 0.3, 0.42), flat(2.4, 1.2, 8.2, 0.6, 0xffffff, 1.1, 0.4), flat(2.2, -1.3, 8.0, -0.5, 0xf2f2f2, 2.0, 0.42)]);
  pine.computeVertexNormals(); soften(pine, 0, 7.8, 0, 0.4);
  const pineHi = mergeGeometries([limbG(0, 0, 0, 0.3, 6.0, 0.1, 0.4, 0.26, 7), limbG(0.3, 5.8, 0.1, 1.8, 7.6, 0.6, 0.17, 0.09, 5), limbG(0.3, 5.8, 0.1, -1.6, 7.5, -0.6, 0.17, 0.09, 5), limbG(0.3, 5.9, 0.1, 0.0, 7.7, -1.7, 0.15, 0.08, 5),
    lumpy(2.2, 1, 0, 7.8, 0, 0xd0d0d0, 0.5, 0.45), lumpy(1.9, 1, 1.9, 8.1, 0.6, 0xf0f0f0, 1.5, 0.42), lumpy(1.8, 1, -1.8, 8.0, -0.6, 0xe6e6e6, 2.5, 0.42), lumpy(1.7, 1, 0.2, 8.1, -1.9, 0xeaeaea, 3.5, 0.42), lumpy(1.6, 1, -0.4, 8.4, 1.8, 0xffffff, 4.5, 0.4), lumpy(1.3, 1, 0.5, 8.7, 0.3, 0xffffff, 5.5, 0.4)]);
  soften(pineHi, 0, 8, 0, 0.5);
  const pineFar = mergeGeometries([pineTrunk(3), flat(3.6, 0, 7.8, 0, 0xf0f0f0, 0.3, 0.45)]); pineFar.computeVertexNormals(); soften(pineFar, 0, 7.8, 0, 0.4);
  // Mediterranean cypresses (Prazeres, Alto de São João, the Estrela gardens): a tall dark spindle on a stub of trunk
  const spindle = (r, y, sy, shade, ry) => paint(new THREE.IcosahedronGeometry(r, 0).rotateY(ry).scale(1, sy, 1).translate(0, y, 0).toNonIndexed(), shade);
  const cyTrunk = (sides) => paint(new THREE.CylinderGeometry(0.14, 0.22, 1.8, sides, 1, true).translate(0, 0.9, 0).toNonIndexed(), 0x5a4434);
  const cypress = mergeGeometries([cyTrunk(4), spindle(1.25, 5.2, 3.4, 0xe0e0e0, 0), spindle(0.9, 9.2, 3.2, 0xffffff, 1.2)]);
  cypress.computeVertexNormals(); soften(cypress, 0, 7, 0, 0.35);
  const cypressHi = mergeGeometries([cyTrunk(6), lumpy(1.2, 1, 0, 4.6, 0, 0xcfcfcf, 0.4, 2.6), lumpy(1.05, 1, 0.08, 7.4, 0.05, 0xebebeb, 1.4, 2.6), lumpy(0.75, 1, 0, 10.3, 0, 0xffffff, 2.4, 2.8), lumpy(0.4, 1, 0, 12.4, 0, 0xffffff, 3.3, 2.5)]);
  soften(cypressHi, 0, 7, 0, 0.4);
  const cypressFar = mergeGeometries([cyTrunk(3), spindle(1.2, 6.5, 5, 0xf0f0f0, 0.3)]); cypressFar.computeVertexNormals(); soften(cypressFar, 0, 6.5, 0, 0.35);
  // the crown alone, as an indexed octahedron the size of the far lobe (normals bent out like soften), for trees a few pixels across
  const crown = (r, y, ry, shade = 0xf0f0f0) => {
    r *= 1.25; ry *= 1.25;   // a diamond covers 2r² where the lobes' round crown covers πr²: same canopy from afar
    const P = [r, y, 0, -r, y, 0, 0, y + ry, 0, 0, y - ry, 0, 0, y, r, 0, y, -r], N = [], C = [], c = new THREE.Color(shade), v = new THREE.Vector3();
    for (let i = 0; i < 6; i++) { v.set(P[i * 3], (P[i * 3 + 1] - y) * 1.4, P[i * 3 + 2]).normalize(); N.push(v.x, v.y, v.z); C.push(c.r, c.g, c.b); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    g.setIndex([0, 2, 4, 4, 2, 1, 1, 2, 5, 5, 2, 0, 4, 3, 0, 1, 3, 4, 5, 3, 1, 0, 3, 5]); return g;
  };
  return [
    { hi, near: geo, far, min: crown(2.7, 5.9, 2.3), mat, matHi, greens: [0x5f8744, 0x6c9450, 0x527a3d, 0x779e58, 0x5c8750] },
    { hi: palmHi, near: palm, far: palmFar, min: crown(2.8, 7.0, 0.9), mat: palmMat, matHi: palmHiMat, greens: [0x4f7134, 0x5b7c3b, 0x48682f] },
    { hi: pineHi, near: pine, far: pineFar, min: crown(3.6, 7.8, 1.6), mat, matHi, greens: [0x4f6f3c, 0x5a7a44, 0x466536] },
    { hi: cypressHi, near: cypress, far: cypressFar, min: crown(1.2, 6.5, 6.0), mat, matHi, greens: [0x3d5a30, 0x456337, 0x37512b] },
  ];
}
// foliage shading: leaf clumps (3D value noise in world space, faded out with distance so it never shimmers).
// Each tree is drawn by exactly one of the sculpted (sel +1) or lobed (sel -1) meshes, decided per instance by its distance.
const treeU = { uCamP: { value: new THREE.Vector3() }, uHiR: { value: 230 } };
function leafy(mat, sel, noise = true) {
  mat.onBeforeCompile = (s) => {
    s.uniforms.uCamP = treeU.uCamP; s.uniforms.uHiR = treeU.uHiR;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLeafW;\nuniform vec3 uCamP;\nuniform float uHiR;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
{ vec3 io = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz; if (${sel.toFixed(1)} * (uHiR - distance(io, uCamP)) < 0.0) transformed = vec3(0.0); }`)
      .replace('#include <color_vertex>', '#include <color_vertex>\nif (color.r > color.g + 0.04) vColor = color.rgb * vec3(0.95, 0.92, 0.9);   // bark keeps its own colour, only foliage takes the instance green')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvLeafW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
    if (noise) s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vLeafW;
float lh(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float ln3(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(lh(i), lh(i + vec3(1,0,0)), f.x), mix(lh(i + vec3(0,1,0)), lh(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(lh(i + vec3(0,0,1)), lh(i + vec3(1,0,1)), f.x), mix(lh(i + vec3(0,1,1)), lh(i + vec3(1,1,1)), f.x), f.y), f.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{ float fw = length(fwidth(vLeafW)); float k = 1.0 - smoothstep(0.25, 1.1, fw);
  float c = ln3(vLeafW * 1.6) * 0.65 + ln3(vLeafW * 3.7) * 0.35;
  diffuseColor.rgb *= mix(1.0, 0.5 + 0.85 * c, k * 0.9); }`);
  };
  mat.customProgramCacheKey = () => `leafy-v2-${sel}-${noise}`;
}

// cars: instanced and chunked; a modelled car (bevelled body, glasshouse, wheels, lights) within ~180 m, boxes beyond
const carChunks = [];
const carU = { uCamP: treeU.uCamP, uHiR: { value: 180 } };
let CAR = null;
function addCars(buf) {
  const d = new Float32Array(buf), n = d.length / 6;
  if (!CAR) CAR = carGeometries(carU);
  const pick = carPaint;
  const CH = 400, cells = new Map();
  for (let i = 0; i < n; i++) { const k = Math.floor(d[i * 6] / CH) + ',' + Math.floor(d[i * 6 + 2] / CH); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); }
  const m = new THREE.Matrix4(), e = new THREE.Euler(0, 0, 0, 'YZX'), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), col = new THREE.Color();
  for (const ids of cells.values()) {
    const mesh = new THREE.InstancedMesh(CAR.lo, CAR.mLo, ids.length), hi = new THREE.InstancedMesh(CAR.hi, CAR.mHi, ids.length);
    ids.forEach((i, j) => {
      const o = i * 6; e.set(0, d[o + 3], d[o + 4]); q.setFromEuler(e);
      m.compose(p.set(d[o], d[o + 1], d[o + 2]), q, one); mesh.setMatrixAt(j, m); hi.setMatrixAt(j, m);
      col.setHex(pick((d[o + 5] * 7.31) % 1)); mesh.setColorAt(j, col); hi.setColorAt(j, col);
      drive?.addParked(d[o], d[o + 1], d[o + 2], d[o + 3]);
    });
    for (const x of [mesh, hi]) { x.castShadow = x === mesh; x.receiveShadow = true; x.computeBoundingSphere(); x.visible = false; scene.add(still(x)); }
    carChunks.push({ mesh, hi, c: mesh.boundingSphere.center.clone(), r: mesh.boundingSphere.radius });
  }
}

// street lamps: one additive sprite each, as bright as the light that reaches the camera (src/nightlights.js); only after dusk
const lampUniforms = night.spriteU;
const lampPoints = [];
function addLamps(a) {
  const pts = night.sprites(a); if (!pts) return;
  scene.add(still(pts)); lampPoints.push(pts);
  const buf = pts.geometry.attributes.position.array;
  // the posts themselves (Lisbon's dark-green cast-iron candelabra with a four-sided lantern), drawn near the camera
  if (!LAMP) LAMP = lampPost();
  const d = buf, n = d.length / 3, CH = 300, cells = new Map(), m = new THREE.Matrix4();
  for (let i = 0; i < n; i++) { const k = Math.floor(d[i * 3] / CH) + ',' + Math.floor(d[i * 3 + 2] / CH); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); }
  for (const ids of cells.values()) {
    const mesh = new THREE.InstancedMesh(LAMP.geo, LAMP.mat, ids.length);
    ids.forEach((i, j) => mesh.setMatrixAt(j, m.makeRotationY((i * 2.399) % 6.283).setPosition(d[i * 3], d[i * 3 + 1] - 4.6, d[i * 3 + 2])));
    mesh.castShadow = false; mesh.computeBoundingSphere(); mesh.visible = false; scene.add(still(mesh));
    lampPosts.push({ mesh, c: mesh.boundingSphere.center.clone(), r: mesh.boundingSphere.radius });
  }
}
const lampPosts = [];
let LAMP = null, nightN = 0;
function lampPost() {
  const tint = (g, r, gg = r, b = r) => { g = g.index ? g.toNonIndexed() : g; g.deleteAttribute('uv'); g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: g.attributes.position.count }, () => [r, gg, b]).flat(), 3)); return g; };
  const iron = [0.11, 0.15, 0.12], lat = (r0, r1, h, y, sides = 8) => tint(new THREE.CylinderGeometry(r1, r0, h, sides).translate(0, y + h / 2, 0), ...iron);
  const parts = [lat(0.2, 0.16, 0.5, 0), lat(0.16, 0.12, 0.25, 0.5), lat(0.1, 0.065, 3.2, 0.75), lat(0.09, 0.09, 0.12, 1.5), lat(0.08, 0.08, 0.1, 3.0), lat(0.065, 0.11, 0.25, 3.95),
    tint(new THREE.CylinderGeometry(0.2, 0.13, 0.55, 4, 1).rotateY(Math.PI / 4).translate(0, 4.5, 0), 0.95, 0.86, 0.6),            // lantern glass
    tint(new THREE.CylinderGeometry(0.02, 0.27, 0.22, 4, 1).rotateY(Math.PI / 4).translate(0, 4.89, 0), ...iron),                     // cap
    tint(new THREE.CylinderGeometry(0.14, 0.14, 0.06, 4, 1).rotateY(Math.PI / 4).translate(0, 4.2, 0), ...iron),
    tint(new THREE.SphereGeometry(0.05, 6, 4).translate(0, 5.03, 0), ...iron)];
  for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI * 2 + Math.PI / 4; parts.push(tint(new THREE.CylinderGeometry(0.012, 0.012, 0.56, 3).translate(Math.cos(a) * 0.17, 4.5, Math.sin(a) * 0.17), ...iron)); }
  const geo = mergeGeometries(parts); geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.3 });
  mat.onBeforeCompile = (s) => {   // the lantern glows after dusk
    s.uniforms.uNight = cityUniforms.uNight;
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nif (vColor.r > 0.8) totalEmissiveRadiance += vec3(1., .72, .4) * 1.6 * uNight;');
  };
  mat.customProgramCacheKey = () => 'lamppost-v1';
  return { geo, mat };
}


// ─── sun / time of day ──────────────────────────────────────────────────
// haze: extinction at sea level per metre (height fog, thinning with a ~1 km scale height; colour from the sky, see sky.js)
const haze = new THREE.FogExp2(0xc8d2dc, 0.00009); scene.fog = haze;
const sunDir = new THREE.Vector3(), lightDir = new THREE.Vector3();
const MOON = new THREE.Vector3(-0.42, 0.62, 0.66).normalize();   // a high moon over the south-west at night
let skyT = 0, skyPend = null, sunLit = true;
let sunDay = 135, sunUtc = 1;   // the date's real sun (the HUD sets them: today in Lisbon)
// overcast (0…1, the real cloud cover from src/layers, eased): a dimmer, softer sun, a brighter diffuse sky and blurred,
// paler shadows. Global light under cloud follows Kasten & Czeplak (G = G_clear·(1 − 0.75·c^3.4)); the direct beam goes
// first (broken cloud hides the sun part of the time), the sky's diffuse share grows.
let overcast = 0, lastH = 12;
// the weather's scenery (the HUD's pick, or the real weather): rain streaks and a thicker haze in rain, a sea fog in fog
let rainK = 0, fogK = 0, wxTarget = { rain: 0, fog: 0 };
const rain = createRain({ mobile: isMobile }); scene.add(rain.mesh);
const _rainLight = new THREE.Color();
const cloudLight = new THREE.AmbientLight(0xe9edf2, 0); scene.add(cloudLight);   // always present: a light count change recompiles every shader
const _bounce = new THREE.Color(), CITY_TINT = new THREE.Color(1.0, 0.92, 0.82);
function setOvercast(c) {
  if (Math.abs(c - overcast) < 0.02) return;
  overcast = c; setTime(lastH, true);
}
function setTime(h, now = false) {
  lastH = h;
  { // share of windows lit: highest in the early evening, a few night owls by 3 am (homes, not offices)
    const H = ((h % 24) + 24) % 24, P = [[0, 0.17], [1, 0.11], [3, 0.05], [5, 0.06], [6.5, 0.16], [8, 0.2], [17, 0.42], [19.5, 0.52], [21, 0.46], [22, 0.36], [23, 0.26], [24, 0.17]];
    let k = 1; while (P[k][0] < H) k++;
    cityUniforms.uLit.value = THREE.MathUtils.lerp(P[k - 1][1], P[k][1], (H - P[k - 1][0]) / (P[k][0] - P[k - 1][0]));
  }
  sunDirection(h, manifest.origin.lat, manifest.origin.lon, sunDir, sunDay, sunUtc);
  const elev = Math.asin(sunDir.y);
  const night = 1 - THREE.MathUtils.smoothstep(elev, -0.1, 0.02);   // civil dusk (−6°) is night for the city lights
  cityUniforms.uNight.value = 1 - THREE.MathUtils.smoothstep(elev, -0.07, 0.04);
  document.body.classList.toggle('night', cityUniforms.uNight.value > 0.5);
  // the sky (and with it the environment) is re-solved at most ~8 times a second while the slider is dragged
  const solve = () => {
    skyPend = null; skyT = performance.now();
    const st = sky.update(sunDir, { night });
    // the sun is the air's transmittance of sunlight; once it has set, a dim cool moon takes over the same light (and its shadows)
    const moon = THREE.MathUtils.smoothstep(elev, -0.06, -0.14) * 0.75;
    // the beam's mean loss under cloud is 1 − 0.85·c^1.6; most of it is now the clouds' own drifting shadows (sky.js
    // cloudShadow), so the uniform part is only what thin veils and the deck's soft edges take everywhere
    const c = overcast, beam = 1 - 0.85 * c ** 1.6, glob = 1 - 0.75 * c ** 3.4, veil = (1 - 0.3 * c ** 1.6) * (1 - 0.6 * fogK);
    if (sunDir.y > -0.035) { lightDir.copy(sunDir); sun.color.copy(st.sunColor); sun.intensity = veil; }
    else { lightDir.copy(MOON); sun.color.setRGB(0.55, 0.68, 1.0); sun.intensity = moon * veil; }
    for (const l of [sun, sunFar]) { l.shadow.radius = 2 + 7 * c; l.shadow.intensity = 1 - 0.35 * c; }
    sunLit = sun.intensity * Math.max(sun.color.r, sun.color.g, sun.color.b) > 1e-3;   // (never toggle .visible: a light count change recompiles every shader)
    // exposure: the eye adapts most (not all) of the way from noon to dusk; night stays night
    const E = Math.max(0, Math.max(sunDir.y, 0) * (st.sunColor.r + st.sunColor.g * 2 + st.sunColor.b) / 4 + 0.9 * THREE.MathUtils.smoothstep(sunDir.y, -0.16, 0.45) + 0.02) * Math.sqrt(glob);   // the camera adapts only partly: overcast reads a little darker, as it is
    // in daylight the exposure is photographic: a sunlit horizontal albedo comes out of ACES as itself (E is ~3.95× the
    // ground's irradiance; ACES maps 0.13 to 0.18 after its 1/0.6 gain; +10 % for its toe, which crushes asphalt and shade), so photos and measured colours read true instead
    // of ~2.5× brighter and milky. Dusk and night keep the eye's partial adaptation (the min hands over smoothly).
    // the season: the eye does not adapt all the way either, so a July noon reads brighter and harsher than a December one
    // (the day's noon sun height against the equinox's, to the 0.35: about +7 % in summer, −15 % in winter, at every hour; ^0.25 → about +5 % / −11 %)
    const dec = 0.4091 * Math.sin((2 * Math.PI / 365) * (sunDay - 81)), noonEl = Math.PI / 2 - THREE.MathUtils.degToRad(manifest.origin.lat) + dec;
    const season = THREE.MathUtils.lerp(Math.pow(Math.sin(noonEl) / Math.sin(Math.PI / 2 - THREE.MathUtils.degToRad(manifest.origin.lat)), 0.25), 1, night);
    renderer.toneMappingExposure = EXPOSURE * season * Math.min(1.9 / Math.max(E, 1e-3), THREE.MathUtils.clamp(Math.pow(3.6 / E, 0.5), 1, THREE.MathUtils.lerp(2.7, 1.8, night)));
    // the light the beam loses (beyond what the cloud absorbs) comes back from the cloud deck: grey-white, from everywhere
    // (the clear-sky environment is blue; under a full deck part of it hands over to that neutral light)
    const day = Math.max(0, sunDir.y + 0.05) / (Math.abs(sunDir.y) + 0.3);
    scene.environmentIntensity = 1 - 0.45 * c * c;
    // one bounce of sunlight off the city (ground and sunlit walls, albedo ~0.25, half the hemisphere of a street-level
    // point): without it a street in shade is lit by the blue sky alone and goes near-black navy. Warm, as the city is.
    const cloudI = (Math.max(0, glob - beam) * 1.2 + 0.9 * c * c) * day;
    const sunH = (st.sunColor.r + st.sunColor.g + st.sunColor.b) / 3 * beam * Math.max(0, sunDir.y), bounceI = 0.28 * sunH;
    cloudLight.color.setRGB(0.91, 0.93, 0.95).multiplyScalar(cloudI).add(_bounce.copy(st.sunColor).multiplyScalar(1 / Math.max(1e-3, (st.sunColor.r + st.sunColor.g + st.sunColor.b) / 3)).multiply(CITY_TINT).multiplyScalar(bounceI));
    cloudLight.intensity = 1;
    cityUniforms.uBounce.value.copy(_bounce);
    haze.density = 0.00009 * (1 + 3 * rainK + 30 * fogK);   // fog: ~1 km visibility
    haze.color.setRGB(0.6, 0.66, 0.75).multiplyScalar(0.02 + 0.9 * THREE.MathUtils.smoothstep(sunDir.y, -0.15, 0.3));
    invalidate(true);
  };
  if (now || performance.now() - skyT > 120) solve(); else if (!skyPend) skyPend = setTimeout(solve, 120);
}
const EXPOSURE = +Q.get('exp') || 1.0;

// Shadow cascades follow the view, snapped to coarse steps so they neither shimmer nor re-render every frame.
// The near map is centred a little ahead of the view (half its radius at a grazing view, none looking straight down) and is
// re-drawn when its snapped frame, the light, or the scene's contents change. The far map covers ~5 km ahead and is re-drawn
// only when its frame moves a quarter of its width, when the light moves, or (at most every 2 s) when tiles come in.
const lightRight = new THREE.Vector3(), lightUp = new THREE.Vector3(), _sf = new THREE.Vector3(), _fw = new THREE.Vector3(), _lc = new THREE.Vector3();
let nearT = -1e9, shadowKey = '', farKey = '', shadowDirty = true, farDirty = true, farT = 0, aoKey = '', aoDirty = true, aoT = 0;
function frame(light, R, t, step, depth) {
  const ka = Math.round(t.dot(lightRight) / step), kb = Math.round(t.dot(lightUp) / step);
  return { ka, kb, apply() {
    const c = _lc.copy(lightRight).multiplyScalar(ka * step).addScaledVector(lightUp, kb * step).addScaledVector(lightDir, t.dot(lightDir));
    light.target.position.copy(c); light.target.updateMatrixWorld();
    light.position.copy(c).addScaledVector(lightDir, depth);
    const sc = light.shadow.camera;
    if (sc.right !== R || sc.far !== depth * 2) { sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.near = 1; sc.far = depth * 2; sc.updateProjectionMatrix(); }
    light.shadow.needsUpdate = true; renderer.shadowMap.needsUpdate = true;
  } };
}
function fitShadow(now) {
  { // AO height map: centred on half-radius steps around the view, redrawn when it moves on or (≤ every 2.5 s) when tiles change
    const st = AO.R / 2, ax = Math.round(controls.target.x / st) * st, az = Math.round(controls.target.z / st) * st, k = `${ax},${az}`;
    if (k !== aoKey || (aoDirty && now - aoT > 2500)) {
      aoKey = k; aoDirty = false; aoT = now;
      aoLight.position.set(ax, AO.range - 100, az); aoLight.target.position.set(ax, -100, az); aoLight.target.updateMatrixWorld();
      aoLight.shadow.needsUpdate = true; renderer.shadowMap.needsUpdate = true;
      return;   // one map per frame
    }
  }
  if (!sunLit) return;
  const f = chase.focus(), dist = f ? f.d : camera.position.distanceTo(controls.target), lim = size * 0.6;
  lightRight.crossVectors(lightDir, THREE.Object3D.DEFAULT_UP).normalize();
  lightUp.crossVectors(lightRight, lightDir).normalize();
  camera.getWorldDirection(_fw); const grazing = 1 - Math.abs(_fw.y); _fw.y = 0; _fw.normalize();
  const dirKey = `${lightDir.x.toFixed(4)},${lightDir.y.toFixed(4)},${lightDir.z.toFixed(4)}`;
  // near
  const R0 = THREE.MathUtils.clamp(dist * 0.85, 140, lim);
  const R = Math.min(lim, 140 * 1.2 ** Math.ceil(Math.log(R0 / 140) / Math.log(1.2))) * 1.15;
  const t = (f ? _sf.set(f.x, f.gy, -f.y) : _sf.copy(controls.target)).addScaledVector(_fw, R * 0.5 * grazing);
  const nf = frame(sun, R, t, (2 * R) / 10, R + 2500);
  const key = `${R.toFixed(2)}|${nf.ka}|${nf.kb}|${dirKey}`;
  // a moved frame redraws at once; new tiles streaming in redraw it at most every 0.4 s, not on every arrival (a wide view takes
  // in dozens, and each redraw of a city-wide map costs several frames' worth of GPU time)
  if (key !== shadowKey || (shadowDirty && (LEGACY || now - nearT > 400))) { shadowKey = key; shadowDirty = false; nearT = now; nf.apply(); return; }   // one cascade per frame at most
  // far: from just behind the camera out towards the horizon
  const RF = Math.min(lim, Math.max(isMobile ? 2600 : 3600, R * 2.5));
  const tf = _sf.copy(camera.position).setY(controls.target.y).addScaledVector(_fw, RF * 0.75 * grazing);
  const ff = frame(sunFar, RF, tf, RF / 2, RF + 2500);
  const fk = `${RF.toFixed(0)}|${ff.ka}|${ff.kb}|${dirKey}`;
  if (fk !== farKey || (farDirty && now - farT > 2000)) { farKey = fk; farDirty = false; farT = now; ff.apply(); }
}
// Sliced shadow redraws (?shslice=0: off). A city-wide map is 13–27 ms of GPU on a laptop, all in one frame: while the view
// orbits that is a hitch every few frames. Instead a redraw goes into a second map, a third of the casters a frame (the map is
// cleared once, its depth buffer keeps the rest, so the finished map is the same one a single pass draws), while the view keeps
// using the previous map and its matrix; the new one takes over when complete, two frames later.
const SH_SLICES = Q.get('shslice') === '0' ? 1 : 3;
if (SH_SLICES > 1) {
  const SM = renderer.shadowMap, shRender = SM.render, jobs = new Map(), spare = new Map();
  const cost = (m) => { const g = m.geometry; if (!g) return 0; const n = g.index ? g.index.count : g.attributes.position?.count || 0; return Math.min(n, g.drawRange.count) * (m.isInstancedMesh ? m.count : 1) + 300; };
  const start = (l) => {   // the casters as they stand, in N groups of about equal triangles
    const ms = []; let tot = 0;
    scene.traverseVisible((o) => { if (o.castShadow && (o.isMesh || o.isLine || o.isPoints)) { const c = cost(o); ms.push([o, c]); tot += c; } });
    const groups = Array.from({ length: SH_SLICES }, () => []); let acc = 0;
    for (const [o, c] of ms) { groups[Math.min(SH_SLICES - 1, Math.floor((acc / tot) * SH_SLICES))].push(o); acc += c; }
    const j = { k: 0, groups, pos: l.position.clone(), tgt: l.target.position.clone() };
    jobs.set(l, j); return j;
  };
  SM.render = function (lights, sc, cam) {
    if (!(SM.needsUpdate || SM.autoUpdate)) return;
    const whole = [], sliced = [];
    for (const l of lights) {
      const s = l.shadow; if (!s || !(s.needsUpdate || s.autoUpdate)) continue;
      if (!s.map) { whole.push(l); jobs.delete(l); continue; }   // (a first map is drawn whole)
      const j = jobs.get(l);
      if (!j || !l.position.equals(j.pos) || !l.target.position.equals(j.tgt)) start(l);   // a new frame or a moved sun starts over
      sliced.push(l);
    }
    if (whole.length || !sliced.length) { SM.needsUpdate = true; shRender.call(this, whole, sc, cam); }
    const clear = renderer.clear, off = [];
    for (const l of sliced) {   // one light at a time, each with its own slice of the casters
      const s = l.shadow, j = jobs.get(l), sp = spare.get(l) || { fm: new THREE.Matrix4() };
      if (!sp.back || sp.back.width !== s.map.width || sp.back.height !== s.map.height) { sp.back?.dispose(); sp.back = new THREE.WebGLRenderTarget(s.map.width, s.map.height, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); sp.back.texture.name = s.map.texture.name; }
      const front = s.map; sp.fm.copy(s.matrix); s.map = sp.back;
      for (let g = 0; g < SH_SLICES; g++) if (g !== j.k) for (const o of j.groups[g]) if (o.castShadow) { o.castShadow = false; off.push(o); }
      if (j.k > 0) renderer.clear = () => {};   // only the first slice clears: the depth buffer keeps what the others drew
      try { SM.needsUpdate = true; s.needsUpdate = true; shRender.call(this, [l], sc, cam); }
      finally { renderer.clear = clear; for (const o of off) o.castShadow = true; off.length = 0; }
      if (++j.k < SH_SLICES) { s.map = front; s.matrix.copy(sp.fm); s.needsUpdate = true; }   // not done: the view keeps the old map
      else { sp.back = front; jobs.delete(l); }   // done: the new map takes over, the old one is the next spare
      spare.set(l, sp);
    }
    SM.needsUpdate = jobs.size > 0;
  };
}
let needRender = 3;
const invalidate =(shadow = false) => { needRender = Math.max(needRender, 2); if (shadow) shadowDirty = farDirty = aoDirty = true; };
// the clock: Lisbon's real time and date by default (the HUD keeps it ticking); the slider picks any hour of today. ?t=hour pins it.
const hud = initHud({ onTime: (h, now, d) => { sunDay = d.doy; sunUtc = d.offset; setTime(h, now); }, onWeather: (fx) => { wxTarget = fx; } }); window.__hud = hud;
initDock();
// "Modo rápido" (opt-in, off by default): the screen-space LOD of ?lodv=2 — far blocks for buildings under ~2.5 px, thinned far
// trees. ~1.5× fps at 8 km on João's laptop (29 → 43), but distant buildings read simpler, so never on unless chosen. Reloads.
registerLayer({ id: 'rapido', label: 'Modo rápido', group: 'city', on: false,
  icon: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  status: () => FAST ? 'mais fluido, prédios distantes simplificados' : 'detalhe máximo (padrão)',
  about: 'Performance mode: distant buildings are drawn as simple blocks and far trees thinned, for ~1.5x smoother views from high up. Off by default (full detail). Switching reloads the page.',
  set: (v) => { if (v === FAST) return; try { localStorage.setItem('ilisboa.fast', v ? '1' : '0'); } catch { /* private mode */ } location.reload(); } });
// Shaders compile in the background before anything first draws with them (?warmadd=0: off). A program compiled at first draw
// blocks the page until the driver is done: on Windows (ANGLE → D3D) the building, ground and water shaders take from a few
// hundred ms to seconds each, which was most of the first minute's freezes. A new tile waits for its programs before it goes
// on screen (its far block stands meanwhile); anything else added with a program not yet built stays off every layer (so it is
// not drawn) until the driver has it. KHR_parallel_shader_compile does the work off the page's thread.
const WARMADD = (renderer.extensions.has('KHR_parallel_shader_compile') || Q.has('warm')) && Q.get('warmadd') !== '0';   // (?warm: run it anyway, for checks)
const needsProgram = (x) => { let n = false; x.traverse((m) => { if (n || !(m.isMesh || m.isPoints || m.isLine || m.isSprite) || !m.material) return; for (const mat of [].concat(m.material)) if (!renderer.properties.get(mat).currentProgram) { n = true; break; } }); return n; };
const warm = (x) => (WARMADD && needsProgram(x) ? renderer.compileAsync(x, camera, scene).catch(() => {}) : Promise.resolve());
function gate(x) {
  if (!WARMADD || x.userData.warmed || !needsProgram(x)) return;
  const masks = []; x.traverse((m) => { masks.push([m, m.layers.mask]); m.layers.mask = 0; });
  renderer.compileAsync(x, camera, scene).catch(() => {}).finally(() => { for (const [m, k] of masks) m.layers.mask |= k; invalidate(); });
}
{ const add = scene.add.bind(scene), remove = scene.remove.bind(scene); scene.add = (...o) => { invalidate(true); const r = add(...o); for (const x of o) gate(x); return r; }; scene.remove = (...o) => { invalidate(true); return remove(...o); }; }

// ─── camera: shareable view in the URL hash, else a postcard intro from the river ───
const ll = (lat, lon) => { // same local tangent plane as the pipeline
  const p = (manifest.origin.lat * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p), mLon = 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p);
  return new THREE.Vector3((lon - manifest.origin.lon) * mLon, 0, -(lat - manifest.origin.lat) * mLat);
};
const focus = ll(38.7112, -9.1362).setY(35);           // between Baixa and the castle
const fit = THREE.MathUtils.clamp(1.3 / camera.aspect, 1, 2.4); // portrait phones need to step back
const endPos = focus.clone().add(new THREE.Vector3(-360, 330, 900).multiplyScalar(fit));
const startPos = new THREE.Vector3(center.x, size * 1.5, center.z + 300);
let introT = 0;
const fromHash = location.hash.slice(1).split(',').map(Number);
// ?cam=lat,lon,range,heading,tilt[,lift] — same convention as Google Earth URLs, for side-by-side checks; lift raises the target (monuments)
const cam = (new URLSearchParams(location.search).get('cam') || '').split(',').map(Number);
const camOnGround = (cam.length === 5 || cam.length === 6) && cam.every(isFinite);
if (camOnGround) {
  const [lat, lon, d, h, t] = cam, hr = (h * Math.PI) / 180, tr = (t * Math.PI) / 180;
  const tgt = ll(lat, lon).setY(0);
  camera.fov = 35; camera.updateProjectionMatrix();
  controls.target.copy(tgt);
  camera.position.copy(tgt).add(new THREE.Vector3(-Math.sin(hr) * Math.sin(tr) * d, Math.cos(tr) * d, Math.cos(hr) * Math.sin(tr) * d));
  introT = 1;
} else if ((fromHash.length === 6 || fromHash.length === 7) && fromHash.every(isFinite)) {   // #x,y,z,tx,ty,tz[,fov] (saved views share a 7th: their lens)
  camera.position.fromArray(fromHash, 0); controls.target.fromArray(fromHash, 3); introT = 1;
  if (fromHash[6] >= 10 && fromHash[6] <= 90) { camera.fov = fromHash[6]; camera.updateProjectionMatrix(); }
} else {
  camera.position.copy(startPos); controls.target.copy(focus);
}
controls.addEventListener('end', () => {
  const v = [...camera.position.toArray(), ...controls.target.toArray()].map((n) => Math.round(n));
  history.replaceState(null, '', '#' + v.join(','));
});
// live layers (traffic, transport, planes): separate module, off until toggled
const live = initLive({ scene, camera, renderer, canvas, ll, bounds: { minX, minY, maxX, maxY }, chase, night: cityUniforms.uNight, mobile: isMobile, lod: () => lodK }); window.__live = live;
// map layers (weather: temperature, wind, rain; city: freguesias, density): src/layers, off until toggled
const layers = initLayers({ renderer, scene, camera, controls, canvas, ground: live.ground, curve: country.curve, bounds: { minX, minY, maxX, maxY }, mobile: isMobile, night: cityUniforms.uNight, sky, hud, onCloud: setOvercast, invalidate }); window.__layers = layers;
try { initGnss(); } catch (e) { console.error('gnss', e); }
// Análise: sun hours and rooftop solar, from the drawn city (src/analysis): what it draws its shadows from
const analysis = initAnalysis({ renderer, scene, camera, controls, canvas, hud, ground: live.ground, invalidate, mobile: isMobile, collect: () => {
  const build = [], ground = [], trees = [];
  for (const t of tiles) if (t.state === 2 && t.obj) t.obj.traverse((o) => { if (!o.isMesh) return; if (o.name.startsWith('buildings')) build.push(o); else if (o.name.startsWith('terrain')) ground.push(o); });
  for (const c of treeChunks) if (c.min) trees.push(c.min);
  return { build, ground, trees };
} }); window.__analysis = analysis;
// drive mode: a car on the real streets (src/drive), filmed by the shared chase camera (or from the bonnet)
const drive = initDrive({ scene, camera, controls, canvas, chase, live, waterY: manifest.waterY, uNight: cityUniforms.uNight, home: ll(38.7086, -9.1366), ll }); window.__drive = drive;
// bus stops + Metro stations: tap one for the next arrivals per line (src/stations); before the landmarks so a stop pin wins the tap
const stations = initStations({ scene, camera, canvas, live, mobile: isMobile, invalidate }); window.__stations = stations;
// events + closures (src/events): pins with crowd and traffic impact; before the landmarks so a pin on a stadium opens the event
const events = initEvents({ scene, camera, canvas, live, hud, mobile: isMobile, invalidate, marks: { flyTo: (...a) => window.__marks?.flyTo(...a), select: (...a) => window.__marks?.select(...a) } }); window.__events = events;
// Alcance: tap a place, the city colours by minutes away on foot, by transit (timetables at the clock's time) or by car (src/reach)
const reach = initReach({ scene, camera, canvas, ground: live.ground, hud, mobile: isMobile, invalidate }); window.__reach = reach;
// Infraestrutura (Análise): the power grid in 3D and what depends on it, plus the cascade simulator (src/infra)
const infra = initInfra({ scene, camera, controls, canvas, live, mobile: isMobile, invalidate, night: cityUniforms.uNight }); window.__infra = infra;
// public road + city cameras (Lusoponte, Brisa, Windy): pins, view wedges, a card with the live picture (src/cameras)
const cams = initCameras({ scene, camera, canvas, live, mobile: isMobile, invalidate }); window.__cams = cams;
// landmarks: hover lights a famous building, a tap flies to it and opens its Wikipedia card (src/landmarks.js)
const marks = initLandmarks({ scene, camera, controls, canvas, ground: live.ground, chase, drive, invalidate, mobile: isMobile }); window.__marks = marks;
// Medir (Análise): tap-to-tap distances, areas, heights and slope profiles on the drawn city (src/measure.js)
const farHidden = (x, y, kind) => { for (const t of tiles) { const b = t.b; if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) return t.state === 2 && (kind !== 'ft' || t.mode === 'full'); } return false; };
measure = initMeasure({ scene, camera, canvas, farHidden, groundAt: (x, y) => live.ground.at(x, y), origin: manifest.origin, waterY: manifest.waterY, mobile: isMobile, blocked: () => chase.active || drive.active, invalidate }); window.__measure = measure;
// line of sight (Análise): tap to place an observer, everything visible from its eye lights up (src/layers/sight.js)
window.__sight = initSight({ renderer, scene, camera, controls, canvas, ground: live.ground, mobile: isMobile, invalidate, blocked: () => drive.active || chase.active });
// Alfacinha, the Lisbon guide: a swallow in the corner that opens a chat (src/ui/assistant.js → /api/assistant)
window.__alf = initAssistant({ camera, controls, canvas, marks, live, hud, ll, mobile: isMobile });
// the corner: live lat/lon · altitude · heading · tilt (a tap copies it with a view link), data credits behind ⓘ, compass round the nest
const coords = initCoords({ camera, controls, canvas, origin: manifest.origin, waterY: manifest.waterY, curve: country.curve, invalidate, busy: () => chase.busy || drive.active }); window.__coords = coords;
// photo mode (src/ui/photo.js): while a photo is being made, streaming and pixel-sized things see the photo's resolution
let shotF = 0, shotDraw = null, shotLod = 0;
const tanHalf = () => Math.tan((camera.fov * Math.PI) / 360);
initPhoto({ renderer, camera, canvas, controls, mobile: isMobile, hooks: {
  scene, invalidate, hud,
  free: () => { if (drive.active) drive.exit(); chase.release(false); chase.halt(); introT = 1; },   // a saved view takes the camera back
  begin: (W, H) => { shotF = H / (2 * tanHalf()); shotLod = lodK; if (!LOD_PIN) lodK = 1; },   // full detail distances, whatever the fps
  end: () => { shotF = 0; if (!LOD_PIN) lodK = shotLod; },
  pending: photoPending,
  retry: () => { for (const t of tiles) { t.failed = 0; t.dfail = 0; } },   // a photo gives failed tiles and relief one more go
  shoot: (draw) => { shotDraw = draw; invalidate(); },   // the next frame draws the photo instead of the screen
  scale: (H) => {   // sizes set in screen pixels follow the photo's height; returns the undo
    const l = lampUniforms.uScale.value, d = beaconUniforms.uDpr.value;
    lampUniforms.uScale.value = H / (2 * tanHalf()); beaconUniforms.uDpr.value = H / Math.max(1, canvas.clientHeight);
    return () => { lampUniforms.uScale.value = l; beaconUniforms.uDpr.value = d; };
  },
} });
window.__scene = scene; if (SHOW_STATS) window.__dbg = { renderer, scene, camera, controls, sun, sunFar, THREE }; window.__view = (arr) => { camera.position.fromArray(arr, 0); controls.target.fromArray(arr, 3); introT = 1; };

// ─── loop ───────────────────────────────────────────────────────────────
const statsEl = document.getElementById('stats');
if (SHOW_STATS) statsEl.hidden = false;
const _c = new THREE.Vector3();
let frames = 0, acc = 0, last = performance.now(), slow = 0, nf = 0, ready = false, idleN = 0, wasActive = false, stillN = 0, curRatio = pixelRatio, fast = 0, upT = -1e9, upWait = 8000;
const setFocal = () => { px.f = shotF || (innerHeight * pixelRatio) / (2 * Math.tan((camera.fov * Math.PI) / 360)); };
setFocal();
renderer.setAnimationLoop((now) => {
  setFocal();
  const raw = (now - last) / 1000, dt = Math.min(0.1, raw); last = now;
  if (introT < 1 && ready) {
    introT = Math.min(1, introT + dt / 2.8);
    const e = 1 - (1 - introT) ** 3;
    camera.position.lerpVectors(startPos, endPos, e);
  }
  const driving = drive.update(raw, now);   // before the chase camera, so it films where the car is now; real elapsed time (the car runs its own fixed steps)
  const flying = marks.update(dt, now);   // a tapped landmark: the camera flies round to frame it
  const touching = touch.update(dt);
  const moved = controls.update(dt) || touching || driving || flying;
  if (chase.busy) { introT = 1; chase.update(dt); }   // after the controls: the chase keeps their orbit and carries it along
  if (driving) drive.afterCamera(dt);
  coords.update();
  // render on demand: full rate while anything moves or loads; when the view is still, a quarter rate keeps the river alive
  const active = moved || introT < 1 || needRender > 0 || !ready || uploads.length > 0 || SHOW_STATS || !!live.busy || layers.busy || analysis.busy || reach.busy || infra.busy || rainK > 0;   // live layers that are on want every frame
  if (needRender > 0) needRender--;
  idleN = active ? 0 : idleN + 1;
  // motion resolution: while the view moves, draw at ~2/3 the pixel ratio (≈2.2× fewer pixels); full sharpness ~0.15 s after it settles
  const moving = moved || introT < 1, want = moving ? Math.max(1, pixelRatio * 0.67) : pixelRatio;
  if (moving) stillN = 0; else stillN++;
  let resized = false;   // a resized canvas is blank until drawn, so it is drawn this frame
  if (want !== curRatio && (moving || stillN > 8)) { curRatio = want; renderer.setPixelRatio(curRatio); renderer.setSize(innerWidth, innerHeight, false); resized = true; }
  // a still view renders at a quarter rate, or up to half (30 fps) while the ambient cars drive: as often as a car (~14 m/s)
  // moves half a pixel, so a city-wide view (cars crawl a pixel or two a second) no longer redraws the whole city 30 times a second
  const carStep = LEGACY ? (live.cars.count ? 2 : 4) : live.cars.count ? THREE.MathUtils.clamp(Math.floor(60 / (28 * px.f / Math.max(1, camera.position.distanceTo(controls.target)))), 2, 4) : 4;
  if (!active && !resized && curRatio === pixelRatio && idleN % carStep) { if (++nf % 12 === 0) stream(false); last = now; return; }
  // keep the target over the diorama (a followed plane may fly beyond it)
  // (from high up the target may roam over the rest of the country: the margin grows with the height, ~3× past 10 km)
  const camD = camera.position.distanceTo(controls.target), roam = Math.max(0, camD - 10000) * 3;
  if (!chase.busy) controls.target.x = THREE.MathUtils.clamp(controls.target.x, minX - roam, maxX + roam);
  if (!chase.busy) controls.target.z = THREE.MathUtils.clamp(controls.target.z, -maxY - roam, -minY + roam);
  { // near follows the zoom; far reaches the horizon of a round Earth from the camera's height (≈1,130 km from 100 km up)
    const nr = THREE.MathUtils.clamp(camD * 0.003, 4, 300), h = Math.max(0, camera.position.y + country.curve(camera.position.x, -camera.position.z));
    const fr = THREE.MathUtils.clamp(Math.sqrt(2 * 6371000 * h + h * h) * 1.05 + 60000, 150000, 1300000);
    if (Math.abs(nr - camera.near) > camera.near * 0.15 || Math.abs(fr - camera.far) > camera.far * 0.1) { camera.near = nr; camera.far = fr; camera.updateProjectionMatrix(); }
  }
  country.update();
  const skyS = (now / 1000) % 2e5;   // (wrapped every ~2 days so the drift stays precise in float32)
  fitShadow(now); sky.tick(skyS);
  sunFar.color.setRGB(sky.dome.material.uniforms.uCover.value, skyS * 0.004, skyS * 0.0011);   // the deck's drift, as in the dome
  if (Math.abs(wxTarget.rain - rainK) > 1e-3 || Math.abs(wxTarget.fog - fogK) > 1e-3) {   // ease in over ~2 s
    const k = Math.min(1, dt * 1.5);
    rainK += (wxTarget.rain - rainK) * k; fogK += (wxTarget.fog - fogK) * k;
    if (Math.abs(wxTarget.rain - rainK) < 2e-3) rainK = wxTarget.rain; if (Math.abs(wxTarget.fog - fogK) < 2e-3) fogK = wxTarget.fog;
    rain.amount = rainK; setTime(lastH); needRender = Math.max(needRender, 2);
  }
  if (rainK > 0) { _rainLight.copy(haze.color).multiplyScalar(1.6); rain.update(skyS, camera, live.ground.at(camera.position.x, -camera.position.z) || 0, _rainLight); }
  if (++nf % (chase.active ? 4 : 12) === 0 || !ready) { stream(!ready); relevel(); }   // a followed plane crosses a tile in seconds
  pumpUploads();   // (textures and far meshes the workers sent, a few per frame)
  if (subParts.length) subDraw();
  if (hideDirty) { hideDirty = false; hideTex.needsUpdate = true; if (RUNS) runsDirty = true; }
  if (runsDirty && RUNS) regroup();
  for (const g of balconyChunks) g.visible = camera.position.distanceTo(g.userData.c) < DR;
  carU.uHiR.value = 180 * lodK;
  for (const c of carChunks) { const dd = camera.position.distanceTo(c.c) - c.r; c.mesh.visible = dd < 850 * lodK; c.hi.visible = dd < 180 * lodK; }
  treeU.uCamP.value.copy(camera.position); treeU.uHiR.value = 230 * lodK;
  for (const t of treeHi) t.hi.visible = camera.position.distanceTo(t.c) - t.r < 230 * lodK;
  // crowns: full detail swaps the lobed tree for its 6-vertex crown only once the whole tree is under ~1.5 px (?lodv=2: 3 px)
  const tinyD = OLDLOD ? Math.max(2200, 3.6 * px.f) : Math.max(1100, 1.8 * px.f) * lodK;
  for (const A of treeAreas) {
    const dA = camera.position.distanceTo(A.c) - A.r, far = dA > tinyD, at = !far ? -1 : OLDLOD ? 0 : dA > 4 * tinyD ? 2 : dA > 2 * tinyD ? 1 : 0;
    if (at !== A.at) { A.at = at; A.lv.forEach((L, k) => { for (const a of L) a.visible = k === at; }); }
    if (far !== A.far) { A.far = far; if (far) for (const t of A.chunks) t.near.visible = t.lo.visible = t.min.visible = false; }
  }
  for (const t of treeChunks) { if (t.area?.far) continue; const dd = camera.position.distanceTo(t.c) - t.r, nearby = dd < 760 * lodK, tiny = !nearby && dd > tinyD; t.near.visible = nearby; t.lo.visible = !nearby && !tiny; t.min.visible = tiny; }
  waterUniformTime.value = now / 1000;
  if (cityUniforms.uNight.value > 0.01) { if (++nightN % 20 === 0) night.update(AREAS, areaDist, (q) => !!q.base); night.bin(waterUniforms.uWind.value.z); }
  for (const l of lampPoints) l.visible = cityUniforms.uNight.value > 0.01;
  for (const l of lampPosts) l.mesh.visible = camera.position.distanceTo(l.c) - l.r < 260 * lodK;
  { lampUniforms.uScale.value = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360)); }
  live.update(dt, now);
  stations.update();
  events.update();
  reach.update();
  infra.update(dt, now);
  cams.update();
  layers.update(dt, now); analysis.update(now);
  if (shotDraw) { const d = shotDraw; shotDraw = null; d(); wasActive = false; last = performance.now(); needRender = 2; return; }   // (a photo frame is slow by design: not timed)
  renderer.render(scene, camera);

  // adaptive resolution: hold 60 fps on phones (timed on consecutive moving frames only)
  if (!active || !wasActive) { wasActive = active; return; }
  frames++; acc += raw;
  if (acc > 1) {
    const fps = frames / acc;
    if (ready && introT >= 1 && !BENCH) {
      if (fps < 52 && pixelRatio > 1) { if (++slow >= 2) { pixelRatio = Math.max(1, pixelRatio - 0.25); curRatio = pixelRatio; renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight, false); slow = 0; } }
      else if (fps < 45 && lodK > 0.55 && !LOD_PIN) { if (++slow >= 2) { lodK = Math.max(0.55, lodK - 0.15); slow = 0; } }   // still slow at dpr 1: pull the detail distances in
      else slow = 0;
      // and back up when the view gets lighter (a heavy wide view must not leave the city blurry for good): after 4 s of full
      // rate, detail first, then sharpness, a step at a time; a step that brings the slowness back waits twice as long next time
      if (fps < 52 && now - upT < 6000) upWait = Math.min(upWait * 2, 120000);
      if (fps >= 57) fast++; else fast = 0;
      if (fast >= 4 && now - upT > upWait && (lodK < 1 && !LOD_PIN || pixelRatio < MAX_PR)) {
        if (lodK < 1 && !LOD_PIN) lodK = Math.min(1, lodK + 0.15);
        else { pixelRatio = Math.min(MAX_PR, pixelRatio + 0.25); curRatio = pixelRatio; renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight, false); }
        fast = 0; upT = now;
      }
    }
    if (SHOW_STATS) statsEl.textContent = `${fps.toFixed(0)} fps · dpr ${pixelRatio}\n${renderer.info.render.calls} draws · ${(renderer.info.render.triangles / 1e6).toFixed(2)}M tris`;
    window.__perf = { fps, dpr: pixelRatio, lod: lodK, calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
    frames = 0; acc = 0;
  }
});
// Shader warm-up: a material's program is compiled the first time it draws, and that blocks the page (tens of ms each on D3D, more
// on phones) right as trees, parked cars, lamps or a layer first come into view. Every few seconds for the first two minutes,
// whatever sits in the scene without a program yet (hidden tree levels, lamp posts…) is compiled in the background instead
// (KHR_parallel_shader_compile: the driver works while the page keeps drawing). One object per kind of program is enough.
const PARALLEL = renderer.extensions.has('KHR_parallel_shader_compile') || Q.has('warm');   // (?warm: run it anyway, for checks)
function prewarm() {
  if (!PARALLEL) return;
  const reps = new Map();
  scene.traverse((o) => {
    if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite) || !o.material) return;
    for (const m of [].concat(o.material)) {
      if (renderer.properties.get(m).currentProgram) continue;
      const k = `${m.type}|${m.customProgramCacheKey?.()}|${o.isInstancedMesh ? 'i' : ''}${o.isBatchedMesh ? 'b' : ''}${o.receiveShadow ? 'r' : ''}${m.vertexColors ? 'v' : ''}${m.map ? 'm' : ''}${o.geometry?.attributes?.color ? 'c' : ''}${o.instanceColor ? 'C' : ''}`;
      if (!reps.has(k)) reps.set(k, o);
    }
  });
  if (reps.size) renderer.compileAsync({ traverse: (cb) => reps.forEach((o) => cb(o)), traverseVisible: () => {} }, camera, scene).catch(() => {});
}
{ let n = 0; const iv = setInterval(() => { if (ready) try { prewarm(); } catch (e) { console.warn('prewarm', e.message); } if (++n > 40) clearInterval(iv); }, 3000); }
window.__prewarm = prewarm;
addEventListener('resize', () => {
  invalidate();
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight, false);
});
camera.aspect = innerWidth / innerHeight;
camera.updateProjectionMatrix();

try {
  total = Math.max(1, pending()) + 1;
  startFar(); await farReady; tick();
  await new Promise((res) => { const w = () => (pending() === 0 ? res() : setTimeout(w, 100)); w(); });
  ready = true;
  if (camOnGround) {   // ?cam ranges are measured from the ground, as in Google Earth: lift the view onto the terrain
    const terrain = []; scene.traverse((o) => { if (o.isMesh && o.name.startsWith('terrain')) terrain.push(o); });
    const hit = new THREE.Raycaster(controls.target.clone().setY(2000), new THREE.Vector3(0, -1, 0)).intersectObjects(terrain)[0];
    if (hit) { const dy = hit.point.y + (cam[5] || 0) - controls.target.y; controls.target.y += dy; camera.position.y += dy; }
  }
  document.getElementById('loading').classList.add('done');
} catch (err) {
  console.error(err);
  document.querySelector('#loading span').textContent = 'Lisboa não carregou. Recarregue a página.';
}
window.__ready = true;
if (BENCH) import('./bench.js').then((b) => b.runBench({ renderer, scene, camera, controls, ll, t0: 0 })).catch((e) => console.error('bench', e));
