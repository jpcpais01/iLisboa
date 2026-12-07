import * as THREE from 'three';

export const cityUniforms = { uNight: { value: 0 }, uBounce: { value: new THREE.Color(0, 0, 0) }, uLit: { value: 0.42 } };   // uBounce: sunlight bounced off the city; uLit: share of windows lit by the hour (main.js setTime)
// night lighting (src/nightlights.js): uKg turns lux on a surface of albedo a into the scene's night radiance (a·E·uKg; a
// luminance of 1 cd/m² is uKg·π); the lamp bins carry the lamps the river reflects. LIGHT_EMAX: the ground light maps' range (lux)
export const LIGHT_EMAX = 120;
export const nightUniforms = { uKg: { value: 0.05 }, uLampBins: { value: null }, uBin: { value: new THREE.Vector4(0, 8, 0, 0) } };   // uBin: bins per pixel, lamps per bin, -, on
// map overlay (src/layers/overlay.js): one texture draped over ground, walls and roofs alike (temperature, rain, freguesias)
export const overlayUniforms = { uOv: { value: null }, uOvPal: { value: null }, uOvBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uOvK: { value: 0 }, uOvLev: { value: 0 }, uOvMode: { value: 0 }, uOvLift: { value: 0 }, uOvCut: { value: 1 }, uOvH: { value: null }, uOvHk: { value: 0 }, uOvPaint: { value: 0 } };

// seismic scenario (src/layers/seismic): each building coloured by its expected damage. The intensity field rides the
// overlay texture (alpha = (I − 0.5) / 11); the building's type comes from its genome era (or its style variant when it
// has none), its storeys from wall height / storey height. Same formulas as src/layers/seismic/model.js: keep in step.
export const seismicUniforms = { uSeis: { value: 0 }, uSeisShift: { value: 0 } };
const SEISMIC_GLSL = /* glsl */`
#ifdef USE_FOG
if (uSeis > .5 && uOvK > 0.) {
  vec2 suv = (vec2(vWP.x, -vWP.z) - uOvBox.xy) / (uOvBox.zw - uOvBox.xy);
  float sI = texture2D(uOv, clamp(suv, 0., 1.)).a * 11. + .5 + uSeisShift;
  // walls carry the storey height; roofs only the wall height, so they take the builder's default storey height per style
  float sFh = vInfo.y > .1 ? vInfo.y : variant < .5 ? 3.4 : variant > 2.5 && variant < 3.5 ? 3.3 : variant > 7.5 ? 2.9 : variant > 3.5 && variant < 4.5 ? 4.4 : 3.;
  float sH = vInfo.x, sN = max(1., floor(sH / max(sFh, 2.6) + .5));
  float ty = era;   // 1 vernacular … 7 contemporary (genome), 8 church, 9 palace
  if (era < .5) ty = variant < .5 ? 2. : variant < 1.5 ? 1. : variant < 2.5 ? 3. : variant < 3.5 ? (sH > 40. ? 7. : 6.) : variant < 4.5 ? 9. : variant < 5.5 ? 8.
    : variant > 7.5 ? (ms < .6 ? 5. : ms < .8 ? 4. : 6.) : 5.;
  float sV = ty < 1.5 ? .86 : ty < 2.5 ? .76 : ty < 3.5 ? .84 : ty < 4.5 ? .62 : ty < 5.5 ? .52 : ty < 6.5 ? .44 : ty < 7.5 ? .36 : ty < 8.5 ? .90 : .80;
  bool mas = ty < 4.5 || ty > 7.5;
  sV += mas ? (sN <= 2. ? -.04 : sN <= 5. ? .04 : .08) : ty < 5.5 ? (sN <= 3. ? -.02 : sN <= 7. ? .02 : .06) : (sN <= 3. ? -.02 : sN <= 7. ? 0. : .04);
  float mu = 2.5 * (1. + tanh((sI + 6.25 * sV - 13.1) / 2.3));
  vec3 c0 = vec3(.247, .608, .353), c1 = vec3(.651, .788, .294), c2 = vec3(.949, .816, .231), c3 = vec3(.949, .549, .157), c4 = vec3(.843, .188, .122), c5 = vec3(.498, 0., 0.);
  vec3 dc = mu < 1. ? mix(c0, c1, mu) : mu < 2. ? mix(c1, c2, mu - 1.) : mu < 3. ? mix(c2, c3, mu - 2.) : mu < 4. ? mix(c3, c4, mu - 3.) : mix(c4, c5, min(mu - 4., 1.));
  dc = pow(dc, vec3(2.2));
  float sL = dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, dc / max(dot(dc, vec3(.2126, .7152, .0722)), .04) * (sL * .92 + .02 + uOvLift), .88);
}
#endif
`;

// Buildings: one material for walls, roofs, trims and monuments. Everything a façade shows
// (bays, frames, shutters, balconies, shopfronts, azulejos, roof tiles, dormers, ashlar) is
// drawn procedurally from per-vertex metadata baked by the pipeline — zero textures.
//   surf  = façade: (bay coordinate, metres above ground) · roof: (metres along eave, metres up-slope)
//   aInfo = (wallTop, floorH, bays, groundFloorH) normalised · aStyle = (kind, variant, seed, bayW) normalised
const BUILDING_GLSL = /* glsl */ `
varying vec2 vSurf; varying vec4 vInfo; varying vec4 vStyle; varying vec3 vWP; varying vec4 vGene;
uniform float uNight; uniform float uLit;
// façade genome palettes (pipeline/lib/genome.mjs): shutter paint, azulejo / mosaic colours, barra (base band) colours
vec3 shutPal(float i) { return i < .5 ? vec3(.16, .26, .19) : i < 1.5 ? vec3(.1, .27, .23) : i < 2.5 ? vec3(.32, .21, .13) : i < 3.5 ? vec3(.4, .14, .11)
  : i < 4.5 ? vec3(.86, .85, .8) : i < 5.5 ? vec3(.76, .7, .58) : i < 6.5 ? vec3(.53, .54, .54) : vec3(.19, .2, .21); }
vec3 tilePal(float i) { return i < .5 ? vec3(.16, .3, .62) : i < 1.5 ? vec3(.17, .45, .36) : i < 2.5 ? vec3(.8, .62, .2) : i < 3.5 ? vec3(.45, .2, .22)
  : i < 4.5 ? vec3(.12, .22, .5) : i < 5.5 ? vec3(.2, .52, .5) : i < 6.5 ? vec3(.48, .58, .66) : vec3(.86, .84, .78); }
vec3 barraPal(float i) { return i < .5 ? vec3(.78, .58, .22) : i < 1.5 ? vec3(.2, .38, .62) : i < 2.5 ? vec3(.5, .5, .48) : i < 3.5 ? vec3(.5, .2, .15)
  : i < 4.5 ? vec3(.28, .45, .3) : vec3(.86, .7, .25); }
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float box1(float a, float b, float x, float aa) { return smoothstep(a - aa, a + aa, x) - smoothstep(b - aa, b + aa, x); }
// share of a pixel footprint [x − w/2, x + w/2] covered by a pulse train of period 1 lit on [a, b]: exact box filtering, so a
// window grid reads as rows of windows at any distance (no moiré) and only melts into its average once a bay is under a pixel
float fpulse(float x, float a, float b, float w) { w = max(w, 1e-4); float x0 = x - w * .5, x1 = x + w * .5;
  return ((floor(x1) * (b - a) + clamp(fract(x1), a, b) - a) - (floor(x0) * (b - a) + clamp(fract(x0), a, b) - a)) / w; }
float rect(vec2 lo, vec2 hi, vec2 p, float aa) { return box1(lo.x, hi.x, p.x, aa) * box1(lo.y, hi.y, p.y, aa); }
`;

export function buildingMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = cityUniforms.uNight; s.uniforms.uLit = cityUniforms.uLit; Object.assign(s.uniforms, overlayUniforms, seismicUniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 surf; attribute vec4 aInfo; attribute vec4 aStyle; attribute vec4 aGene;\nvarying vec2 vSurf; varying vec4 vInfo; varying vec4 vStyle; varying vec3 vWP; varying vec4 vGene;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vSurf = (surf - .5) * 512.; vInfo = aInfo * vec4(128., 8., 128., 8.); vStyle = aStyle * vec4(8., 8., 1., 6.); vGene = aGene;
vWP = (modelMatrix * vec4(transformed, 1.)).xyz;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uSeis, uSeisShift;\n' + BUILDING_GLSL)
      .replace('#include <color_fragment>', `#include <color_fragment>
float kind = floor(vStyle.x + .5), variant = floor(vStyle.y + .5), bw = max(vStyle.w, .5);
float seed = floor(vStyle.z * 4096. + .5) / 4096.;   // snap: perspective interpolation wobbles a constant in the last bits, and the hashes amplify that into speckle up close
vec3 base = diffuseColor.rgb;
vec3 col = base;
float rough = .9, glassAmt = 0., glow = 0., flood = 0.;
float grime = vnoise(vWP.xz * .35 + vWP.y * .2) * .5 + vnoise(vWP.xz * 1.7 + vWP.y) * .5;
vec3 stoneC = vec3(.80, .76, .68);
vec3 frameC = mix(vec3(.93, .92, .88), stoneC, step(.5, fract(seed * 7.3)));
float ms = fract(seed * 23.17);                             // sub-style: modern (curtain wall, ribbons, punched) and apartment blocks (below)
// apartment blocks by era: 0 punched windows + roller shutters, 1 1960s–70s continuous balcony bands,
// 2 Estado Novo 'Português Suave' (stone-framed windows, stone ground floor), 3 1980s–90s aluminium windows and glazed marquises
float sub8 = variant > 7.5 ? (ms < .4 ? 0. : ms < .6 ? 1. : ms < .8 ? 2. : 3.) : -1.;
// the building's genome: era, design, frame, shutters, balconies, trims, ground floor, finish, lived-in layer (0 = none)
vec4 GB = floor(vGene * 255. + .5);
float era = mod(GB.x, 8.), dsg = floor(GB.x / 8.), hasG = step(.5, era);
float gFrame = mod(GB.y, 4.), gShut = mod(floor(GB.y / 4.), 8.), gShutC = floor(GB.y / 32.);
float gBalc = mod(GB.z, 8.), gTrim = mod(floor(GB.z / 8.), 8.), gGround = floor(GB.z / 64.);
float gFin = mod(GB.w, 8.), gFinC = mod(floor(GB.w / 8.), 8.), gLife = floor(GB.w / 64.);
float d1 = fract(dsg * .618 + .11), d2 = fract(dsg * .381 + .37), d3 = fract(dsg * .7236 + .59);
if (hasG > .5) {
  sub8 = -1.;
  frameC = gFrame < .5 ? vec3(.92, .91, .88) : gFrame < 1.5 ? stoneC * 1.03 : gFrame < 2.5 ? vec3(.7, .71, .72) : vec3(.2, .18, .16);
}
vec3 trimC = gTrim > 6.5 ? barraPal(gFinC) : gTrim > 1.5 && gTrim < 2.5 || gTrim > 4.5 && gTrim < 5.5 ? stoneC : vec3(.9, .89, .85);
if (sub8 > 1.5 && sub8 < 2.5) frameC = stoneC * 1.04;
if (sub8 > 2.5) frameC = fract(seed * 7.3) < .62 ? vec3(.27, .2, .16) : vec3(.9, .9, .88);

if (kind < .5) {                                  // plain trims, chimneys
  col = base * (.94 + .08 * grime);
} else if (kind < 2.5) {                          // façades (1) and blank walls (2)
  float top = vInfo.x, fh = max(vInfo.y, 2.4), bays = floor(vInfo.z + .5), gh = max(vInfo.w, 2.6);
  float y = vSurf.y;
  flood = .3 * (1. - smoothstep(1., 11., y));   // after dusk the street lamps wash the lower floors in warm light
  // ambient occlusion: the street canyon darkens the lower floors and the ground contact most; the eave shades the top metre
  float ao = (.76 + .24 * smoothstep(0., 9., y)) * (1. - .1 * (1. - smoothstep(0., 1.2, top - y)));
  // weathering: soft patches of faded and repainted render, each building its own age, a damp splash band at the foot
  col = base * ao * (.9 + .12 * grime) * (.93 + .07 * fract(seed * 41.3));
  col = mix(col, col * vec3(.84, .85, .8), (1. - smoothstep(.2, 1.4, y)) * .6);
  // rain streaks
  col *= 1. - .05 * smoothstep(.55, 1., vnoise(vec2(vSurf.x * (kind > 1.5 ? 2.3 : 9.), y * .08))) * (1. - smoothstep(0., top, y) * .5);
  if (kind < 1.5 && bays > .5 && y < top - .15) {
    float bx = vSurf.x, bi = floor(bx), fu = fract(bx);
    float ux = (fu - .5) * bw;                               // metres from bay centre
    float pxm = max(fwidth(bx) * bw, fwidth(y)) + 1e-4;
    float aa = pxm * .7;
    float far = smoothstep(.38, 1.05, pxm);   // windows hold until a bay is ~1 px wide
    if (far > .995) {   // far façades: the window grid alone, box-filtered (cheap, and it holds from ~1 m a pixel out to the horizon)
      float wf = hasG > .5 ? (era > 6.5 ? .66 + .3 * d1 : era > 4.5 ? .5 + .3 * d1 : .42) : variant > 2.5 && variant < 3.5 ? (ms < .28 ? .94 : ms < .7 ? .84 : .5) : variant > 7.5 ? .55 : .44;
      float cxw = fpulse(bx, .5 - wf * .5, .5 + wf * .5, fwidth(bx));
      float above = step(gh, y), cyw = mix(.45, fpulse((y - gh) / fh, .28, .86, fwidth(y) / fh), above);
      float win = cxw * cyw;
      col = mix(col, vec3(.13, .15, .18), win * .8);
      glow = .8 * win * mix(step(h21(vec2(floor(bx), floor((y - gh) / fh)) + seed), uLit), uLit, smoothstep(.5, 1.5, fwidth(bx)));   // lit windows, averaged once a bay is under a pixel
    } else {
    float isG = step(y, gh);
    float fi = isG > .5 ? 0. : 1. + floor((y - gh) / fh);
    float fy = isG > .5 ? y : mod(y - gh, fh);
    float flH = isG > .5 ? gh : fh;
    float rB = h21(vec2(bi, seed * 91.7)), rW = h21(vec2(bi, fi) + seed * 37.1);
    vec3 wallC = col;
    // azulejo cladding: 14 cm tiles with a four-fold motif
    if (variant > 1.5 && variant < 2.5 && y > (isG > .5 ? .9 : 0.)) {
      vec2 tp = vec2(bx * bw, y) / .14; vec2 tf = fract(tp) - .5; float tile = h21(floor(tp / 2.) + seed);
      float motif = smoothstep(.36, .3, length(abs(tf) - .22)) + smoothstep(.12, .06, abs(abs(tf.x) - abs(tf.y)));
      vec3 glaze = mix(vec3(.93, .93, .9), seed > .5 ? vec3(.16, .3, .62) : vec3(.2, .48, .4), clamp(motif, 0., 1.) * .85);
      glaze *= .93 + .07 * tile;
      wallC = mix(glaze, mix(base, glaze, .5), far);
      rough = .35;
    }
    // Casa dos Bicos: diamond-point ashlar, every stone a little pyramid catching the light
    if (variant > 6.5 && variant < 7.5 && y > .5) {
      vec2 dp = vec2(bx * bw / .62, y / .4); dp.x += mod(floor(dp.y), 2.) * .5;
      vec2 f = fract(dp) - .5; float side = step(abs(f.y), abs(f.x));
      float shade = mix(f.y > 0. ? .13 : -.16, f.x > 0. ? -.05 : .06, side) * (1. - far);
      float joint = 1. - .12 * (1. - far) * (1. - box1(-.46, .46, f.x, aa * 2.) * box1(-.45, .45, f.y, aa * 2.));
      wallC = base * (1. + shade) * joint * (.96 + .05 * grime);
      rough = .8;
    }
    float upper = step(gh, y);
    if (hasG > .5 && gFin > .5 && gFin < 7.5 && (upper > .5 || gFin > 3.5)) {   // the genome's cladding: azulejo, relief tiles, mosaic, brick, stone, panels
      vec2 wp = vec2(bx * bw, y);
      float tfar = smoothstep(.03, .09, pxm), mfar = smoothstep(.006, .02, pxm);   // 14 cm tiles / 2.5 cm mosaic: average out before they alias
      if (gFin < 1.5) {   // patterned azulejo, 14 cm tiles with a four-fold motif in the set's colour
        vec2 tp = wp / .14; vec2 tf = fract(tp) - .5; float tile = h21(floor(tp / 2.) + seed);
        float motif = smoothstep(.36, .3, length(abs(tf) - .22)) + smoothstep(.12, .06, abs(abs(tf.x) - abs(tf.y))) * step(.5, d1);
        vec3 glaze = mix(vec3(.93, .93, .9), tilePal(gFinC), clamp(motif, 0., 1.) * .85) * (.93 + .07 * tile);
        wallC = mix(glaze, mix(vec3(.93, .93, .9), tilePal(gFinC), .4), tfar); rough = .35;
      } else if (gFin < 2.5) {   // plain relief tiles, one glaze, each tile a little domed
        vec2 tp = wp / .14; vec2 tf = fract(tp) - .5;
        float sh = 1. - (1. - tfar) * (.12 * (tf.y + tf.x * .4) + .2 * (1. - box1(-.46, .46, tf.x, aa * 8.) * box1(-.46, .46, tf.y, aa * 8.)));
        wallC = tilePal(gFinC) * mix(.7, .85, d2) * mix(sh * (.94 + .06 * h21(floor(tp) + seed)), .93, tfar); rough = .3;
      } else if (gFin < 3.5) {   // pastilha: 2.5 cm glass mosaic, 1950s–80s
        vec2 tp = wp / .025; float tile = h21(floor(tp) + seed);
        wallC = mix(tilePal(gFinC), vec3(.86, .86, .84), .45) * (.97 + .14 * (tile - .5) * (1. - mfar)); rough = .4;
      } else if (gFin < 4.5) {   // exposed brick, stretcher bond
        vec2 bp = vec2(wp.x / .25 + .5 * mod(floor(wp.y / .075), 2.), wp.y / .075);
        float bf = smoothstep(.012, .04, pxm), j = (1. - box1(.08, .92, fract(bp.y), aa * 12.) * box1(.04, .96, fract(bp.x), aa * 4.)) * (1. - bf);
        wallC = mix(mix(vec3(.55, .3, .22) * (.85 + .25 * h21(floor(bp) + seed)), vec3(.57, .35, .27), bf), vec3(.72, .7, .66), j * .8); rough = .85;
      } else if (gFin < 5.5) {   // stone cladding panels
        vec2 sp = vec2(wp.x / 1.2, wp.y / .6); float j = (1. - box1(.02, .98, fract(sp.x), aa) * box1(.03, .97, fract(sp.y), aa)) * (1. - far);
        wallC = mix(d2 < .5 ? vec3(.82, .78, .7) : vec3(.62, .62, .6), base, .25) * (.95 + .07 * h21(floor(sp) + seed)) * (1. - .2 * j); rough = .6;
      } else if (gFin < 6.5) {   // large composite / concrete panels, one per storey
        vec2 sp = vec2(wp.x / 3., (y - gh) / fh); float j = (1. - box1(.01, .99, fract(sp.x), aa * .4) * box1(.02, .98, fract(sp.y), aa)) * (1. - far);
        wallC = base * (.97 + .05 * h21(floor(sp) + seed)) * (1. - .25 * j); rough = .5;
      } else if (y < gh) {   // rusticated ground floor: deep horizontal joints
        wallC *= 1. - .3 * (1. - box1(.08, .92, fract(y / .45), aa * 3.)) * (1. - far);
      }
    }
    col = wallC;
    if (hasG > .5) {   // the genome's dressing of the wall: socle, ground floor, bands, cornice, corner pilasters
      float dEndG = min(bx, bays - bx) * bw;
      if (gTrim > .5 && gTrim < 2.5) col = mix(col, trimC * (.95 + .05 * grime), box1(-9., gTrim > 1.5 ? .9 : .6, y, aa) + box1(gh - .22, gh, y, aa) + box1(top - .45, top, y, aa) * .8 + step(dEndG, .45) * step(.9, y));
      if (gTrim > 2.5 && gTrim < 3.5) col = mix(col, trimC, box1(-9., .6, y, aa) + upper * box1(-.01, .16, mod(y - gh, fh), aa) + box1(top - .35, top, y, aa));
      if (gTrim > 3.5 && gTrim < 4.5) col = mix(col, vec3(.66, .65, .62) * (.95 + .05 * grime), upper * box1(fh - .3, fh, mod(y - gh, fh), aa));
      if (gTrim > 4.5 && gTrim < 5.5) {   // dressed stone ground floor, ashlar courses
        float j = (1. - box1(.05, .95, fract(y / .5), aa * 2.)) * (1. - far);
        col = mix(col, stoneC * (.93 + .06 * h21(vec2(floor(bx * bw / .9), floor(y / .5)) + seed)) * (1. - .2 * j), 1. - upper);
        col = mix(col, stoneC, box1(top - .4, top, y, aa));
      }
      if (gTrim > 5.5 && gTrim < 6.5) {   // ceramic tiles on the ground floor (1960s–90s entrances and shops)
        vec2 tp = vec2(bx * bw / .2, y / .1); float j = (1. - box1(.06, .94, fract(tp.y), aa * 10.) * box1(.03, .97, fract(tp.x), aa * 5.)) * (1. - far);
        vec3 tc = d2 < .33 ? vec3(.42, .3, .22) : d2 < .66 ? vec3(.55, .54, .5) : vec3(.74, .68, .58);
        col = mix(col, mix(tc * (.9 + .15 * h21(floor(tp) + seed)), vec3(.7), j * .5), 1. - upper); rough = mix(rough, .35, 1. - upper);
      }
      if (gTrim > 6.5) col = mix(col, trimC * (.92 + .08 * grime), box1(-9., .7 + .35 * d1, y, aa));   // barra: the coloured base band of a whitewashed house
    }
    // stone plinth, string course, cornice band, corner pilasters (Pombaline / palatial)
    float formal = ((step(variant, .5) + step(3.5, variant)) * step(variant, 7.5) + step(1.5, sub8) * step(sub8, 2.5)) * (1. - hasG);
    float dEnd = min(bx, bays - bx) * bw;
    col = mix(col, stoneC * (.95 + .05 * grime), formal * (box1(-9., sub8 > 1.5 && sub8 < 2.5 ? gh : .85, y, aa) + box1(gh - .22, gh, y, aa) + box1(top - .45, top, y, aa) * .8 + step(dEnd, .42) * step(.9, y)));
    col = mix(col, base * .78, box1(top - .6, top - .45, y, aa) * formal);     // cornice shadow line
    // window geometry per variant
    float ww, y0, y1; float door = 0., shop = 0., balc = 0., shutters = 0.;
    float jit = variant > .5 && variant < 2.5 || era > .5 && era < 1.5 ? (rB - .5) * .25 * bw : 0.;
    float balc8 = 0., hasB = 0., loggia = 0., marq = 0., pair = 0., garage = 0., pilo = 0.;
    float uxw = ux, wid = bi;   // wid: one id per window (hashes must not vary across a window)
    if (hasG > .5) {
      // balcony bays: the same rule the pipeline uses to place the balcony slabs and railings (build.mjs balcRow / balcCol)
      float bRow = mod(bi * bi * 31. + bi * 73. + fi * 151. + dsg * 37. + 11., 97.) / 97., bCol = mod(bi * bi * 31. + bi * 73. + dsg * 37. + 5., 97.) / 97.;
      float fitB = step(gh + (fi - 1.) * fh + 2.4, top) * step(.5, fi);
      hasB = fitB * (gBalc < .5 ? 0. : gBalc < 1.5 ? step(bRow, .88) : gBalc < 3.5 ? step(fi, 1.5) : gBalc < 4.5 || gBalc > 6.5 ? step(bCol, .5) : gBalc < 5.5 ? step(bCol, .9) : 0.);
      loggia = fitB * step(5.5, gBalc) * step(gBalc, 6.5) * step(bCol, .5);
      marq = hasB * step(6.5, gBalc);
      pair = step(3.5, era) * step(era, 6.5) * step(.72, d3) * step(2.3, bw) * (1. - hasB) * (1. - isG);
      if (pair > .5) uxw = abs(ux) - bw * .25;   // two windows to the bay
      wid = bi + pair * step(0., ux) * .5;
      if (era < 1.5) { ww = clamp(bw * (.34 + .12 * rB), .7, 1.15); y0 = flH * .3; y1 = flH * (.78 + .06 * rB); if (rB > .9 && isG < .5 && hasB < .5) ww = 0.; }
      else if (era < 2.5) { ww = min(1.15, bw * .42); y0 = flH * .28; y1 = flH * .84; }
      else if (era < 3.5) { ww = min(1.3, bw * (.42 + .07 * d1)); y0 = flH * (.2 + .08 * d2); y1 = flH * (.86 + .04 * d1); }
      else if (era < 4.5) { ww = min(1.55, bw * (.44 + .1 * d1)); y0 = flH * (.27 + .06 * d2); y1 = flH * .84; }
      else if (era < 5.5) { ww = bw * (.5 + .4 * d1); y0 = flH * (.3 + .12 * d2); y1 = flH * (.86 + .06 * d3); }
      else if (era < 6.5) { ww = min(2., bw * (.48 + .22 * d1)); y0 = flH * (.32 + .06 * d2); y1 = flH * .78; }
      else { ww = bw * (.66 + .3 * d1); y0 = d2 < .5 ? .05 : flH * .3; y1 = flH * .93; }
      if (pair > .5) ww = min(ww * .5, bw * .4);
      if (hasB > .5 || loggia > .5) { ww = era < 3.5 ? min(1.2, bw * .46) : bw * (era > 6.5 ? .9 : .72); y0 = .06; y1 = flH * (era < 3.5 ? .88 : .86); }
      balc = hasB * step(gBalc, 3.5);   // iron railings over the lower metre of the French windows
      shutters = 0.;
      if (isG > .5) {   // the ground floor: mapped shops, a garage row, pilotis, or a house's door and windows
        float mid = floor(bays * .5), isDoor = step(abs(bi - mid), .1);
        if (gGround > .5 && gGround < 1.5) { shop = 1. - isDoor * step(2.5, bays); if (shop < .5) { ww = min(1.4, bw * .55); y0 = 0.; y1 = min(2.7, flH * .86); } }
        else if (gGround > 1.5 && gGround < 2.5) { garage = step(h21(vec2(bi, seed * 3.)), .55) * (1. - isDoor); ww = garage > .5 ? bw * .82 : min(1.2, bw * .45); y0 = garage > .5 ? 0. : 1.1; y1 = garage > .5 ? min(2.6, flH * .8) : 2.1; if (isDoor > .5) { y0 = 0.; y1 = min(2.6, flH * .86); } }
        else if (gGround > 2.5) { pilo = 1.; ww = 0.; }
        else if (era < 1.5) { float dr = step(rB, .45); ww = dr > .5 ? min(1.1, bw * .45) : min(.8, bw * .3); y0 = dr > .5 ? 0. : 1.1; y1 = dr > .5 ? min(2.4, flH * .86) : 2.; }
        else { ww = isDoor > .5 ? min(1.5, bw * .55) : min(1.1, bw * .4); y0 = isDoor > .5 ? 0. : 1.2; y1 = isDoor > .5 ? min(2.8, flH * .88) : min(flH * .82, 2.4); }
      }
    } else if (variant > 7.5) {                                        // apartment block: punched windows with roller shutters, balcony columns
      ww = min(1.5, bw * .5); y0 = isG > .5 ? .1 : flH * .3; y1 = flH * .86; shop = isG;
      balc8 = step(h21(vec2(floor(bi / (1. + step(.5, ms))), seed * 13.)), .4 + .25 * ms) * (1. - isG);
      if (sub8 > .5 && sub8 < 1.5) balc8 = (1. - isG) * step(.2, h21(vec2(floor(bi / 3.), seed * 5.)));   // bands run across most bays
      if (sub8 > 1.5 && sub8 < 2.5) { ww = min(1.2, bw * .42); y0 = isG > .5 ? .1 : flH * .2; balc8 = (1. - isG) * step(abs(bx - bays * .5), 1.) * step(.5, fi) * step(fi, 3.5); }
      if (sub8 > 2.5) { ww = min(2.1, bw * .68); y0 = isG > .5 ? .1 : flH * .34; balc8 = (1. - isG) * step(h21(vec2(floor(bi / 2.), seed * 13.)), .5); }
      if (balc8 > .5) { ww = bw * (sub8 > .5 && sub8 < 1.5 || sub8 > 2.5 ? .92 : .78); y0 = .06; y1 = flH * .86; shutters = 0.; }
    } else if (variant > 2.5 && variant < 3.5) {                       // modern: ribbons / curtain wall
      if (ms < .28) { ww = bw * .97; y0 = .05; y1 = flH * .96; }
      else if (ms < .7) { ww = bw * .86; y0 = isG > .5 ? .1 : flH * .22; y1 = flH * .9; }
      else { ww = bw * .5; y0 = isG > .5 ? .1 : flH * .27; y1 = flH * .84; }
      shop = isG;
    } else if (variant > 3.5) {                                 // palatial
      ww = min(1.45, bw * .45); y0 = isG > .5 ? .45 : (fi < 1.5 ? .08 : flH * .26); y1 = flH * (isG > .5 ? .72 : .84);
      balc = step(.5, fi) * step(fi, 1.5);
    } else if (variant < .5) {                                  // Pombaline
      ww = min(1.2, bw * .44); y0 = fi < 1.5 || rW < .25 ? .06 : flH * .28; y1 = flH * .86;
      balc = step(fi, 3.5) * step(.5, fi) * step(y0, .1);
      shop = isG;
    } else {                                                    // vernacular
      ww = clamp(bw * (.34 + .12 * rB), .75, 1.25); y0 = rW < .3 ? .06 : flH * .3; y1 = flH * (.78 + .06 * rB);
      balc = step(y0, .1) * step(.5, fi);
      shutters = step(rW, .3);
      door = isG * step(rB, .4);
      if (rB > .9 && isG < .5) ww = 0.;                          // blind bay
    }
    if (isG > .5 && shop < .5 && hasG < .5) {                   // doors / small ground-floor windows
      if (door > .5 || variant > 3.5) { ww = min(1.3, bw * .5); y0 = 0.; y1 = min(2.5, flH * .86); }
      else { ww = min(.8, bw * .3); y0 = 1.2; y1 = 2.1; }
    }
    if (shop > .5) { ww = bw * (variant > 2.5 || era > 4.5 ? .9 : .62); y0 = .12; y1 = flH * (hasG > .5 ? .74 : .7); }
    vec2 p = vec2(uxw - jit, fy);
    float inWin = rect(vec2(-ww * .5, y0), vec2(ww * .5, y1), p, aa) * step(.01, ww);
    float fr = (variant > 2.5 && variant < 3.5) ? .04 : .13;
    float inGlass = rect(vec2(-ww * .5 + fr, y0 + fr), vec2(ww * .5 - fr, y1 - fr), p, aa);
    // the opening is a real recess: the glass stands ~22 cm back, so seen at an angle the ray meets a jamb, the head or the
    // sill before it reaches the glass (parallax from the view direction on the wall's own frame)
    vec3 dPx = dFdx(vWP), dPy = dFdy(vWP);
    vec3 Nw = normalize(cross(dPx, dPy)); vec3 Vw = normalize(cameraPosition - vWP); if (dot(Nw, Vw) < 0.) Nw = -Nw;
    float dux = dFdx(ux), duy = dFdy(ux);
    vec3 Tu = abs(dux) > abs(duy) ? (dPx - vec3(0., dFdx(y), 0.)) / dux : (dPy - vec3(0., dFdy(y), 0.)) / duy;
    Tu = normalize(Tu - Nw * dot(Tu, Nw) + 1e-5);
    float vn = max(dot(Vw, Nw), .12), depth = (variant > 2.5 && variant < 3.5 ? .12 : .24) * (1. - far);
    vec2 pg = p - vec2(dot(Vw, Tu), Vw.y) / vn * depth;           // where the ray meets the glass plane
    float gx = ww * .5 - fr, inBack = rect(vec2(-gx, y0 + fr), vec2(gx, y1 - fr), pg, aa);
    // reveal: jambs take the side light, the head is in shadow, the sill catches the sky
    float sideL = step(pg.x, -gx), sideR = step(gx, pg.x), head = step(y1 - fr, pg.y);
    vec3 revealC = frameC * mix(mix(.86, .72, sideR) , .5, head) * mix(1., 1.08, step(pg.y, y0 + fr) * (1. - head));
    vec2 pf = p; float fyf = fy; fy = pg.y; p = pg;   // glass, bars and shutters are seen through the recess
    // glass: depth shading at top of the reveal, sash bars, sky reflection
    float rev = smoothstep(y1 - fr - .28, y1 - fr, fy) * .55 + smoothstep(-ww * .5 + fr + .14, -ww * .5 + fr, p.x) * .3;
    vec3 sky = mix(vec3(.30, .38, .46), vec3(.62, .70, .78), h21(vec2(bi, fi) + 3.1 + floor(vWP.y)));
    vec3 glass = mix(vec3(.07, .085, .10), sky, .28 + .3 * rW) * (1. - rev);
    if (variant > 2.5 && variant < 3.5 && ms < .28) glass = glass * (fract(seed * 5.9) < .5 ? vec3(.8, 1.06, 1.08) : vec3(1.08, 1., .86)) + vec3(.02, .04, .045) * (1. - rev);   // tinted curtain glass, teal or bronze
    float bars = (variant > 2.5 && variant < 3.5) ? box1(-.025, .025, fract(bx * 2.) - .5, aa) : max(box1(-.03, .03, p.x, aa), box1(-.03, .03, fy - mix(y0, y1, .62), aa));
    glass = mix(glass, frameC * .9, bars * (1. - shop) * .85);
    if (variant > 7.5) {                                       // roller shutters (estores) part-way down, slats catching the light
      float sh = y1 - fr - (y1 - y0 - 2. * fr) * (.15 + .7 * h21(vec2(bi * 3.1, fi) + seed));
      vec3 rc = fract(seed * 7.7) < .5 ? vec3(.80, .78, .73) : vec3(.62, .60, .56);
      glass = mix(glass, rc * (.86 + .14 * step(.5, fract(fy * 16.))), step(sh, fy));
    }
    if (shutters > .5) {                                       // closed wooden shutters (portadas)
      vec3 sc = rB < .35 ? vec3(.22, .33, .24) : rB < .6 ? vec3(.36, .24, .16) : rB < .8 ? vec3(.45, .17, .13) : vec3(.86, .85, .8);
      glass = sc * (.82 + .18 * step(.5, fract(fy * 14.))) * (1. - .4 * box1(-.02, .02, p.x, aa));
    }
    if (hasG > .5 && shop < .5 && garage < .5 && isG < .5) {     // the genome's shutters, each flat a little its own (gLife)
      float rS = h21(vec2(wid * 1.3, fi) + seed * 17.), odd = step(rS, .05 + .06 * gLife);
      vec3 sc = shutPal(odd > .5 ? mod(gShutC + 4. + floor(rS * 40.), 8.) : gShutC);
      float sh = y1 - fr - (y1 - y0 - 2. * fr) * (.12 + .75 * h21(vec2(wid * 3.1, fi) + seed));   // how far down it is
      if (gShut > 1.5 && gShut < 2.5) glass = mix(glass, sc * (.86 + .14 * step(.5, fract(fy * 16.))), step(sh, fy));                         // roller (estore)
      else if (gShut > 2.5 && gShut < 3.5) glass = mix(glass, sc * (.8 + .2 * step(.45, fract(fy * 22.))), step(sh, fy) * step(.25, rS));    // louvred persiana
      else if (gShut > 4.5) glass = mix(glass, sc * (.88 + .12 * step(.5, fract(fy * 30.))), step(sh, fy) * step(.3, rS));                   // external venetian
      else if (gShut > 3.5) glass = mix(glass, sc * (.75 + .1 * step(.5, fract(p.x * 2.))), step(rS, .45) * .85);                           // inner wooden shutters, closed behind the glass
      else if (gShut > .5 && rS < .3) glass = sc * (.82 + .18 * step(.5, fract(fy * 14.))) * (1. - .4 * box1(-.02, .02, p.x, aa));          // portadas shut
    }
    if (hasG > .5 && garage > .5) glass = vec3(.55, .56, .56) * (.85 + .15 * step(.5, fract(fy * 9.)));   // garage door: ribbed steel
    p = pf; fy = fyf;                                          // signs, railings and sills stand at the wall face
    if (shop > .5) {                                           // shop sign band above the opening
      vec3 sign = h21(vec2(bi, seed)) < .5 ? vec3(.12, .2, .16) : h21(vec2(bi, seed + 1.)) < .5 ? vec3(.35, .08, .09) : vec3(.08, .1, .2);
      col = mix(col, sign, rect(vec2(-ww * .5, y1 + .12), vec2(ww * .5, y1 + .55), p, aa) * step(.3, h21(vec2(bi, 7.) + seed)));
    }
    // railing (wrought iron) over the lower metre of balcony doors
    float rail = balc * step(fy, y0 + 1.05) * step(y0 - .02, fy);
    float railM = rail * max(box1(-.012, .012, fract(p.x / .11) - .5, aa * 3.) * step(fy, y0 + 1.0), box1(y0 + .98, y0 + 1.05, fy, aa));
    glass = mix(revealC, glass, inBack);
    vec3 winC = mix(frameC, glass, inGlass);
    winC = mix(winC, vec3(.06), railM * .9);
    // sill
    col = mix(col, frameC, rect(vec2(-ww * .5 - .1, y0 - .1), vec2(ww * .5 + .1, y0), p, aa) * step(.3, y0) * (1. - shop));
    if (hasG > .5 && ww > .01) {
      // window surrounds (cantaria / painted / barra) and, for roller blinds of the 70s–90s, the blind box over the window
      float sw = gTrim > 1.5 && gTrim < 2.5 ? .16 : .12;
      float sur = rect(vec2(-ww * .5 - sw, y0 - sw * (1. - step(y0, .1))), vec2(ww * .5 + sw, y1 + sw), p, aa) * (1. - inWin);
      float dressed = (step(.5, gTrim) * step(gTrim, 2.5) + step(4.5, gTrim) * step(gTrim, 5.5) * (1. - upper) + step(6.5, gTrim)) * (1. - shop);
      col = mix(col, trimC * (.94 + .05 * grime), sur * dressed);
      if (gShut > 1.5 && gShut < 2.5 && era > 5.5) col = mix(col, shutPal(gShutC) * .9, rect(vec2(-ww * .5, y1), vec2(ww * .5, y1 + .2), p, aa) * (1. - shop));
      if (gShut > .5 && gShut < 1.5 && isG < .5) {   // open portadas folded back against the wall either side
        float rS = h21(vec2(wid * 1.3, fi) + seed * 17.);
        float leaf = (rect(vec2(-ww * 1.02, y0 + .02), vec2(-ww * .52, y1 - .02), p, aa) + rect(vec2(ww * .52, y0 + .02), vec2(ww * 1.02, y1 - .02), p, aa)) * step(.3, rS);
        col = mix(col, shutPal(gShutC) * (.85 + .15 * step(.5, fract(fy * 14.))), leaf * (1. - far));
      }
    }
    col = mix(col, winC, inWin);
    glassAmt = inGlass * (1. - shutters);
    glow = glassAmt * step(h21(vec2(bi * 1.7, fi) + seed * 5.), uLit) * (1. - shop * .3);
    if (balc8 > .5) {                                          // the balcony: a solid parapet to 1.05 m, its slab edge, the shadow it casts
      float bxw = bw * (sub8 > .5 && sub8 < 1.5 ? .51 : .47), inB = box1(-bxw, bxw, ux, aa);
      vec3 parC = fract(seed * 3.3) < .6 ? wallC * 1.04 : mix(wallC, vec3(.92, .91, .88), .6);
      if (sub8 > .5 && sub8 < 1.5) parC = fract(seed * 3.3) < .5 ? vec3(.93, .92, .9) : wallC * 1.06;   // white concrete bands
      if (sub8 > 2.5) {                                          // marquise: the balcony glazed in, aluminium mullions every ~80 cm
        float mul = box1(-.035, .035, fract(ux / .8) - .5, aa * 2.) + box1(1.0, 1.08, fy, aa) + box1(y1 - .08, y1, fy, aa);
        col = mix(col, mix(glass, frameC, .25), inB * box1(1.05, y1, fy, aa));
        col = mix(col, frameC, inB * clamp(mul, 0., 1.) * box1(-.05, y1, fy, aa));
      }
      col = mix(col, parC, inB * box1(-.05, 1.05, fy, aa));
      col = mix(col, parC * .82, inB * box1(-.2, -.05, fy, aa));
      col *= 1. - .25 * inB * box1(1.05, 1.3, fy, aa) * step(.5, glassAmt);
      glassAmt *= 1. - inB * step(fy, 1.05); glow *= 1. - inB * step(fy, 1.05);
    }
    if (hasG > .5) {
      float inB = box1(-bw * .47, bw * .47, ux, aa);
      if (loggia > .5) {   // a loggia: the balcony cut into the block, its back wall in shade, a solid parapet at the front
        float back = inB * box1(-.05, flH - .2, fy, aa);
        col = mix(col, mix(col * .42, winC, inWin), back * (1. - far * .5));
        col = mix(col, wallC * 1.03, inB * box1(-.05, 1.05, fy, aa));
        glassAmt *= 1. - inB * step(fy, 1.05);
      }
      if (marq > .5) {   // marquise: the balcony glazed in, aluminium mullions every ~80 cm, above the slab's parapet
        float mq = inB * box1(1.05, flH - .15, fy, aa);
        float mul = box1(-.035, .035, fract(ux / .8) - .5, aa * 2.) + box1(flH - .25, flH - .15, fy, aa);
        col = mix(col, mix(mix(vec3(.2, .24, .28), frameC, .2), frameC, clamp(mul, 0., 1.)), mq);
        glassAmt = max(glassAmt, mq * (1. - mul) * .7);
      }
      if (isG < .5 && hasB < .5 && loggia < .5 && ww > .01) {
        float rL = h21(vec2(wid * 2.7, fi * 1.9) + seed * 9.);
        // closed-in balcony a resident added (1950s on): aluminium and glass across the bay
        if (era > 3.5 && rL < .025 * gLife) { float mq = inB * box1(.1, flH - .15, fy, aa); col = mix(col, mix(vec3(.24, .27, .3), vec3(.72, .73, .74), box1(-.03, .03, fract(ux / .7) - .5, aa * 2.)), mq); }
        // an air conditioner beside the window
        else if (era > 2.5 && rL < .05 + .05 * gLife) { float ac = rect(vec2(ww * .5 + .15, y0 + .05), vec2(ww * .5 + .95, y0 + .6), p, aa);
          col = mix(col, vec3(.8, .8, .78) * (1. - .3 * box1(.08, .52, fy - y0, aa) * step(.5, fract((p.x - ww * .5) * 18.))), ac * (1. - far)); col *= 1. - .25 * rect(vec2(ww * .5 + .17, y0 - .15), vec2(ww * .5 + .97, y0 + .05), p, aa) * (1. - far); }
        // washing on a line under the window (the old town)
        else if (era < 3.5 && gLife > 1.5 && rL > .9) { float ln = rect(vec2(-ww * .7, y0 - .75), vec2(ww * .7, y0 - .2), p, aa) * step(.35, fract(p.x / .38));
          col = mix(col, mix(vec3(.85, .83, .78), vec3(.2 + .6 * h21(vec2(floor(p.x / .38), fi)), .3 + .4 * h21(vec2(fi, floor(p.x / .38))), .55), step(.5, h21(vec2(floor(p.x / .38) + 3., fi)))), ln * (1. - far)); }
      }
      if (pilo > .5 && isG > .5) {   // pilotis: the ground floor open under the block, columns at the bays
        col = mix(vec3(.12, .12, .12) + .1 * smoothstep(0., gh, y), wallC * .95, box1(-.25, .25, ux, aa) + box1(gh - .4, gh, y, aa));
        glassAmt = 0.;
      }
      if (shop > .5) { float aw = step(.55, d2) * step(.35, h21(vec2(bi, seed * 5.)));   // canvas awnings over some shopfronts
        col = mix(col, mix(vec3(.45, .12, .1), vec3(.12, .25, .2), step(.5, h21(vec2(bi + 2., seed)))) * (.85 + .15 * step(.5, fract(ux * 2.))), aw * rect(vec2(-ww * .5, y1 + .1), vec2(ww * .5, y1 + .7), p, aa)); }
    }
    if (variant > 5.5 && variant < 6.5 && isG > .5) {                           // Praça do Comércio: arcade of round arches on square piers
      float hwA = bw * .5 - .9, spring = gh - .8 - hwA;
      float sd = y < spring ? abs(ux) - hwA : length(vec2(ux, y - spring)) - hwA;
      float inA = 1. - smoothstep(-aa, aa, sd);
      vec3 back = mix(vec3(.10, .09, .085), vec3(.24, .22, .2), smoothstep(0., gh, y));
      back = mix(back, vec3(.06, .055, .05), rect(vec2(-.75, 0.), vec2(.75, 3.1), vec2(ux, y), aa));   // shop door at the back
      vec3 pier = stoneC * (.95 + .05 * grime);                                  // the whole arcade storey is dressed lioz (Earth), not rendered ochre
      pier = mix(pier, stoneC * .9, box1(-9., .7, y, aa) + box1(spring - .35, spring, y, aa) * step(hwA - .05, abs(ux)));
      pier = mix(pier, stoneC * 1.04, (1. - smoothstep(.35 - aa, .35 + aa, abs(sd + .18))) * step(spring - .1, y));  // voussoir ring
      col = mix(pier, back, inA);
      glassAmt = 0.; glow = inA * .45 * smoothstep(1., 4., y);
    }
    // far away: blend everything to the façade's average tone (no shimmer)
    vec3 avg = mix(wallC, vec3(.16, .18, .2), .22);
    col = mix(col, avg, far);
    glassAmt *= 1. - far; glow = mix(glow, (.045 + .05 * fract(seed * 13.7)) * uLit / .42, far);   // lit windows averaged over the wall: a faint warm wash, not a lit wall
    }
  }
} else if (kind < 3.5 || kind > 4.5 && kind < 5.5) {      // roof tiles (3) and mansard (5)
  vec2 t = vSurf;
  float pxm = max(fwidth(t.x), fwidth(t.y)) + 1e-4, aa = pxm;
  float far = smoothstep(.08, .26, pxm);
  float row = floor(t.y / .34), fv = fract(t.y / .34);
  float cu = t.x / .23 + .5 * mod(row, 2.), ci = floor(cu), fuu = fract(cu);
  float shade = (.78 + .22 * smoothstep(0., .8, fv)) * (.86 + .14 * sin(fuu * 3.1416)) * (.9 + .2 * h21(vec2(ci, row) + seed));
  shade = mix(shade, .93, far);
  float lich = smoothstep(.55, .9, vnoise(vWP.xz * .9 + seed * 10.));
  float soot = smoothstep(.5, .85, vnoise(vWP.xz * .21 + seed * 3.7)) * (1. - far * .4);
  col = base * shade * (1. - .2 * lich) + vec3(.03, .03, .01) * lich;
  col = mix(col, col * vec3(.62, .6, .6), soot * .55);                    // weathered, sooty patches
  col *= (.86 + .14 * fract(seed * 13.7)) * (.9 + .12 * vnoise(vWP.xz * .25));
  rough = .75;
  if (kind > 4.5) {                                          // mansard: dormer / attic windows
    float bx = t.x / bw, fu = fract(bx) - .5, ux = fu * bw;
    float d = rect(vec2(-.5, .35), vec2(.5, 1.75), vec2(ux, t.y), aa * 1.5);
    float g = rect(vec2(-.38, .47), vec2(.38, 1.62), vec2(ux, t.y), aa * 1.5);
    vec3 dc = mix(vec3(.93, .92, .88), mix(vec3(.08, .09, .11), vec3(.5, .58, .66), .25), g);
    col = mix(col, dc, d * (1. - far * .7));
    glassAmt = g * (1. - far); glow = g * step(h21(vec2(floor(bx), seed)), uLit * .83);
  }
} else if (kind < 4.5) {                                   // flat roofs / terraces
  vec2 t = vSurf;
  float pxm = max(fwidth(t.x), fwidth(t.y)) + 1e-4;
  float grid = max(box1(-.02, .02, fract(t.x / .6) - .5, pxm), box1(-.02, .02, fract(t.y / .6) - .5, pxm)) * (1. - smoothstep(.05, .15, pxm));
  col = base * (.88 + .14 * grime) * (1. - .1 * grid);
  col *= 1. - .14 * smoothstep(.45, .85, vnoise(vWP.xz * .18 + seed * 7.)) - .06 * smoothstep(.6, .9, vnoise(vWP.xz * .9));   // ponding stains, patched membrane
  rough = .95;
} else {                                                   // dressed lioz stone (monuments, castle, churches)
  vec2 t = vec2(vSurf.x * (vInfo.z > .5 ? bw : 1.), vSurf.y);
  float pxm = max(fwidth(t.x), fwidth(t.y)) + 1e-4;
  float row = floor(t.y / .48);
  float j = max(box1(-.02, .02, fract(t.y / .48) - .5, pxm), box1(-.02, .02, fract(t.x / .95 + .5 * mod(row, 2.)) - .5, pxm)) * (1. - smoothstep(.05, .2, pxm));
  col = base * (.86 + .16 * grime) * (1. - .22 * j) * (.95 + .1 * h21(vec2(floor(t.x / .95), row) + seed));
  rough = .8;
  flood = .55 + .45 * (1. - smoothstep(0., 30., t.y));             // monuments are floodlit from below after dusk
}
diffuseColor.rgb = col;
`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(rough, .12, glassAmt);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1., .72, .4) * glow * uNight * 1.6 + diffuseColor.rgb * vec3(1., .8, .55) * flood * uNight * .55;')
      .replace('#include <tonemapping_fragment>', '#include <tonemapping_fragment>\n' + SEISMIC_GLSL);
  };
  m.customProgramCacheKey = () => 'ilisboa-buildings-v16s';
  return m;
}

// Balconies: instanced slab + wrought-iron railing panels (bars cut with alpha test).
import { mergeGeometries as mergeSlab } from 'three/addons/utils/BufferGeometryUtils.js';
export function balconyGeometry() {
  const parts = [];
  // slab: top, front edge and underside only (backs are hidden in the wall)
  const top = new THREE.PlaneGeometry(1, 0.55).rotateX(-Math.PI / 2).translate(0, 0, 0.275);
  const edge = new THREE.PlaneGeometry(1, 0.1).translate(0, -0.05, 0.55);
  const under = new THREE.PlaneGeometry(1, 0.55).rotateX(Math.PI / 2).translate(0, -0.1, 0.275);
  const slab = mergeSlab([top, edge, under]);
  const front = new THREE.PlaneGeometry(1, 1.0).translate(0, 0.5, 0.55);
  const left = new THREE.PlaneGeometry(0.55, 1.0).rotateY(-Math.PI / 2).translate(-0.5, 0.5, 0.275);
  const right = new THREE.PlaneGeometry(0.55, 1.0).rotateY(Math.PI / 2).translate(0.5, 0.5, 0.275);
  return { slab, rail: [front, left, right] };
}
export function railingMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide, alphaTest: 0.5, transparent: false });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vRUv;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRUv = uv;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vRUv;')
      .replace('#include <alphatest_fragment>', `{
  float x = vRUv.x * 9., y = vRUv.y;
  float far = step(.35, fwidth(x));
  float bar = step(abs(fract(x) - .5), .09) * (1. - far);
  float rail = step(.93, y) + step(y, .05);
  float curl = step(abs(length(vec2(fract(x * .5) - .5, (y - .78) * 2.2)) - .3), .05) * step(.62, y) * step(y, .93) * (1. - far);
  if (max(max(bar, rail), curl) < .5) discard;
}`);
  };
  m.customProgramCacheKey = () => 'ilisboa-rail-v1';
  return m;
}

export const waterUniformTime = { value: 0 };
// Shared by every water plane (main.js loads the river texture and feeds the wind; src/live/ships.js feeds the wakes).
export const NWAKE = 24;
export const waterUniforms = {
  uRiver: { value: null },                               // public/water/river.png: R water, G √depth/40 m, B shore distance /4 m
  uRiverBox: { value: new THREE.Vector4(0, 0, 1, 1) },   // minX, maxY, width m, height m
  uWind: { value: new THREE.Vector4(0.8, -0.6, 4, 0) },  // downwind unit vector (x east, y north), 10 m wind m/s
  uWakeA: { value: Array.from({ length: NWAKE }, () => new THREE.Vector4()) },   // boat centre x, y; heading unit vector
  uWakeB: { value: Array.from({ length: NWAKE }, () => new THREE.Vector4()) },   // speed m/s, length m, beam m, straight run behind m
  uWakes: { value: 0 },
};

// River and sea: mask-clipped planes, all analytic but for the shared river texture.
//  · colour from the real river: EMODnet depth sets how much clear Atlantic channel water vs turbid estuary water and
//    shallow bottom shows (deep slate-blue channel, teal Mar da Palha, green-brown flats), plus drifting sediment plumes;
//  · waves from the live wind: total slope variance by Cox & Munk (σ² = 0.003 + 0.00512 U, ×0.75 for the estuary's short
//    fetch), sheltered near quays and in docks, thinned in wind slicks. The resolved trains (aligned to the wind) carry
//    part of it; whatever the pixel can't resolve becomes GGX roughness, so the glitter is a physically sized glow;
//  · whitecaps by Monahan's coverage law (≈1 % at 10 m/s), lapping foam at the shore;
//  · boat wakes (up to 24): turbulent bubbly centreline that lingers about a minute, Kelvin arms and transverse waves;
//  · night: the street lamps near the water reflect through the same wave normals and slope statistics (each streak hangs
//    under its lamp; src/nightlights.js picks the brightest few per screen column).
export function waterMaterial(mask) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.06, metalness: 0.0, alphaMap: mask, alphaTest: 0.5 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = waterUniformTime;
    s.uniforms.uNight = cityUniforms.uNight; Object.assign(s.uniforms, overlayUniforms, waterUniforms, nightUniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <alphamap_fragment>', 'diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).r;');   // the mask is one channel (R8)
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWPos; uniform float uTime; uniform float uNight;
uniform sampler2D uRiver; uniform vec4 uRiverBox; uniform vec4 uWind;
// cubic B-spline sampling in 4 bilinear taps: the 20 m river grid read bilinearly draws its shallows and shore as stair-stepped
// squares (João, Dec 7); the B-spline is C2-smooth, so depth contours come out as soft natural curves
vec4 riverCubic(vec2 uv) {
  vec2 sz = vec2(textureSize(uRiver, 0)), st = uv * sz - .5, i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1. - 3. * f + 3. * f2 - f3) / 6., w1 = (4. - 6. * f2 + 3. * f3) / 6., w2 = (1. + 3. * f + 3. * f2 - 3. * f3) / 6., w3 = f3 / 6.;
  vec2 g0 = w0 + w1, g1 = w2 + w3, h0 = (w1 / g0 - .5 + i) / sz, h1 = (w3 / g1 + 1.5 + i) / sz;
  vec4 a = textureLod(uRiver, vec2(h0.x, h0.y), 0.), b = textureLod(uRiver, vec2(h1.x, h0.y), 0.), c = textureLod(uRiver, vec2(h0.x, h1.y), 0.), d = textureLod(uRiver, vec2(h1.x, h1.y), 0.);
  return g0.y * (g0.x * a + g1.x * b) + g1.y * (g0.x * c + g1.x * d);
}
uniform highp sampler2D uLampBins; uniform vec4 uBin; uniform float uKg;
#define NWAKE ${NWAKE}
uniform vec4 uWakeA[NWAKE]; uniform vec4 uWakeB[NWAKE]; uniform int uWakes;
float wh(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float wn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(wh(i), wh(i + vec2(1, 0)), f.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), f.x), f.y); }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  vec2 p = vec2(vWPos.x, -vWPos.z);
  float t = uTime, dist = length(cameraPosition - vWPos);
  float fw = length(fwidth(p)) + 1e-4;                       // metres per pixel here
  vec2 ruv = vec2((p.x - uRiverBox.x) / uRiverBox.z, (uRiverBox.y - p.y) / uRiverBox.w);
  vec4 rv = fw < 15. ? riverCubic(ruv) : texture2D(uRiver, ruv);   // far off (a texel under a pixel) the mipmapped tap is right
  float depth = rv.g * rv.g * 40., shoreD = rv.b * 1020.;
  if (rv.r < .02 || any(lessThan(ruv, vec2(0.))) || any(greaterThan(ruv, vec2(1.)))) {
    // outside the river texture: the open-sea plane carries its own depth in its mask's green (public/water/ocean.png)
    float og = texture2D(alphaMap, vAlphaMapUv).g;
    depth = og > .01 ? og * og * 40. : 3.; shoreD = og > .01 ? 900. : 60.;
  }

  // ─── wind: frame, sea state ───
  vec2 wd = normalize(uWind.xy + 1e-5), wc = vec2(-wd.y, wd.x);
  float U = clamp(uWind.z, .3, 25.);
  vec2 q = vec2(dot(p, wd), dot(p, wc));                     // along / across the wind
  // wind slicks: thin meandering lines drawn out along the wind (surfactant gathered in the convergence lines)
  float sl = wn(q / vec2(700., 55.) + vec2(-t * U * .001, 0.)) + .25 * wn(q / vec2(90., 14.));
  float slick = (1. - smoothstep(.0, .07, abs(sl - .62))) * (.5 + .5 * wn(q / 400. + 3.3));
  float shelter = mix(.3, 1., smoothstep(15., 260., shoreD));
  float gust = wn(q / vec2(320., 170.) - vec2(t * U * .05, 0.)) * .7 + wn(q / vec2(90., 60.) - vec2(t * U * .08, 0.)) * .3;   // cat's-paws: gust patches running downwind
  float var = (.003 + .00512 * U) * .75 * shelter * (1. - .5 * slick) * (.6 + .8 * gust);   // Cox–Munk total slope variance

  // ─── boat wakes ───
  float core = 0., foamW = 0.; vec2 gW = vec2(0.);
  for (int i = 0; i < NWAKE; i++) {
    if (i >= uWakes) break;
    vec4 A = uWakeA[i], B = uWakeB[i];
    vec2 r = p - A.xy; float al = dot(r, A.zw), ac = dot(r, vec2(-A.w, A.z));
    float v = B.x, L = B.y, bm = B.z, a = -al - L * .5;      // a: metres behind the stern
    if (al > L * .6 + 8. || a > B.w || abs(ac) > max(a, 0.) * .4 + bm * 2. + 6.) continue;
    // sizes follow the boat (L) and its speed: a slow or anchored boat leaves almost nothing
    float fr = smoothstep(1.2, 5.5, v) * clamp(.35 + L / 60., .35, 1.);
    if (fr < .01) continue;
    float ab = max(a, 0.);
    float lamT = 6.283 * v * v / 9.81;                         // transverse (cusp) wavelength: crests repeat every λ along the track
    // turbulent trail: white just behind the stern for a few hull lengths, then a smooth glassy streak that fades
    float w = bm * .5 + ab * .045;
    float side = exp(-ac * ac / (w * w)) * smoothstep(-L * .45, 0., a) * fr;
    float runF = 1. - smoothstep(B.w * .6, B.w, a);              // ends where it turned (no straight ruler behind a bend)
    float c = side * exp(-ab / (L * 3. + v * 12.)) * runF;
    core = max(core, c * .8);
    float fn = wn(vec2(al, ac) * .45 + vec2(t * .7, 0.)) * .6 + wn(vec2(al, ac) * 1.3) * .4;
    foamW = max(foamW, side * runF * exp(-ab / (L * .9 + v * 4.)) * (.35 + .65 * smoothstep(.2, .8, fn)));
    // bow wave: a white roll either side of the stem
    float bow = smoothstep(L * .3, L * .5, al) * exp(-pow((abs(ac) - bm * .55 - (L * .5 - al) * .35) / (1.2 + bm * .15), 2.)) * fr;
    foamW = max(foamW, bow * smoothstep(.35, .6, fn));
    // Kelvin arms: not a line but a row of short feathered crests (cusps) en échelon along the 19.5° edge, one per λ,
    // each slanting back toward the track; they soften and spread with distance and die out after a few hundred metres at most
    float reach = L * 2.2 + v * 9.;
    if (ab < reach * 2.6) {
      float d = abs(ac) - ab * .34, aw = 1.5 + bm * .2 + ab * .04;
      float cusp = pow(.5 + .5 * cos(6.283 * (ab + abs(ac) * .55) / max(lamT, 3.)), 4.);   // dashes along the arm
      float brk = .55 + .45 * wn(vec2(ab, ac) / (lamT * .7 + 4.) + 3.7);
      float arm = exp(-d * d / (aw * aw)) * exp(-ab / reach) * smoothstep(0., bm * 2., a) * fr * runF;
      float ph = (ab * .34 + abs(ac)) * 2.2 * 9.81 / max(1., v * v);
      vec2 n = normalize(vec2(-.34, sign(ac)));
      vec2 gl = n * vec2(-1., sign(ac)) * sin(ph) * arm * (.07 + .2 * cusp) * brk;
      // transverse waves inside the wedge: only near the stern, gentle
      float inW = smoothstep(.36, .2, abs(ac) / max(ab, 1.)) * exp(-ab / (L * 1.2 + 20.)) * smoothstep(0., L, a) * fr * runF;
      gl += vec2(-1., 0.) * cos(ab * 6.283 / max(lamT, 3.) - t * 2.) * inW * .035;
      gW += A.zw * gl.x + vec2(-A.w, A.z) * gl.y;
      foamW = max(foamW, arm * cusp * brk * exp(-ab / (L * 1.2 + 15.)) * .7 * smoothstep(.3, .75, fn));
    }
  }
  var *= 1. - .45 * core;                                       // the turbulent trail is smooth water: dark in the glitter

  // ─── resolved waves: 9 trains spread about the wind, short-crested ───
  float amp = sqrt(var / .0286);
  vec2 w = p + 6.0 * vec2(sin(p.y * 0.013 + t * 0.07), sin(p.x * 0.011 - t * 0.05));   // slow warp: chop, not stripes
  const float TH[9] = float[9](.05, -.35, .4, -.6, .7, -.9, 1.1, -1.3, 1.6);   // radians off the wind: long trains follow it
  const float K[9] = float[9](.06, .095, .15, .24, .38, .6, .95, 1.5, 2.4);   // rad/m: 105 m … 2.6 m wavelengths
  const float A0[9] = float[9](.01, .016, .026, .038, .05, .06, .066, .064, .058);   // slope amplitude at the reference sea (≈7 m/s)
  float grpL = .35 + 1.3 * wn(p / 140. + vec2(t * .01, 0.)), grpS = .3 + 1.4 * wn(p / 31. - vec2(0., t * .03));
  float nL = wn(p / 60. + 11.3), nM = wn(p / 19. + 3.1), nS = wn(p / 6. + 7.7);
  vec2 g = vec2(0.); float h = 0., lost = 0., res = 0.;
  for (int i = 0; i < 9; i++) {
    float k = K[i], a = A0[i] * amp * (i < 4 ? grpL : grpS);
    // a light wind only raises the short wavelets: the long trains need a strong, steady wind to grow
    a *= smoothstep(.0, 1., (U * U / 9.81) * k * 1.6);
    float keep = 1. - smoothstep(.12, .45, fw * k / 6.2832);   // cycles per pixel → fade before it aliases
    lost += a * a * .5 * (1. - keep);
    if (keep <= 0.) continue;
    float th = TH[i];
    vec2 D = wd * cos(th) + wc * sin(th);
    float nz = i < 3 ? nL : i < 6 ? nM : nS;
    float ph = dot(D, w) * k - t * sqrt(9.81 * k) * .9 + float(i) * 1.7 + nz * (4.5 + float(i) * .9);   // deep-water dispersion, travelling downwind
    g += D * cos(ph) * a * keep; h += sin(ph) * keep * step(2.5, float(i)) * .3;
    res += a * a * .5 * keep;
  }
  g += gW;
  vec3 nW = normalize(vec3(-g.x, 1.0, g.y));
  normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
  float unres = max(var - res, var * .25);                     // what the resolved trains don't carry (the capillary end)
  // sparkle: the capillary roughness itself is patchy at the metre scale, so the glitter breaks into grains instead of a flat sheet
  float spk = wn(p / 2.7 + vec2(t * .9, -t * .6)) * .6 + wn(p / 9. - vec2(t * .3, 0.)) * .4;
  float grain = mix(1., .6 + .8 * spk, 1. - smoothstep(.6, 3., fw));
  roughnessFactor = clamp(pow(unres, .25) * .8 * grain, .06, .4);

  // ─── colour: clear channel water vs turbid estuary vs shallow bottom ───
  float plume = wn(p / 900. + vec2(t * .0012, -t * .0007)) * .65 + wn(p / 260. - vec2(t * .002, 0.)) * .35;
  float turb = clamp(mix(.15, .85, exp(-depth / 7.)) + (plume - .5) * .55, 0., 1.);
  vec3 channel = vec3(.005, .085, .17), estuary = vec3(.018, .15, .165), flats = vec3(.08, .17, .14);
  vec3 body = mix(channel, estuary, turb);
  body = mix(body, flats, exp(-depth / 1.3) * .7);
  body = mix(body, vec3(.07, .19, .18), core * .35);          // bubbles in the trail scatter light back up
  diffuseColor.rgb = body;

  // light through the crests: green-teal, strongest looking towards the sun at low angles
  vec3 V = normalize(cameraPosition - vWPos);
#if NUM_DIR_LIGHTS > 0
  vec3 L = normalize((vec4(directionalLights[0].direction, 0.) * viewMatrix).xyz);   // view → world
  float back = pow(max(0., dot(-V.xz, L.xz) / max(1e-3, length(V.xz) * length(L.xz))), 3.);
  float sss = clamp(h * .6 + .35, 0., 1.) * (.25 + .75 * back) * (1. - V.y * .6) * amp;
  totalEmissiveRadiance += vec3(.05, .16, .13) * sss * directionalLights[0].color * .25 * (1. - smoothstep(1500., 5000., dist));
#endif

  // ─── foam: shore lapping, whitecaps (Monahan: W = 3.84e-6 U^3.41), wakes ───
  float s1 = textureLod(alphaMap, vAlphaMapUv, 1.2).r;
  float edge = 1. - smoothstep(.5, .97, s1);
  float fn = wn(p * .9 + vec2(t * .25, -t * .18)) * .6 + wn(p * 2.7 - vec2(t * .4, t * .3)) * .4;
  float fine = 1. - smoothstep(30., 140., fw * 400.);
  float foam = edge * smoothstep(.62, .78, fn + edge * .45 + h * .15) * fine * (.4 + .6 * amp);
  float cover = clamp(3.84e-6 * pow(U, 3.41) * shelter, 0., .2);
  float cap = wn(q / vec2(9., 5.) - vec2(t * 1.6, 0.)) * .7 + wn(p / 2.3 + t * .3) * .3;
  float caps = smoothstep(1. - cover * 4., 1. - cover * 4. + .06, cap) * smoothstep(0., .5, h + .2);
  foam = max(foam, caps * .85);
  foam = max(foam, foamW * (.45 + .55 * fine));   // far off, sub-pixel foam must not average into a solid white line
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.78, .8, .78), foam);
  roughnessFactor = mix(roughnessFactor, .8, foam);

  // night: the lamps near the water, reflected through these same waves. Each candidate lamp (the brightest few in this screen
  // column, src/nightlights.js) is mirrored by the facets whose slope sends it into the eye: the resolved wave slope here
  // plus the unresolved rest as a Gaussian (Cox–Munk) → Beckmann microfacets. So a streak hangs under its own lamp, stretches
  // toward the viewer at grazing angles, breaks up with the waves and widens, rather than aliases, where they go sub-pixel.
  if (uNight > .01 && uBin.w > .5) {
    int bx = int(gl_FragCoord.x * uBin.x);
    float s2 = unres * .5 + .0005;                            // per-axis slope variance the pixel leaves unresolved (+ the lantern's size)
    vec2 sw = vec2(-nW.x, -nW.z) / nW.y;
    float nv = max(V.y, .03);
    vec3 acc = vec3(0.);
    for (int j = 0; j < 8; j++) {
      if (float(j) >= uBin.y) break;
      vec4 A = texelFetch(uLampBins, ivec2(bx, j * 2), 0);
      if (A.w <= 0.) break;
      vec3 l = A.xyz - vWPos; float d2 = dot(l, l); vec3 Ld = l * inversesqrt(d2);
      vec3 Hh = normalize(Ld + V);
      vec2 ds = vec2(-Hh.x, -Hh.z) / max(Hh.y, .05) - sw;      // facet slope that mirrors this lamp into the eye, off the resolved wave
      float D = exp(-dot(ds, ds) / (2. * s2)) / (6.2832 * s2 * pow(max(Hh.y, .05), 4.));
      float F = .02 + .98 * pow(1. - max(dot(V, Hh), 0.), 5.);
      acc += texelFetch(uLampBins, ivec2(bx, j * 2 + 1), 0).rgb * (A.w / d2) * D * F / (4. * nv) * step(0., Ld.y);
    }
    totalEmissiveRadiance += acc * uKg * 3.1416 * uNight;
  }
}`);
  };
  m.customProgramCacheKey = () => 'ilisboa-water-v7';
  return m;
}

// Terrain: ground-map texture; fragments under the river are dropped so the water plane
// and the terrain share one crisp shoreline (same mask, same threshold).
// wet = false: ground that lies nowhere near water (see splitWet in main.js) skips the mask: a shader that may discard loses the
// GPU's early depth test, and on the far ground that alone was ~40 % of its cost
export function terrainMaterial(map, mask, bounds, surf = false, wet = true, light = null) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 1, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uMask = { value: mask }; s.uniforms.uNight = cityUniforms.uNight; s.uniforms.uBounce = cityUniforms.uBounce; Object.assign(s.uniforms, overlayUniforms);
    s.uniforms.uLight = light || { value: null }; s.uniforms.uKg = nightUniforms.uKg;
    s.uniforms.uBounds = { value: new THREE.Vector4(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY) };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWPos; uniform sampler2D uMask; uniform vec4 uBounds; uniform float uNight; uniform vec3 uBounce; uniform sampler2D uLight; uniform float uKg;${surf ? '\n#define SURF' : ''}${wet ? '\n#define WET' : ''}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
  vec2 muv = vec2((vWPos.x - uBounds.x) / (uBounds.z - uBounds.x), (-vWPos.z - uBounds.y) / (uBounds.w - uBounds.y));
#ifdef WET
  if (texture2D(uMask, muv).r > 0.5) discard;
#endif
  vec3 tLit = vec3(0.);`)
      .replace('#include <map_fragment>', `#include <map_fragment>
  {   // close-up surface: the ground map is 0.5 m a pixel, so the pavement texture itself comes from here, by world position
    vec2 p = vec2(vWPos.x, -vWPos.z);
    float fw = max(fwidth(p.x), fwidth(p.y)) + 1e-5;
    vec3 c = diffuseColor.rgb; float L = dot(c, vec3(.3, .59, .11)), sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    float grey = 1. - smoothstep(.04, .09, sat);
#ifdef SURF
    // the surface class rides in the texture's alpha (see SURF in pipeline/build.mjs): the pattern follows what the ground IS,
    // and the colour (map or photo) is left exactly as it is
    // crisp edges: the map is 0.5 m a texel, so kerbs and lawn edges blur over a metre up close. Where the class changes,
    // look half a texel either side along the class gradient and put a hard (anti-aliased) edge between the two surfaces.
    float aR = diffuseColor.a, faR = fwidth(aR); bool edged = false;
    // the class gradient is measured in the texture itself (half a texel either side), not from screen derivatives: at a
    // grazing view those swing from pixel to pixel and fanned the edge out into streaks towards the horizon
    vec2 ts = 1. / vec2(textureSize(map, 0)), gUv = vec2(0.);
    if (fw < .35) gUv = vec2(textureLod(map, vMapUv + vec2(ts.x * .5, 0.), 0.).a - textureLod(map, vMapUv - vec2(ts.x * .5, 0.), 0.).a,
                             textureLod(map, vMapUv + vec2(0., ts.y * .5), 0.).a - textureLod(map, vMapUv - vec2(0., ts.y * .5), 0.).a);
    if (fw < .35 && dot(gUv, gUv) > 4e-4) {
      vec2 dd = normalize(gUv) * .75 * ts;
      vec4 c1 = textureLod(map, vMapUv + dd, 0.), c0 = textureLod(map, vMapUv - dd, 0.);
      float dA = c1.a - c0.a;
      if (abs(dA) > .06) {
        float f = clamp((aR - c0.a) / dA, 0., 1.), w = clamp(faR / abs(dA), .02, .5), sh = smoothstep(.5 - w, .5 + w, f);
        float kk = 1. - smoothstep(.15, .35, fw);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(c0.rgb, c1.rgb, sh), kk); diffuseColor.a = mix(aR, mix(c0.a, c1.a, sh), kk);
        c = diffuseColor.rgb; L = dot(c, vec3(.3, .59, .11)); edged = true;
      }
    }
    float sa = diffuseColor.a * 255.;
    float wPave = 1. - smoothstep(14., 24., abs(sa - 255.)), wSett = 1. - smoothstep(14., 22., abs(sa - 215.));
    float wAsph = 1. - smoothstep(14., 22., abs(sa - 175.)), wGrass = 1. - smoothstep(4., 12., abs(sa - 135.));
    diffuseColor.a = 1.;
    // road paint: the 0.3 m lines are a soft grey smear in the 0.5 m map; up close they are re-drawn as crisp white paint on
    // clean asphalt (threshold half-way between the two, anti-aliased over one pixel)
    float dLp = fwidth(L);
    if (fw < .35) {
      // up close the map's own texels (0.5 m, WebP blocks, soft baked shading) are what reads as smears and blobs: inside one
      // surface take the colour from a coarser level of the map (~2 m), which is smooth, and let the world-space patterns below
      // carry all the detail. Next to another surface (the coarse sample mixes classes) the full-res colour stays.
      // Both are explicit-LOD bilinear reads: the hardware's anisotropic filter, at a grazing view, averages the texels along
      // the line of sight and draws the map's little variations out into streaks running towards the horizon.
      vec4 cLo = textureLod(map, vMapUv, 1.5), cHi = textureLod(map, vMapUv, 0.);
      float kk = 1. - smoothstep(.15, .35, fw), same = 1. - smoothstep(.01, .12, abs(cLo.a - sa / 255.));
      vec3 base = mix(c, mix(edged ? c : cHi.rgb, cLo.rgb, same), kk);
      if (wAsph > .5) {
        // road paint: the 0.3 m lines are a soft grey smear in the 0.5 m map; up close they are re-drawn as crisp white paint
        // on clean asphalt (threshold half-way between the two, anti-aliased over one pixel)
        float m = clamp((L - .4) / max(dLp * 1.5, 1e-4) + .5, 0., 1.), Lb = dot(base, vec3(.3, .59, .11));
        vec3 asph = base * min(1., .16 / max(Lb, 1e-3));
        base = mix(base, mix(asph, vec3(.58, .57, .53), m), kk * wAsph);
      }
      c = base; L = dot(c, vec3(.3, .59, .11));
    }
#else
    float wPave = smoothstep(.5, .62, L) * grey, wAsph = smoothstep(.31, .25, L) * smoothstep(.1, .15, L) * grey;
    float wSett = smoothstep(.22, .17, L) * grey * (1. - wAsph), wGrass = smoothstep(.02, .06, c.g - max(c.r, c.b));
#endif
    float dL = fwidth(L);   // derivatives stay outside the distance branches below
#ifndef SURF
    if (fw < .35) {   // crisp kerbs: the filtered map blurs road/pavement edges over a metre; re-threshold the transition band to a sub-pixel edge up close
      float t = clamp((L - .27) / .31, 0., 1.), band = step(.27, L) * step(L, .58) * grey * (1. - smoothstep(.12, .35, fw)) * smoothstep(.15, .3, dL / fw);
      float L2 = mix(.27, .58, smoothstep(.42, .58, t));
      c *= mix(1., L2 / max(L, 1e-3), band); L = mix(L, L2, band);
    }
#endif
    float near = 1. - smoothstep(.02, .06, fw);                    // fine patterns only while a few cm still span a pixel
    float macro = .96 + .08 * tvn(p / 9.) + .04 * tvn(p / 2.3);
    // between the 0.5 m map and the few-cm patterns: three octaves of surface variation (1.6, 0.6, 0.22 m), each fading out
    // before it would alias, stronger on grass and earth than on asphalt or paving. Up close a texel no longer reads as a blur.
    float mAmp = .13 + .08 * wGrass - .05 * wAsph - .05 * wPave;
    if (fw < .45) macro *= 1. + mAmp * ((tvn(p / 1.6 + 3.1) - .5) * (1. - smoothstep(.2, .45, fw)) + (tvn(p / .6 + 7.7) - .5) * (1. - smoothstep(.08, .16, fw)) + .8 * (tvn(p / .22 + 1.3) - .5) * (1. - smoothstep(.03, .06, fw)));
    float k = 1.;
    if (fw < .15) {   // beyond ~15 cm a pixel none of this shows: skip it (most of the screen in a city view)
    // calçada portuguesa: small limestone setts with dark joints
    vec2 q = p / .085; q.x += .5 * mod(floor(q.y), 2.); vec2 cf = fract(q) - .5, ci = floor(q);
    float joint = smoothstep(.36, .5, max(abs(cf.x), abs(cf.y)));
    float stone = (.9 + .14 * th(ci)) * (1. - .28 * joint);
    // asphalt: grain and worn patches
    float grain = .93 + .12 * th(floor(p / .035));
    // granite setts (tram streets, kerbs): bigger, darker blocks
    vec2 q2 = p / .14; q2.x += .5 * mod(floor(q2.y), 2.); vec2 cf2 = fract(q2) - .5;
    float sett = (.86 + .2 * th(floor(q2))) * (1. - .35 * smoothstep(.38, .5, max(abs(cf2.x), abs(cf2.y))));
    // grass
    float blades = .88 + .2 * tvn(p / .35) + .08 * th(floor(p / .06));
    // anything else (earth, gravel, yards): a fine grit so it never reads as a smooth blur
    float grit = 1. + (.1 * th(floor(p / .05)) - .05) * (1. - min(1., wPave + wSett + wAsph + wGrass));
    k = mix(1., stone, wPave * near) * mix(1., grain, wAsph * near) * mix(1., sett, wSett * near) * mix(1., blades, wGrass * (1. - smoothstep(.04, .15, fw))) * mix(1., grit, near);
    }
    diffuseColor.rgb = c * k * macro;
    // after dusk: streets and squares under the lamps, pools of warm light along the paved surfaces
    // after dusk: lit by the street lamps themselves (the area's illuminance map, lux; src/nightlights.js): emitted = albedo × E
    if (uNight > .01) { vec3 e = texture2D(uLight, muv).rgb; tLit = e * e * ${LIGHT_EMAX.toFixed(1)}; }
    // steep banks (the ground map smears there): Lisbon's retaining walls, coursed limestone with dark joints and rain streaks
    // the mesh's own normal: one rebuilt from screen derivatives of world position is noise at a grazing view (kilometres of
    // coordinate, centimetres of step), and flicked flat street into 'retaining wall' in streaks
    vec3 gn = normalize((vec4(vNormal, 0.) * viewMatrix).xyz);
    float steep = (1. - smoothstep(.5, .68, abs(gn.y))) * (1. - wGrass);
    if (steep > .001) {
      vec2 hz = normalize(vec2(-gn.z, gn.x) + 1e-4);
      vec2 w = vec2(dot(vWPos.xz, hz), vWPos.y);
      vec2 b = w / vec2(.62, .31); b.x += .5 * mod(floor(b.y), 2.); vec2 bf = fract(b) - .5;
      float fwW = max(fwidth(w.x), fwidth(w.y)) + 1e-5, nearW = 1. - smoothstep(.03, .12, fwW);
      float jn = smoothstep(.40, .5, max(abs(bf.x) * 1.0, abs(bf.y) * 1.0)) * nearW;
      vec3 wall = vec3(.69, .64, .56) * (.88 + .16 * th(floor(b))) * (1. - .3 * jn);
      wall *= .9 + .1 * tvn(vec2(w.x * 1.7, w.y * .12)) - .12 * smoothstep(.55, .9, tvn(vec2(w.x * 3.1, w.y * .25)));
      diffuseColor.rgb = mix(diffuseColor.rgb, wall * macro, steep);
    }
  }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * tLit * uKg * uNight;')
      // the height-field AO dims all indirect light in a street canyon, but the light bounced off the sunlit walls is not
      // occluded by those walls, it comes from them: give the street floor that share back
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n#ifdef HF_AO_SET\nreflectedLight.indirectDiffuse += uBounce * BRDF_Lambert( diffuseColor.rgb ) * ( 1. - hfAO );\n#endif\n// and a floor of it everywhere: a street floor sees the lit walls across it, so shade on the ground is grey, not sky-blue black\nreflectedLight.indirectDiffuse += uBounce * BRDF_Lambert( diffuseColor.rgb ) * 1.5;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
// integer hash of a cell: the old fract(sin)-style float hash ran out of precision at city coordinates (cells of a few cm,
// kilometres from the origin), which drew streaks along the street instead of grain
float th(vec2 p) { uvec2 q = uvec2(ivec2(p) + 32768); q = q * 1664525u + 1013904223u; q.x += q.y * 1664525u; q.y += q.x * 1664525u; q ^= q >> 16u; q.x += q.y * 1664525u; q.y += q.x * 1664525u; q ^= q >> 16u; return float(q.x) * 2.3283064e-10; }
float tvn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(th(i), th(i + vec2(1, 0)), f.x), mix(th(i + vec2(0, 1)), th(i + vec2(1, 1)), f.x), f.y); }`);
  };
  m.customProgramCacheKey = () => `ilisboa-terrain-v13${surf ? 's' : ''}${wet ? 'w' : ''}`;
  return m;
}

// Far blocks (one extruded footprint per building, past the mid tier): flat-shaded walls in the façade colour, with the same
// box-filtered window grid the full buildings fall back to at range (bays ~3.4 m, storeys ~3.1 m, anchored in world space), so
// the hand-over from full to far keeps rows of windows instead of turning into blank boxes; after dusk a share of them is lit.
const FAR_ROOF = (() => { const q = new URLSearchParams(location.search).get('fbr'); const v = q ? q.split(',').map(Number) : [0.85, 0.91, 0.93]; return `vec3(${v.map((x) => x.toFixed(3)).join(',')})`; })();   // (?fbr=r,g,b to tune)
export function farBuildingMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, flatShading: true });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = cityUniforms.uNight; s.uniforms.uLit = cityUniforms.uLit; Object.assign(s.uniforms, overlayUniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFW = (modelMatrix * vec4(transformed, 1.)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\n#define FAR_ROOF ' + FAR_ROOF + '\nvarying vec3 vFW;\n' + BUILDING_GLSL.replace(/varying[^\n]*\n/, ''))
      .replace('#include <color_fragment>', `#include <color_fragment>
float glow = 0.;
{
  vec3 nW = normalize(cross(dFdx(vFW), dFdy(vFW)));
  float wall = 1. - smoothstep(.35, .6, abs(nW.y));
  diffuseColor.rgb *= mix(FAR_ROOF, vec3(1.), wall);   // a full building's roof (tile texture, ridges, eaves in shade) reads darker and less orange than its flat colour: match it from afar
  if (wall > 0.) {
    vec2 tg = normalize(vec2(-nW.z, nW.x) + 1e-5);
    float u = dot(vFW.xz, tg) / 3.4, v = vFW.y / 3.1;
    float fu = fwidth(u), fv = fwidth(v);
    float win = fpulse(u, .28, .72, fu) * fpulse(v, .3, .86, fv) * wall;
    float k = .5 + .5 * h21(floor(vFW.xz / 23.) + .37);   // blocks differ: some darker glass, some shuttered
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.13, .15, .18), win * mix(.62, .82, k));
    glow = .8 * win * mix(step(h21(vec2(floor(u), floor(v)) + floor(vFW.xz / 40.)), uLit), uLit, smoothstep(.5, 1.5, fu));
  }
}`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1., .72, .4) * glow * uNight * 1.6;');
  };
  m.customProgramCacheKey = () => 'ilisboa-far-buildings-v3' + FAR_ROOF;
  return m;
}
