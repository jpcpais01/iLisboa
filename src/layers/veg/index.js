// Vegetação and NDVI: an analyst's view of Lisbon's green.
//  · every tree the city and OpenStreetMap know (CML's municipal inventory, ~82 000 trees with species, girth, site;
//    OSM natural=tree elsewhere) as a dot on its crown, coloured by a lens: species group, origin (native / exotic /
//    invasive), pollen allergenicity or trunk size. Tap one for its card.
//  · the land cover under them (DGT COS 2023, level 4: forest by species, shrubland, farmland, urban parks) draped over
//    the whole map. Tap a patch for its class and the size of the patch.
//  · NDVI: how green and vigorous the plants are right now, from the newest cloud-free Sentinel-2 pass (weekly).
// The overlay texture is a window that follows the camera: 20 m texels within ~20 km of the view, the whole map at 40 m
// beyond, so the full extent (Cabo da Roca to Montijo, Loures to Sesimbra) costs one 2048² texture.
import * as THREE from 'three';
import { createOverlay } from '../overlay.js';
import { overlayUniforms as U } from '../../materials.js';
import { ramp, rampCss } from '../palette.js';
import { geo } from '../registry.js';
import { GROUPS, traits, POLLEN } from './species.js';

const BASE = '/layers/veg/';
const NDVI_STOPS = ['#8c5a2b', '#c8a24a', '#e9e29a', '#b6d77a', '#5fb35a', '#1f8a43', '#0b5a2e'];   // bare → dense vigorous canopy
const ndviF = (v) => Math.min(1, Math.max(0, (v + 0.05) / 0.9));
const SIZE_STOPS = ['#f3e6b3', '#cbe08a', '#7cc46a', '#2f9a5a', '#14603d'];
const POLLEN_C = ['#5fc46a', '#d9d65a', '#f0a03c', '#e0453a'];
const ORIGIN_C = { native: '#2f9a5a', exotic: '#e3a23a', invasive: '#e0453a', unk: '#b8bcc2' };
const nf = (n, d = 0) => Number(n).toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// COS 2023 level-4 code (5111 = 5.1.1.1) → colour on the map, or null (not vegetation: city, water, bare rock)
function cosStyle(code, lens) {
  const s = String(code).replace(/\./g, ''), c = (p) => s.startsWith(p);
  if (lens === 'origem') {   // forests by origin: native oaks and pines (and montado, matos) vs eucalyptus and invasive acacias
    if (c('5116')) return ['#e3a23a', 0.85];
    if (c('5117')) return ['#e0453a', 0.9];
    if (/^(511[123]|512[12]|4[12][12][123]|4[12]11|6)/.test(s)) return ['#2f9a5a', c('6') ? 0.55 : 0.8];
    if (c('5') || c('4')) return ['#8fc98f', 0.55];
    if (c('1811')) return ['#8fc98f', 0.5];
    return null;
  }
  const T = [
    ['5111', '#7a5a2e', 0.85], ['5112', '#8f6a3a', 0.85], ['5113', '#9c7b3c', 0.85], ['5114', '#a5803f', 0.85],   // sobreiro, azinheira, outros carvalhos, castanheiro
    ['5116', '#38b2c9', 0.85], ['5117', '#e0453a', 0.85], ['511', '#5fc46a', 0.8],                          // eucalipto, acácias, outras folhosas
    ['5121', '#1f6f55', 0.85], ['5122', '#2f8f6b', 0.85], ['5123', '#3e7f8f', 0.85],                          // pinheiro bravo, manso, outras resinosas
    ['4211', '#a58a4e', 0.7], ['4111', '#a58a4e', 0.7], ['4', '#8fb36a', 0.65],                              // montado de sobreiro, outros agro/silvopastoris
    ['6', '#b9b15a', 0.65], ['7131', '#cdbf8a', 0.5],                                                         // matos, vegetação esparsa
    ['3', '#cfe08a', 0.55],                                                                                   // pastagens
    ['2211', '#9a5aa8', 0.6], ['2221', '#d88a5a', 0.6], ['2231', '#8f9a3a', 0.65], ['241', '#d9d2c3', 0.4], ['2', '#ecd98a', 0.5],   // vinha, pomar, olival, estufas, culturas
    ['1811', '#56c46e', 0.8], ['1323', '#8fd47a', 0.6],                                                       // espaços verdes urbanos, golfe
    ['8', '#5fb3a8', 0.6],                                                                                    // pauis, sapais
  ];
  for (const [p, col, a] of T) if (c(p)) return [col, a];
  return null;
}

export function createVegetation({ scene, camera, controls, canvas, ground, mobile, card }) {
  const TEX = 2048;
  const box = [0, 0, 1, 1];   // the window, mutated in place (the overlay helpers read it)
  const ov = createOverlay(box, TEX, TEX);
  let cos = null, cosMeta = null, ndvi = null, ndviMeta = null, ndviDate = null, trees = null, tmeta = null;
  let vegOn = false, ndviOn = false, lens = 'especie', painted = '', sel = -1;
  const owner = { veg: {}, ndvi: {} };

  // ─── data ───
  async function gray(url) {
    const b = await (await fetch(url)).blob(), bm = await createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(bm.width, bm.height) : Object.assign(document.createElement('canvas'), { width: bm.width, height: bm.height });
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, 0, 0);
    const d = g.getImageData(0, 0, bm.width, bm.height).data, out = new Uint8Array(bm.width * bm.height);
    for (let k = 0; k < out.length; k++) out[k] = d[k * 4];
    bm.close?.(); return out;
  }
  let pCos = null, pNdvi = null, pTrees = null;
  const loadCos = () => (pCos ||= Promise.all([fetch(BASE + 'cos.json').then((r) => r.json()), gray(BASE + 'cos.png')]).then(([m, d]) => { cosMeta = m; cos = d; }).catch((e) => console.warn('veg: no COS', e)));
  const loadNdvi = () => (pNdvi ||= Promise.all([fetch(BASE + 'ndvi.json').then((r) => r.json()), gray(BASE + 'ndvi.png'), gray(BASE + 'ndvi-date.png').catch(() => null)]).then(([m, d, dd]) => { ndviMeta = m; ndvi = d; ndviDate = dd; }).catch((e) => console.warn('veg: no NDVI', e)));
  const loadTrees = () => (pTrees ||= Promise.all([fetch(BASE + 'trees.json').then((r) => r.json()), fetch(BASE + 'trees.bin').then((r) => r.arrayBuffer())]).then(([m, b]) => { tmeta = m; trees = decodeTrees(m, b); buildPoints(); }).catch((e) => console.warn('veg: no trees', e)));

  // trees.bin: 16 bytes per tree — f32 x, f32 y, u16 species, u16 street, u16 girth cm (0 unknown), u8 site, u8 parish
  function decodeTrees(m, buf) {
    const n = buf.byteLength / 16, dv = new DataView(buf), T = { n, x: new Float32Array(n), y: new Float32Array(n), sp: new Uint16Array(n), st: new Uint16Array(n), pap: new Uint16Array(n), site: new Uint8Array(n), fr: new Uint8Array(n) };
    for (let i = 0; i < n; i++) { const o = i * 16; T.x[i] = dv.getFloat32(o, true); T.y[i] = dv.getFloat32(o + 4, true); T.sp[i] = dv.getUint16(o + 8, true); T.st[i] = dv.getUint16(o + 10, true); T.pap[i] = dv.getUint16(o + 12, true); T.site[i] = dv.getUint8(o + 14); T.fr[i] = dv.getUint8(o + 15); }
    T.tr = m.species.map((s) => traits(s[0]));
    T.count = new Uint32Array(m.species.length); for (let i = 0; i < n; i++) T.count[T.sp[i]]++;
    // 50 m grid for picking and area queries
    T.cell = 50; T.grid = new Map();
    for (let i = 0; i < n; i++) { const k = `${Math.floor(T.x[i] / 50)},${Math.floor(T.y[i] / 50)}`; let a = T.grid.get(k); if (!a) T.grid.set(k, (a = [])); a.push(i); }
    return T;
  }
  function near(x, y, r, f) { const c = trees.cell; for (let a = Math.floor((x - r) / c); a <= Math.floor((x + r) / c); a++) for (let b = Math.floor((y - r) / c); b <= Math.floor((y + r) / c); b++) for (const i of trees.grid.get(`${a},${b}`) || []) { const d = Math.hypot(trees.x[i] - x, trees.y[i] - y); if (d <= r) f(i, d); } }

  // raster lookups (row 0 = north in the files)
  const cell = (m, x, y) => { const i = Math.floor((x - m.box[0]) / m.res), j = Math.floor((m.box[3] - y) / m.res); return i >= 0 && j >= 0 && i < m.w && j < m.h ? j * m.w + i : -1; };
  const cosAt = (x, y) => { if (!cos) return null; const k = cell(cosMeta, x, y); return k < 0 || !cos[k] ? null : cosMeta.classes[cos[k] - 1]; };
  const ndviAt = (x, y) => { if (!ndvi) return null; const k = cell(ndviMeta, x, y); return k < 0 || !ndvi[k] ? null : ((ndvi[k] - 1) / 254) * 1.2 - 0.2; };
  const ndviWhen = (x, y) => { if (!ndviDate) return null; const k = cell(ndviMeta, x, y), d = k >= 0 ? ndviDate[k] : 0; return d ? ndviMeta.scenes[d - 1]?.date?.slice(0, 10) : null; };

  // ─── the overlay window ───
  let win = { cx: NaN, cy: NaN, s: 0 };
  const cosCols = new Map();
  function cosRGBA(idx) {
    const key = `${lens}|${idx}`; let v = cosCols.get(key);
    if (!v) { const st = cosStyle(cosMeta.classes[idx - 1]?.code ?? 0, lens); v = st ? [...hex(st[0]), Math.round(st[1] * 255)] : [0, 0, 0, 0]; cosCols.set(key, v); }
    return v;
  }
  function placeWindow(force) {
    const m = ndviOn ? ndviMeta : cosMeta; if (!m) return false;
    const dist = camera.position.distanceTo(controls.target), s = dist < 9000 ? m.res : m.res * 2;
    const tx = controls.target.x, ty = -controls.target.z, half = (TEX * s) / 2;
    if (!force && s === win.s && Math.abs(tx - win.cx) < half * 0.35 && Math.abs(ty - win.cy) < half * 0.35) return false;
    // whole map when it fits, else centred on the view and clamped to the data
    const fullW = m.box[2] - m.box[0], fullH = m.box[3] - m.box[1];
    const cx = fullW <= TEX * s ? (m.box[0] + m.box[2]) / 2 : Math.min(m.box[2] - half, Math.max(m.box[0] + half, tx));
    const cy = fullH <= TEX * s ? (m.box[1] + m.box[3]) / 2 : Math.min(m.box[3] - half, Math.max(m.box[1] + half, ty));
    win = { cx: tx, cy: ty, s };
    box[0] = cx - half; box[1] = cy - half; box[2] = cx + half; box[3] = cy + half;
    return true;
  }
  function paint() {
    const m = ndviOn ? ndviMeta : cosMeta, src = ndviOn ? ndvi : cos; if (!m || !src) return;
    const d = ov.data, st = (box[2] - box[0]) / TEX, c = [0, 0, 0];
    for (let j = 0; j < TEX; j++) {
      const y = box[1] + (j + 0.5) * st, r = Math.floor((m.box[3] - y) / m.res);
      for (let i = 0; i < TEX; i++) {
        const o = (j * TEX + i) * 4, x = box[0] + (i + 0.5) * st, q = Math.floor((x - m.box[0]) / m.res);
        const v = r >= 0 && q >= 0 && r < m.h && q < m.w ? src[r * m.w + q] : 0;
        if (!v) { d[o + 3] = 0; continue; }
        if (ndviOn) { const f = ((v - 1) / 254) * 1.2 - 0.2; ramp(NDVI_STOPS, ndviF(f), c); d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = f < 0.05 ? 90 : 220; }
        else { const p = cosRGBA(v); d[o] = p[0]; d[o + 1] = p[1]; d[o + 2] = p[2]; d[o + 3] = p[3]; }
      }
    }
    ov.upload(); painted = `${ndviOn}|${lens}|${box.join(',')}`;
  }
  function showOverlay() {
    const who = ndviOn ? owner.ndvi : owner.veg;
    ov.show(who, { k: ndviOn ? 0.85 : 0.85, mode: 1 }); U.uOvBox.value.set(...box);
  }

  // ─── tree dots: one per tree, floating on its crown, true-to-size discs that never shrink below a few pixels ───
  let pts = null, ptsVer = -1, ptsT = 0, mark = null;
  const uni = { uPx: { value: 1 }, uHalfH: { value: 400 }, uFade: { value: mobile ? 2600 : 4200 }, uSel: { value: -1 } };
  function treeColour(i, out) {
    const t = trees.tr[trees.sp[i]];
    let h;
    if (lens === 'origem') h = t.invasive ? ORIGIN_C.invasive : t.native === true ? ORIGIN_C.native : t.native === false ? ORIGIN_C.exotic : ORIGIN_C.unk;
    else if (lens === 'polen') h = t.pollen == null ? ORIGIN_C.unk : POLLEN_C[t.pollen];
    else if (lens === 'porte') { const p = trees.pap[i]; if (!p) h = ORIGIN_C.unk; else { ramp(SIZE_STOPS, Math.min(1, Math.log(p / 30) / Math.log(300 / 30)), out); return out; } }
    else h = GROUPS[t.g][2];
    const c = hex(h); out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return out;
  }
  const crown = (i) => { const p = trees.pap[i], t = trees.tr[trees.sp[i]]; const dbh = p ? p / Math.PI : 0; return { h: dbh ? Math.min(t.h * 1.2, 3 + dbh * 0.28) : t.h * 0.7, r: dbh ? Math.min(9, 1.2 + dbh * 0.09) : 3 }; };
  function buildPoints() {
    const n = trees.n, P = new Float32Array(n * 3), C = new Uint8Array(n * 3), R = new Float32Array(n), c = [0, 0, 0];
    for (let i = 0; i < n; i++) { treeColour(i, c); C.set(c, i * 3); R[i] = crown(i).r; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('color', new THREE.BufferAttribute(C, 3, true));
    g.setAttribute('aR', new THREE.BufferAttribute(R, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: uni, transparent: true, depthWrite: false, vertexColors: true,
      vertexShader: /* glsl */`
        attribute float aR; uniform float uPx, uHalfH, uFade; varying vec3 vC; varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.); float d = -mv.z;
          // drawn as if a little nearer than it is: the dot wins over its own crown, not over the buildings in front
          vec4 mv2 = mv; mv2.xyz *= max(d - min(14., d * .06), 1.) / max(d, 1.);
          gl_Position = projectionMatrix * mv2;
          // the crown's real size on screen, clamped: a dot you can tap from afar, a ring around the crown up close
          float px = aR * .75 * projectionMatrix[1][1] * uHalfH / max(d, 1.);
          gl_PointSize = clamp(px * uPx, 4.5 * uPx, 26. * uPx);
          vA = 1. - smoothstep(uFade * .7, uFade, d); vC = color;
          if (vA <= 0.) gl_Position = vec4(2., 2., 2., 1.);
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vC; varying float vA;
        void main() {
          vec2 q = gl_PointCoord * 2. - 1.; float r = length(q); if (r > 1.) discard;
          float edge = smoothstep(.62, .78, r);   // a dark rim so dots read on any ground and on each other
          gl_FragColor = vec4(mix(vC, vC * .35, edge), vA * (1. - smoothstep(.92, 1., r)) * .95);
        }`,
    });
    pts = new THREE.Points(g, mat); pts.frustumCulled = false; pts.renderOrder = 6; pts.name = 'veg-trees'; pts.visible = vegOn;
    scene.add(pts); lift();
    // the picked tree: a white ring
    const mg = new THREE.RingGeometry(0.82, 1, 40); mg.rotateX(-Math.PI / 2);
    mark = new THREE.Mesh(mg, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false })); mark.renderOrder = 7; mark.visible = false; scene.add(mark);
  }
  function lift() {   // set every dot on its crown top over the ground we know (refreshed as tiles stream in)
    const P = pts.geometry.attributes.position.array;
    for (let i = 0; i < trees.n; i++) { const z = Math.max(0, ground.at(trees.x[i], trees.y[i]) || 0); P[i * 3] = trees.x[i]; P[i * 3 + 1] = z + crown(i).h + 0.6; P[i * 3 + 2] = -trees.y[i]; }
    pts.geometry.attributes.position.needsUpdate = true; ptsVer = ground.version; ptsT = performance.now();
  }
  function recolour() {
    if (!pts) return; const C = pts.geometry.attributes.color.array, c = [0, 0, 0];
    for (let i = 0; i < trees.n; i++) { treeColour(i, c); C[i * 3] = c[0]; C[i * 3 + 1] = c[1]; C[i * 3 + 2] = c[2]; }
    pts.geometry.attributes.color.needsUpdate = true;
  }

  // ─── cards ───
  const siteName = (i) => tmeta.sites[trees.site[i] & 127] || '';
  function treeCard(i) {
    sel = i;
    const sp = tmeta.species[trees.sp[i]], t = trees.tr[trees.sp[i]], pap = trees.pap[i], dbh = pap / Math.PI, src = trees.site[i] & 128 ? 'OpenStreetMap' : 'CML · inventário municipal do arvoredo';
    // stored carbon: urban-tree biomass from trunk diameter (McHale et al. 2009 general urban broadleaf), half of it carbon
    const agb = dbh ? Math.exp(-2.134 + 2.53 * Math.log(dbh)) * 1.28 : 0, co2 = agb * 0.5 * 3.67;
    const same = trees.count[trees.sp[i]], rank = tmeta.species.length ? [...trees.count].filter((n) => n > same).length + 1 : 0;
    const o = t.invasive ? 'Invasora (DL 92/2019)' : t.native === true ? 'Autóctone' : t.native === false ? 'Exótica' : '—';
    const c = cosAt(trees.x[i], trees.y[i]), nd = ndviAt(trees.x[i], trees.y[i]);
    const [lat, lon] = geo.toLatLon(trees.x[i], trees.y[i]);
    card.show({
      title: sp[1] ? cap(sp[1]) : sp[0] || 'Árvore', sub: `${sp[0] || 'espécie por identificar'} · ${GROUPS[t.g][1].toLowerCase()}`,
      rows: [
        ['Origem', o],
        t.pollen != null ? ['Pólen alergénico', POLLEN[t.pollen]] : null,
        pap ? ['Tronco', `Ø ${nf(dbh)} cm · ${nf(pap)} cm de perímetro`] : null,
        trees.site[i] & 64 ? ['Estado', 'Árvore seca (inventário)'] : null,
        co2 > 1 ? ['CO₂ armazenado', co2 > 1000 ? `≈ ${nf(co2 / 1000, 1)} t (estimativa)` : `≈ ${nf(co2)} kg (estimativa)`] : null,
        ['Altura adulta típica', `${t.h} m`],
        tmeta.streets[trees.st[i]] ? ['Local', [tmeta.streets[trees.st[i]], siteName(i)].filter(Boolean).join(' · ')] : siteName(i) ? ['Local', siteName(i)] : null,
        tmeta.parishes[trees.fr[i]] ? ['Freguesia', tmeta.parishes[trees.fr[i]]] : null,
        nd != null ? ['NDVI aqui', `${nf(nd, 2)} (${ndviWord(nd)})`] : null,
        c && cosStyle(c.code, 'especie') ? ['Solo (COS 2023)', c.name] : null,
        ['', `${nf(same)} árvores desta espécie no mapa · ${rank}.ª mais comum`],
        ['', `${lat.toFixed(5)}, ${lon.toFixed(5)}`],
      ].filter(Boolean),
      src, onClose: () => { sel = -1; if (mark) mark.visible = false; },
    });
    if (mark) { const cr = crown(i); mark.position.set(trees.x[i], Math.max(0, ground.at(trees.x[i], trees.y[i]) || 0) + cr.h + 0.7, -trees.y[i]); mark.scale.setScalar(Math.max(cr.r * 1.3, 2.5)); mark.visible = true; }
  }
  const cap = (s) => String(s).split(';')[0].replace(/^./, (c) => c.toUpperCase());
  const ndviWord = (v) => (v < 0 ? 'água' : v < 0.15 ? 'sem vegetação' : v < 0.3 ? 'vegetação esparsa ou seca' : v < 0.5 ? 'vegetação moderada' : v < 0.7 ? 'vegetação densa' : 'copado denso e vigoroso');
  // the connected patch of one land-cover class under a point: flood fill on the 20 m raster
  function patch(x, y, cap = 600000) {
    const m = cosMeta, k0 = cell(m, x, y); if (k0 < 0 || !cos[k0]) return null;
    const v = cos[k0], seen = new Uint8Array(m.w * m.h), st = [k0]; seen[k0] = 1; let n = 0, ns = 0, nc = 0, sx = 0, sy = 0;
    while (st.length && n < cap) {
      const k = st.pop(); n++; const i = k % m.w, j = (k - i) / m.w; sx += i; sy += j;
      if (ndvi) { const q = cell(ndviMeta, m.box[0] + (i + 0.5) * m.res, m.box[3] - (j + 0.5) * m.res); if (q >= 0 && ndvi[q]) { ns += ((ndvi[q] - 1) / 254) * 1.2 - 0.2; nc++; } }
      for (const q of [i > 0 ? k - 1 : -1, i < m.w - 1 ? k + 1 : -1, j > 0 ? k - m.w : -1, j < m.h - 1 ? k + m.w : -1]) if (q >= 0 && !seen[q] && cos[q] === v) { seen[q] = 1; st.push(q); }
    }
    return { cls: m.classes[v - 1], ha: (n * m.res * m.res) / 1e4, capped: n >= cap, ndvi: nc ? ns / nc : null, cx: m.box[0] + (sx / n + 0.5) * m.res, cy: m.box[3] - (sy / n + 0.5) * m.res };
  }
  function patchCard(x, y) {
    const p = cos && patch(x, y), nd = ndviAt(x, y);
    if (!p && nd == null) { card.hide(); return; }
    const tot = p ? cosMeta.classes[cos[cell(cosMeta, x, y)] - 1].ha : 0;
    let nT = 0; if (trees) near(x, y, 100, () => nT++);
    card.show({
      title: p ? p.cls.name : 'Vegetação', sub: p ? `COS 2023 · ${p.cls.code}` : 'Sentinel-2',
      rows: [
        p ? ['Esta mancha', `${p.capped ? '> ' : ''}${nf(p.ha, p.ha < 10 ? 1 : 0)} ha`] : null,
        p && tot ? ['No mapa todo', `${nf(tot)} ha desta classe`] : null,
        nd != null ? ['NDVI aqui', `${nf(nd, 2)} · ${ndviWord(nd)}`] : null,
        p?.ndvi != null ? ['NDVI médio da mancha', nf(p.ndvi, 2)] : null,
        ndviWhen(x, y) ? ['Imagem de', ndviWhen(x, y)] : null,
        nT ? ['Árvores a 100 m', nf(nT)] : null,
      ].filter(Boolean),
      src: `DGT · Carta de Uso e Ocupação do Solo 2023${ndvi ? ' · Copernicus Sentinel-2' : ''}`,
    });
  }
  function ndviCard(x, y) {
    const v = ndviAt(x, y); if (v == null) { card.hide(); return; }
    const c = cosAt(x, y);
    card.show({ title: `NDVI ${nf(v, 2)}`, sub: ndviWord(v), rows: [ndviWhen(x, y) ? ['Imagem de', ndviWhen(x, y)] : null, c ? ['Solo (COS 2023)', c.name] : null, ['', 'NDVI = (NIR − Vermelho) / (NIR + Vermelho); > 0,6 copado denso, < 0,2 sem vegetação'] ].filter(Boolean), src: 'Copernicus Sentinel-2 L2A · 20 m · composição sem nuvens' });
  }

  // ─── taps (after vehicles, landmarks and labels had theirs) ───
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), v3 = new THREE.Vector3();
  function groundHit(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction; if (d.y > -1e-3) return null;
    let h = 0, t = 0; for (let it = 0; it < 4; it++) { t = (h - o.y) / d.y; h = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t)) || 0); }
    return [o.x + d.x * t, -(o.z + d.z * t)];
  }
  function pickTree(cx, cy) {   // the dot nearest the finger on screen, within ~22 px
    if (!trees || !pts?.visible) return -1;
    const g = groundHit(cx, cy); if (!g) return -1;
    const rc = canvas.getBoundingClientRect(), dist = camera.position.distanceTo(controls.target);
    if (dist > uni.uFade.value) return -1;
    let best = -1, bd = 22 * 22; const P = pts.geometry.attributes.position.array;
    near(g[0], g[1], Math.max(25, dist * 0.06), (i) => {
      v3.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).project(camera); if (v3.z > 1) return;
      const sx = rc.left + ((v3.x + 1) / 2) * rc.width, sy = rc.top + ((1 - v3.y) / 2) * rc.height, d = (sx - cx) ** 2 + (sy - cy) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  const liveCard = () => document.querySelector('.live-card:not([hidden])')?.innerHTML || '';
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), card: liveCard() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!(vegOn || ndviOn) || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY, before = down.card;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const now = liveCard(); if (now && now !== before) return;
      if (vegOn) { const i = pickTree(cx, cy); if (i >= 0) { treeCard(i); return; } }
      const g = groundHit(cx, cy); if (!g) return;
      if (mark) mark.visible = false; sel = -1;
      if (ndviOn) ndviCard(g[0], g[1]); else patchCard(g[0], g[1]);
    }, 0);
  });

  // ─── legends ───
  const LENSES = [['especie', 'Espécie'], ['origem', 'Origem'], ['polen', 'Pólen'], ['porte', 'Porte']];
  const vegLegend = document.createElement('div'); vegLegend.className = 'wx-legend veg-legend';
  function drawLegend() {
    const sw = (c, t) => `<span><i style="background:${c}"></i>${t}</span>`;
    let keys;
    if (lens === 'origem') keys = [sw(ORIGIN_C.native, 'Autóctone'), sw(ORIGIN_C.exotic, 'Exótica'), sw(ORIGIN_C.invasive, 'Invasora')];
    else if (lens === 'polen') keys = POLLEN.map((p, i) => sw(POLLEN_C[i], p));
    else if (lens === 'porte') keys = [`<div class="bar" style="background:${rampCss(SIZE_STOPS)}"></div><div class="ends"><span>30</span><span>100</span><span>300 cm</span></div>`];
    else {   // the commonest groups first, with their tree counts
      const n = new Array(GROUPS.length).fill(0); if (trees) for (let s = 0; s < tmeta.species.length; s++) n[trees.tr[s].g] += trees.count[s];
      keys = GROUPS.map((g, i) => [g, i, n[i]]).filter((x) => !trees || x[2]).sort((a, b) => (a[0][0] === 'unk') - (b[0][0] === 'unk') || b[2] - a[2]).map(([g, , c]) => sw(g[2], `${g[1]}${c ? ` <b>${nf(c)}</b>` : ''}`));
    }
    vegLegend.innerHTML = `<div class="lens" role="radiogroup">${LENSES.map(([k, t]) => `<button type="button" role="radio" aria-checked="${k === lens}" data-l="${k}">${t}</button>`).join('')}</div>`
      + `<div class="keys${lens === 'porte' ? ' ramp' : ''}">${keys.join('')}</div>`
      + `<small>${lens === 'origem' ? 'mapa: florestas autóctones vs eucalipto e invasoras' : lens === 'polen' ? 'alergenicidade do pólen por género (RPA / SPAIC)' : lens === 'porte' ? 'perímetro do tronco a 1,3 m (inventário CML)' : 'mapa: floresta por espécie, matos, agricultura, verde urbano'} · ${trees ? `${nf(trees.n)} árvores` : 'a carregar…'} · CML · OSM · DGT COS 2023</small>`;
    for (const b of vegLegend.querySelectorAll('button')) b.onclick = (e) => { e.stopPropagation(); setLens(b.dataset.l); };
  }
  function setLens(l) { if (l === lens) return; lens = l; recolour(); drawLegend(); painted = ''; if (vegOn && cos) { paint(); showOverlay(); } if (sel >= 0) treeCard(sel); }
  drawLegend();
  const ndviLegend = document.createElement('div'); ndviLegend.className = 'wx-legend';
  const drawNdviLegend = () => { const s = ndviMeta?.scenes || [], d = s.map((q) => q.date.slice(0, 10)).sort(); ndviLegend.innerHTML = `<div class="bar" style="background:${rampCss(NDVI_STOPS)}"></div><div class="ends"><span>0</span><span>0,4</span><span>0,85</span></div><small>vigor da vegetação (NDVI) · Sentinel-2 ${d.length ? `${d[0]} → ${d[d.length - 1]}` : ''}</small>`; };
  drawNdviLegend();

  // ─── on / off ───
  async function sync() {
    if (pts) pts.visible = vegOn;
    if (!vegOn && !ndviOn) { ov.hide(owner.veg); ov.hide(owner.ndvi); card.hide(); if (mark) mark.visible = false; return; }
    if (vegOn) { loadTrees().then(drawLegend); await loadCos(); }
    if (ndviOn) { await loadNdvi(); drawNdviLegend(); }
    if (!vegOn && !ndviOn) return;
    placeWindow(true); paint(); showOverlay();
  }

  // ─── Alfacinha's tools ───
  const where = (lat, lon) => (isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : [controls.target.x, -controls.target.z]);
  const ll = (x, y) => { const [la, lo] = geo.toLatLon(x, y); return { lat: la, lon: lo }; };
  const ask = {
    trees: {
      name: 'trees_near', label: ['a contar árvores', 'counting trees'],
      description: 'Street and park trees around a point (default: the view centre), from Lisbon\'s municipal tree inventory (CML, ~82k trees with species, trunk girth, site) plus OpenStreetMap trees elsewhere. Optional species filter (scientific or Portuguese common name, partial match). Returns total, the commonest species, shares of native / exotic / invasive (DL 92/2019) and of highly allergenic pollen, the largest trunks with lat/lon, and estimated stored CO2.',
      input_schema: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'default 500, max 5000' }, species: { type: 'string' } } },
      async run({ lat, lon, radius_m = 500, species }) {
        await loadTrees(); if (!trees) return { error: 'Tree data not available.' };
        const [x, y] = where(lat, lon), R = Math.max(50, Math.min(5000, radius_m)), q = species ? species.toLowerCase() : null;
        const by = new Map(); let n = 0, nat = 0, exo = 0, inv = 0, pol = 0, co2 = 0; const big = [];
        near(x, y, R, (i) => {
          const s = tmeta.species[trees.sp[i]]; if (q && !`${s[0]} ${s[1]}`.toLowerCase().includes(q)) return;
          const t = trees.tr[trees.sp[i]]; n++; by.set(trees.sp[i], (by.get(trees.sp[i]) || 0) + 1);
          if (t.invasive) inv++; else if (t.native === true) nat++; else if (t.native === false) exo++;
          if (t.pollen === 3) pol++;
          const d = trees.pap[i] / Math.PI; if (d) { co2 += Math.exp(-2.134 + 2.53 * Math.log(d)) * 1.28 * 0.5 * 3.67; big.push(i); }
        });
        big.sort((a, b) => trees.pap[b] - trees.pap[a]);
        const pc = (v) => (n ? Math.round((v / n) * 100) : 0);
        return {
          centre: ll(x, y), radius_m: R, species_filter: species || null, trees: n,
          top_species: [...by].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([s, c]) => ({ scientific: tmeta.species[s][0], common: cap(tmeta.species[s][1] || ''), count: c })),
          native_pct: pc(nat), exotic_pct: pc(exo), invasive_count: inv, high_allergen_pollen_pct: pc(pol),
          largest: big.slice(0, 5).map((i) => ({ ...ll(trees.x[i], trees.y[i]), species: tmeta.species[trees.sp[i]][0], girth_cm: trees.pap[i], street: tmeta.streets[trees.st[i]] || null })),
          stored_co2_t_est: Math.round(co2 / 100) / 10, source: `CML inventário do arvoredo (${tmeta.cmlDate || ''}) + OpenStreetMap; CO2 from trunk girth (urban allometry), where measured`,
        };
      },
    },
    cover: {
      name: 'land_cover_near', label: ['a medir o coberto vegetal', 'measuring land cover'],
      description: 'Land cover breakdown around a point (default view centre) from DGT COS 2023 (official Portuguese land-cover map, 1 ha minimum unit): % of each class (forest by species — cork oak, holm oak, eucalyptus, maritime/stone pine, invasive species —, shrubland, farmland, urban parks, built-up), plus mean Sentinel-2 NDVI of the vegetated part.',
      input_schema: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'default 2000, max 20000' } } },
      async run({ lat, lon, radius_m = 2000 }) {
        await loadCos(); if (!cos) return { error: 'Land cover not available.' }; await loadNdvi();
        const [x, y] = where(lat, lon), R = Math.max(100, Math.min(20000, radius_m)), m = cosMeta, step = Math.max(m.res, Math.round(R / 400 / m.res) * m.res);
        const by = new Map(); let n = 0, ns = 0, nv = 0;
        for (let px = x - R; px <= x + R; px += step) for (let py = y - R; py <= y + R; py += step) {
          if (Math.hypot(px - x, py - y) > R) continue; const k = cell(m, px, py); if (k < 0 || !cos[k]) continue;
          n++; by.set(cos[k], (by.get(cos[k]) || 0) + 1);
          if (cosStyle(m.classes[cos[k] - 1].code, 'especie')) { const v = ndviAt(px, py); if (v != null) { ns += v; nv++; } }
        }
        if (!n) return { error: 'No land-cover data there.' };
        return { centre: ll(x, y), radius_m: R, classes: [...by].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([c, k]) => ({ class: m.classes[c - 1].name, code: m.classes[c - 1].code, pct: Math.round((k / n) * 1000) / 10 })), vegetation_mean_ndvi: nv ? Math.round((ns / nv) * 100) / 100 : null, ndvi_dates: ndviMeta?.scenes?.map((s) => s.date.slice(0, 10)) || null, source: 'DGT COS 2023 v1 + Copernicus Sentinel-2 L2A' };
      },
    },
    patches: {
      name: 'largest_land_cover_patches', label: ['a procurar manchas', 'finding patches'],
      description: 'The largest continuous patches of a land-cover class on the whole map (or near a point), from DGT COS 2023 — e.g. eucalyptus plantations, cork-oak woodland, stone pine, invasive acacia, shrubland, urban parks. class_query matches the Portuguese class name (eucalipto, sobreiro, azinheira, pinheiro manso, pinheiro bravo, invasoras, matos, parques, vinha, olival…). Returns up to 8 patches with hectares, centre lat/lon and mean NDVI.',
      input_schema: { type: 'object', properties: { class_query: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer' } }, required: ['class_query'] },
      async run({ class_query, lat, lon, radius_m }) {
        await loadCos(); if (!cos) return { error: 'Land cover not available.' }; await loadNdvi();
        const q = class_query.toLowerCase(), m = cosMeta, ids = new Set(m.classes.map((c, i) => (`${c.name}`.toLowerCase().includes(q) ? i + 1 : 0)).filter(Boolean));
        if (!ids.size) return { error: `No COS class matches "${class_query}".`, classes: m.classes.map((c) => c.name) };
        const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null, R = radius_m || 10000, seen = new Uint8Array(m.w * m.h), out = [];
        for (let k = 0; k < m.w * m.h; k += 1) {
          if (!ids.has(cos[k]) || seen[k]) continue;
          const i = k % m.w, j = (k - i) / m.w, x = m.box[0] + (i + 0.5) * m.res, y = m.box[3] - (j + 0.5) * m.res;
          if (c && Math.hypot(x - c[0], y - c[1]) > R) continue;
          const v = cos[k], st = [k]; seen[k] = 1; let n = 0, sx = 0, sy = 0;
          while (st.length) { const p = st.pop(); n++; const a = p % m.w, b = (p - a) / m.w; sx += a; sy += b; for (const q2 of [a > 0 ? p - 1 : -1, a < m.w - 1 ? p + 1 : -1, b > 0 ? p - m.w : -1, b < m.h - 1 ? p + m.w : -1]) if (q2 >= 0 && !seen[q2] && cos[q2] === v) { seen[q2] = 1; st.push(q2); } }
          out.push({ v, n, x: m.box[0] + (sx / n + 0.5) * m.res, y: m.box[3] - (sy / n + 0.5) * m.res });
        }
        out.sort((a, b) => b.n - a.n);
        return { class_query, patches: out.slice(0, 8).map((p) => { const nd = ndviAt(p.x, p.y); return { class: m.classes[p.v - 1].name, hectares: Math.round((p.n * m.res * m.res) / 1e3) / 10, ...ll(p.x, p.y), ndvi_at_centre: nd == null ? null : Math.round(nd * 100) / 100 }; }), total_patches: out.length, total_hectares: Math.round(out.reduce((s, p) => s + p.n, 0) * m.res * m.res / 1e4), source: 'DGT COS 2023 v1 (20 m raster of the official polygons)' };
      },
    },
    ndvi: {
      name: 'vegetation_vigour', label: ['a ler o satélite', 'reading the satellite'],
      description: 'Plant vigour (NDVI) from the newest cloud-free Sentinel-2 imagery (refreshed weekly, 20 m). mode "stressed": vegetated land (per COS 2023 forest/park/shrub/farm) with the lowest NDVI — dry, burnt, cut or sick; mode "greenest": highest NDVI. Optional point + radius (default whole map). Returns spots with lat/lon, NDVI, land-cover class and the image date.',
      input_schema: { type: 'object', properties: { mode: { type: 'string', enum: ['stressed', 'greenest'] }, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer' } }, required: ['mode'] },
      async run({ mode, lat, lon, radius_m }) {
        await Promise.all([loadNdvi(), loadCos()]); if (!ndvi) return { error: 'NDVI not available yet.' };
        const m = ndviMeta, c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null, R = radius_m || 5000, step = c ? Math.max(m.res, Math.round(R / 300 / m.res) * m.res) : 200;
        const pts2 = [];
        for (let x = c ? c[0] - R : m.box[0]; x <= (c ? c[0] + R : m.box[2]); x += step) for (let y = c ? c[1] - R : m.box[1]; y <= (c ? c[1] + R : m.box[3]); y += step) {
          if (c && Math.hypot(x - c[0], y - c[1]) > R) continue;
          const v = ndviAt(x, y); if (v == null) continue; const cl = cosAt(x, y); if (!cl || !cosStyle(cl.code, 'especie')) continue;
          pts2.push({ x, y, v, cl });
        }
        if (!pts2.length) return { error: 'No vegetated pixels there.' };
        pts2.sort((a, b) => (mode === 'greenest' ? b.v - a.v : a.v - b.v));
        const top = []; for (const p of pts2) { if (top.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > (c ? R / 5 : 2000))) top.push(p); if (top.length >= 6) break; }
        return { mode, spots: top.map((p) => ({ ...ll(p.x, p.y), ndvi: Math.round(p.v * 100) / 100, land_cover: p.cl.name, image_date: ndviWhen(p.x, p.y) })), samples: pts2.length, source: 'Copernicus Sentinel-2 L2A NDVI (cloud-masked composite) on DGT COS 2023 vegetated classes' };
      },
    },
  };

  const debug = { get pts() { return pts; }, get trees() { return trees; }, get tmeta() { return tmeta; }, treeCard, patchCard, ndviCard, setLens, ask, near: (x, y, r) => { const a = []; near(x, y, r, (i) => a.push(i)); return a; } };
  return {
    debug,
    vegetacao: {
      get on() { return vegOn; }, legend: vegLegend,
      about: 'Every street/park tree with its species (Lisbon municipal tree inventory CML + OpenStreetMap), coloured by species group, origin (native/exotic/invasive), pollen allergenicity or trunk size; over the DGT COS 2023 land-cover map (forest by species, shrubland, farmland, urban parks) across the whole map. Tap a tree or a patch for its card.',
      ask: [ask.trees, ask.cover, ask.patches],
      status: () => (vegOn ? (trees ? `${nf(trees.n)} árvores` : 'a carregar…') : ''),
      set(v) { vegOn = v; if (!v) ov.hide(owner.veg); sync(); },
    },
    ndvi: {
      get on() { return ndviOn; }, legend: ndviLegend,
      about: 'Plant vigour (NDVI) from the newest cloud-free Sentinel-2 passes (weekly composite, 20 m) across the whole map: dense healthy canopy vs dry, sparse or bare ground.',
      ask: [ask.ndvi],
      status: () => (ndviOn && ndviMeta?.scenes?.length ? `Sentinel-2 · ${ndviMeta.scenes.map((s) => s.date.slice(0, 10)).sort().pop()}` : ''),
      set(v) { ndviOn = v; if (!v) ov.hide(owner.ndvi); sync(); },
    },
    update() {
      if (!(vegOn || ndviOn)) return;
      uni.uPx.value = canvas.width / Math.max(1, canvas.clientWidth); uni.uHalfH.value = canvas.clientHeight / 2;
      if (pts && vegOn && ground.version !== ptsVer && performance.now() - ptsT > 8000) lift();
      const m = ndviOn ? ndvi : cos; if (!m) return;
      if (placeWindow(false)) { paint(); showOverlay(); }
      else if (ov.owns(ndviOn ? owner.ndvi : owner.veg)) U.uOvBox.value.set(...box);
      else if (ov.idle()) showOverlay();   // another map let go of the overlay: take it back
    },
  };
}
