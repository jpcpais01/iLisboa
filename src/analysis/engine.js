// Sunlight engine: how much sun reaches every roof and street in a patch of the city, from the drawn 3D city itself.
//
// One mechanism for both analyses. A top-down "G-buffer" records, for each texel of a square around the view, the
// topmost surface (height, facet normal, which building). Then, for each light direction of a set (the sun every
// 10 minutes of a day, or the year's sun and sky), the city's buildings, ground and tree crowns are drawn into a
// depth map seen from that direction, and one full-screen pass adds what each texel received: a bit per 10 minutes
// for sun hours (so a tap can show the day's timeline), or kWh/m² for solar (beam + circumsolar along the sun, sky
// diffuse from 32 patches of the dome, each blocked by whatever really stands in the way). Directions run in a
// shuffled order a few per frame, so the map fades in like a long exposure and is readable from the first second.
import * as THREE from 'three';

const VS = /* glsl */`varying vec2 vUv; void main() { vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }`;

// top-down G-buffer: R height (m), G/B normal x/z (y ≥ 0 implied), A 0 = nothing, 1 = ground, 2 + seed = a building
const gMat = (flag) => new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  uniforms: { uFlag: { value: flag } },
  vertexShader: /* glsl */`attribute vec4 aStyle, aInfo; varying vec3 vW; varying float vSeed;
    // a building's id: its style seed with its wall top and bay width (the seed alone is 8 bits: neighbours can share it)
    void main() { vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; vSeed = fract(sin(dot(vec3(aStyle.z, aInfo.x, aStyle.w), vec3(12.9898, 78.233, 37.719))) * 43758.5453); gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: /* glsl */`uniform float uFlag; varying vec3 vW; varying float vSeed;
    void main() { vec3 n = normalize(cross(dFdx(vW), dFdy(vW))); if (n.y < 0.) n = -n;
      gl_FragColor = vec4(vW.y, n.x, n.z, uFlag < 1.5 ? 1. : 2. + fract(vSeed) * .98); }`,
});

const ACC = /* glsl */`uniform sampler2D tG, tPrev, tDepth; uniform mat4 uM; uniform vec3 uDir; uniform vec4 uBox; uniform float uMode, uW, uBias, uTx;
uniform vec4 uBit; uniform float uWin; varying vec2 vUv;
void main() {
  vec4 o; vec4 g = texture2D(tG, vUv), prev = texture2D(tPrev, vUv); o = prev;
  if (g.a < .5) { gl_FragColor = o; return; }
  vec3 n = vec3(g.g, sqrt(max(0., 1. - g.g * g.g - g.b * g.b)), g.b);
  vec2 xy = mix(uBox.xy, uBox.zw, vUv);
  vec3 p = vec3(xy.x, g.r, -xy.y);
  float c = dot(n, uDir);
  if (c <= .0) { gl_FragColor = o; return; }
  vec3 q = p + n * uBias * (1.5 - c) + uDir * uBias * .5;   // normal offset: grazing facets need more
  vec3 s = (uM * vec4(q, 1.)).xyz * .5 + .5;
  float lit = 1.;
  if (all(greaterThan(s.xy, vec2(0.))) && all(lessThan(s.xy, vec2(1.)))) {
    lit = 0.;
    for (int i = 0; i < 4; i++) { vec2 d = (vec2(i & 1, i >> 1) - .5) * uTx; lit += step(s.z, texture2D(tDepth, s.xy + d).r + 2e-6) * .25; }
  }
  if (uMode < .5) { if (lit > .5) o += uBit; }
  else o += vec4(lit * c * uW, c * uW, uWin * lit * c * uW, uWin * c * uW);   // all year, open; Oct–Mar beam, open
  gl_FragColor = o;
}`;

// overlay colour: sun hours (popcount of the day's bits) or kWh/m²·yr through a ramp; alpha says where it shows
const COL = /* glsl */`uniform sampler2D tG, tA, tRamp; uniform float uMode, uScale, uLo, uHi, uRefl, uRoofOnly, uSel; varying vec2 vUv;
float bits(float v) { float n = 0.; for (int i = 0; i < 24; i++) { n += mod(v, 2.); v = floor(v * .5); } return n; }
void main() {
  vec4 g = texture2D(tG, vUv), a = texture2D(tA, vUv);
  if (g.a < .5) { gl_FragColor = vec4(0.); return; }
  float v;
  if (uMode < .5) v = (bits(a.r) + bits(a.g) + bits(a.b) + bits(a.a)) * uScale;   // hours
  else { float ny = sqrt(max(0., 1. - g.g * g.g - g.b * g.b)); v = a.r * uScale + uRefl * (1. - ny) * .5; }
  vec3 c = texture2D(tRamp, vec2(clamp((v - uLo) / (uHi - uLo), 0., 1.) * .996 + .002, .5)).rgb;
  float roof = step(1.5, g.a) * step(.17, sqrt(max(0., 1. - g.g * g.g - g.b * g.b)));
  float al = uRoofOnly > .5 ? roof : 1.;
  if (uSel > 0. && abs(g.a - uSel) > 2e-5) { c = mix(c, vec3(dot(c, vec3(.3, .55, .15))), .4); al *= .7; }   // a tapped roof stands out
  gl_FragColor = vec4(c, al);
}`;

export function createEngine(renderer, { N = 1024, M = 2048 } = {}) {
  const gl = renderer.getContext();
  const float = renderer.extensions.has('EXT_color_buffer_float');
  const type = float ? THREE.FloatType : THREE.HalfFloatType;
  const rt = (n, o = {}) => new THREE.WebGLRenderTarget(n, n, { type, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false, ...o });
  const G = rt(N, { depthBuffer: true });
  const A = [rt(N), rt(N)];
  const OUT = new THREE.WebGLRenderTarget(N, N, { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
  const depthTex = new THREE.DepthTexture(M, M, THREE.UnsignedIntType);
  depthTex.minFilter = depthTex.magFilter = THREE.NearestFilter;
  const S = new THREE.WebGLRenderTarget(M, M, { type: THREE.UnsignedByteType, depthTexture: depthTex, depthBuffer: true });

  const quadScene = new THREE.Scene(), quadCam = new THREE.Camera();
  const quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)));
  quad.frustumCulled = false; quadScene.add(quad);
  const acc = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: ACC, depthTest: false, depthWrite: false,
    uniforms: { tG: { value: G.texture }, tPrev: { value: null }, tDepth: { value: depthTex }, uM: { value: new THREE.Matrix4() }, uDir: { value: new THREE.Vector3() },
      uBox: { value: new THREE.Vector4() }, uMode: { value: 0 }, uW: { value: 0 }, uBias: { value: 0.5 }, uTx: { value: 1 / M }, uWin: { value: 0 }, uBit: { value: new THREE.Vector4() } } });
  const col = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: COL, depthTest: false, depthWrite: false,
    uniforms: { tG: { value: G.texture }, tA: { value: null }, tRamp: { value: null }, uMode: { value: 0 }, uScale: { value: 1 }, uLo: { value: 0 }, uHi: { value: 1 }, uRefl: { value: 0 }, uRoofOnly: { value: 0 }, uSel: { value: 0 } } });
  const gGround = gMat(1), gBuild = gMat(2);
  const depthMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
  const top = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 6000); top.up.set(0, 0, -1);
  const lightCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 8000);
  const L = { BUILD: 26, GROUND: 27, TREE: 28 };

  let job = null, cur = 0;
  const _v = new THREE.Vector3(), _c = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();

  function withState(fn) {   // the passes borrow the renderer: everything they touch goes back as it was
    const rt0 = renderer.getRenderTarget(), ac = renderer.autoClear, ov = job.scene.overrideMaterial, fog = job.scene.fog, bg = job.scene.background;
    const cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha(), sm = renderer.shadowMap.enabled, tm = renderer.toneMapping;
    const hidden = []; for (const m of job.objs.trees) if (!m.visible) { m.visible = true; hidden.push(m); }
    renderer.shadowMap.enabled = false; job.scene.fog = null; job.scene.background = null; renderer.toneMapping = THREE.NoToneMapping;
    try { fn(); } finally {
      for (const m of hidden) m.visible = false;
      renderer.setRenderTarget(rt0); renderer.autoClear = ac; job.scene.overrideMaterial = ov; job.scene.fog = fog; job.scene.background = bg;
      renderer.setClearColor(cc, ca); renderer.shadowMap.enabled = sm; renderer.toneMapping = tm;
    }
  }
  function tag(objs) {
    for (const m of objs.build) m.layers.enable(L.BUILD);
    for (const m of objs.ground) m.layers.enable(L.GROUND);
    for (const m of objs.trees) m.layers.enable(L.TREE);
  }
  function gPass() {
    const [x0, y0, x1, y1] = job.box, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, h = (x1 - x0) / 2;
    top.left = -h; top.right = h; top.top = h; top.bottom = -h; top.near = 1; top.far = 6000; top.updateProjectionMatrix();
    top.position.set(cx, 3000, -cy); top.lookAt(cx, 0, -cy); top.updateMatrixWorld();
    renderer.setRenderTarget(G); renderer.setClearColor(0x000000, 0); renderer.clear(true, true, false);
    renderer.autoClear = false;
    job.scene.overrideMaterial = gGround; top.layers.set(L.GROUND); renderer.render(job.scene, top);
    job.scene.overrideMaterial = gBuild; top.layers.set(L.BUILD); renderer.render(job.scene, top);
    for (const t of A) { renderer.setRenderTarget(t); renderer.clear(true, false, false); }
  }
  // a depth map of the city seen from direction d, fitted tightly round the box (and anything that can shade it)
  function lightPass(d) {
    const [x0, y0, x1, y1] = job.box, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    _c.set(cx, job.y0, -cy);
    _r.crossVectors(d, Math.abs(d.y) > 0.999 ? _v.set(0, 0, -1) : _v.set(0, 1, 0)).normalize(); _u.crossVectors(_r, d).normalize();
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const X of [x0, x1]) for (const Y of [y0, y1]) for (const Z of [job.y0, job.y1]) {
      _v.set(X - cx, Z - job.y0, -Y + cy); const a = _v.dot(_r), b = _v.dot(_u);
      a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
    const reach = 3500;   // casters up to this far toward the light (a 30 m block at 1° shades 1.7 km: enough)
    lightCam.left = a0 - 2; lightCam.right = a1 + 2; lightCam.bottom = b0 - 2; lightCam.top = b1 + 2; lightCam.near = 1; lightCam.far = reach + 600;
    lightCam.updateProjectionMatrix();
    lightCam.position.copy(_c).addScaledVector(d, reach); lightCam.up.copy(_u); lightCam.lookAt(_c); lightCam.updateMatrixWorld();
    renderer.setRenderTarget(S); renderer.clear(false, true, false);
    job.scene.overrideMaterial = depthMat; lightCam.layers.set(L.BUILD); lightCam.layers.enable(L.GROUND); lightCam.layers.enable(L.TREE);
    renderer.render(job.scene, lightCam);
    acc.uniforms.uM.value.multiplyMatrices(lightCam.projectionMatrix, lightCam.matrixWorldInverse);
    acc.uniforms.uTx.value = 1 / M;
    acc.uniforms.uBias.value = Math.max(0.25, ((a1 - a0) / M) * 1.5);
  }
  function accumulate(dir) {
    const u = acc.uniforms;
    u.tPrev.value = A[cur].texture; u.uDir.value.copy(dir.d); u.uMode.value = job.mode === 'hours' ? 0 : 1; u.uW.value = dir.w || 0; u.uWin.value = dir.win ? 1 : 0;
    u.uBit.value.set(0, 0, 0, 0); if (dir.bit != null) u.uBit.value.setComponent(dir.bit / 24 | 0, 2 ** (dir.bit % 24));
    u.uBox.value.set(...job.box);
    quad.material = acc; renderer.setRenderTarget(A[1 - cur]); renderer.render(quadScene, quadCam); cur = 1 - cur;
  }
  function colour() {
    const u = col.uniforms, p = job.paint;
    u.tA.value = A[cur].texture; u.tRamp.value = p.ramp; u.uMode.value = job.mode === 'hours' ? 0 : 1;
    u.uLo.value = p.lo; u.uHi.value = p.hi; u.uRefl.value = p.refl || 0; u.uRoofOnly.value = p.roofOnly ? 1 : 0;
    u.uScale.value = job.mode === 'hours' ? (job.step * job.dirs.length) / Math.max(1, job.i) : job.wAll / Math.max(1e-6, job.wDone);   // partial sums stand for the whole set
    quad.material = col; renderer.setRenderTarget(OUT); renderer.setClearColor(0, 0); renderer.clear(true, false, false); renderer.render(quadScene, quadCam);
  }

  return {
    float, N, G, OUT,
    get busy() { return !!job && job.i < job.dirs.length; },
    get progress() { return job ? job.i / job.dirs.length : 0; },
    get job() { return job; },
    // box [minX, minY, maxX, maxY] (local metres, y north); dirs [{ d: Vector3 toward the light, w, bit }]; objs { build, ground, trees }
    start(j) {
      job = { max: 64, ...j, i: 0, wAll: j.dirs.reduce((s, d) => s + (d.w || 0), 0), wDone: 0, gDone: false, objs: j.objs };
      tag(job.objs);
      for (const t of A) t.texture.needsUpdate = false;
    },
    stop() { job = null; },
    // re-tint around one building (its G-buffer id), or none
    highlight(id) { col.uniforms.uSel.value = id || 0; if (job) withState(colour); },
    // up to `budget` ms of passes; true while there is more to do
    step(budget = 6) {
      if (!job || job.i >= job.dirs.length) return false;
      const t0 = performance.now();
      withState(() => {
        if (!job.gDone) { gPass(); job.gDone = true; }
        let n = 0;
        while (job.i < job.dirs.length && (n < 1 || performance.now() - t0 < budget) && n < job.max) {
          const dir = job.dirs[job.i++]; lightPass(dir.d); accumulate(dir); job.wDone += dir.w || 0; n++;
        }
        colour();
      });
      gl.flush();
      return job.i < job.dirs.length;
    },
    // floats of the G-buffer and the sums for a window of texels (i0, j0 from the south-west corner)
    read(i0, j0, w, h) {
      const g = new Float32Array(w * h * 4), a = new Float32Array(w * h * 4);
      if (!float) return null;
      renderer.readRenderTargetPixels(G, i0, j0, w, h, g);
      renderer.readRenderTargetPixels(A[cur], i0, j0, w, h, a);
      return { g, a, w, h };
    },
    dispose() { for (const t of [G, ...A, OUT, S]) t.dispose(); depthTex.dispose(); },
  };
}

// a ramp of sRGB stops as a 256×1 linear texture (what the colour pass samples)
export function rampTexture(stops) {
  const n = 256, data = new Uint8Array(n * 4), c = new THREE.Color(), p = stops.map((h) => new THREE.Color(h));
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * (p.length - 1), k = Math.min(p.length - 2, Math.floor(x));
    c.copy(p[k]).lerp(p[k + 1], x - k);   // (three keeps Colors linear: this blends in linear light)
    data.set([Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), 255], i * 4);
  }
  const t = new THREE.DataTexture(data, n, 1); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}
