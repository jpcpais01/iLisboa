// Linha de vista (line of sight), in the dock's Análise group. Tap the map to place an observer; everything the observer can
// see within the range lights up warm, everything hidden goes cool and dark — walls, roofs, ground and river alike.
//
// How: the same trick as a point-light shadow. From the observer's eye the occluders (terrain and buildings, the far blocks
// too) are drawn into six 90° views laid out in one 3×2 atlas, each texel holding the distance to the first surface in its
// direction. The map overlay (src/layers/overlay.js rides the haze code, which knows every fragment's world position)
// then asks, for each pixel on screen: is this point farther from the eye than the first surface in its direction? Exact
// against the very meshes on screen, no API, and it costs nothing per frame: the atlas is redrawn only when the observer,
// the range or the loaded tiles change. Earth curvature and standard refraction (k = 0.13) are bent into both sides.
//
// "Ponto a ponto": tap A, then B. The verdict comes from a one-pixel render along the ray A→B (same meshes, same answer as
// the colours), the profile below it from the roof raster (src/live/ground.js). The covered area is measured on the GPU
// too: a top-down pass over the range classifies every visible/hidden texel and is read back once.
import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { overlayUniforms as U } from '../materials.js';
import { registerLayer, geo } from './registry.js';
import { claimTap } from '../pick.js';

const R_EFF = 6371000 / (1 - 0.13);   // Earth radius with standard refraction
const RE_K = 1 / (2 * R_EFF);

// ─── uniforms: they ride along with the overlay's (every material that takes the overlay takes these) ───
Object.assign(U, {
  uVsMap: { value: null },
  uVsObs: { value: new THREE.Vector4(0, 0, 0, 1) },    // eye (world) · range (m, horizontal)
  uVsP: { value: new THREE.Vector4(0, 0, 0.001, 1) },  // on · reveal radius · texel angle (rad) · far (m)
  uVsQ: { value: new THREE.Vector4(0.0003, RE_K, 0, 0) },   // half texel (atlas face uv) · 1/(2 Reff) · ring pulse · –
});

// the atlas lookup, shared by the overlay and the area pass. Faces: row 0 = +X −X +Z, row 1 = −Z +Y −Y.
const VS_GLSL = /* glsl */`
uniform sampler2D uVsMap; uniform vec4 uVsObs, uVsP, uVsQ;
vec2 vsUV(vec3 d) {
  vec3 a = abs(d), F, Up; vec2 cell;
  if (a.x >= a.y && a.x >= a.z) { F = vec3(sign(d.x), 0., 0.); Up = vec3(0., 1., 0.); cell = vec2(d.x > 0. ? 0. : 1., 0.); }
  else if (a.z >= a.y) { F = vec3(0., 0., sign(d.z)); Up = vec3(0., 1., 0.); cell = d.z > 0. ? vec2(2., 0.) : vec2(0., 1.); }
  else { F = vec3(0., sign(d.y), 0.); Up = d.y > 0. ? vec3(0., 0., -1.) : vec3(0., 0., 1.); cell = vec2(d.y > 0. ? 1. : 2., 1.); }
  vec3 Rt = cross(F, Up);
  vec2 uv = clamp(vec2(dot(d, Rt), dot(d, Up)) / dot(d, F) * .5 + .5, uVsQ.x, 1. - uVsQ.x);
  return (cell + uv) / vec2(3., 2.);
}
float vsDist(vec3 d) { return dot(texture2D(uVsMap, vsUV(d)), vec4(1., 1. / 255., 1. / 65025., 1. / 16581375.)) * uVsP.w; }
// 0 hidden … 1 visible (4 taps: soft, stable edges). n: geometric normal of the surface.
float vsVis(vec3 wp, vec3 n, out float hd) {
  vec3 d = wp - uVsObs.xyz; hd = length(d.xz);
  float r0 = length(d);
  if (dot(n, d) > 0.) n = -n;   // the side facing the eye
  // normal offset (grows with distance: one texel's footprint) + a small slope bias: no acne on walls or grazing ground
  float tex = r0 * uVsP.z;
  d += n * (tex * 1.6 + .08);
  d.y -= dot(d.xz, d.xz) * uVsQ.y;   // the Earth curves away (with refraction)
  float r = length(d); vec3 dir = d / max(r, 1e-3);
  float c = abs(dot(n, dir)), bias = .15 + tex * (.6 + min(sqrt(max(1. - c * c, 0.)) / max(c, .1), 4.) * .5);
  vec3 t1 = normalize(cross(dir, abs(dir.y) < .95 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))), t2 = cross(dir, t1);
  float k = uVsP.z * .5, v = 0.;
  v += step(r - bias, vsDist(dir + (t1 + t2) * k));
  v += step(r - bias, vsDist(dir + (t1 - t2) * k));
  v += step(r - bias, vsDist(dir - (t1 - t2) * k));
  v += step(r - bias, vsDist(dir - (t1 + t2) * k));
  return v * .25;
}`;

// overlay pass: every surface that takes the map overlay (buildings, relief, far blocks, terrain, water)
THREE.ShaderChunk.fog_pars_fragment += `\n#ifdef USE_FOG\n${VS_GLSL}\n#endif`;
THREE.ShaderChunk.tonemapping_fragment = /* glsl */`
#ifdef USE_FOG
{
  vec3 wp = cameraPosition + vFogRel;
  vec3 gn = normalize(cross(dFdx(wp), dFdy(wp)));   // (outside the branch: derivatives need every pixel of the quad)
  if (uVsP.x > 0.) {
    float hd, vis = vsVis(wp, gn, hd);
    float R = uVsObs.w, aa = max(fwidth(hd), .02);
    float inR = 1. - smoothstep(R - aa, R + aa, hd);
    float rev = uVsP.y, shown = 1. - smoothstep(rev - aa * 2., rev, hd);
    float L = dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722));
    // seen: the city's own colours, warmed and lifted a touch, as if lit from the eye · hidden: a cool, dim blue
    vec3 seen = gl_FragColor.rgb * vec3(1.1, 1.03, .9) + vec3(1., .74, .38) * (L * .16 + uOvLift * .7 + .004);
    vec3 hid = vec3(.25, .33, .62) * (L * .55 + .004 + uOvLift * .8);
    vec3 outC = gl_FragColor.rgb * .78 + vec3(.0, .006, .016) * (1. - L);
    vec3 col = mix(outC, mix(hid, seen, vis), inR);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, col, shown * uVsP.x);
    // range ring, faint rings every 500 m, and the reveal front sweeping out after each placement
    float ring = 1. - smoothstep(aa * .8, aa * 2.2, abs(hd - R));
    float sub = (1. - smoothstep(aa * .5, aa * 1.6, abs(mod(hd + 250., 500.) - 250.))) * inR * step(400., R);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1., .86, .58) * (L * .8 + .08 + uOvLift * 2.), ring * .85 * shown * uVsP.x);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1., .9, .7) * (L * 1.2 + .03), sub * .16 * shown * uVsP.x);
    float front = exp(-pow((rev - hd) / max(R * .025, 6.), 2.)) * step(rev, R * .999) * inR;
    gl_FragColor.rgb += vec3(1., .78, .42) * front * (L * 1.4 + .05) * uVsP.x;
  }
}
#endif
` + THREE.ShaderChunk.tonemapping_fragment;

// ─── occluder materials: distance from the eye, packed into RGBA8 (portable: no float render targets needed) ───
const OCC_VERT = /* glsl */`
uniform vec4 uVsObs; uniform vec4 uVsQ;
varying vec3 vW;
#ifdef HIDE
attribute float aTile; uniform vec4 uHide[16];
#endif
#ifdef HIDET
attribute float aGid; uniform sampler2D uHideT;
#endif
void main() {
  vec3 p = position;
#ifdef HIDE
  { int k = int(aTile + .5); if (uHide[k >> 2][k & 3] > .5) p = vec3(0.); }
#endif
#ifdef HIDET
  { int g = int(aGid + .5); if (texelFetch(uHideT, ivec2(g & 255, g >> 8), 0).g > .5) p = vec3(0.); }
#endif
  vec4 w = modelMatrix * vec4(p, 1.);
  vW = w.xyz;
#ifdef BEND
  vec3 r = w.xyz - uVsObs.xyz; w.y -= dot(r.xz, r.xz) * uVsQ.y;
#endif
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const DIST_FRAG = /* glsl */`
uniform vec4 uVsObs; uniform vec4 uVsP; uniform vec4 uVsQ;
varying vec3 vW;
void main() {
  vec3 r = vW - uVsObs.xyz; r.y -= dot(r.xz, r.xz) * uVsQ.y;
  float v = clamp(length(r) / uVsP.w, 0., .99999);
  vec4 e = fract(v * vec4(1., 255., 65025., 16581375.)); e -= e.yzww * vec4(1. / 255., 1. / 255., 1. / 255., 0.);
  gl_FragColor = e;
}`;
const AREA_FRAG = /* glsl */`
varying vec3 vW;
${VS_GLSL}
void main() {
  vec3 gn = normalize(cross(dFdx(vW), dFdy(vW)));
  float hd, v = vsVis(vW, gn, hd);
  gl_FragColor = vec4(step(.5, v), 1., 0., 1.);
}`;

const OCC = /^(terrain|buildings|f[tbx]_)/;

export function initSight({ renderer, scene, camera, controls, canvas, ground, mobile = false, invalidate = () => {}, blocked = () => false }) {
  const maxTex = renderer.capabilities.maxTextureSize;
  const N = Math.min(mobile ? 1024 : 1536, Math.floor(maxTex / 3));
  const AS = mobile ? 256 : 384;   // area pass resolution
  let atlas = null, areaRT = null, rayRT = null;
  const uni = { uVsObs: U.uVsObs, uVsP: U.uVsP, uVsQ: U.uVsQ, uVsMap: U.uVsMap };
  const mk = (frag, hide, bend, hideT) => new THREE.ShaderMaterial({ vertexShader: OCC_VERT, fragmentShader: frag, uniforms: { ...uni, ...(hide ? { uHide: hide } : {}), ...(hideT ? { uHideT: hideT } : {}) },
    defines: { ...(hide ? { HIDE: 1 } : {}), ...(hideT ? { HIDET: 1 } : {}), ...(bend ? { BEND: 1 } : {}) }, side: THREE.DoubleSide, fog: false });
  const distMat = mk(DIST_FRAG, null, true), areaMat = mk(AREA_FRAG, null, false);
  const hideMats = new WeakMap();   // far merged meshes: their own per-tile flags (main.js keeps them in userData.hideU)
  const matFor = (o, kind) => {
    if (o.userData.hideT) { const T = o.userData.hideT.tex; let m = hideMats.get(T); if (!m) hideMats.set(T, (m = { d: mk(DIST_FRAG, null, true, T), a: mk(AREA_FRAG, null, false, T) })); return m[kind]; }   // far batches (main.js): flags in a texture
    const H = o.userData.hideU; if (!H) return kind === 'd' ? distMat : areaMat;
    let m = hideMats.get(H); if (!m) hideMats.set(H, (m = { d: mk(DIST_FRAG, H, true), a: mk(AREA_FRAG, H, false) }));
    return m[kind];
  };
  const LAYER = 29;
  const cams = [[1, 0, 0, 0, 1, 0], [-1, 0, 0, 0, 1, 0], [0, 0, 1, 0, 1, 0], [0, 0, -1, 0, 1, 0], [0, 1, 0, 0, 0, -1], [0, -1, 0, 0, 0, 1]].map(([fx, fy, fz, ux, uy, uz]) => {
    const c = new THREE.PerspectiveCamera(90, 1, 0.3, 1000); c.layers.set(LAYER); c.userData.F = new THREE.Vector3(fx, fy, fz); c.up.set(ux, uy, uz); return c;
  });
  const CELL = [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]];
  const top = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 8000); top.layers.set(LAYER); top.up.set(0, 0, -1);
  const ray = new THREE.PerspectiveCamera(0.02, 1, 0.3, 1000); ray.layers.set(LAYER);

  // swap the occluders onto our layer and material for one pass, then put everything back
  function withOccluders(kind, fn) {
    const list = [];
    scene.traverseVisible((o) => { if (o.isMesh && !o.isInstancedMesh && OCC.test(o.name) && o.geometry?.attributes?.position) list.push(o); });
    for (const o of list) { o.userData._vsM = o.material; o.material = matFor(o, kind); o.layers.enable(LAYER); }
    const st = { rt: renderer.getRenderTarget(), ac: renderer.autoClear, sa: renderer.shadowMap.autoUpdate, sn: renderer.shadowMap.needsUpdate, cc: renderer.getClearColor(new THREE.Color()), ca: renderer.getClearAlpha() };
    renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = false;
    try { fn(); } finally {
      for (const o of list) { o.material = o.userData._vsM; delete o.userData._vsM; o.layers.disable(LAYER); }
      renderer.setRenderTarget(st.rt); renderer.autoClear = st.ac; renderer.shadowMap.autoUpdate = st.sa; renderer.shadowMap.needsUpdate = st.sn; renderer.setClearColor(st.cc, st.ca);
    }
    return list.length;
  }
  const _v = new THREE.Vector3();
  function renderAtlas(eye, far) {
    if (!atlas) {
      atlas = new THREE.WebGLRenderTarget(3 * N, 2 * N, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, generateMipmaps: false, depthBuffer: true });
      atlas.texture.colorSpace = THREE.NoColorSpace;
    }
    U.uVsMap.value = atlas.texture;
    U.uVsObs.value.set(eye.x, eye.y, eye.z, state.R);
    U.uVsP.value.z = (Math.PI / 2) / N * 1.15; U.uVsP.value.w = far;
    U.uVsQ.value.x = 0.5 / N;
    return withOccluders('d', () => {
      atlas.scissorTest = false; atlas.viewport.set(0, 0, 3 * N, 2 * N);
      renderer.setRenderTarget(atlas); renderer.setClearColor(0xffffff, 1); renderer.clear(true, true, false);
      renderer.autoClear = false;
      cams.forEach((c, k) => {
        c.near = 0.3; c.far = far; c.updateProjectionMatrix();
        c.position.copy(eye); c.lookAt(_v.copy(eye).add(c.userData.F)); c.updateMatrixWorld();
        const [i, j] = CELL[k];
        atlas.viewport.set(i * N, j * N, N, N); atlas.scissor.set(i * N, j * N, N, N); atlas.scissorTest = true;
        renderer.setRenderTarget(atlas); renderer.render(scene, c);
      });
      atlas.scissorTest = false; atlas.viewport.set(0, 0, 3 * N, 2 * N);
    });
  }
  // visible share of the range, seen from straight above (plan area), and the farthest point seen
  const areaBuf = new Uint8Array(AS * AS * 4);
  function measureArea(eye) {
    if (!areaRT) areaRT = new THREE.WebGLRenderTarget(AS, AS, { type: THREE.UnsignedByteType, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, generateMipmaps: false });
    const R = state.R;
    top.left = -R; top.right = R; top.top = R; top.bottom = -R; top.near = 1; top.far = 9000; top.updateProjectionMatrix();
    top.position.set(eye.x, 4000, eye.z); top.lookAt(eye.x, 0, eye.z); top.updateMatrixWorld();
    withOccluders('a', () => {
      renderer.setRenderTarget(areaRT); renderer.setClearColor(0x000000, 0); renderer.autoClear = true; renderer.render(scene, top);
      renderer.readRenderTargetPixels(areaRT, 0, 0, AS, AS, areaBuf);
    });
    let n = 0, v = 0, far = 0;
    const px = (2 * R) / AS;
    for (let j = 0; j < AS; j++) for (let i = 0; i < AS; i++) {
      const dx = (i + 0.5) * px - R, dy = (j + 0.5) * px - R, h = Math.hypot(dx, dy);
      if (h > R) continue;
      const o = (j * AS + i) * 4;
      if (!areaBuf[o + 1]) continue;
      n++; if (areaBuf[o] > 127) { v++; if (h > far) far = h; }
    }
    return { share: n ? v / n : 0, km2: n ? (v / n) * Math.PI * R * R / 1e6 : 0, far };
  }
  // the first surface along eye→target: one-pixel render down the ray (the same meshes the colours come from)
  const rayBuf = new Uint8Array(4);
  function firstHit(eye, tgt) {
    if (!rayRT) rayRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, generateMipmaps: false });
    const d = eye.distanceTo(tgt), far = d + 50;
    const P = U.uVsP.value, keepW = P.w, keepO = U.uVsObs.value.clone();
    U.uVsObs.value.set(eye.x, eye.y, eye.z, keepO.w); P.w = far;
    ray.near = 0.3; ray.far = far; ray.updateProjectionMatrix();
    ray.position.copy(eye); ray.up.set(0, 1, 0); if (Math.abs(_v.copy(tgt).sub(eye).normalize().y) > 0.999) ray.up.set(0, 0, -1);
    ray.lookAt(tgt); ray.updateMatrixWorld();
    withOccluders('d', () => {
      renderer.setRenderTarget(rayRT); renderer.setClearColor(0xffffff, 1); renderer.autoClear = true; renderer.render(scene, ray);
      renderer.readRenderTargetPixels(rayRT, 0, 0, 1, 1, rayBuf);
    });
    P.w = keepW; U.uVsObs.value.copy(keepO);
    const v = (rayBuf[0] + rayBuf[1] / 255 + rayBuf[2] / 65025 + rayBuf[3] / 16581375) / 255;
    return v >= 0.9999 ? Infinity : v * far;
  }

  // ─── where a tap lands: march the roof raster + terrain, then refine on the tile meshes near the hit ───
  const rc = new THREE.Raycaster(), ndc = new THREE.Vector2(), P = new THREE.Vector3();
  function meshesNear(Pt, pad = 40) {
    const near = [];
    scene.traverseVisible((m) => {
      if (!m.isMesh || m.userData.farMerged || !/^(terrain|buildings)/.test(m.name)) return;
      if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
      const s = m.geometry.boundingSphere; _v.copy(s.center).applyMatrix4(m.matrixWorld);
      const dx = _v.x - Pt.x, dz = _v.z - Pt.z;   // (horizontal: a point dropped from above)
      if (Math.hypot(dx, dz) < s.radius * m.matrixWorld.getMaxScaleOnAxis() + pad) near.push(m);
    });
    return near;
  }
  // the top surface at a map point (x east, n north): a ray dropped onto the drawn meshes, else the rasters
  const DOWN = new THREE.Vector3(0, -1, 0);
  function snap(x, n) {
    const g = ground.at(x, n), rf = ground.roofAt(x, n);
    P.set(x, 3000, -n);
    const near = meshesNear(P, 10);
    rc.set(P, DOWN); rc.far = 6000;
    const h = near.length ? rc.intersectObjects(near, false)[0] : null;
    rc.far = Infinity;
    if (h) return { x, n, s: h.point.y, roof: h.object.name.startsWith('buildings') };
    return { x, n, s: Math.max(g, rf), roof: rf > g + 1 };
  }
  function pickPoint(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    rc.setFromCamera(ndc, camera);
    const o = rc.ray.origin, d = rc.ray.direction;
    let t = 0, prev = 0, hit = -1;
    for (let n = 0; n < 4000 && t < 30000; n++) {
      P.copy(o).addScaledVector(d, t);
      const g = ground.at(P.x, -P.z), rf = ground.roofAt(P.x, -P.z);
      if (P.y <= Math.max(g, rf)) { hit = t; break; }
      prev = t; t += Math.min(8, Math.max(0.5, t * 0.002));
    }
    if (hit < 0) return null;
    // the meshes under the coarse hit (tile meshes only: far blocks hide per tile on the GPU, the CPU copy does not know)
    P.copy(o).addScaledVector(d, hit);
    const near = meshesNear(P);
    rc.near = Math.max(0, prev - 40); rc.far = hit + 60;
    const hits = near.length ? rc.intersectObjects(near, false) : [];
    rc.near = 0; rc.far = Infinity;
    const h = hits[0];
    const p = h ? h.point : P;
    const onRoof = h ? h.object.name.startsWith('buildings') : ground.roofAt(P.x, -P.z) > ground.at(P.x, -P.z) + 1;
    return { x: p.x, n: -p.z, s: p.y, roof: onRoof };
  }

  // ─── state ───
  const KEY = 'ilisboa.sight';
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { /* private mode */ }
  const state = { on: false, mode: saved.mode === 'p2p' ? 'p2p' : 'pano', h: +saved.h || 1.7, th: +saved.th || 1.7, R: [500, 1000, 2000, 5000].includes(+saved.R) ? +saved.R : 2000, A: saved.A || null, B: saved.B || null, res: null, area: null };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ mode: state.mode, h: state.h, th: state.th, R: state.R, A: state.A, B: state.B })); } catch { /* ignore */ } };
  const eyeOf = (p, h) => new THREE.Vector3(p.x, p.s + h, -p.n);

  // ─── markers: the eye (and target) as pins that stay readable through buildings, the sight line between them ───
  const group = new THREE.Group(); group.name = 'sight'; group.userData.farMerged = true; group.visible = false; scene.add(group);
  const pinTex = (ring, glyph) => {
    const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 20, 64, 64, 64); grd.addColorStop(0, 'rgba(255,214,150,0.55)'); grd.addColorStop(1, 'rgba(255,214,150,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
    g.beginPath(); g.arc(64, 64, 30, 0, Math.PI * 2); g.fillStyle = '#fffdf8'; g.fill(); g.lineWidth = 7; g.strokeStyle = ring; g.stroke();
    g.strokeStyle = ring; g.fillStyle = ring; g.lineWidth = 4.5; g.lineCap = 'round';
    if (glyph === 'eye') { g.beginPath(); g.moveTo(46, 64); g.quadraticCurveTo(64, 46, 82, 64); g.quadraticCurveTo(64, 82, 46, 64); g.stroke(); g.beginPath(); g.arc(64, 64, 6.5, 0, Math.PI * 2); g.fill(); }
    else if (glyph === 'tgt') { g.beginPath(); g.arc(64, 64, 13, 0, Math.PI * 2); g.stroke(); g.beginPath(); g.arc(64, 64, 4.5, 0, Math.PI * 2); g.fill(); }
    else { g.beginPath(); g.moveTo(54, 54); g.lineTo(74, 74); g.moveTo(74, 54); g.lineTo(54, 74); g.stroke(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  };
  const sprite = (tex, s) => { const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false, toneMapped: false }));
    m.scale.setScalar(s); m.renderOrder = 1e5 + 2; m.frustumCulled = false; group.add(m); return m; };
  const S = mobile ? 0.06 : 0.045;
  const pinA = sprite(pinTex('#123a7d', 'eye'), S), pinB = sprite(pinTex('#b45a3a', 'tgt'), S * 0.9), pinX = sprite(pinTex('#d23b2f', 'x'), S * 0.7);
  const pole = (col) => { const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: 0.85, fog: false, toneMapped: false })); l.renderOrder = 1e5; l.frustumCulled = false; group.add(l); return l; };
  const poleA = pole(0xfff6e6), poleB = pole(0xfff6e6);
  const lineMat = (color, dashed) => new LineMaterial({ color, linewidth: mobile ? 3.5 : 3, depthTest: false, transparent: true, opacity: 0.95, dashed, dashSize: 6, gapSize: 5, worldUnits: false, toneMapped: false });
  const clearL = new Line2(new LineGeometry(), lineMat(0xffd27a, false)), blockL = new Line2(new LineGeometry(), lineMat(0xff5a48, true));
  for (const l of [clearL, blockL]) { l.renderOrder = 1e5 + 1; l.frustumCulled = false; group.add(l); }
  const setPole = (l, p, h) => { const a = l.geometry.attributes.position; a.setXYZ(0, p.x, p.s, -p.n); a.setXYZ(1, p.x, p.s + h, -p.n); a.needsUpdate = true; };
  const setSeg = (l, a, b) => { if (!a) { l.visible = false; return; } l.visible = true; l.geometry.setPositions([a.x, a.y, a.z, b.x, b.y, b.z]); l.computeLineDistances(); };
  const fitLines = () => { const r = renderer.getSize(new THREE.Vector2()); clearL.material.resolution.copy(r); blockL.material.resolution.copy(r); };
  fitLines(); addEventListener('resize', fitLines);

  // ─── compute ───
  let reveal = { t0: 0, from: 0, to: 0 }, raf = 0, dirty = false, lastSig = '', dueAt = 0;
  function animate() {
    cancelAnimationFrame(raf);
    const step = (now) => {
      const k = Math.min(1, (now - reveal.t0) / 900), e = 1 - (1 - k) ** 3;
      U.uVsP.value.y = reveal.from + (reveal.to - reveal.from) * e; invalidate();
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }
  function compute(sweep = false) {
    dirty = false;
    const A = state.A;
    if (!state.on || !A) { U.uVsP.value.x = 0; group.visible = false; paint(); invalidate(); return; }
    const eye = eyeOf(A, state.h);
    const t0 = performance.now();
    renderAtlas(eye, state.R * 1.02 + 30);
    state.area = measureArea(eye);
    state.res = null;
    if (state.mode === 'p2p' && state.B) {
      const tgt = eyeOf(state.B, state.th), d = eye.distanceTo(tgt), hit = firstHit(eye, tgt), tol = 0.8 + d * 0.002;
      state.res = { d, hd: Math.hypot(tgt.x - eye.x, tgt.z - eye.z), dz: tgt.y - eye.y, blocked: hit < d - tol, hit, eye, tgt };
    }
    state.ms = performance.now() - t0;
    U.uVsP.value.x = 1;
    if (sweep) { reveal = { t0: performance.now(), from: 0, to: state.R * 1.05 }; animate(); } else { U.uVsP.value.y = state.R * 1.05; }
    // markers
    group.visible = true;
    pinA.position.copy(eye); setPole(poleA, A, state.h);
    const B = state.mode === 'p2p' ? state.B : null;
    pinB.visible = poleB.visible = !!B; pinX.visible = false; clearL.visible = blockL.visible = false;
    if (B) {
      const r = state.res; pinB.position.copy(r.tgt); setPole(poleB, B, state.th);
      if (r.blocked) {
        const hp = r.eye.clone().lerp(r.tgt, r.hit / r.d);
        setSeg(clearL, r.eye, hp); setSeg(blockL, hp, r.tgt); pinX.visible = true; pinX.position.copy(hp);
      } else setSeg(clearL, r.eye, r.tgt);
    }
    paint(); handle?.refresh(); invalidate();
  }
  // tiles stream in and out as the view moves: redraw the atlas once things settle (geometry count is a cheap signature)
  const watch = setInterval(() => {
    if (!state.on || !state.A) return;
    const sig = `${renderer.info.memory.geometries}`;
    if (sig !== lastSig) { lastSig = sig; dueAt = performance.now() + 700; dirty = true; }
    if (dirty && performance.now() > dueAt) compute(false);
  }, 350);
  void watch;

  // ─── the card ───
  const el = document.createElement('section');
  el.className = 'sight-card'; el.hidden = true; el.setAttribute('aria-label', 'Linha de vista');
  el.innerHTML = `
    <header><b class="ti">Linha de vista</b><button type="button" class="x" aria-label="Fechar">×</button></header>
    <div class="seg" role="tablist"><button type="button" data-m="pano" role="tab">Panorama</button><button type="button" data-m="p2p" role="tab">Ponto a ponto</button></div>
    <label class="row"><span>Observador</span><input type="range" class="h" min="0" max="1000" step="1" aria-label="Altura do observador"><output class="hv"></output></label>
    <label class="row tgt"><span>Alvo</span><input type="range" class="th" min="0" max="1000" step="1" aria-label="Altura do alvo"><output class="thv"></output></label>
    <div class="row rr"><span>Alcance</span><div class="chips">${[500, 1000, 2000, 5000].map((r) => `<button type="button" data-r="${r}">${r < 1000 ? r + ' m' : r / 1000 + ' km'}</button>`).join('')}</div></div>
    <div class="out"></div>
    <div class="key"><i class="k-vis"></i>visível<i class="k-hid"></i>oculto<span class="ms"></span></div>`;
  document.body.appendChild(el);
  const $ = (s) => el.querySelector(s);
  // heights: 0.5 m to 300 m on a log scale (a person, a window, a rooftop, a drone, a tower)
  const H0 = 0.5, H1 = 300, toH = (v) => H0 * (H1 / H0) ** (v / 1000), toV = (h) => Math.round((Math.log(h / H0) / Math.log(H1 / H0)) * 1000);
  const snapH = (h) => (h < 3 ? Math.round(h * 10) / 10 : h < 20 ? Math.round(h * 2) / 2 : h < 100 ? Math.round(h) : Math.round(h / 5) * 5);
  const nf1 = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 }), nf2 = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 2 });
  const fmtH = (h) => `${nf1.format(h)} m`;
  const fmtD = (d) => (d < 1000 ? `${Math.round(d)} m` : `${nf2.format(d / 1000)} km`);
  $('.h').value = toV(state.h); $('.th').value = toV(state.th);
  let slideT = 0;
  const onSlide = (k) => (e) => {
    state[k] = snapH(toH(+e.target.value)); save(); paint();
    clearTimeout(slideT); slideT = setTimeout(() => compute(false), mobile ? 90 : 30);   // live while dragging, a frame or two behind
  };
  $('.h').addEventListener('input', onSlide('h')); $('.th').addEventListener('input', onSlide('th'));
  for (const b of el.querySelectorAll('.seg button')) b.addEventListener('click', () => { state.mode = b.dataset.m; if (state.mode === 'pano') state.B = null; save(); compute(false); paint(); });
  for (const b of el.querySelectorAll('.chips button')) b.addEventListener('click', () => { state.R = +b.dataset.r; save(); compute(true); });
  $('.x').addEventListener('click', () => handle.setOn(false));

  function profileSVG(r) {
    // terrain + roofs sampled along the ground track, heights relative to the curved Earth as seen from the eye
    const W = 300, Hh = 74, n = 120, A = state.A, B = state.B;
    const pts = [];
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i <= n; i++) {
      const f = i / n, x = A.x + (B.x - A.x) * f, y = A.n + (B.n - A.n) * f, s = f * r.hd;
      const g = ground.at(x, y), rf = ground.roofAt(x, y), drop = s * s * RE_K;
      const top = Math.max(g, rf > g ? rf : g) - drop;
      pts.push({ s, g: g - drop, t: top }); lo = Math.min(lo, g - drop); hi = Math.max(hi, top);
    }
    const e0 = r.eye.y, e1 = r.tgt.y - r.hd * r.hd * RE_K;
    lo = Math.min(lo, e0, e1) - 2; hi = Math.max(hi, e0, e1) + 4;
    const X = (s) => (s / Math.max(r.hd, 1)) * W, Y = (z) => Hh - ((z - lo) / (hi - lo)) * Hh;
    const area = (k) => `M0 ${Hh} ` + pts.map((p) => `L${X(p.s).toFixed(1)} ${Y(p[k]).toFixed(1)}`).join(' ') + ` L${W} ${Hh} Z`;
    const hx = r.blocked ? X((r.hit / r.d) * r.hd) : W, hy = r.blocked ? Y(e0 + (e1 - e0) * (r.hit / r.d)) : Y(e1);
    return `<svg class="prof" viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" aria-hidden="true">
      <path d="${area('t')}" class="bld"/><path d="${area('g')}" class="gnd"/>
      <line x1="0" y1="${Y(e0).toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" class="ok"/>
      ${r.blocked ? `<line x1="${hx.toFixed(1)}" y1="${hy.toFixed(1)}" x2="${W}" y2="${Y(e1).toFixed(1)}" class="no"/><circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="3.2" class="hit"/>` : ''}
      <circle cx="0" cy="${Y(e0).toFixed(1)}" r="3.6" class="pa"/><circle cx="${W}" cy="${Y(e1).toFixed(1)}" r="3.6" class="pb"/></svg>`;
  }
  function paint() {
    el.classList.toggle('p2p', state.mode === 'p2p');
    for (const b of el.querySelectorAll('.seg button')) b.setAttribute('aria-selected', String(b.dataset.m === state.mode));
    for (const b of el.querySelectorAll('.chips button')) b.setAttribute('aria-pressed', String(+b.dataset.r === state.R));
    $('.hv').textContent = fmtH(state.h); $('.thv').textContent = fmtH(state.th);
    const out = $('.out'), A = state.A;
    $('.ms').textContent = state.ms ? `${Math.round(state.ms)} ms` : '';
    if (!A) { out.innerHTML = `<p class="hint">${state.mode === 'p2p' ? 'Toque no mapa no ponto de partida.' : 'Toque no mapa para pôr o observador.'}</p>`; return; }
    const where = A.roof ? 'no telhado' : 'acima do chão';
    let html = '';
    if (state.mode === 'p2p') {
      const r = state.res;
      if (!r) html = `<p class="hint">Agora toque no alvo.</p>`;
      else html = `<p class="verdict ${r.blocked ? 'no' : 'ok'}"><b>${r.blocked ? 'Sem linha de vista' : 'À vista'}</b>${r.blocked ? ` · obstáculo a ${fmtD((r.hit / r.d) * r.hd)}` : ''}</p>
        ${profileSVG(r)}<p class="facts"><span>${fmtD(r.hd)}</span><span>desnível ${r.dz >= 0 ? '+' : '−'}${fmtH(Math.abs(Math.round(r.dz)))}</span><button type="button" class="swap">Trocar A ⇄ B</button></p>`;
    } else if (state.area) {
      const a = state.area;
      html = `<p class="facts big"><span><b>${Math.round(a.share * 100)} %</b> visível</span><span><b>${nf2.format(a.km2)}</b> km²</span><span>até <b>${fmtD(a.far)}</b></span></p>`;
    }
    out.innerHTML = html + `<p class="sub">Olhos a ${fmtH(state.h)} ${where} · ${Math.round(A.s + state.h)} m de altitude</p>`;
    out.querySelector('.swap')?.addEventListener('click', () => { [state.A, state.B] = [state.B, state.A]; [state.h, state.th] = [state.th, state.h]; $('.h').value = toV(state.h); $('.th').value = toV(state.th); save(); compute(true); });
  }

  // ─── taps: while the tool is on it gets the map's taps first (before vehicles, stops and landmarks) ───
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { if (e.isPrimary) down = { x: e.clientX, y: e.clientY, t: e.timeStamp }; }, { capture: true });
  canvas.addEventListener('pointerup', (e) => {
    if (!state.on || !down || !e.isPrimary || blocked()) return;
    const tap = Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8 && e.timeStamp - down.t < 600; down = null;
    if (!tap) return;
    const p = pickPoint(e.clientX, e.clientY); if (!p) return;
    claimTap('sight');
    if (state.mode === 'p2p' && state.A && !state.B) { state.B = p; save(); compute(false); return; }
    state.A = p; state.B = null; save(); compute(true);
  }, { capture: true });

  const ICON = '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/><path d="M12 2v2M12 20v2"/>';
  const handle = registerLayer({
    id: 'linha-vista', label: 'Linha de vista', group: 'analysis', icon: ICON, exclusive: 'tap-tool',
    about: 'Line of sight / viewshed on the 3D city: from an observer (eye height above the ground or roof) every wall, roof and street within the range is coloured visible (warm) or hidden (cool), plus a point-to-point check with an elevation profile. Exact against the drawn model (OSM buildings with DGT 2024 LiDAR heights, Copernicus DEM terrain), Earth curvature and refraction included; trees and street furniture do not block.',
    ask: [{
      name: 'line_of_sight', label: ['a calcular a linha de vista', 'computing line of sight'],
      description: 'Line-of-sight analysis on the 3D city model, drawn on screen for the user (opens Linha de vista). With only "from": a viewshed — share and area (km²) of the land within radius_m that the observer can see, and the farthest visible point. With "to" as well: can the observer at "from" see the target at "to"? Returns visible true/false, distance, height difference, and where the first obstruction is. Buildings and terrain block; trees do not. Give lat/lon you are confident of; points snap onto the ground or roof there.',
      input_schema: { type: 'object', properties: {
        from: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' } }, required: ['lat', 'lon'] },
        to: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' } }, required: ['lat', 'lon'] },
        observer_height_m: { type: 'number', description: 'Eye height above the ground/roof at "from" (default 1.7)' },
        target_height_m: { type: 'number', description: 'Height above the ground/roof at "to" (default 1.7)' },
        radius_m: { type: 'integer', enum: [500, 1000, 2000, 5000], description: 'Viewshed range (default 2000)' },
      }, required: ['from'] },
      async run({ from, to, observer_height_m, target_height_m, radius_m } = {}) {
        try {
          const a = geo.toLocal(from.lat, from.lon), b = to ? geo.toLocal(to.lat, to.lon) : null;
          if (!isFinite(a[0])) return { error: 'Point outside the map.' };
          // frame the observer so its tiles stream in at full detail, then let them land
          const tgt = new THREE.Vector3(a[0], ground.at(a[0], a[1]), -a[1]), off = camera.position.clone().sub(controls.target);
          const want = Math.min(Math.max(off.length(), 600), 1600); off.setLength(want);
          controls.target.copy(tgt); camera.position.copy(tgt).add(off); controls.update?.(); invalidate(true);
          ground.roofAt(a[0], a[1]);
          await new Promise((r) => setTimeout(r, 3500));
          if (target_height_m) state.th = Math.max(0, +target_height_m);
          sight.place(a[0], a[1], Math.max(0.3, +observer_height_m || 1.7), { R: radius_m || (b ? Math.max(1000, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1000) * 1000) : 2000), mode: b ? 'p2p' : 'pano', B: b });
          const src = 'iLisboa 3D model: OSM buildings, DGT 2024 LiDAR heights, Copernicus DEM; Earth curvature + refraction k=0.13';
          const ll = (v) => { const [la, lo] = geo.toLatLon(v.x, -v.z); return { lat: +la.toFixed(6), lon: +lo.toFixed(6) }; };
          if (b) {
            const r = state.res; if (!r) return { error: 'Could not compute.' };
            const hit = r.blocked ? r.eye.clone().lerp(r.tgt, r.hit / r.d) : null;
            return { visible: !r.blocked, distance_m: Math.round(r.hd), height_difference_m: Math.round(r.dz), observer_on_roof: !!state.A.roof, observer_eye_altitude_m: Math.round(r.eye.y),
              obstruction: hit ? { distance_from_observer_m: Math.round((r.hit / r.d) * r.hd), altitude_m: Math.round(hit.y), ...ll(hit) } : null, source: src };
          }
          const A = state.area; if (!A) return { error: 'Could not compute.' };
          return { radius_m: state.R, visible_share_pct: Math.round(A.share * 100), visible_area_km2: +A.km2.toFixed(3), farthest_visible_m: Math.round(A.far), observer_on_roof: !!state.A.roof,
            observer_eye_altitude_m: Math.round(state.A.s + state.h), source: src };
        } catch (e) { return { error: String(e?.message || e) }; }
      },
    }],
    set(v) {
      state.on = v; el.hidden = !v; document.body.classList.toggle('sighting', v);
      if (v) { lastSig = `${renderer.info.memory.geometries}`; compute(true); }
      else { U.uVsP.value.x = 0; group.visible = false; cancelAnimationFrame(raf); atlas?.dispose(); atlas = null; U.uVsMap.value = null; invalidate(); }
      paint();
    },
    status: () => {
      if (!state.A) return 'toque no mapa';
      if (state.mode === 'p2p' && state.res) return state.res.blocked ? 'sem linha de vista' : 'à vista';
      return state.area ? `${fmtH(state.h)} · ${Math.round(state.area.share * 100)} % visível` : fmtH(state.h);
    },
  });
  paint();

  const sight = {
    get state() { return state; },
    // test hooks: place by lat/lon-free local metres (x east, n north), or tap a screen point
    place(x, n, h, { mode, B, R } = {}) {
      if (h) state.h = h; if (R) state.R = R; if (mode) state.mode = mode;
      state.A = snap(x, n); state.B = B ? snap(B[0], B[1]) : null; save(); if (!state.on) handle.setOn(true); else compute(true);
      $('.h').value = toV(state.h);
      return state;
    },
    tap: (cx, cy) => pickPoint(cx, cy),
    _dbg: { firstHit, get atlas() { return atlas; }, N, renderer, eye: () => state.A && eyeOf(state.A, state.h) },
    compute,
  };
  return sight;
}
