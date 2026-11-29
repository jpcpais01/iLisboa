// One map overlay draped over the whole city: ground, walls, roofs and river all take its colour, so a temperature
// field or a census choropleth reads like a thermal photo of Lisbon rather than a sheet hidden under the buildings.
// It rides the haze code (src/sky.js), which already knows each fragment's world position (camera + vFogRel), and
// is applied before the haze and tone mapping. Materials that share overlayUniforms (buildings, far blocks, terrain,
// water) take part; others (trees, cars, lamps) keep their colour. Off, it costs one uniform test per fragment.
//
// texture: RGBA8, sRGB colour; A is either a scalar (mode 0: drawn as contour lines every 1/uOvLev) or a weight (mode 1).
// mode 2: A is the contour scalar and black RGB means "no data" (transparent), for maps with holes (e.g. Emergência).
// mode 3: A is a scalar that is also a mask: shown where A < uOvCut (A = 1 hides), with contours — the travel-time map
// (src/reach) reveals itself by raising uOvCut from 0 to 1.
// mode 4 (createIndexOverlay): a one-byte index raster looked up in a 256-entry RGBA palette (colour + weight), so a layer
// can re-colour or filter the whole map (a year range, a class) by rewriting 1 KB instead of the raster (Mudança, Calor).
// mode 5: impact layers in R, G, B (blackout, slower response, a highlighted area), see the shader.
import * as THREE from 'three';
import { overlayUniforms as U } from '../materials.js';

THREE.ShaderChunk.fog_pars_fragment += /* glsl */`
#ifdef USE_FOG
uniform sampler2D uOv, uOvPal, uOvH; uniform vec4 uOvBox; uniform float uOvK, uOvLev, uOvMode, uOvLift, uOvCut, uOvHk, uOvPaint;
#endif`;
THREE.ShaderChunk.tonemapping_fragment = /* glsl */`
#ifdef USE_FOG
if (uOvK > 0. && uOvMode > 4.5) {
  // mode 5, impact (src/infra cascades): R = blackout (the city goes dark: lit windows and all, a cold grey by day),
  // G = slower emergency response (violet wash), B = the selected service area (a soft blue)
  vec3 wp = cameraPosition + vFogRel;
  vec2 uv = (vec2(wp.x, -wp.z) - uOvBox.xy) / (uOvBox.zw - uOvBox.xy);
  vec4 o = texture2D(uOv, clamp(uv, 0., 1.)) * step(0., uv.x) * step(uv.x, 1.) * step(0., uv.y) * step(uv.y, 1.) * uOvK;
  vec3 c = gl_FragColor.rgb; float L = dot(c, vec3(.2126, .7152, .0722));
  c = mix(c, vec3(.62, .68, .82) * min(L, .5) * .2 + .004, o.r * .94);
  float L2 = dot(c, vec3(.2126, .7152, .0722));
  c = mix(c, vec3(.62, .28, .86) * (L2 * 2.2 + .02 + uOvLift), o.g * .7);
  c = mix(c, vec3(.25, .55, 1.) * (L2 * 2. + .02 + uOvLift), o.b * .55);
  gl_FragColor.rgb = c;
} else if (uOvK > 0.) {
  vec3 wp = cameraPosition + vFogRel;
  vec2 uv = (vec2(wp.x, -wp.z) - uOvBox.xy) / (uOvBox.zw - uOvBox.xy);
  vec4 o = texture2D(uOv, clamp(uv, 0., 1.));
  if (uOvMode > 3.5) o = texture2D(uOvPal, vec2(o.r * (255. / 256.) + .5 / 256., .5));
  float inside = step(0., uv.x) * step(uv.x, 1.) * step(0., uv.y) * step(uv.y, 1.);
  float w = (uOvMode > 3.5 ? o.a : uOvMode > 2.5 ? 1. - smoothstep(uOvCut - .006, uOvCut, o.a) : uOvMode > 1.5 ? smoothstep(0., .1, max(o.r, max(o.g, o.b))) : uOvMode > .5 ? o.a : 1.) * inside * uOvK;
  // a map of the top surfaces only (src/analysis): uOvH holds their height, so walls under a roof keep their own colour
  if (uOvHk > 0.) w *= 1. - smoothstep(1.2, 2.8, abs(wp.y - texture2D(uOvH, clamp(uv, 0., 1.)).r));
  float L = dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722));
  // colourise: the overlay's hue and saturation at the city's own brightness, so light and shade survive
  // (a lit wall stays brighter than a shaded one); a floor that rises after dusk keeps the map readable at night
  vec3 tint = o.rgb / max(dot(o.rgb, vec3(.2126, .7152, .0722)), .04) * (L * .92 + .012 + uOvLift);
  // paint: the map's own colour, only shaded by the light (a pale yellow stays yellow on a dark terracotta roof)
  if (uOvPaint > 0.) tint = mix(tint, o.rgb * (clamp(L * 3.2, .42, 1.12) + uOvLift * 4.), uOvPaint);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, tint, w);
  if (uOvLev > 0. && abs(uOvMode - 1.) > .5) {   // contour lines (isotherms, isochrones)
    float s = o.a * uOvLev, f = abs(fract(s + .5) - .5) / max(fwidth(s), 1e-4);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(L * 1.6 + .05), (1. - smoothstep(.5, 1.5, f)) * .8 * w);
  }
}
#endif
` + THREE.ShaderChunk.tonemapping_fragment;

// Every layer paints its own texture; only one is shown at a time (the last one switched on wins).
let owner = null;

// box: [minX, minY, maxX, maxY] local metres. Fill .data (RGBA bytes, row j = south→north), then upload().
export function createOverlay(box, W, H) {
  const data = new Uint8Array(W * H * 4);
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = false;
  U.uOvBox.value.set(...box);
  return {
    W, H, data, box,
    // cell centre of texel (i, j) in local metres
    x: (i) => box[0] + ((i + 0.5) / W) * (box[2] - box[0]),
    y: (j) => box[1] + ((j + 0.5) / H) * (box[3] - box[1]),
    // a layer takes the overlay (one at a time; the last one switched on wins)
    show(who, { k = 0.72, lev = 0, mode = 0 } = {}) {
      owner = who; U.uOvBox.value.set(...box); U.uOv.value = tex; U.uOvK.value = k; U.uOvLev.value = lev; U.uOvMode.value = mode; U.uOvHk.value = 0; U.uOvPaint.value = 0;
    },
    hide(who) { if (owner !== who) return; owner = null; U.uOvK.value = 0; },
    owns: (who) => owner === who,
    idle: () => owner === null,
    upload() { tex.needsUpdate = true; },
    dispose() { if (owner && U.uOv.value === tex) return; tex.dispose(); },
  };
}

// An index raster (one byte per cell, row 0 = SOUTH like createOverlay) coloured through a palette: pal is 256×RGBA bytes,
// entry 0 is usually transparent (no data). nearest: true keeps class rasters crisp (no blending between class codes).
export function createIndexOverlay(box, W, H, { nearest = false } = {}) {
  const data = new Uint8Array(W * H);
  const tex = new THREE.DataTexture(data, W, H, THREE.RedFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace; tex.unpackAlignment = 1;
  tex.magFilter = tex.minFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = false;
  const pal = new Uint8Array(256 * 4);
  const ptex = new THREE.DataTexture(pal, 256, 1, THREE.RGBAFormat);
  ptex.colorSpace = THREE.SRGBColorSpace; ptex.magFilter = ptex.minFilter = THREE.NearestFilter; ptex.generateMipmaps = false;
  return {
    W, H, data, pal, box,
    show(who, { k = 0.8 } = {}) {
      owner = who; U.uOvBox.value.set(...box); U.uOv.value = tex; U.uOvPal.value = ptex; U.uOvK.value = k; U.uOvLev.value = 0; U.uOvMode.value = 4; U.uOvHk.value = 0; U.uOvPaint.value = 0;
    },
    hide(who) { if (owner !== who) return; owner = null; U.uOvK.value = 0; },
    owns: (who) => owner === who,
    upload() { tex.needsUpdate = true; },
    uploadPalette() { ptex.needsUpdate = true; },
  };
}

// a texture someone else renders (the analysis layers draw theirs on the GPU): same ownership as createOverlay's
// height: optional float texture over the same box whose R is the top surface's height (walls below it stay untinted)
export function showTexture(who, tex, box, { k = 0.8, mode = 1, height = null, paint = 0 } = {}) {
  owner = who; U.uOv.value = tex; U.uOvBox.value.set(...box); U.uOvK.value = k; U.uOvLev.value = 0; U.uOvMode.value = mode;
  U.uOvH.value = height; U.uOvHk.value = height ? 1 : 0; U.uOvPaint.value = paint;
}
export function hideOverlay(who) { if (owner !== who) return; owner = null; U.uOvK.value = 0; U.uOvHk.value = 0; U.uOvPaint.value = 0; }
