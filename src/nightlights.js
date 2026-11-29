// Street lighting after dusk, from the lamps themselves.
//
// Each area's lamps (lamps.bin, positions) and their classes (lampk.bin: the road each one lights and the kind of lamp, see
// pipeline/lib/lampclass.mjs) drive three things:
//  · the ground: an illuminance map per area (lux, RGB by lamp colour), splatted on the CPU from each lamp's cosine-law
//    footprint and sampled by the ground shader (light = albedo × illuminance). Avenues come out brighter than lanes because
//    their lamps are, parks and roofs stay dark because nothing lights them. Fine (4 m) near the view, coarse (24 m) beyond;
//    the coarse one carries the same flux, so the hand-over doesn't change the picture.
//  · the lamps as seen: one sprite each, sized and dimmed by the light that actually reaches the camera (intensity toward
//    the view / distance²), so far away a lamp is a faint sub-pixel spark rather than a 3-pixel gold bead.
//  · the river: lamps near the water are binned by screen column every frame the view moves; the water shader reflects the
//    few brightest per column through its own wave normals and slope statistics (src/materials.js), so each streak hangs
//    under the light that makes it and moves with the waves.
import * as THREE from 'three';
import { nightUniforms, LIGHT_EMAX } from './materials.js';

// per class (pipeline/lib/lampclass.mjs): flux (lm), mounting height (m), and the share of the peak intensity seen from
// above (an old lantern glows all round; a full cut-off LED head shows little but its lit pavement)
//            ?     motorway primary second. tertiary resid. lane  bridge dark
const FLUX = [4000, 22000, 15000, 11000, 7500, 4500, 2500, 15000, 0];
const HGT = [6, 12, 10, 9, 8, 6, 4.6, 8, 6];
const UP = [0.12, 0.05, 0.07, 0.08, 0.1, 0.13, 0.16, 0.08, 0];
// lamp colours, linear RGB at unit luminance: high-pressure sodium (~2000 K), warm LED (3000 K), neutral LED (4000 K)
const lum = (c) => c.map((v) => v / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]));
const COL = [lum([1, 0.43, 0.07]), lum([1, 0.6, 0.3]), lum([1, 0.8, 0.6])];
const peak = (c) => (FLUX[c] / (2 * Math.PI)) * 1.25;   // cd, straight down-ish (a road luminaire throws ~1.25× the Lambertian peak)

const BINS = 96;

export function initNight({ renderer, camera, isMobile, uNight, url, onChange = () => {} }) {
  const K = isMobile ? 4 : 8;   // lamps reflected per screen column (each costs the water two texel fetches a pixel)
  const FINE = isMobile ? 8 : 4, COARSE = isMobile ? 40 : 24, MAXFINE = isMobile ? 4 : 10;
  const black = new THREE.DataTexture(new Uint8Array(4), 1, 1); black.needsUpdate = true;
  const lights = new Map();   // area → { pos, k, n }
  const shore = [];           // reflection candidates per area: { a, d: Float32Array(x, y, z, I, r, g, b) }
  const binData = new Float32Array(BINS * K * 2 * 4), binTex = new THREE.DataTexture(binData, BINS, K * 2, THREE.RGBAFormat, THREE.FloatType);
  binTex.minFilter = binTex.magFilter = THREE.NearestFilter; binTex.needsUpdate = true;
  nightUniforms.uLampBins.value = binTex; nightUniforms.uBin.value.y = K;

  const lightU = (a) => (a.lightU ||= { value: black });

  function load(a) {
    if (a.lampsP) return a.lampsP;
    const get = (f) => fetch(url(a, f)).then((r) => (r.ok ? r.arrayBuffer() : new ArrayBuffer(0))).catch(() => new ArrayBuffer(0));
    return (a.lampsP = Promise.all([get('lamps.bin'), get('lampk.bin')]).then(([pb, kb]) => {
      const pos = new Float32Array(pb), n = pos.length / 3;
      let k = new Uint8Array(kb);
      if (k.length !== n) {   // tiles built before the classes: residential, the type by position
        k = new Uint8Array(n); for (let i = 0; i < n; i++) k[i] = 5 | ((((pos[i * 3] * 0.013 + pos[i * 3 + 2] * 0.007) % 1 + 1) % 1 < 0.42 ? 1 : 0) << 4);
      }
      const L = { pos, k, n }; lights.set(a, L);
      return L;
    }));
  }

  // ─── ground illuminance map ───
  // E(r) = I h / (h² + r²)^1.5 on the horizontal, cut off at 3.5 h (road optics throw little further), scaled so it integrates
  // to the flux that reaches the ground (70 %: optics, poles, what lands on walls); coarse maps deposit that flux straight
  // into the texels (the footprint is under a texel there), so both carry the same light.
  function bake(a, res) {
    const L = lights.get(a); if (!L) return;
    const b = a.bounds, W = Math.max(1, Math.ceil((b.maxX - b.minX) / res)), H = Math.max(1, Math.ceil((b.maxY - b.minY) / res));
    const E = new Float32Array(W * H * 3), area = res * res;
    for (let i = 0; i < L.n; i++) {
      const c = L.k[i] & 15, F = FLUX[c] * 0.7; if (!F) continue;
      const col = COL[(L.k[i] >> 4) & 3], h = HGT[c], x = (L.pos[i * 3] - b.minX) / res, y = (-L.pos[i * 3 + 2] - b.minY) / res;
      const R = (3.5 * h) / res;
      if (R < 0.75) {   // sub-texel footprint: bilinear deposit of the flux
        const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5), fx = x - 0.5 - x0, fy = y - 0.5 - y0, e = F / area;
        for (const [dx, dy, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
          const X = x0 + dx, Y = y0 + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
          const o = (Y * W + X) * 3; E[o] += e * w * col[0]; E[o + 1] += e * w * col[1]; E[o + 2] += e * w * col[2];
        }
        continue;
      }
      const X0 = Math.max(0, Math.floor(x - R)), X1 = Math.min(W - 1, Math.ceil(x + R)), Y0 = Math.max(0, Math.floor(y - R)), Y1 = Math.min(H - 1, Math.ceil(y + R));
      // normalise over the full (unclipped) footprint: ∫ I h / (h² + r²)^1.5 dA over r < 3.5h = 2π I (1 − 1/√(1 + 3.5²))
      const I = F / (2 * Math.PI * (1 - 1 / Math.sqrt(1 + 3.5 * 3.5))), h2 = h * h, R2 = R * R;
      for (let Y = Y0; Y <= Y1; Y++) for (let X = X0; X <= X1; X++) {
        const dx = X + 0.5 - x, dy = Y + 0.5 - y, r2 = dx * dx + dy * dy; if (r2 > R2) continue;
        const rr = r2 * res * res, e = (I * h) / Math.pow(h2 + rr, 1.5);
        const o = (Y * W + X) * 3; E[o] += e * col[0]; E[o + 1] += e * col[1]; E[o + 2] += e * col[2];
      }
    }
    const px = new Uint8Array(W * H * 4);   // √(E / EMAX): 8 bits keep a lane's few lux as well as an avenue's tens
    for (let i = 0, j = 0; i < W * H * 3; i += 3, j += 4) {
      px[j] = Math.min(255, Math.round(Math.sqrt(E[i] / LIGHT_EMAX) * 255)); px[j + 1] = Math.min(255, Math.round(Math.sqrt(E[i + 1] / LIGHT_EMAX) * 255));
      px[j + 2] = Math.min(255, Math.round(Math.sqrt(E[i + 2] / LIGHT_EMAX) * 255)); px[j + 3] = 255;
    }
    const t = new THREE.DataTexture(px, W, H); t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
    const U = lightU(a); if (U.value !== black) U.value.dispose(); U.value = t; a.lightRes = res;
  }

  // ─── the lamps as seen ───
  const spriteU = { uNight, uScale: { value: 1 }, uKg: nightUniforms.uKg };
  const spriteMat = new THREE.ShaderMaterial({
    uniforms: spriteU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `uniform float uScale, uKg; attribute vec4 aLamp; varying vec3 vCol; varying float vCore;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * mv;
        float d = max(1., -mv.z), pxm = uScale / d;                 // pixels per metre at the lamp
        vec3 toCam = normalize(cameraPosition - position);
        float I = aLamp.w * mix(1., aLamp.x, smoothstep(-.05, .35, toCam.y));   // seen from above a lamp shows its upward share only
        // the light reaching the camera, spread over the sprite: a lamp under a pixel is a spark as bright as its energy
        float e = uKg * 3.1416 * I * pxm * pxm;                     // (pixel-average luminance × the night scale, as the ground's)
        float s = clamp(max(2., pxm * 1.1), 2., 48.);               // the lantern itself (~1 m) or a 2 px spark
        gl_PointSize = s;
        float glare = clamp(e / (s * s * .35), 0., 6.);             // peak brightness: the energy over the sprite, capped
        vCol = vec3(1., aLamp.y, aLamp.z) * glare;                  // (colour packed as g/r, b/r; the red share rides in the intensity)
        vCore = mix(.8, .3, smoothstep(3., 16., s));
      }`,
    fragmentShader: `uniform float uNight; varying vec3 vCol; varying float vCore;
      void main() { float r = length(gl_PointCoord - .5) * 2.; if (r > 1.) discard;
        float core = exp(-r * r / (vCore * vCore) * 2.5), halo = pow(1. - r, 2.5) * .25;
        gl_FragColor = vec4(vCol * (core + halo) * uNight, 1.); }`,
  });
  function sprites(a) {
    const L = lights.get(a); if (!L) return null;
    const geo = new THREE.BufferGeometry(), aL = new Float32Array(L.n * 4);
    for (let i = 0; i < L.n; i++) {
      const c = L.k[i] & 15, col = COL[(L.k[i] >> 4) & 3];
      aL[i * 4] = UP[c]; aL[i * 4 + 1] = col[1] / col[0]; aL[i * 4 + 2] = col[2] / col[0]; aL[i * 4 + 3] = c === 8 ? 0 : peak(c) * col[0];   // (intensity × red share: the colour rides as g/r, b/r)
    }
    geo.setAttribute('position', new THREE.BufferAttribute(L.pos, 3));
    geo.setAttribute('aLamp', new THREE.BufferAttribute(aL, 4));
    const pts = new THREE.Points(geo, spriteMat); pts.frustumCulled = false; pts.renderOrder = 2;
    // reflection candidates: lamps within ~100 m of water
    const G = a.wet;
    if (G && G.g.some((v) => v)) {
      const out = [];
      for (let i = 0; i < L.n; i++) {
        const c = L.k[i] & 15; if (c === 8) continue;
        const gx = Math.floor((L.pos[i * 3] - a.bounds.minX) * G.sx), gy = Math.floor((-L.pos[i * 3 + 2] - a.bounds.minY) * G.sy);
        const rx = Math.ceil(100 * G.sx), ry = Math.ceil(100 * G.sy);
        let wet = false;
        for (let y = Math.max(0, gy - ry); y <= Math.min(G.gh - 1, gy + ry) && !wet; y++) for (let x = Math.max(0, gx - rx); x <= Math.min(G.gw - 1, gx + rx); x++) if (G.g[y * G.gw + x]) { wet = true; break; }
        if (!wet) continue;
        const col = COL[(L.k[i] >> 4) & 3], I = peak(c) * 0.6;   // toward the water: low below the horizontal, the beam's flank
        out.push(L.pos[i * 3], L.pos[i * 3 + 1] + HGT[c] - 4.6, L.pos[i * 3 + 2], I, col[0], col[1], col[2]);
      }
      if (out.length) shore.push({ a, d: Float32Array.from(out) });
    }
    return pts;
  }

  // ─── bake scheduling: coarse for every area on show after dusk, fine for the nearest few ───
  let busy = false;
  function update(areas, dist, loaded) {
    if (uNight.value < 0.01 || busy) return;
    const near = areas.filter((a) => loaded(a)).map((a) => [dist(a), a]).sort((p, q) => p[0] - q[0]);
    let job = null;
    for (const [d, a] of near) {
      const fineWanted = d < 2200 && near.findIndex((x) => x[1] === a) < MAXFINE;
      const want = fineWanted ? FINE : COARSE;
      if (a.lightRes === want || (a.lightRes === FINE && !fineWanted && d < 3500)) continue;   // (hysteresis)
      job = [a, want]; break;
    }
    if (!job) return;
    const [a, res] = job; busy = true;
    load(a).then(() => { bake(a, res); onChange(); }).catch((e) => console.warn('night light', a.area, e.message)).finally(() => { busy = false; });
  }

  // ─── reflections: the brightest lamps per screen column ───
  const _v = new THREE.Vector3(), bI = new Float32Array(BINS * K);
  let lastKey = '';
  function bin(wind) {
    nightUniforms.uBin.value.w = uNight.value > 0.01 && shore.length ? 1 : 0;
    if (!nightUniforms.uBin.value.w) return;
    camera.updateMatrixWorld();
    const e = camera.matrixWorldInverse.elements, key = e.map((v) => v.toFixed(2)).join() + shore.length;
    if (key === lastKey) return; lastKey = key;
    binData.fill(0); bI.fill(0);
    const P = camera.projectionMatrix.elements, sig = Math.sqrt(((0.003 + 0.00512 * (wind || 4)) * 0.75) / 2);
    const db = renderer.getDrawingBufferSize(_v), Wpx = db.x, f = (P[0] * Wpx) / 2;   // focal length in pixels
    nightUniforms.uBin.value.x = BINS / Wpx;
    const cx = camera.position.x, cz = camera.position.z;
    for (const { d } of shore) for (let i = 0; i < d.length; i += 7) {
      const x = d[i], y = d[i + 1], z = d[i + 2];
      const vz = e[2] * x + e[6] * y + e[10] * z + e[14]; if (vz > -5) continue;   // behind the camera
      const vx = e[0] * x + e[4] * y + e[8] * z + e[12];
      const sx = Wpx / 2 + (vx / -vz) * f;
      const dc = Math.hypot(x - cx, z - cz), pxm = f / -vz;
      const half = (3 * sig * Math.min(dc, 150) + 4) * pxm + 2;      // lateral reach of its glitter, in pixels
      if (sx + half < 0 || sx - half > Wpx) continue;
      const w = d[i + 3] / (dc * dc + 1e4);                          // rank by what reaches the camera
      const b0 = Math.max(0, Math.floor(((sx - half) * BINS) / Wpx)), b1 = Math.min(BINS - 1, Math.floor(((sx + half) * BINS) / Wpx));
      for (let b = b0; b <= b1; b++) {
        let m = 0; for (let j = 1; j < K; j++) if (bI[b * K + j] < bI[b * K + m]) m = j;
        if (bI[b * K + m] >= w) continue;
        bI[b * K + m] = w;
        const o0 = ((m * 2) * BINS + b) * 4, o1 = ((m * 2 + 1) * BINS + b) * 4;
        binData[o0] = x; binData[o0 + 1] = y; binData[o0 + 2] = z; binData[o0 + 3] = d[i + 3];
        binData[o1] = d[i + 4]; binData[o1 + 1] = d[i + 5]; binData[o1 + 2] = d[i + 6];
      }
    }
    binTex.needsUpdate = true;
  }

  return { U: nightUniforms, load, sprites, lightU, update, bin, spriteU, stats: () => ({ areas: lights.size, shore: shore.reduce((s, x) => s + x.d.length / 7, 0), fine: [...lights.keys()].filter((a) => a.lightRes === FINE).length }) };
}
