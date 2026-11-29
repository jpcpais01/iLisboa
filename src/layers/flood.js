// Cheias: where the rain goes. A shallow-water model of Lisbon's streets runs on the GPU while you watch: rain falls on
// the real ground (DGT 2024 LiDAR, 4 m), roofs empty through their downpipes into the street, parks soak some up, the
// drains swallow what they can, and the rest runs downhill, gathers in the valleys and spills into the Tagus — which can
// itself rise (tide, surge, sea-level rise) and push back through the low quays and the outfalls.
//
// Physics: the local-inertial shallow-water equations (Bates, Horritt & Fewtrell 2010; de Almeida et al. 2012), the
// scheme of LISFLOOD-FP's urban solver, on a staggered grid of 4–16 m cells around the view (2048² on desktops, 1024² on
// phones), Manning n = 0.03. Rain: the live radar of the last 2 h (the Chuva layer's RainViewer frames, replayed up to
// now) or a design storm. Drains: a uniform inlet capacity per catchment area (Lisbon's network ≈ a 2-year storm), cut
// where the Tagus stands above the outfalls. What it can't know: blocked gullies, the sewer pipes' own surcharge, pumps.
//
// Data: public/flood/<area>.fl (pipeline/flood/bake.mjs), decoded and gathered by flood-data.js.
// Drawing: every city material that shares overlayUniforms (ground, buildings, far blocks) gets the water in its own
// fragment shader: below the local water level a surface is under water — streets, kerbs and the foot of the walls.
import * as THREE from 'three';
import { overlayUniforms } from '../materials.js';
import { geo } from './registry.js';
import { decodeFl, createGather, dtMax, sewerNet } from './flood-data.js';

// ─── the water, drawn inside the city's own materials ───────────────────────────────────────────────────────────────
const FU = {
  uFlV: { value: null }, uFlBox: { value: new THREE.Vector4(0, 0, 4, 2) }, uFlK: { value: 0 }, uFlT: { value: 0 },
  uFlRain: { value: 0 }, uFlMode: { value: 0 },
};
Object.assign(overlayUniforms, FU);
THREE.ShaderChunk.fog_pars_fragment += /* glsl */`
#ifdef USE_FOG
uniform highp sampler2D uFlV; uniform vec4 uFlBox; uniform float uFlK, uFlT, uFlRain, uFlMode;
float flH(vec2 p) { uvec2 q = uvec2(ivec2(floor(p)) + 65536); uint h = q.x * 1597334677u ^ q.y * 3812015801u; h = (h ^ (h >> 16)) * 2246822519u; h ^= h >> 13; return float(h & 65535u) / 65535.; }
float flN(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(flH(i), flH(i + vec2(1, 0)), f.x), mix(flH(i + vec2(0, 1)), flH(i + vec2(1, 1)), f.x), f.y); }
vec2 flG(vec2 p) { return vec2(flN(p + vec2(.2, 0)) - flN(p - vec2(.2, 0)), flN(p + vec2(0, .2)) - flN(p - vec2(0, .2))) * 2.5; }
#endif`;
THREE.ShaderChunk.tonemapping_fragment = /* glsl */`
#ifdef USE_FOG
if (uFlK > 0.) {
  vec3 wp = cameraPosition + vFogRel;
  // derivatives first, in uniform control flow (inside the branches below they are undefined)
  float flUp = abs(normalize(cross(dFdx(vFogRel), dFdy(vFogRel))).y), flFw = length(fwidth(vec2(wp.x, -wp.z)));
  vec2 g = (vec2(wp.x, -wp.z) - uFlBox.xy) / uFlBox.z - .5;
  if (g.x > 1. && g.y > 1. && g.x < uFlBox.w - 2. && g.y < uFlBox.w - 2.) {
    ivec2 i0 = ivec2(floor(g)); vec2 f = g - vec2(i0);
    vec4 a = texelFetch(uFlV, i0, 0), b = texelFetch(uFlV, i0 + ivec2(1, 0), 0), c = texelFetch(uFlV, i0 + ivec2(0, 1), 0), d = texelFetch(uFlV, i0 + ivec2(1, 1), 0);
    vec4 v = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    // facing up (streets, squares): the water's depth, unless this is a roof far above it; facing sideways (walls, kerbs):
    // under the water level, measured from the ground the city actually draws there (v.g)
    float wall = 1. - smoothstep(.55, .8, flUp);
    float above = wp.y - (v.g + v.r);
    float dep = mix(v.r * (1. - smoothstep(.2, .7, above)), -above, wall);
    float wet = smoothstep(.004, .015, v.r) * smoothstep(0., .012, dep) * uFlK;
    if (uFlMode > 1.5) { gl_FragColor.rgb = vec3(min(v.r * 5., 1.), clamp(dep * 5., 0., 1.), uFlMode > 2.5 ? fract(v.g) : wall); wet = 0.; }
    if (wet > 0.) {
      dep = min(dep, v.r * 1.5 + .02);
      vec2 P = vec2(wp.x, -wp.z) - uFlBox.xy, vel = v.ba;
      float sp = length(vel), fw = flFw, near = 1. - smoothstep(.25, 1.2, fw);
      vec3 col = gl_FragColor.rgb;
      float Lg = dot(col, vec3(.2126, .7152, .0722));
      if (uFlMode > .5 && uFlMode < 1.5) {                                 // analysis: depth in five bands (5 · 15 · 30 · 50 · 100 cm)
        vec3 r = dep < .05 ? vec3(.62, .85, 1.) : dep < .15 ? vec3(.3, .66, .98) : dep < .3 ? vec3(.12, .42, .9) : dep < .5 ? vec3(.33, .2, .78) : dep < 1. ? vec3(.62, .12, .58) : vec3(.85, .1, .25);
        col = r / max(dot(r, vec3(.2126, .7152, .0722)), .05) * (Lg * .7 + .02 + uOvLift * 2.);
      } else {
        // ripples: noise dragged along the current (two phases, so it never smears), plus the rain's own pocks
        vec2 nr = vec2(0.);
        for (int k = 0; k < 2; k++) {
          float ph = fract(uFlT * .45 + float(k) * .5), w = 1. - abs(2. * ph - 1.);
          nr += w * flG(P * .9 - vel * ph * 2.2 + float(k) * 17.3) * (.09 + .08 * min(sp, 3.));
        }
        nr += uFlRain * flG(P * 3.1 + vec2(uFlT * 1.7, -uFlT * 1.3)) * .16;
        nr *= near;
        vec3 n = normalize(vec3(nr.x, 1., -nr.y)), V = normalize(-vFogRel);
        float F = .02 + .98 * pow(1. - max(dot(n, V), 0.), 5.);
        vec3 R = reflect(-V, n); R.y = abs(R.y) + .02;
        #ifdef ENVMAP_TYPE_CUBE_UV
        vec3 sky = textureCubeUV(envMap, envMapRotation * R, .08).rgb;
        #else
        vec3 sky = fogColor;
        #endif
        // storm water is turbid: 25 cm already hides the ground; its body is lit like the ground it covers
        float k = 1. - exp(-dep * 12.);
        // (darker than any paving: muddy water absorbs most light; it reads as water by its flat, even tone and its sheen)
        // the light falling here = what the surface returns ÷ its own albedo, so a striped calçada doesn't show through
        float Ei = Lg / .3;
        #if defined( STANDARD )
        Ei = Lg / max(dot(diffuseColor.rgb, vec3(.2126, .7152, .0722)), .06);
        #endif
        vec3 body = vec3(.115, .1, .072) * clamp(Ei, .01, 5.) + uOvLift * .3;
        col = mix(col * .5, body, k);
        // white water where it runs fast and deep enough to break
        float foam = smoothstep(.6, .92, flN(P * .7 - vel * uFlT * .9)) * smoothstep(1.2, 3., sp) * smoothstep(.06, .25, dep) * near;
        col = mix(col, vec3(Lg * 1.4 + .04), foam * .55);
        col = mix(col, sky, F * mix(.35, 1., near));
        #if defined( STANDARD ) && NUM_DIR_LIGHTS > 0
        // the sun's glint off the water (the key light; its direction is in view space)
        vec3 Ls = normalize((vec4(directionalLights[0].direction, 0.) * viewMatrix).xyz);
        col += directionalLights[0].color * pow(max(dot(R, Ls), 0.), mix(60., 400., near)) * mix(1.5, 4., near) * F * 8.;
        #endif
        if (uFlMode < -.5) col = uFlMode < -1.5 ? sky : vec3(F * 5., k, foam);
      }
      gl_FragColor.rgb = mix(gl_FragColor.rgb, col, wet);
    }
  }
}
#endif
` + THREE.ShaderChunk.tonemapping_fragment;

// ─── the solver's passes ────────────────────────────────────────────────────────────────────────────────────────────
const VS = 'in vec3 position; void main() { gl_Position = vec4(position.xy, 0., 1.); }';
const HEAD = /* glsl */`precision highp float; precision highp int; precision highp sampler2D;
out vec4 o;
uniform sampler2D tS, tH, tQ; uniform int N; uniform float dt, dx;
const float G = 9.81, N2 = .0009;   // Manning n = 0.03 (streets with kerbs, cars and street furniture)
// open width of a face (fraction of the cell side): walls close it, two river cells don't exchange (both held)
float opn(float pa, float pb) { if (pa < -.5 && pa > -1.5 && pb < -.5 && pb > -1.5) return 0.; float o = min(pa < 0. ? 1. : pa, pb < 0. ? 1. : pb); return o < .05 ? 0. : o; }
float por(float p) { return p < 0. ? 1. : p; }
`;
const FLUX = HEAD + /* glsl */`
float face(float q, vec4 Sa, float ha, vec4 Sb, float hb) {
  float op = opn(Sa.a, Sb.a); if (op == 0.) return 0.;
  float ea = Sa.r + ha, eb = Sb.r + hb, hf = max(ea, eb) - max(Sa.r, Sb.r);
  if (hf < 1e-3) return 0.;
  float qn = (q - G * hf * dt * (eb - ea) / dx) / (1. + G * dt * N2 * abs(q) / pow(hf, 7. / 3.));
  float qm = hf * sqrt(G * hf); qn = clamp(qn, -qm, qm);
  return qn > 0. ? min(qn, ha * por(Sa.a) * dx / (4. * dt * op)) : max(qn, -hb * por(Sb.a) * dx / (4. * dt * op));
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 S = texelFetch(tS, c, 0), Q = texelFetch(tQ, c, 0); float h = texelFetch(tH, c, 0).r;
  float qx = 0., qy = 0.;
  if (c.x + 1 < N) { ivec2 e = c + ivec2(1, 0); qx = face(Q.r, S, h, texelFetch(tS, e, 0), texelFetch(tH, e, 0).r); }
  if (c.y + 1 < N) { ivec2 e = c + ivec2(0, 1); qy = face(Q.g, S, h, texelFetch(tS, e, 0), texelFetch(tH, e, 0).r); }
  o = vec4(qx, qy, 0., 0.);
}`;
const DEPTH = HEAD + /* glsl */`
uniform sampler2D tR, tW; uniform float level, infil, drain, rainU, rainOn; uniform vec4 box, rBox;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 S = texelFetch(tS, c, 0), H = texelFetch(tH, c, 0);
  if (S.a < -1.5 || S.a == 0. || c.x == 0 || c.y == 0 || c.x == N - 1 || c.y == N - 1) { o = vec4(0., H.gb, 0.); return; }   // walls; the rim drains away
  if (S.a < -.5) { o = vec4(max(level - S.r, 0.), H.gb, 0.); return; }                                                      // river: held at the Tagus level
  ivec2 w = c - ivec2(1, 0), e = c + ivec2(1, 0), s = c - ivec2(0, 1), n = c + ivec2(0, 1);
  vec4 Q = texelFetch(tQ, c, 0); float qW = texelFetch(tQ, w, 0).r, qS = texelFetch(tQ, s, 0).g;
  float oW = opn(texelFetch(tS, w, 0).a, S.a), oE = opn(S.a, texelFetch(tS, e, 0).a), oS = opn(texelFetch(tS, s, 0).a, S.a), oN = opn(S.a, texelFetch(tS, n, 0).a);
  float div = (qW * oW - Q.r * oE + qS * oS - Q.g * oN) / dx;
  float r = rainU;
  if (rainOn > .5) { vec2 p = box.xy + (vec2(c) + .5) * box.z; r *= texture(tR, (p - rBox.xy) / (rBox.zw - rBox.xy)).r; }
  // gullies take up to the design rate of their own catchment into the sewer (a = volume taken, m³); the sewer pass
  // decides whether the pipes can carry it, and sends back what comes up the manholes (tW.g)
  float din = drain * max(S.g - S.b, 0.), loss = S.b * infil + din;
  float avail = H.r + dt * (div + r * S.g) / S.a + texelFetch(tW, c, 0).g / (S.a * dx * dx);
  float take = min(max(avail, 0.), dt * loss / S.a), h = max(avail - take, 0.);
  float sewer = loss > 0. ? take * din / loss * S.a * dx * dx : 0.;
  // peaks: depth, and the hazard to people d·(v + 0.5) (Defra/EA FD2320)
  float v = length(vec2(qW * oW + Q.r * oE, qS * oS + Q.g * oN)) * .5 / max(h, .02);
  o = vec4(h, max(H.g, h), max(H.b, h * (min(v, 6.) + .5)), sewer);
}`;
// the sewers (flood-data.js sewerNet): each pipe passes on at most its capacity, one cell a step, downhill to an outfall;
// pipes are sized for the design rate over the catchment they serve; outfalls into the Tagus shut as the river rises
// over them; what a full pipe can't take comes up its manhole. tN: (direction 1…8, catchment cells, outfall kind).
const SEWER = HEAD + /* glsl */`
uniform sampler2D tW, tN; uniform float level, drain;
const ivec2 D[9] = ivec2[9](ivec2(0), ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1), ivec2(1, 1), ivec2(1, -1), ivec2(-1, 1), ivec2(-1, -1));
float qcap(ivec2 k, vec4 Nk) {
  float gate = Nk.b == 1. ? clamp((texelFetch(tS, k, 0).r - level - .5) / 1.5, 0., 1.) : 1.;
  return drain * max(Nk.g, 1.) * dx * dx * gate;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 S = texelFetch(tS, c, 0), Nc = texelFetch(tN, c, 0);
  if (S.a < 0.) { o = vec4(0.); return; }
  float cap = qcap(c, Nc), V = texelFetch(tW, c, 0).r + texelFetch(tH, c, 0).a;
  V -= min(V, cap * dt);
  for (int d = 1; d <= 8; d++) {   // the pipes that empty into this one
    ivec2 k = c - D[d];
    if (k.x < 0 || k.y < 0 || k.x >= N || k.y >= N) continue;
    vec4 Nk = texelFetch(tN, k, 0);
    if (int(Nk.r + .5) != d) continue;
    float Vk = texelFetch(tW, k, 0).r + texelFetch(tH, k, 0).a;
    V += min(Vk, qcap(k, Nk) * dt);
  }
  float hold = cap * 20., up = 0.;   // a pipe holds ~20 s of full flow; beyond that it surcharges (not under a block)
  if (V > hold && S.a > 0.) { up = V - hold; V = hold; }
  o = vec4(V, up, V / max(hold, 1e-6), 0.);
}`;
const VIEW = HEAD + /* glsl */`
uniform sampler2D tD;   // the ground the city draws (its terrain meshes), where known; else the survey's
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 S = texelFetch(tS, c, 0), H = texelFetch(tH, c, 0), Q = texelFetch(tQ, c, 0);
  float h = S.a < 0. ? 0. : H.r;
  if (S.a == 0.) {   // a wall: show the street's water against it
    h = 0.;
    for (int k = 0; k < 4; k++) {
      ivec2 m = c + (k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1));
      if (texelFetch(tS, m, 0).a > 0.) h = max(h, texelFetch(tH, m, 0).r);
    }
  }
  float qW = texelFetch(tQ, c - ivec2(1, 0), 0).r, qS = texelFetch(tQ, c - ivec2(0, 1), 0).g;
  vec2 v = vec2(qW + Q.r, qS + Q.g) * .5 / max(h, .03);
  float zd = texelFetch(tD, c, 0).r;
  o = vec4(h, zd > -1e3 ? zd : S.r, clamp(v, -6., 6.));
}`;
const REDUCE = HEAD + /* glsl */`
uniform int B;   // block size: the peak depth, the peak hazard and the deepest cell's offset over B×B cells
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) * B; vec4 m = vec4(0.);
  for (int j = 0; j < 16; j++) { if (j >= B) break; for (int i = 0; i < 16; i++) { if (i >= B) break;
    ivec2 k = c + ivec2(i, j); vec4 S = texelFetch(tS, k, 0); if (S.a <= 0.) continue;
    vec4 H = texelFetch(tH, k, 0);
    if (H.g > m.r) m = vec4(H.g, max(m.g, H.b), float(i + j * 16), 0.); else m.g = max(m.g, H.b);
  } }
  o = m;
}`;
const REMAP = HEAD + /* glsl */`
uniform vec4 box, oBox;   // new and old windows: x0, y0, cell, N
void main() {
  vec2 p = oBox.xy + 0. * box.z, w = box.xy + (gl_FragCoord.xy) * box.z;   // centre of this cell
  vec2 g = (w - oBox.xy) / oBox.z;
  ivec2 k = ivec2(floor(g));
  o = (k.x >= 0 && k.y >= 0 && k.x < int(oBox.w) && k.y < int(oBox.w)) ? texelFetch(tH, k, 0) : vec4(0.);
}`;

// ─── scenarios ───────────────────────────────────────────────────────────────────────────────────────────────────────
// Storms as hyetographs [[minutes, mm/h], …]. The two real ones follow IPMA's Lisboa/Geofísico record (IPMA notes on
// the events of 7–8 and 12–13 Dec 2022): 7 Dec, 44.5 mm in the wettest hour and 64.4 mm in 3 h; 13 Dec, 69.9 mm in 3 h
// and 89.8 mm in 6 h. The 100-year hour: Lisbon IDF curve (Matos & Silva, region A of DR 23/95).
export const STORMS = [
  { id: 'live', label: 'Ao vivo (radar das últimas 2 h)' },
  { id: 'aguaceiro', label: 'Aguaceiro forte: 25 mm/h, 30 min', seg: [[30, 25]] },
  { id: 'dez7', label: '7 dez 2022: 64 mm em 3 h', seg: [[40, 9.9], [60, 44.5], [80, 10]] },
  { id: 'dez13', label: '13 dez 2022: 90 mm em 6 h', seg: [[60, 6], [60, 14], [60, 26], [60, 26], [60, 18]] },
  { id: 't100', label: 'Hora de 100 anos: 55 mm/h', seg: [[60, 55]] },
  { id: 'custom', label: 'Personalizada…' },
];
const segOf = (st) => (st.storm === 'custom' ? [[st.min, st.mm]] : STORMS.find((x) => x.id === st.storm)?.seg || []);
const lenOf = (seg) => seg.reduce((s, [m]) => s + m, 0);
// The Tagus (Cascais 1938 ≈ mean sea level, the datum of the LiDAR heights): Lisbon's spring high water is ≈ +2.0 m,
// the largest storm surges add ≈ 0.6–0.8 m, and the high-end 2100 projections ≈ +1 m more.
export const TIDES = [
  { id: 'live', label: 'Maré de agora' },
  { id: 'msl', label: 'Nível médio (0 m)', level: 0 },
  { id: 'pmv', label: 'Preia-mar viva (+2,0 m)', level: 2.0 },
  { id: 'surge', label: 'Preia-mar + tempestade (+2,7 m)', level: 2.7 },
  { id: 'y2100', label: '2100, cenário alto (+3,7 m)', level: 3.7 },
];

export function createFlood({ renderer, camera, controls, canvas, ground, mobile, rain, card, invalidate = () => {} }) {
  const caps = renderer.capabilities, gl = renderer.getContext();
  const ok = caps.isWebGL2 && !!gl.getExtension('EXT_color_buffer_float');
  const QS = new URLSearchParams(location.search);
  const N = +QS.get('fln') || (mobile ? 1024 : 2048);
  const LMIN = mobile ? 1 : 0, LMAX = 2;
  const legend = document.createElement('div'); legend.className = 'wx-legend fl-legend';
  const st = {
    on: false, storm: QS.get('cheias') || 'live', tide: 'live', mm: 40, min: 60, drain: 30, infil: 10, speed: +QS.get('flspeed') || 120, mode: +QS.get('flmode') || 0, playing: true,
    t: 0, t0: 0, tEnd: 0, live: false, fastF: false, fell: 0, msg: '',
  };
  let win = null, building = null, S = null, Net = null, W = [null, null], H = [null, null], Q = [null, null], V = null, ping = 0, ready = false;
  let rainTex = null, rainBox = new THREE.Vector4(0, 0, 1, 1), radar = null, tideSeries = null;
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); quad.frustumCulled = false;
  const qScene = new THREE.Scene(); qScene.add(quad); const qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const mat = (fs, u) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: fs, uniforms: u, depthTest: false, depthWrite: false });
  const base = () => ({ tS: { value: null }, tH: { value: null }, tQ: { value: null }, N: { value: N }, dt: { value: 1 }, dx: { value: 4 } });
  const mFlux = mat(FLUX, base());
  const mSewer = mat(SEWER, { ...base(), tW: { value: null }, tN: { value: null }, level: { value: 0 }, drain: { value: 0 } });
  const mDepth = mat(DEPTH, { ...base(), tR: { value: null }, tW: { value: null }, level: { value: 0 }, infil: { value: 0 }, drain: { value: 0 }, rainU: { value: 0 }, rainOn: { value: 0 }, box: { value: new THREE.Vector4() }, rBox: { value: rainBox } });
  const mView = mat(VIEW, { ...base(), tD: { value: null } });
  const mReduce = mat(REDUCE, { ...base(), B: { value: 8 } });
  const mRemap = mat(REMAP, { ...base(), box: { value: new THREE.Vector4() }, oBox: { value: new THREE.Vector4() } });
  const rt = () => new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });
  function run(m, target) { quad.material = m; const prev = renderer.getRenderTarget(); renderer.setRenderTarget(target); renderer.render(qScene, qCam); renderer.setRenderTarget(prev); }

  // ─── data: which areas, decoded on demand ───
  let catalog = null;
  const fine = new Map();   // area → decoded (kept for the 4 m level only, the rest stream through)
  async function loadArea(name) {
    if (fine.has(name)) return fine.get(name);
    const bytes = new Uint8Array(await (await fetch(`/flood/${name}.fl`)).arrayBuffer());
    const a = await decodeFl(bytes, async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()));
    return a;
  }

  // ─── the window: follows the view; rebuilt (keeping the water) when the view leaves its middle or zooms far ───
  function wantWindow() {
    const t = controls.target, dist = camera.position.distanceTo(t);
    let L = LMIN; while (L < LMAX && N * 4 * (1 << L) < dist * 3.2) L++;
    const c = 4 * (1 << L);
    return { L, c, I0: Math.round(t.x / c) - N / 2, J0: Math.round(-t.z / c) - N / 2, cx: t.x, cy: -t.z };
  }
  function needsMove(w) {
    if (!win) return true;
    if (w.L !== win.L) return true;
    const half = N * win.c / 2, mx = (win.I0 + N / 2) * win.c, my = (win.J0 + N / 2) * win.c;
    return Math.abs(w.cx - mx) > half * 0.45 || Math.abs(w.cy - my) > half * 0.45;
  }
  async function build(w) {
    if (!catalog) catalog = await (await fetch('/flood/index.json')).json();
    const s = 1 << w.L, g = createGather({ N, L: w.L, I0: w.I0, J0: w.J0 });
    const names = Object.entries(catalog.areas).filter(([, [i0, j0, W, Hh]]) => !(i0 + W < w.I0 * s || i0 > (w.I0 + N) * s || j0 + Hh < w.J0 * s || j0 > (w.J0 + N) * s)).map(([n]) => n);
    st.msg = `a carregar o terreno (${names.length} zonas)…`; refresh();
    // nearest first; four downloads at a time
    const mid = [(w.I0 + N / 2) * s, (w.J0 + N / 2) * s];
    names.sort((a, b) => dist2(catalog.areas[a], mid) - dist2(catalog.areas[b], mid));
    let next = 0, done = 0;
    await Promise.all([0, 1, 2, 3].map(async () => {
      while (next < names.length) {
        const n = names[next++];
        try { const a = await loadArea(n); g.add(a); if (w.L === 0) fine.set(n, a); } catch (e) { console.warn('flood', n, e); }
        done++; st.msg = `a carregar o terreno (${done}/${names.length})…`; refresh();
      }
    }));
    if (w.L !== 0) fine.clear();
    else for (const n of [...fine.keys()]) if (!names.includes(n)) fine.delete(n);
    return g.finish();
  }
  const dist2 = ([i0, j0, W, Hh], [x, y]) => (i0 + W / 2 - x) ** 2 + (j0 + Hh / 2 - y) ** 2;

  async function move(w) {
    if (building) return;
    building = (async () => {
      try {
        const data = await build(w);
        const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.FloatType);
        tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
        const net = new THREE.DataTexture(sewerNet(data, N), N, N, THREE.RGBAFormat, THREE.FloatType);
        net.minFilter = net.magFilter = THREE.NearestFilter; net.needsUpdate = true;
        const nH = [rt(), rt()], nQ = [rt(), rt()], nW = [rt(), rt()], nV = rt();
        for (const r of [...nH, ...nQ, ...nW, nV]) { renderer.setRenderTarget(r); renderer.clear(); }
        renderer.setRenderTarget(null);
        const box = new THREE.Vector4(w.I0 * w.c, w.J0 * w.c, w.c, N);
        if (win && H[ping]) {   // carry the water over from the old window
          mRemap.uniforms.tH.value = H[ping].texture; mRemap.uniforms.box.value.copy(box); mRemap.uniforms.oBox.value.copy(win.box);
          run(mRemap, nH[0]);
        }
        for (const r of [...H, ...Q, ...W, V]) r?.dispose(); S?.dispose(); Net?.dispose();
        S = tex; Net = net; H = nH; Q = nQ; W = nW; V = nV; ping = 0; win = { ...w, box }; dRow = 0; zD?.fill(-1e4); if (tD) tD.needsUpdate = true;
        FU.uFlBox.value.copy(box); FU.uFlV.value = V.texture;
        ready = true; st.msg = '';
      } catch (e) { console.error(e); st.msg = 'terreno indisponível'; }
      building = null; refresh(); invalidate();
    })();
  }

  // ─── forcing: rain and the Tagus ───
  function tideAt(tSec) {   // Tagus level (m above mean sea level) at a time (s, unix)
    const o = TIDES.find((x) => x.id === st.tide);
    if (o && o.level != null) return o.level;
    if (!tideSeries) return 0;
    const { t, v } = tideSeries; let k = 0; while (k < t.length - 2 && t[k + 1] < tSec) k++;
    const f = Math.min(1, Math.max(0, (tSec - t[k]) / (t[k + 1] - t[k])));
    return v[k] + (v[k + 1] - v[k]) * f;
  }
  async function loadTide() {
    if (tideSeries) return;
    try {
      const j = await (await fetch('https://marine-api.open-meteo.com/v1/marine?latitude=38.66&longitude=-9.27&hourly=sea_level_height_msl&past_days=1&forecast_days=2&timezone=UTC')).json();
      const t = j.hourly.time.map((s) => Date.parse(s + 'Z') / 1000), v = j.hourly.sea_level_height_msl;
      const keep = v.map((x, k) => x != null);
      tideSeries = { t: t.filter((_, k) => keep[k]), v: v.filter((x) => x != null) };
    } catch { tideSeries = null; }
    refresh();
  }
  function setRainField(field, W, Hh, box) {
    const half = new Uint16Array(W * Hh);
    for (let k = 0; k < W * Hh; k++) half[k] = THREE.DataUtils.toHalfFloat(field[k]);
    if (!rainTex || rainTex.image.width !== W) {
      rainTex?.dispose();
      rainTex = new THREE.DataTexture(half, W, Hh, THREE.RedFormat, THREE.HalfFloatType);
      rainTex.minFilter = rainTex.magFilter = THREE.LinearFilter; rainTex.wrapS = rainTex.wrapT = THREE.ClampToEdgeWrapping;
    } else rainTex.image.data.set(half);
    rainTex.needsUpdate = true;
    rainBox.set(box[0], box[1], box[2], box[3]);
  }
  let shownFrame = -1;
  function rainNow(t) {   // mm/h scale for the depth pass; for live mode the field is uploaded and the scale is 1
    if (st.storm === 'live') {
      if (!radar || !radar.fields.length) return 0;
      const fr = radar.frames, k = Math.max(0, Math.min(fr.length - 1, fr.findLastIndex((f) => f.t <= t)));
      if (k !== shownFrame) { shownFrame = k; setRainField(radar.fields[k], radar.W, radar.H, radar.box); }
      return 1;
    }
    let m = (t - st.t0) / 60;
    for (const [len, mm] of segOf(st)) { if (m < len) return mm; m -= len; }
    return 0;
  }

  // ─── the drawn ground: the city's terrain meshes sit a little off the 4 m survey (they are coarser, and smoothed), and
  // a 3 cm film must lie on what is drawn, not under it. Sampled from the live ground raster, a few rows a frame. ───
  let zD = null, tD = null, dRow = 0, dVer = -1, dAt = 0;
  function drawnGround(now) {
    if (!win) return;
    if (!zD || zD.length !== N * N) { zD = new Float32Array(N * N).fill(-1e4); tD?.dispose(); tD = new THREE.DataTexture(zD, N, N, THREE.RedFormat, THREE.FloatType); tD.minFilter = tD.magFilter = THREE.NearestFilter; dRow = 0; }
    ground.scan?.(now);
    if (dRow >= N && ground.version !== dVer && now - dAt > 3000) dRow = 0;
    if (dRow >= N) return;
    if (dRow === 0) { dVer = ground.version; dAt = now; }
    const t0 = performance.now(), c = win.c, data = S.image.data;
    while (dRow < N && performance.now() - t0 < 6) {
      const j = dRow++, y = win.box.y + (j + 0.5) * c;
      for (let i = 0; i < N; i++) {
        const k = j * N + i, zs = data[k * 4], g = ground.at(win.box.x + (i + 0.5) * c, y);
        zD[k] = data[k * 4 + 3] < 0 || Math.abs(g - zs) > 4 ? -1e4 : g;
      }
    }
    if (dRow >= N) tD.needsUpdate = true;
  }

  // ─── a run: from the start of the storm (or 2 h of radar ago) ───
  async function restart() {
    st.fell = 0; shownFrame = -1;
    for (const r of [...H, ...Q, ...W]) if (r) { renderer.setRenderTarget(r); renderer.clear(); }
    renderer.setRenderTarget(null);
    if (st.tide === 'live') loadTide();
    if (st.storm === 'live') {
      st.msg = 'a ler o radar…'; refresh();
      await rain.ensure?.();
      radar = rain.radar?.() || null;
      if (!radar || !radar.fields.length) { st.msg = 'radar indisponível: escolha uma chuvada'; st.live = false; refresh(); return; }
      const peak = Math.max(...radar.fields.map((f) => f.reduce((a, b) => Math.max(a, b), 0)));
      st.t0 = radar.frames[0].t; st.t = st.t0; st.tEnd = Date.now() / 1000; st.live = true; st.fastF = true;
      st.msg = peak < 0.2 ? 'sem chuva no radar nas últimas 2 h: as ruas estão secas. Experimente uma chuvada.' : '';
    } else {
      const min = lenOf(segOf(st));
      st.t0 = Date.now() / 1000; st.t = st.t0; st.tEnd = st.t0 + (min + 60) * 60; st.live = false; st.fastF = false; st.msg = '';
    }
    st.playing = true; refresh();
  }

  // ─── per frame ───
  let clock = 0;
  function step(dtSim) {
    const ww = win, dx = ww.c, dtm = dtMax(dx);
    const n = Math.max(1, Math.ceil(dtSim / dtm)), dt = dtSim / n;
    const tideL = tideAt(st.t);
    for (const m of [mFlux, mDepth, mSewer, mView]) { m.uniforms.tS.value = S; m.uniforms.dx.value = dx; m.uniforms.dt.value = dt; }
    const d = mDepth.uniforms;
    d.level.value = tideL; d.infil.value = st.infil / 3.6e6; d.drain.value = st.drain / 3.6e6; d.box.value.copy(ww.box);
    const sw = mSewer.uniforms; sw.level.value = tideL; sw.drain.value = st.drain / 3.6e6; sw.tN.value = Net;
    for (let k = 0; k < n; k++) {
      const mm = rainNow(st.t);
      d.rainOn.value = st.storm === 'live' ? 1 : 0; d.tR.value = rainTex; d.rainU.value = st.storm === 'live' ? (rainTex ? 1 / 3.6e6 : 0) : mm / 3.6e6;
      if (st.storm !== 'live') st.fell += mm * dt / 3600;
      mFlux.uniforms.tH.value = H[ping].texture; mFlux.uniforms.tQ.value = Q[ping].texture; run(mFlux, Q[1 - ping]);
      d.tH.value = H[ping].texture; d.tQ.value = Q[1 - ping].texture; d.tW.value = W[ping].texture; run(mDepth, H[1 - ping]);
      sw.tH.value = H[1 - ping].texture; sw.tW.value = W[ping].texture; run(mSewer, W[1 - ping]);
      ping = 1 - ping; st.t += dt;
    }
    FU.uFlRain.value = Math.min(1, (st.storm === 'live' ? 0.6 : rainNow(st.t) / 30));
  }
  function view() {
    mView.uniforms.tD.value = tD; mView.uniforms.tS.value = S; mView.uniforms.tH.value = H[ping].texture; mView.uniforms.tQ.value = Q[ping].texture;
    run(mView, V);
  }

  const api = {
    get on() { return st.on; },
    legend,
    status: () => (!st.on ? '' : st.msg && !ready ? st.msg : clockLabel()),
    get busy() { return st.on && ready && st.playing && (!st.live || st.fastF); },
    set(v) {
      st.on = v; FU.uFlK.value = 0;
      if (!ok) { st.msg = 'o seu navegador não corre a simulação (WebGL2 float)'; refresh(); return; }
      if (v) {
        if (st.storm === 'live' && rain.busy === false && !rain.radar?.()?.fields?.length) { /* first run: try the radar */ }
        move(wantWindow());
        restart();
      }
      refresh(); invalidate();
    },
    update(dt) {
      if (!st.on || !ok) return;
      const w = wantWindow(); if (needsMove(w)) move(w);
      if (!ready || building) return;
      drawnGround(performance.now());
      FU.uFlK.value = 1; FU.uFlT.value = (FU.uFlT.value + dt) % 1000; FU.uFlMode.value = st.mode;
      if (st.playing) {
        const budget = +QS.get('flbudget') || (mobile ? 8 : 24), dtm = dtMax(win.c);
        let want;
        if (st.live && st.fastF) {   // replay the radar up to now, as fast as the GPU allows
          want = Math.min(budget * dtm, Date.now() / 1000 - st.t);
          if (Date.now() / 1000 - st.t < 5) st.fastF = false;
        } else if (st.live) want = Math.max(0, Math.min(Date.now() / 1000 - st.t, budget * dtm));
        else want = Math.min(st.speed * Math.min(dt, 0.1), budget * dtm, Math.max(0, st.tEnd - st.t));
        if (want > 0) step(want);
        if (!st.live && st.t >= st.tEnd) st.playing = false;
        // the live run keeps following the radar: new frames every 10 min
        if (st.live && !st.fastF && (clock += dt) > 60) { clock = 0; const r = rain.radar?.(); if (r && r.frames.length && r.frames.at(-1).t !== radar?.frames.at(-1).t) radar = r; }
      }
      view();
      if ((stamp += dt) > 0.5) { stamp = 0; refresh(); }
    },
    // what the water does at a point (local metres): for the tap card and the assistant
    probe(x, y) {
      if (!ready) return null;
      const i = Math.floor((x - win.box.x) / win.c), j = Math.floor((y - win.box.y) / win.c);
      if (i < 1 || j < 1 || i >= N - 1 || j >= N - 1) return null;
      const a = new Float32Array(4), b = new Float32Array(4), sz = new Float32Array(4);
      renderer.readRenderTargetPixels(H[ping], i, j, 1, 1, a);
      renderer.readRenderTargetPixels(V, i, j, 1, 1, b);
      const k = (j * N + i) * 4; sz.set(S.image.data.subarray(k, k + 4));
      return { depth: a[0], peak: a[1], hazard: a[2], speed: Math.hypot(b[2], b[3]), z: sz[0], phi: sz[3], catch: sz[1] };
    },
    debug: () => ({ win, st, ready, N, tide: tideAt(st.t) }), _r: renderer, _fu: FU,
    state: st, restart, refresh: () => refresh(),
  };
  let stamp = 0;

  // ─── where it floods: peak depth reduced to blocks, read back, grouped into pools ───
  let rRT = null;
  function hotspots({ lat, lon, radius_m = 4000, top = 8 } = {}) {
    const B = 8, R = N / B;
    if (!rRT || rRT.width !== R) { rRT?.dispose(); rRT = new THREE.WebGLRenderTarget(R, R, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false }); }
    mReduce.uniforms.tS.value = S; mReduce.uniforms.tH.value = H[ping].texture; mReduce.uniforms.B.value = B;
    run(mReduce, rRT);
    const px = new Float32Array(R * R * 4); renderer.readRenderTargetPixels(rRT, 0, 0, R, R, px);
    const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null, bc = win.c * B;
    const seen = new Uint8Array(R * R), pools = [];
    let wetA = 0;
    for (let k = 0; k < R * R; k++) if (px[k * 4] > 0.1) wetA++;
    for (let k = 0; k < R * R; k++) {
      if (seen[k] || px[k * 4] < 0.25) continue;
      const stack = [k]; seen[k] = 1; let best = k, n = 0, sum = 0, hz = 0;
      while (stack.length) {
        const q = stack.pop(), i = q % R, j = (q / R) | 0; n++; sum += px[q * 4]; hz = Math.max(hz, px[q * 4 + 1]); if (px[q * 4] > px[best * 4]) best = q;
        for (const m of [i > 0 ? q - 1 : -1, i < R - 1 ? q + 1 : -1, j > 0 ? q - R : -1, j < R - 1 ? q + R : -1]) if (m >= 0 && !seen[m] && px[m * 4] >= 0.25) { seen[m] = 1; stack.push(m); }
      }
      const o = px[best * 4 + 2], x = win.box.x + ((best % R) * B + (o % 16) + 0.5) * win.c, y = win.box.y + (((best / R) | 0) * B + Math.floor(o / 16) + 0.5) * win.c;
      if (c && Math.hypot(x - c[0], y - c[1]) > radius_m) continue;
      const [la, lo] = geo.toLatLon(x, y);
      pools.push({ lat: +la.toFixed(5), lon: +lo.toFixed(5), peak_depth_m: +px[best * 4].toFixed(2), blocks_over_25cm: n, mean_peak_m: +(sum / n).toFixed(2), hazard_to_people: hz < 0.75 ? 'low' : hz < 1.25 ? 'moderate' : hz < 2 ? 'significant' : 'extreme' });
    }
    pools.sort((a, b) => b.blocks_over_25cm * b.mean_peak_m - a.blocks_over_25cm * a.mean_peak_m);
    return { pools: pools.slice(0, top), area_over_10cm_ha: Math.round(wetA * bc * bc / 1e4), cell_m: win.c, block_m: bc };
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  api.tool = {
    name: 'flood_hotspots', label: ['a simular a chuva nas ruas', 'simulating rain on the streets'],
    description: 'Runs the Cheias flood simulation (local-inertial shallow water on the DGT 2024 LiDAR ground, roofs drain to streets, drains ~30 mm/h, Tagus level boundary) for a storm and returns where water gathers deepest: pools with lat/lon of the deepest point, peak depth, size, hazard to people (Defra FD2320), plus the area under >10 cm. The window covers ~8 km (desktop 4 m cells) around the current view or around lat/lon if given. storm: live (radar of the last 2 h), aguaceiro (25 mm/h 30 min), dez7 (7 Dec 2022, 64 mm in 3 h), dez13 (13 Dec 2022, 90 mm in 6 h), t100 (100-year hour, 55 mm/h), custom (mm_per_h, minutes). tide: live, msl, pmv (spring high water +2.0 m), surge (+2.7 m), y2100 (+3.7 m). Takes up to ~1 min; the user watches it run.',
    input_schema: { type: 'object', properties: {
      storm: { type: 'string', enum: STORMS.map((s) => s.id) }, tide: { type: 'string', enum: TIDES.map((t) => t.id) },
      mm_per_h: { type: 'number' }, minutes: { type: 'number' }, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer' },
    } },
    async run({ storm, tide, mm_per_h, minutes, lat, lon, radius_m } = {}) {
      if (!ok) return { error: 'This browser cannot run the simulation (needs WebGL2 float render targets).' };
      if (isFinite(lat) && isFinite(lon)) { const [x, y] = geo.toLocal(lat, lon); controls.target.set(x, controls.target.y, -y); }
      if (storm) st.storm = storm; if (tide) st.tide = tide;
      if (mm_per_h) { st.mm = mm_per_h; st.storm = 'custom'; } if (minutes) st.min = minutes;
      for (const el of legend.querySelectorAll('select[data-k]')) el.value = st[el.dataset.k];
      for (let k = 0; k < 200 && (!ready || building); k++) await sleep(250);
      if (!ready) return { error: st.msg || 'Terrain not loaded.' };
      await restart();
      const saved = st.speed; st.speed = 1e5;   // as fast as the GPU allows
      const t0 = performance.now();
      while (performance.now() - t0 < 120e3 && (st.live ? st.fastF : st.t < st.tEnd)) await sleep(300);
      st.speed = saved;
      const out = hotspots({ lat, lon, radius_m });
      return { storm: STORMS.find((s) => s.id === st.storm)?.label, tagus_level_m: +tideAt(st.t).toFixed(2), simulated_min: Math.round((st.t - st.t0) / 60), ...out,
        source: 'iLisboa Cheias simulation; ground DGT LiDAR 2024; rain ' + (st.storm === 'live' ? 'RainViewer radar' : 'IPMA records / Lisbon IDF'), note: st.msg || undefined };
    },
  };
  api.hotspots = hotspots;

  function clockLabel() {
    if (st.msg) return st.msg;
    const el = Math.max(0, st.t - st.t0), mm = Math.floor(el / 60);
    if (st.live) return st.fastF ? `a repetir o radar… ${Math.round(100 * el / Math.max(1, st.tEnd - st.t0))} %` : 'ao vivo';
    return `${Math.floor(mm / 60)}:${String(mm % 60).padStart(2, '0')} · ${st.fell.toFixed(0)} mm`;
  }

  // ─── the legend: scenario, Tagus, drains, play ───
  legend.innerHTML = `
    <label class="fl-row"><span>Chuva</span><select data-k="storm">${STORMS.map((s) => `<option value="${s.id}">${s.label}</option>`).join('')}</select></label>
    <div class="fl-custom" hidden>
      <label class="fl-row"><span>Intensidade</span><input type="range" min="5" max="120" step="5" data-k="mm"><b data-o="mm"></b></label>
      <label class="fl-row"><span>Duração</span><input type="range" min="10" max="240" step="10" data-k="min"><b data-o="min"></b></label>
    </div>
    <label class="fl-row"><span>Tejo</span><select data-k="tide">${TIDES.map((s) => `<option value="${s.id}">${s.label}</option>`).join('')}</select></label>
    <label class="fl-row"><span>Sarjetas</span><input type="range" min="0" max="60" step="5" data-k="drain"><b data-o="drain"></b></label>
    <div class="fl-row fl-ctl"><button type="button" data-a="play" aria-label="Pausa">❚❚</button><button type="button" data-a="again" aria-label="Recomeçar">↺</button>
      <button type="button" data-a="mode" class="fl-mode">Profundidade</button><span class="fl-clock"></span></div>
    <div class="bar fl-bar" hidden style="background:linear-gradient(90deg,#9ed9ff 0 16%,#4da8fa 16% 33%,#1f6be6 33% 50%,#5433c7 50% 67%,#9e1f94 67% 84%,#d91a40 84%)"></div>
    <div class="ends fl-bar" hidden><span>5</span><span>15</span><span>30</span><span>50</span><span>100 cm</span></div>
    <small class="fl-note"></small>`;
  const $ = (s) => legend.querySelector(s);
  for (const el of legend.querySelectorAll('[data-k]')) {
    el.value = st[el.dataset.k];
    el.addEventListener('input', () => {
      const k = el.dataset.k; st[k] = el.tagName === 'SELECT' ? el.value : +el.value;
      if (k === 'storm' || k === 'mm' || k === 'min') restart();
      if (k === 'tide' && st.tide === 'live') loadTide();
      refresh(); invalidate();
    });
  }
  for (const el of legend.querySelectorAll('[data-a]')) el.addEventListener('click', () => {
    const a = el.dataset.a;
    if (a === 'play') { if (!st.live && st.t >= st.tEnd) restart(); else st.playing = !st.playing; }
    if (a === 'again') restart();
    if (a === 'mode') st.mode = 1 - st.mode;
    refresh(); invalidate();
  });
  // pointer events in the legend must not reach the map
  for (const ev of ['pointerdown', 'wheel', 'touchstart']) legend.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });

  function refresh() {
    $('.fl-custom').hidden = st.storm !== 'custom';
    $('[data-o="mm"]').textContent = `${st.mm} mm/h`; $('[data-o="min"]').textContent = `${st.min} min`;
    $('[data-o="drain"]').textContent = `${st.drain} mm/h`;
    $('[data-a="play"]').textContent = st.playing ? '❚❚' : '▶';
    $('[data-a="mode"]').classList.toggle('on', st.mode === 1);
    for (const b of legend.querySelectorAll('.fl-bar')) b.hidden = st.mode !== 1;
    $('.fl-clock').textContent = st.on ? clockLabel() : '';
    const lv = tideAt(st.t);
    $('.fl-note').textContent = `Tejo a ${lv >= 0 ? '+' : ''}${lv.toFixed(1)} m${st.tide === 'live' && !tideSeries ? ' (sem maré ao vivo)' : ''} · terreno LiDAR DGT 2024, ${win ? win.c : 4} m · esgotos estimados: subestima a zona ribeirinha · toque para ver a água num ponto`;
    handle?.refresh();
  }
  let handle = null;
  api.bind = (h) => { handle = h; };

  // ─── tap: what the water does here ───
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!st.on || !ready || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const r = canvas.getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const o = ray.ray.origin, d = ray.ray.direction; if (d.y > -1e-3) return;
      let h = 0, t = 0;
      for (let it = 0; it < 4; it++) { t = (h - o.y) / d.y; h = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t))); }
      const x = o.x + d.x * t, y = -(o.z + d.z * t), p = api.probe(x, y); if (!p) return;
      window.__claimTap?.('flood');
      card.show({ title: p.depth > 0.01 ? `${fmtD(p.depth)} de água` : 'Seco', sub: p.phi < 0 ? 'Tejo' : p.phi === 0 ? 'quarteirão (a água corre à volta)' : `terreno a ${p.z.toFixed(1)} m`, rows: rowsOf(p), src: 'Simulação iLisboa · LiDAR DGT 2024 · ' + (st.storm === 'live' ? 'radar RainViewer' : 'chuvada de projeto (IDF Lisboa)') });
    }, 0);
  });
  const fmtD = (m) => (m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(2).replace('.', ',')} m`);
  function rowsOf(p) {
    const hz = p.hazard, cls = hz < 0.75 ? 'baixo' : hz < 1.25 ? 'moderado: perigo para crianças e idosos' : hz < 2 ? 'significativo: perigo para a maioria' : 'extremo: perigo para todos';
    return [['Agora', fmtD(p.depth)], ['Máximo até agora', fmtD(p.peak)], ['Corrente', `${p.speed.toFixed(1).replace('.', ',')} m/s`], ['Perigo para pessoas', cls],
      ['', p.peak > 0.3 ? 'A partir de ~30 cm a água arrasta um carro ligeiro.' : 'Profundidade e velocidade da simulação, célula de ' + win.c + ' m.']];
  }
  return api;
}
