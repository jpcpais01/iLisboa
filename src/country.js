// The rest of Portugal, as a placeholder backdrop around the detailed city: terrain from the AWS Terrain Tiles (Terrarium:
// SRTM/Copernicus on land, GEBCO under the sea; CORS-open, keyless) draped with Sentinel-2 cloudless imagery (EOX, 10 m).
// Both are streamed at runtime as web-mercator tiles in a quadtree, so nothing is committed to the repo.
//
//  · a tile is a 32×32 grid laid out uniformly in mercator, so the imagery maps on linearly; its heights come from the DEM tile
//    at min(z, DEM_Z) (an ancestor's sub-rectangle past that), and the same DEM image rides along as a texture so the sea is
//    decided per pixel (Terrarium < 0 m), not per vertex: the coastline stays sharp on a 4 km-a-cell tile seen from 100 km;
//  · refinement is screen-space: a tile splits while one of its imagery texels would cover more than ~1.2 pixels, and a tile
//    is drawn until all four of its children are ready, so the view never has holes, only a moment of blur;
//  · wherever the detailed areas stand, the placeholder steps aside: tiles wholly inside them are never fetched, and the ones
//    across the edge discard their pixels over a per-area coverage texture (built from index.json, so new areas cut
//    their own hole the day they land). The terrain sits 1 m low and the areas' skirts close the step;
//  · past the city's rectangle the ground follows the Earth's curve (drop = d²/2R from the rectangle), so from 100 km up the
//    country rolls away over the horizon instead of ending at the far plane.
import * as THREE from 'three';

const DEM = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const IMG = (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/${z}/${y}/${x}.jpg`;
export const COUNTRY_ATTRIB = 'Sentinel-2 cloudless 2024 by EOX (Copernicus Sentinel data 2024); terrain: AWS Terrain Tiles (SRTM, GEBCO)';
const N = 32, DEM_Z = 11, Z0 = 6, R_EARTH = 6371000;
// mainland Portugal and its sea, with the Spanish border lands round it (so the country doesn't end at a cliff)
const BOX = { W: -10.6, E: -5.6, S: 36.2, N: 42.8 };

const lon2x = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const lat2y = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };
const x2lon = (x, z) => (x / 2 ** z) * 360 - 180;
const y2lat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export function initCountry({ scene, camera, origin, areas, mobile, invalidate, focal }) {
  const p0 = (origin.lat * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * p0) + 1.175 * Math.cos(4 * p0), mLon = 111412.84 * Math.cos(p0) - 93.5 * Math.cos(3 * p0);
  const X = (lon) => (lon - origin.lon) * mLon, Y = (lat) => (lat - origin.lat) * mLat;   // (same local plane as the pipeline; scene z = −Y)

  // ─── coverage: one texel per area cell, 1 where a detailed area stands ───
  const a0 = areas[0].bounds, cw = a0.maxX - a0.minX, ch = a0.maxY - a0.minY;
  let i0 = Infinity, j0 = Infinity, i1 = -Infinity, j1 = -Infinity;
  const cells = areas.map((a) => { const i = Math.round((a.bounds.minX - a0.minX) / cw), j = Math.round((a.bounds.minY - a0.minY) / ch); i0 = Math.min(i0, i); j0 = Math.min(j0, j); i1 = Math.max(i1, i); j1 = Math.max(j1, j); return [i, j]; });
  // plan: every area in the index; cov: the ones whose far ground has arrived (until then the placeholder stands in for them)
  const CW = i1 - i0 + 1, CH = j1 - j0 + 1, plan = new Uint8Array(CW * CH), cov = new Uint8Array(CW * CH);
  for (const [i, j] of cells) plan[(j - j0) * CW + (i - i0)] = 255;
  const covTex = new THREE.DataTexture(cov, CW, CH, THREE.RedFormat, THREE.UnsignedByteType);
  covTex.minFilter = covTex.magFilter = THREE.NearestFilter; covTex.unpackAlignment = 1; covTex.needsUpdate = true;
  const gx0 = a0.minX + i0 * cw, gy0 = a0.minY + j0 * ch, gx1 = gx0 + CW * cw, gy1 = gy0 + CH * ch;
  // a tile is wholly covered when every cell its rectangle touches is
  const coverState = (x0, y0, x1, y1, A = plan) => {   // 0 none, 1 partly, 2 wholly
    if (x1 <= gx0 || x0 >= gx1 || y1 <= gy0 || y0 >= gy1) return 0;
    const ia = Math.floor((x0 - gx0) / cw), ib = Math.floor((x1 - gx0 - 1e-6) / cw), ja = Math.floor((y0 - gy0) / ch), jb = Math.floor((y1 - gy0 - 1e-6) / ch);
    let any = false, all = true;
    for (let j = ja; j <= jb; j++) for (let i = ia; i <= ib; i++) { const c = i >= 0 && j >= 0 && i < CW && j < CH && A[j * CW + i] > 0; any ||= c; all &&= c; }
    return all ? 2 : any ? 1 : 0;
  };

  const U = {
    uCov: { value: covTex }, uCovBox: { value: new THREE.Vector4(gx0, gy0, gx1 - gx0, gy1 - gy0) },
    uGrid: { value: new THREE.Vector4(gx0, gy0, gx1, gy1) },
  };
  const material = (map, dem, demBox, cut) => {
    const m = new THREE.MeshStandardMaterial({ map, roughness: 1, metalness: 0 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, U); s.uniforms.uDem = { value: dem }; s.uniforms.uDemBox = { value: demBox };
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nuniform vec4 uGrid; varying vec3 vWPos;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
  { // the Earth's curve, from the city's rectangle out
    vec2 g = vec2(transformed.x, -transformed.z), q = max(max(uGrid.xy - g, g - uGrid.zw), 0.);
    transformed.y -= dot(q, q) / ${(2 * R_EARTH).toFixed(1)};
  }
  vWPos = transformed;`);
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D uCov, uDem; uniform vec4 uCovBox, uDemBox; varying vec3 vWPos;`)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
${cut ? `  { vec2 cu = (vec2(vWPos.x, -vWPos.z) - uCovBox.xy) / uCovBox.zw;
    if (all(greaterThanEqual(cu, vec2(0.))) && all(lessThan(cu, vec2(1.))) && texture2D(uCov, cu).r > .5) discard; }` : ''}`)
        .replace('#include <map_fragment>', `#include <map_fragment>
  { // graded towards the city's own far ground (measured side by side at the seam: same mean, but the satellite carries
    // ~2.5× its contrast and a cooler cast): contrast about the local mean (a coarse mip) at 0.6, and a touch darker and warmer
    vec3 mn = textureLod(map, vMapUv, 4.5).rgb;
    diffuseColor.rgb = max(mn + (diffuseColor.rgb - mn) * .6, 0.) * vec3(.9, .93, .78);   // (seam, Sintra 13:00: satellite read 1.13/1.10/1.28× the city's ground)
  }
  // the sea: Terrarium below 0 m (its red byte under 128), per pixel off the tile's own DEM image
  float seaK = smoothstep(.505, .495, texture2D(uDem, uDemBox.xy + vMapUv * uDemBox.zw).r);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.035, .13, .24) + diffuseColor.rgb * .25, seaK);   // (matched to the open-sea plane beside it, 100 km up at 13:00)`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, .3, seaK);')
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n  normal = normalize(mix(normal, normalize((viewMatrix * vec4(0., 1., 0., 0.)).xyz), max(seaK, .45)));   // (land: half the relief: the imagery has its own hill shading)');
    };
    m.customProgramCacheKey = () => `country-${cut ? 1 : 0}`;
    return m;
  };

  // ─── loading ───
  const tiles = new Map();   // key → tile
  const demCache = new Map();   // key → Promise<{ h: Float32Array, tex }>
  const keyOf = (z, x, y) => `${z}/${x}/${y}`;
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const getImage = async (u) => { const r = await fetch(u, { mode: 'cors' }); if (!r.ok) throw new Error(`${r.status} ${u}`); return createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); };
  function dem(z, x, y) {
    const k = keyOf(z, x, y);
    if (!demCache.has(k)) demCache.set(k, (async () => {
      const bmp = await getImage(DEM(z, x, y));
      cx.drawImage(bmp, 0, 0, 256, 256);
      const d = cx.getImageData(0, 0, 256, 256).data, h = new Float32Array(256 * 256);
      for (let i = 0; i < h.length; i++) h[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
      const tex = new THREE.Texture(bmp); tex.flipY = false; tex.colorSpace = THREE.NoColorSpace; tex.generateMipmaps = false;
      tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true; tex.users = 0;
      return { h, tex, bmp, k };
    })().catch((e) => { demCache.delete(k); throw e; }));
    return demCache.get(k);
  }
  const sample = (h, u, v) => {   // bilinear, u/v in DEM pixels
    const x = Math.max(0, Math.min(254.999, u - 0.5)), y = Math.max(0, Math.min(254.999, v - 0.5)), i = x | 0, j = y | 0, fx = x - i, fy = y - j, k = j * 256 + i;
    return (h[k] * (1 - fx) + h[k + 1] * fx) * (1 - fy) + (h[k + 256] * (1 - fx) + h[k + 257] * fx) * fy;
  };

  async function build(t) {
    const { z, x, y } = t, dz = Math.max(0, z - DEM_Z), zd = z - dz, s = 2 ** dz, dx = Math.floor(x / s), dy = Math.floor(y / s);
    const [img, D] = await Promise.all([getImage(IMG(z, x, y)), dem(zd, dx, dy)]);
    if (t.dead) { img.close?.(); return; }
    // this tile's rectangle inside the DEM tile, in pixels
    const ou = ((x - dx * s) / s) * 256, ov = ((y - dy * s) / s) * 256, sp = 256 / s;
    const V = N + 1, n = V * V + 4 * V, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2), H = new Float32Array(V * V);
    let minY = Infinity, maxY = -Infinity;
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const k = j * V + i, u = i / N, v = j / N, lon = x2lon(x + u, z), lat = y2lat(y + v, z);
      const h = sample(D.h, ou + u * sp, ov + v * sp), e = h > 0 ? h - 1 : -1.5;   // (1 m under the areas' ground; a flat sea)
      H[k] = e; minY = Math.min(minY, e); maxY = Math.max(maxY, e);
      pos.set([X(lon), e, -Y(lat)], k * 3); uv.set([u, v], k * 2);
    }
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {   // normals from the height grid (central differences)
      const k = j * V + i, a = Math.max(0, i - 1), b = Math.min(N, i + 1), c = Math.max(0, j - 1), d = Math.min(N, j + 1);
      const ax = pos[(j * V + b) * 3] - pos[(j * V + a) * 3], az = pos[(j * V + b) * 3 + 2] - pos[(j * V + a) * 3 + 2], ay = H[j * V + b] - H[j * V + a];
      const bx = pos[(d * V + i) * 3] - pos[(c * V + i) * 3], bz = pos[(d * V + i) * 3 + 2] - pos[(c * V + i) * 3 + 2], by = H[d * V + i] - H[c * V + i];
      const v = new THREE.Vector3(ax, ay, az).cross(new THREE.Vector3(bx, by, bz)).normalize(); if (v.y < 0) v.negate();
      nor.set([v.x, v.y, v.z], k * 3);
    }
    const idx = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * V + i, b = a + 1, c = a + V, d = c + 1; idx.push(a, c, b, b, c, d); }
    // skirts: each edge hangs a curtain down, so a coarser neighbour never shows a crack
    const drop = Math.max(20, (t.size / N) * 0.6);
    const edges = [[...Array(V).keys()].map((i) => i), [...Array(V).keys()].map((i) => N * V + i), [...Array(V).keys()].map((j) => j * V), [...Array(V).keys()].map((j) => j * V + N)];
    let o = V * V;
    for (const e of edges) {
      const base = o;
      for (const k of e) { pos.set([pos[k * 3], pos[k * 3 + 1] - drop, pos[k * 3 + 2]], o * 3); nor.set(nor.subarray(k * 3, k * 3 + 3), o * 3); uv.set(uv.subarray(k * 2, k * 2 + 2), o * 2); o++; }
      for (let q = 0; q < N; q++) idx.push(e[q], base + q, e[q + 1], e[q + 1], base + q, base + q + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeBoundingSphere();
    const tex = new THREE.Texture(img); tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.needsUpdate = true;
    const demBox = new THREE.Vector4(ou / 256, ov / 256, sp / 256, sp / 256);
    D.tex.users++;
    const mesh = new THREE.Mesh(g, material(tex, D.tex, demBox, t.cover >= 1));
    mesh.name = `pt_${z}_${x}_${y}`; mesh.matrixAutoUpdate = false; mesh.userData.farMerged = true; mesh.visible = false;
    mesh.frustumCulled = false;   // (culled by the quadtree: the curve moves vertices off the CPU bounds)
    mesh.renderOrder = 2;   // after the city: what it covers is rejected before shading
    t.mesh = mesh; t.D = D; t.minY = minY; t.maxY = maxY; t.ready = true;
    group.add(mesh);
    invalidate();
  }

  const group = new THREE.Group(); group.name = 'country'; group.userData.farMerged = true; scene.add(group);
  function tileOf(z, x, y) {
    const k = keyOf(z, x, y);
    let t = tiles.get(k);
    if (!t) {
      const W = x2lon(x, z), E = x2lon(x + 1, z), Nn = y2lat(y, z), S = y2lat(y + 1, z);
      const r = [X(W), Y(S), X(E), Y(Nn)];
      t = { z, x, y, k, r, size: r[2] - r[0], cover: coverState(...r), ready: false, loading: false, fails: 0, used: 0 };
      tiles.set(k, t);
    }
    return t;
  }
  const roots = [];
  for (let y = Math.floor(lat2y(BOX.N, Z0)); y <= Math.floor(lat2y(BOX.S, Z0)); y++) for (let x = Math.floor(lon2x(BOX.W, Z0)); x <= Math.floor(lon2x(BOX.E, Z0)); x++) roots.push([x, y]);

  // ─── selection ───
  const queue = [];
  let inflight = 0;
  const MAXQ = mobile ? 4 : 8, MAX_Z = mobile ? 13 : 14, K = mobile ? 1.6 : 1.15, CAP = mobile ? 220 : 480;
  const frustum = new THREE.Frustum(), _m = new THREE.Matrix4(), _box = new THREE.Box3();
  const camXY = () => [camera.position.x, -camera.position.z, camera.position.y];
  const curve = (x, y) => { const qx = Math.max(gx0 - x, x - gx1, 0), qy = Math.max(gy0 - y, y - gy1, 0); return (qx * qx + qy * qy) / (2 * R_EARTH); };
  function distTo(t, [cx0, cy0, cz0]) {
    const [x0, y0, x1, y1] = t.r, qx = Math.max(x0 - cx0, 0, cx0 - x1), qy = Math.max(y0 - cy0, 0, cy0 - y1);
    const px = Math.min(Math.max(cx0, x0), x1), py = Math.min(Math.max(cy0, y0), y1), gy = (t.ready ? (t.minY + t.maxY) / 2 : 0) - curve(px, py);
    return Math.hypot(qx, qy, cz0 - gy);
  }
  function visible(t) {
    const [x0, y0, x1, y1] = t.r, c0 = Math.min(curve(x0, y0), curve(x1, y1), curve(x0, y1), curve(x1, y0)), c1 = Math.max(curve(x0, y0), curve(x1, y1), curve(x0, y1), curve(x1, y0));
    _box.min.set(x0, (t.ready ? t.minY : -500) - c1 - 50, -y1); _box.max.set(x1, (t.ready ? t.maxY : 2600) - c0 + 50, -y0);
    return frustum.intersectsBox(_box);
  }
  const request = (t, pri) => { if (!t.ready && !t.loading && t.fails < 3) { t.pri = pri; if (!t.queued) { t.queued = true; queue.push(t); } else t.pri = Math.min(t.pri, pri); } };
  let frame = 0;
  const show = [];
  function visit(t, cam, f) {
    t.used = frame;
    if (t.cover === 2 && coverState(...t.r, cov) === 2) return true;   // the city draws itself here
    if (!visible(t)) { if (t.ready) return true; request(t, 1e9 + t.z); return t.ready; }
    const d = distTo(t, cam), texel = t.size / 256;
    const split = t.z < MAX_Z && (texel * f) / Math.max(1, d) > K;
    if (split) {
      const kids = [];
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) kids.push(tileOf(t.z + 1, t.x * 2 + i, t.y * 2 + j));
      const gone = (c) => c.cover === 2 && coverState(...c.r, cov) === 2;
      for (const c of kids) { c.used = frame; if (!gone(c)) request(c, d * (1 + c.z * 0.02)); }
      if (kids.every((c) => c.ready || gone(c))) { let ok = true; for (const c of kids) ok = visit(c, cam, f) && ok; if (ok) return true; }
    }
    if (t.ready) { show.push(t); return true; }
    request(t, d);
    return false;
  }
  function pump() {
    if (!queue.length || inflight >= MAXQ) return;
    queue.sort((a, b) => a.pri - b.pri);
    while (queue.length && inflight < MAXQ) {
      const t = queue.shift(); t.queued = false;
      if (t.ready || t.loading || frame - t.used > 2) continue;
      t.loading = true; inflight++;
      build(t).catch((e) => { t.fails++; if (t.fails >= 3) console.warn('country tile', t.k, e.message); }).finally(() => { t.loading = false; inflight--; pump(); });
    }
  }
  function evict() {
    if (tiles.size < CAP) return;
    const old = [...tiles.values()].filter((t) => t.ready && t.mesh && !t.mesh.visible && t.z > Z0).sort((a, b) => a.used - b.used);
    for (const t of old.slice(0, tiles.size - CAP * 0.8)) {
      group.remove(t.mesh); t.mesh.geometry.dispose(); t.mesh.material.map.image?.close?.(); t.mesh.material.map.dispose(); t.mesh.material.dispose();
      if (--t.D.tex.users <= 0) { t.D.tex.dispose(); t.D.bmp.close?.(); demCache.delete(t.D.k); }
      tiles.delete(t.k); t.dead = true;
    }
    for (const [k, t] of tiles) if (!t.ready && !t.loading && frame - t.used > 600) tiles.delete(k);
  }

  let lastKey = '';
  function update() {
    frame++;
    camera.updateMatrixWorld();
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(_m);
    const cam = camXY(), f = focal();
    show.length = 0;
    for (const [x, y] of roots) visit(tileOf(Z0, x, y), cam, f);
    const key = show.map((t) => t.k).join();
    if (key !== lastKey) {
      lastKey = key;
      for (const t of tiles.values()) if (t.mesh) t.mesh.visible = false;
      for (const t of show) t.mesh.visible = true;
      invalidate();
    }
    pump();
    if (frame % 120 === 0) evict();
  }
  const stats = () => ({ tiles: tiles.size, shown: show.length, loading: inflight, queued: queue.length, maxZ: Math.max(0, ...show.map((t) => t.z)) });
  // the open sea (src/water.js) is one flat plane 160 km across: bent onto the same curve, finely enough for it, or the
  // country's land (which falls away under it) would sink below the water
  function bend(mesh) {
    if (!mesh) return;
    const p = mesh.geometry.parameters, g = new THREE.PlaneGeometry(p?.width || 160000, p?.height || 160000, 96, 96).rotateX(-Math.PI / 2);
    mesh.geometry.dispose(); mesh.geometry = g;
    const m = mesh.material, prev = m.onBeforeCompile, key = m.customProgramCacheKey();
    m.onBeforeCompile = (s, r) => {
      prev.call(m, s, r); s.uniforms.uGrid = U.uGrid;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform vec4 uGrid;').replace('#include <begin_vertex>', `#include <begin_vertex>
  { vec3 w = (modelMatrix * vec4(transformed, 1.)).xyz; vec2 g = vec2(w.x, -w.z), q = max(max(uGrid.xy - g, g - uGrid.zw), 0.);
    transformed.y -= dot(q, q) / ${(2 * R_EARTH).toFixed(1)}; }`);
      // past its depth data the mask's edge rows clamp out to the plane's rim, streaking the sea: fade it out (dithered) over the
      // last few km of the data and let the country's own sea carry on
      s.fragmentShader = s.fragmentShader.replace('diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).r;', `diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).r;
  { vec2 eu = min(vAlphaMapUv, 1. - vAlphaMapUv); float fe = smoothstep(0., .07, min(eu.x, eu.y));
    if (fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453) >= fe) discard; }`);
    };
    m.customProgramCacheKey = () => key + '-curve';
    m.needsUpdate = true;
  }
  // an area's far ground has arrived: the placeholder steps out from under it
  function reveal(a) {
    const i = Math.round((a.bounds.minX - gx0) / cw), j = Math.round((a.bounds.minY - gy0) / ch);
    if (i < 0 || j < 0 || i >= CW || j >= CH) return;
    cov[j * CW + i] = 255; covTex.needsUpdate = true; lastKey = ''; invalidate();
  }
  return { update, stats, group, curve, bend, reveal };
}
