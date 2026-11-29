// Medir: tap-to-tap measuring on the 3D city (dock → Análise → Medir).
//   Distância  a path of points: straight 3D length, horizontal, along the ground, rise/fall, slopes and an elevation profile
//   Área       a polygon: plan area and perimeter (tap the first point again to close it)
//   Altura     tap a building: its height above the ground at its foot, plus both altitudes
//
// Every point is where the pointer's ray meets what the city actually draws: the BVH of the visible terrain and building
// meshes (three-mesh-bvh, shared with drive mode through geometry.boundsTree), never a coarse raster. A point close to a
// corner of the face it lands on snaps to that corner, and to the measurement's own points (to close an area). Heights are
// scene metres, which are metres above the river (≈ mean sea level); the buildings carry their measured DGT 2024 LiDAR
// heights, the ground the DGT LiDAR terrain where it exists.
//
// Points can be dragged (finger or mouse) and each change re-measures. "Copiar" puts a plain-text summary and a link
// (?medir=…) on the clipboard; the link reopens the same measurement.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { registerLayer } from './layers/registry.js';
import { claimTap } from './pick.js';

const ICON = '<path d="M3.5 16.5 16.5 3.5l4 4-13 13z"/><path d="m7 13 1.8 1.8M10 10l1.8 1.8M13 7l1.8 1.8"/>';
const PICK = /^(terrain|buildings|ft_|fb_|fx_)/;
const GROUND = /^(terrain|ft_)/;
const MODES = { d: 'Distância', a: 'Área', h: 'Altura' };
const HINT = {
  d: ['Toque no mapa para o primeiro ponto', 'Toque no ponto seguinte', 'Toque para juntar pontos · arraste para acertar'],
  a: ['Toque no primeiro canto', 'Toque no canto seguinte', 'Mais um canto para fechar a área', 'Toque no primeiro ponto para fechar'],
  h: ['Toque num edifício ou no chão', 'Toque noutro edifício para comparar'],
};

// ─── numbers, the Portuguese way ───
const nf = (v, d = 0) => v.toLocaleString('pt-PT', { minimumFractionDigits: d, maximumFractionDigits: d });
function len(m) {
  const a = Math.abs(m);
  if (a < 10) return [nf(m, 2), 'm'];
  if (a < 1000) return [nf(m, a < 100 ? 1 : 0), 'm'];
  return [nf(m / 1000, a < 10000 ? 2 : 1), 'km'];
}
const lenS = (m) => len(m).join(' ');
function area(m2) {
  if (m2 < 10000) return [nf(m2, m2 < 100 ? 1 : 0), 'm²'];
  if (m2 < 1e6) return [nf(m2 / 1e4, 2), 'ha'];
  return [nf(m2 / 1e6, 2), 'km²'];
}
const areaS = (m2) => area(m2).join(' ');
const pct = (g) => `${nf(g * 100, Math.abs(g) < 0.1 ? 1 : 0)} %`;
const deg = (g) => `${nf((Math.atan(Math.abs(g)) * 180) / Math.PI, 1)}°`;
const sgn = (m) => (m > 0.05 ? '+' : m < -0.05 ? '−' : '±') + lenS(Math.abs(m));

export function initMeasure({ scene, camera, canvas, farHidden = () => false, groundAt = null, origin, waterY = 0, mobile = false, blocked = () => false, invalidate = () => {} }) {
  const p0 = (origin.lat * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * p0) + 1.175 * Math.cos(4 * p0), mLon = 111412.84 * Math.cos(p0) - 93.5 * Math.cos(3 * p0);
  const toLL = (p) => [origin.lat + -p.z / mLat, origin.lon + p.x / mLon];
  const fromLL = (lat, lon, h) => new THREE.Vector3((lon - origin.lon) * mLon, h, -(lat - origin.lat) * mLat);

  // ─── what a ray can hit: the drawn terrain and building meshes, each with a BVH built the first time it is needed ───
  const info = new WeakMap();
  let entries = [], scanT = -1e9;
  const shown = (o) => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
  function refresh(force) {
    const now = performance.now();
    if (!force && now - scanT < 400) return;
    scanT = now;
    const next = [];
    scene.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !PICK.test(o.name) || !shown(o)) return;
      let e = info.get(o);
      if (e && (e.geo !== o.geometry || e.ver !== o.geometry.userData.ver)) e = null;   // (a far batch grew: new box, new BVH)
      if (!e) {
        const g = o.geometry;
        if (!g.attributes.position) return;
        if (!g.boundingBox) g.computeBoundingBox();
        o.updateWorldMatrix(true, false);
        const far = /^f([tbx])_/.exec(o.name);
        e = { mesh: o, geo: g, ver: g.userData.ver, ground: GROUND.test(o.name), far: far ? 'f' + far[1] : null, box: g.boundingBox.clone().applyMatrix4(o.matrixWorld), bvh: null, inv: new THREE.Matrix4() };
        info.set(o, e);
      }
      next.push(e);
    });
    entries = next;
  }
  function bvh(e) {
    if (e.bvh) return e.bvh;
    const g = e.mesh.geometry;
    e.bvh = g.boundsTree || (g.boundsTree = new MeshBVH(g, { indirect: true, maxLeafSize: 8, range: { start: 0, count: Infinity } }));   // indirect: the render index stays as it is
    e.mesh.updateWorldMatrix(true, false);
    e.inv.copy(e.mesh.matrixWorld).invert();
    return e.bvh;
  }
  // warm the BVHs near the view a few ms a frame, so the first tap does not wait for them
  function warm(budget = 5) {
    const t0 = performance.now(), c = camera.position;
    const todo = entries.filter((e) => !e.bvh && e.box.distanceToPoint(c) < 2500).sort((a, b) => a.box.distanceToPoint(c) - b.box.distanceToPoint(c));
    for (const e of todo) { if (performance.now() - t0 > budget) break; bvh(e); }
  }

  const _lr = new THREE.Ray(), _v = new THREE.Vector3(), _n3 = new THREE.Matrix3();
  function boxT(ray, box) {
    if (box.containsPoint(ray.origin)) return 0;
    const p = ray.intersectBox(box, _v);
    return p ? p.distanceTo(ray.origin) : -1;
  }
  // first surface along a world ray → { t, p, n, e, face } or null
  function cast(ray, groundOnly = false) {
    refresh();
    const list = [];
    for (const e of entries) {
      if (groundOnly && !e.ground) continue;
      const t = boxT(ray, e.box);
      if (t >= 0) list.push([t, e]);
    }
    list.sort((a, b) => a[0] - b[0]);
    let best = null;
    for (const [t0, e] of list) {
      if (best && t0 > best.t) break;
      bvh(e); _lr.copy(ray).applyMatrix4(e.inv);
      const h = e.bvh.raycastFirst(_lr, THREE.DoubleSide);
      if (!h) continue;
      const p = h.point.clone().applyMatrix4(e.mesh.matrixWorld), t = p.distanceTo(ray.origin);
      if (best && t >= best.t) continue;
      if (e.far && farHidden(p.x, -p.z, e.far)) continue;   // the far level's copy of a tile that is showing its own meshes
      const n = h.face.normal.clone().applyMatrix3(_n3.getNormalMatrix(e.mesh.matrixWorld)).normalize();
      if (n.dot(ray.direction) > 0) n.negate();   // facing the ray
      best = { t, p, n, e, face: h.face };
    }
    return best;
  }
  // altitude of the surface (or of the bare ground) under a point
  const _dr = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  function probe(x, z, groundOnly) {
    _dr.origin.set(x, 3000, z);
    const h = cast(_dr, groundOnly);
    if (!h) return null;
    return Math.max(h.p.y, groundOnly ? -Infinity : waterY);
  }

  // ─── screen ↔ world ───
  const rc = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function screenRay(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    camera.updateMatrixWorld();
    rc.setFromCamera(ndc, camera);
    return rc.ray;
  }
  const _s = new THREE.Vector3();
  function toScreen(p, out = { x: 0, y: 0, ok: false }) {
    const r = canvas.getBoundingClientRect();
    _s.copy(p).applyMatrix4(camera.matrixWorldInverse);
    out.ok = _s.z < -camera.near;
    _s.applyMatrix4(camera.projectionMatrix);
    out.x = r.left + ((_s.x + 1) / 2) * r.width; out.y = r.top + ((1 - _s.y) / 2) * r.height;
    return out;
  }

  // the point under the pointer: the surface hit, snapped to a corner of its face or to one of our own points
  const KIND = { roof: 'Telhado', wall: 'Fachada', ground: 'Chão', water: 'Água', corner: 'Esquina', point: 'Ponto' };
  function hit(cx, cy, touch = false, skip = -1) {
    const ray = screenRay(cx, cy);
    let h = cast(ray);
    let kind;
    if (h) kind = h.e.ground ? 'ground' : h.n.y > 0.35 ? 'roof' : 'wall';
    if ((!h || h.p.y < waterY - 0.15) && ray.direction.y < -1e-4) {   // the river (its bed lies below the surface) or the open sea
      const t = (waterY - ray.origin.y) / ray.direction.y;
      if (t > 0 && (!h || t < h.t + 1e3)) { h = { t, p: ray.at(t, new THREE.Vector3()), n: new THREE.Vector3(0, 1, 0), e: null, face: null }; kind = 'water'; }
    }
    if (!h) return null;
    const SNAP = touch ? 22 : 11, sc = {};
    let bestD = SNAP, snapped = null;
    // our own points first: closing an area, joining a path back to where it started
    pts.forEach((q, i) => { if (i === skip) return; toScreen(q.p, sc); const d = Math.hypot(sc.x - cx, sc.y - cy); if (sc.ok && d < bestD) { bestD = d; snapped = { p: q.p.clone(), kind: 'point', i }; } });
    if (!snapped && h.face && h.e) {
      const P = h.e.mesh.geometry.attributes.position;
      for (const k of [h.face.a, h.face.b, h.face.c]) {
        const w = new THREE.Vector3().fromBufferAttribute(P, k).applyMatrix4(h.e.mesh.matrixWorld);
        toScreen(w, sc);
        const d = Math.hypot(sc.x - cx, sc.y - cy);
        if (sc.ok && d < bestD) { bestD = d; snapped = { p: w, kind: 'corner' }; }
      }
    }
    const out = snapped ? { p: snapped.p, n: h.n, kind: snapped.kind, on: kind, i: snapped.i } : { p: h.p, n: h.n, kind, on: kind };
    if (out.kind !== 'water' && h.e) out.building = !h.e.ground;
    return out;
  }

  // ─── state ───
  let on = false, mode = 'd', pts = [], done = false, hover = null, heights = [], profile = null, profT = 0, profGaps = false, scrub = null, layer = null;
  // pts: { p: Vector3, kind }   heights: { top, base, foot: Vector3, top3: Vector3, p }

  function heightFor(h) {
    if (!h) return null;
    let x = h.p.x, z = h.p.z;
    if (h.on === 'wall') { const k = Math.hypot(h.n.x, h.n.z) || 1; x -= (h.n.x / k) * 0.4; z -= (h.n.z / k) * 0.4; }   // just inside the façade: the roof above it
    const base = probe(x, z, true) ?? groundAt?.(x, -z);
    if (base == null) return null;
    if (!h.building) return { top: h.p.y, base, ground: true, foot: new THREE.Vector3(x, base, z), top3: h.p.clone() };
    const top = Math.max(h.on === 'roof' ? h.p.y : -Infinity, probe(x, z, false) ?? -Infinity);
    return { top, base, ground: false, foot: new THREE.Vector3(x, base, z), top3: new THREE.Vector3(x, top, z) };
  }

  // ─── the numbers ───
  function stats() {
    const n = pts.length;
    if (mode === 'h') return null;
    let d3 = 0, dh = 0;
    const segs = [];
    for (let i = 1; i < n; i++) {
      const a = pts[i - 1].p, b = pts[i].p;
      const h = Math.hypot(b.x - a.x, b.z - a.z), s = a.distanceTo(b);
      segs.push({ a, b, h, s, dz: b.y - a.y }); d3 += s; dh += h;
    }
    if (mode === 'a') {
      let A = 0, per = 0;
      for (let i = 0; i < n; i++) {
        const a = pts[i].p, b = pts[(i + 1) % n].p;
        A += a.x * -b.z - b.x * -a.z;
        if (n > 2 || i < n - 1) per += Math.hypot(b.x - a.x, b.z - a.z);
      }
      return { segs, area: Math.abs(A) / 2, per, closed: done };
    }
    return { segs, d3, dh };
  }

  // the ground (and whatever stands on it) along the path, every metre or so
  function buildProfile() {
    profT = performance.now();
    if (mode !== 'd' || pts.length < 2) { profile = null; profGaps = false; return; }
    const st = stats(), total = st.dh;
    const step = Math.max(0.5, total / 360);
    const S = [];
    let acc = 0, gaps = false;
    st.segs.forEach((sg, si) => {
      const k = Math.max(1, Math.ceil(sg.h / step));
      for (let j = si ? 1 : 0; j <= k; j++) {
        const f = j / k, x = sg.a.x + (sg.b.x - sg.a.x) * f, z = sg.a.z + (sg.b.z - sg.a.z) * f;
        const t = probe(x, z, true), s = probe(x, z, false);
        if (t == null) gaps = true;
        S.push({ d: acc + sg.h * f, x, z, t, s: s == null ? t : Math.max(s, t ?? -Infinity), y: sg.a.y + (sg.b.y - sg.a.y) * f, v: j === 0 || j === k });
      }
      acc += sg.h;
    });
    // fill holes (no ground loaded there yet) from the neighbours
    for (let i = 0; i < S.length; i++) if (S[i].t == null) {
      let a = i - 1; while (a >= 0 && S[a].t == null) a--;
      let b = i + 1; while (b < S.length && S[b].t == null) b++;
      S[i].t = a >= 0 && b < S.length ? (S[a].t + S[b].t) / 2 : a >= 0 ? S[a].t : b < S.length ? S[b].t : S[i].y;
      if (S[i].s == null) S[i].s = S[i].t;
    }
    // along the ground, rise and fall (ignoring sub-0.3 m ripples), steepest stretch over ≥ 10 m
    let ground = 0, up = 0, down = 0, ref = S[0].t, maxG = 0, maxAt = 0;
    for (let i = 1; i < S.length; i++) {
      const a = S[i - 1], b = S[i];
      ground += Math.hypot(b.d - a.d, b.t - a.t);
      const dz = b.t - ref;
      if (dz > 0.3) { up += dz; ref = b.t; } else if (dz < -0.3) { down -= dz; ref = b.t; }
    }
    const W = Math.max(10, step * 2);
    for (let i = 0, j = 0; i < S.length; i++) {
      while (j < S.length && S[j].d - S[i].d < W) j++;
      if (j >= S.length) break;
      const g = (S[j].t - S[i].t) / (S[j].d - S[i].d);
      if (Math.abs(g) > Math.abs(maxG)) { maxG = g; maxAt = (S[i].d + S[j].d) / 2; }
    }
    let lo = Infinity, hi = -Infinity;
    for (const q of S) { lo = Math.min(lo, q.t, q.y); hi = Math.max(hi, q.s, q.y); }
    profile = { S, ground, up, down, maxG, maxAt, lo, hi, total };
    profGaps = gaps;
  }

  // ─── overlay: lines, points and labels drawn over the canvas in screen space ───
  const NS = 'http://www.w3.org/2000/svg';
  const layerEl = document.createElement('div'); layerEl.className = 'measure-layer'; layerEl.hidden = true;
  const svg = document.createElementNS(NS, 'svg'); layerEl.appendChild(svg);
  const labels = document.createElement('div'); layerEl.appendChild(labels);
  document.body.appendChild(layerEl);
  const pool = { line: [], circle: [], polygon: [], label: [] };
  let used = { line: 0, circle: 0, polygon: 0, label: 0 };
  function el(kind, cls) {
    const i = used[kind]++;
    let e = pool[kind][i];
    if (!e) {
      e = kind === 'label' ? document.createElement('div') : document.createElementNS(NS, kind);
      (kind === 'label' ? labels : svg).appendChild(e); pool[kind][i] = e;
    }
    if (kind === 'label') e.className = 'ms-tag ' + (cls || ''); else e.setAttribute('class', cls || '');
    e.style.display = '';
    return e;
  }
  // a 3D segment clipped to the near plane, in screen pixels
  const _a = new THREE.Vector3(), _b = new THREE.Vector3();
  function seg2(a, b) {
    _a.copy(a).applyMatrix4(camera.matrixWorldInverse); _b.copy(b).applyMatrix4(camera.matrixWorldInverse);
    const zn = -camera.near * 1.5;
    if (_a.z > zn && _b.z > zn) return null;
    if (_a.z > zn) _a.lerp(_b, (_a.z - zn) / (_a.z - _b.z)); else if (_b.z > zn) _b.lerp(_a, (_b.z - zn) / (_b.z - _a.z));
    const r = canvas.getBoundingClientRect();
    _a.applyMatrix4(camera.projectionMatrix); _b.applyMatrix4(camera.projectionMatrix);
    return [r.left + ((_a.x + 1) / 2) * r.width, r.top + ((1 - _a.y) / 2) * r.height, r.left + ((_b.x + 1) / 2) * r.width, r.top + ((1 - _b.y) / 2) * r.height];
  }
  function line(a, b, cls) {
    const s = seg2(a, b); if (!s) return null;
    for (const c of ['ms-halo', 'ms-line']) {
      const l = el('line', `${c} ${cls || ''}`);
      l.setAttribute('x1', s[0]); l.setAttribute('y1', s[1]); l.setAttribute('x2', s[2]); l.setAttribute('y2', s[3]);
    }
    return s;
  }
  const _sc = {};
  function dot(p, cls, r = 5) {
    toScreen(p, _sc); if (!_sc.ok) return null;
    const c = el('circle', `ms-dot ${cls || ''}`);
    c.setAttribute('cx', _sc.x); c.setAttribute('cy', _sc.y); c.setAttribute('r', r);
    return { x: _sc.x, y: _sc.y };
  }
  function tag(x, y, html, cls) {
    const t = el('label', cls);
    t.innerHTML = html; t.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
    return t;
  }
  function draw() {
    used = { line: 0, circle: 0, polygon: 0, label: 0 };
    if (on) {
      const st = stats();
      if (mode === 'a' && pts.length >= 3) {
        const poly = el('polygon', 'ms-fill'), xy = [];
        for (const q of pts) { toScreen(q.p, _sc); if (!_sc.ok) { xy.length = 0; break; } xy.push(`${_sc.x},${_sc.y}`); }
        if (xy.length) poly.setAttribute('points', xy.join(' ')); else poly.style.display = 'none';
      }
      if (st) {
        for (const sg of st.segs) {
          const s = line(sg.a, sg.b);
          if (s && (mode === 'd' || st.segs.length > 0) && Math.hypot(s[2] - s[0], s[3] - s[1]) > 56) tag((s[0] + s[2]) / 2, (s[1] + s[3]) / 2, lenS(sg.s), 'seg');
        }
        if (mode === 'a' && pts.length >= 3) line(pts[pts.length - 1].p, pts[0].p, done ? '' : 'ms-close');
      }
      // the rubber band to the pointer
      if (hover && !done && mode !== 'h' && pts.length && hover.kind !== 'point') {
        const a = pts[pts.length - 1].p, s = line(a, hover.p, 'ms-next');
        if (s) tag(hover.sx, hover.sy - 26, `${lenS(a.distanceTo(hover.p))}`, 'next');
      }
      pts.forEach((q, i) => dot(q.p, i === 0 ? 'first' : '', mobile ? 6.5 : 5));
      if (mode === 'a' && st && st.area > 0 && pts.length >= 3) {
        const c = new THREE.Vector3(); for (const q of pts) c.add(q.p); c.divideScalar(pts.length);
        toScreen(c, _sc); if (_sc.ok) tag(_sc.x, _sc.y, areaS(st.area), 'area');
      }
      if (mode === 'd' && pts.length >= 2) {
        const last = pts[pts.length - 1].p; toScreen(last, _sc);
        if (_sc.ok && st.segs.length > 1) tag(_sc.x, _sc.y - 24, `<b>${lenS(st.d3)}</b>`, 'total');
      }
      for (const H of heights) {
        if (H.ground) { const q = dot(H.top3, 'alt'); if (q) tag(q.x, q.y - 22, `${nf(H.top, 1)} m alt.`, 'alt'); continue; }
        const s = line(H.foot, H.top3, 'ms-vert');
        dot(H.foot, 'foot', 3.5); const q = dot(H.top3, 'top');
        if (q) tag(q.x, q.y - 22, `<b>${nf(H.top - H.base, 1)} m</b>`, 'h');   // above the roof: the dashed drop to the ground stays visible
        else if (s) tag((s[0] + s[2]) / 2, (s[1] + s[3]) / 2, `<b>${nf(H.top - H.base, 1)} m</b>`, 'h');
      }
      if (scrub != null && profile) {
        const q = profile.S[scrub];
        const pg = new THREE.Vector3(q.x, q.t, q.z), r = dot(pg, 'scrub', 6);
        if (r) line(pg, new THREE.Vector3(q.x, q.t + 12, q.z), 'ms-vert');
      }
      if (hover && !hover.drag) {
        const c = el('circle', `ms-cursor ${hover.kind}`); c.setAttribute('cx', hover.sx); c.setAttribute('cy', hover.sy); c.setAttribute('r', hover.kind === 'corner' || hover.kind === 'point' ? 8 : 6);
        if (!mobile) tag(hover.sx + 14, hover.sy + 16, `${KIND[hover.kind]} · ${nf(hover.p.y, 1)} m`, 'cur');
      }
    }
    for (const k in pool) for (let i = used[k]; i < pool[k].length; i++) pool[k][i].style.display = 'none';
  }

  // ─── the panel ───
  const panel = document.createElement('section');
  panel.className = 'measure'; panel.hidden = true; panel.setAttribute('aria-label', 'Medir');
  panel.innerHTML = `<header><div class="ms-modes" role="tablist">${Object.entries(MODES).map(([k, v]) => `<button type="button" role="tab" data-m="${k}">${v}</button>`).join('')}</div>
    <button type="button" class="x" aria-label="Fechar">×</button></header>
    <div class="ms-head"><b class="ms-val"></b><span class="ms-unit"></span></div><small class="ms-hint"></small>
    <dl class="ms-rows"></dl>
    <div class="ms-prof" hidden><svg preserveAspectRatio="none"></svg><div class="ms-read"></div></div>
    <footer><button type="button" data-a="undo" title="Desfazer (⌫)">Desfazer</button><button type="button" data-a="clear" title="Limpar (Esc)">Limpar</button><button type="button" data-a="copy" class="pri">Copiar</button></footer>`;
  document.body.appendChild(panel);
  const $ = (s) => panel.querySelector(s);
  const profEl = $('.ms-prof'), profSvg = profEl.querySelector('svg'), readEl = $('.ms-read');
  panel.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.m)));
  $('.x').addEventListener('click', () => layer?.setOn(false));
  $('[data-a="undo"]').addEventListener('click', undo);
  $('[data-a="clear"]').addEventListener('click', clear);
  $('[data-a="copy"]').addEventListener('click', copy);
  for (const t of ['pointerdown', 'wheel']) panel.addEventListener(t, (e) => e.stopPropagation());

  function rows(list) { $('.ms-rows').innerHTML = list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join(''); }
  function head(v, u) { $('.ms-val').textContent = v; $('.ms-unit').textContent = u || ''; }
  function render() {
    panel.querySelectorAll('[data-m]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.m === mode)));
    const hs = HINT[mode], n = mode === 'h' ? heights.length : pts.length;
    $('.ms-hint').textContent = done ? (mode === 'a' ? 'Área fechada · toque para começar outra' : 'Toque para começar outra medição') : hs[Math.min(n, hs.length - 1)];
    $('[data-a="undo"]').disabled = !n; $('[data-a="clear"]').disabled = !n; $('[data-a="copy"]').disabled = !n || (mode === 'd' && n < 2) || (mode === 'a' && n < 3);
    let profOn = false;
    if (mode === 'h') {
      const H = heights[heights.length - 1];
      if (!H) { head('—'); rows([]); }
      else if (H.ground) { head(nf(H.top, 1), 'm de altitude'); rows([['Chão', 'sem edifício neste ponto']]); }
      else {
        head(nf(H.top - H.base, 1), 'm de altura');
        const r = [['Topo', `${nf(H.top, 1)} m alt.`], ['Base', `${nf(H.base, 1)} m alt.`]];
        if (heights.length > 1) { const P = heights[heights.length - 2]; r.push(['vs. anterior', sgn((H.top - H.base) - (P.top - P.base))], ['Distância', lenS(Math.hypot(H.foot.x - P.foot.x, H.foot.z - P.foot.z))]); }
        rows(r);
      }
    } else {
      const st = stats();
      if (mode === 'a') {
        if (pts.length < 3) { head(pts.length ? '…' : '—'); rows(pts.length === 2 ? [['Lado', lenS(st.segs[0].h)]] : []); }
        else { const [v, u] = area(st.area); head(v, u); rows([['Perímetro', lenS(st.per)], ...(st.area >= 10000 ? [['Em m²', `${nf(st.area)} m²`]] : []), ['Cantos', String(pts.length)]]); }
      } else if (pts.length < 2) {
        head(pts.length ? nf(pts[0].p.y, 1) : '—', pts.length ? 'm de altitude' : ''); rows([]);
      } else {
        const [v, u] = len(st.d3); head(v, u);
        const a = pts[0].p, b = pts[pts.length - 1].p, dz = b.y - a.y, r = [['Horizontal', lenS(st.dh)]];
        if (profile) r.push(['Pelo chão', lenS(profile.ground)]);
        r.push(['Desnível', sgn(dz)]);
        if (st.segs.length === 1 && st.dh > 0.5) r.push(['Declive', `${pct(dz / st.dh)} · ${deg(dz / st.dh)}`]);
        if (profile) { const z = (v) => (v < 0.05 ? '0 m' : lenS(v)); r.push(['Sobe / desce', `+${z(profile.up)} / −${z(profile.down)}`]); if (profile.total > 10) r.push(['Declive máx.', `${pct(Math.abs(profile.maxG))} · ${deg(profile.maxG)}`]); }
        rows(r); profOn = !!profile;
      }
    }
    profEl.hidden = !profOn;
    if (profOn) drawProfile();
    layer?.refresh();
    draw();
    // phones: the Alfacinha button rises above the panel (src/ui/assistant.css reads --ms-top)
    requestAnimationFrame(() => { if (on) nest(`${Math.round(innerHeight - panel.getBoundingClientRect().top)}px`); });
  }

  function drawProfile() {
    const { S, lo, hi, total } = profile, W = 300, H = 64, pad = Math.max(2, (hi - lo) * 0.08);
    const y0 = lo - pad, y1 = hi + pad, X = (d) => (d / Math.max(total, 1e-6)) * W, Y = (z) => H - ((z - y0) / (y1 - y0)) * H;
    let built = '', terr = `M0,${H} `;
    for (const q of S) terr += `L${X(q.d).toFixed(1)},${Y(q.t).toFixed(1)} `;
    terr += `L${W},${H}Z`;
    // buildings (and bridge decks) standing over the ground: one band where the surface is ≥ 2 m above it
    let run = null;
    const flush = () => { if (run && run.length > 1) built += `M${run.map((q) => `${X(q.d).toFixed(1)},${Y(q.s).toFixed(1)}`).join(' L')} L${run.slice().reverse().map((q) => `${X(q.d).toFixed(1)},${Y(q.t).toFixed(1)}`).join(' L')}Z `; run = null; };
    for (const q of S) { if (q.s - q.t > 2) (run || (run = [])).push(q); else flush(); }
    flush();
    const line3 = `M${S.map((q) => `${X(q.d).toFixed(1)},${Y(q.y).toFixed(1)}`).join(' L')}`;
    const ticks = S.filter((q) => q.v).map((q) => `<line class="tk" x1="${X(q.d).toFixed(1)}" x2="${X(q.d).toFixed(1)}" y1="0" y2="${H}"/>`).join('');
    const sc = scrub != null && S[scrub] ? `<line class="sc" x1="${X(S[scrub].d).toFixed(1)}" x2="${X(S[scrub].d).toFixed(1)}" y1="0" y2="${H}"/>` : '';
    profSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    profSvg.innerHTML = `${ticks}<path class="bd" d="${built}"/><path class="gr" d="${terr}"/><path class="ch" d="${line3}"/>${sc}`;
    const q = scrub != null ? S[scrub] : null;
    readEl.innerHTML = q
      ? `<span>${lenS(q.d)}</span><span>${nf(q.t, 1)} m alt.</span><span>${slopeAt(scrub)}</span>`
      : `<span>${nf(lo, 0)}–${nf(hi, 0)} m alt.</span><span>${lenS(total)}</span>`;
  }
  function slopeAt(i) {
    const S = profile.S; let a = i, b = i;
    while (a > 0 && S[i].d - S[a].d < 5) a--;
    while (b < S.length - 1 && S[b].d - S[i].d < 5) b++;
    const dd = S[b].d - S[a].d;
    return dd > 0 ? `${pct((S[b].t - S[a].t) / dd)}` : '';
  }
  // scrub the profile: a marker runs along the path on the map
  function onProf(e) {
    if (!profile) return;
    const r = profSvg.getBoundingClientRect(), f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), d = f * profile.total;
    let best = 0; for (let i = 0; i < profile.S.length; i++) if (Math.abs(profile.S[i].d - d) < Math.abs(profile.S[best].d - d)) best = i;
    scrub = best; drawProfile(); draw();
  }
  profSvg.addEventListener('pointermove', onProf);
  profSvg.addEventListener('pointerdown', (e) => { onProf(e); try { profSvg.setPointerCapture(e.pointerId); } catch { /* ignore */ } });
  profSvg.addEventListener('pointerleave', () => { if (scrub != null) { scrub = null; drawProfile(); draw(); } });
  profSvg.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') { scrub = null; drawProfile(); draw(); } });

  // ─── editing ───
  function changed() { buildProfile(); syncUrl(); render(); invalidate(); }
  function setMode(m) {
    if (!MODES[m] || m === mode) return;
    mode = m; pts = []; heights = []; done = false; scrub = null; changed();
  }
  function add(h) {
    if (mode === 'h') { const H = heightFor(h); if (H) heights.push(H); if (heights.length > 6) heights.shift(); changed(); return; }
    if (done) { pts = []; done = false; }
    if (h.kind === 'point') {
      if (mode === 'a' && h.i === 0 && pts.length >= 3) { done = true; changed(); return; }   // closed
      if (h.i === pts.length - 1) return;   // the same point again
    }
    pts.push({ p: h.p.clone(), kind: h.kind });
    changed();
  }
  function undo() {
    if (mode === 'h') heights.pop();
    else if (done) done = false; else pts.pop();
    scrub = null; changed();
  }
  function clear() { pts = []; heights = []; done = false; scrub = null; changed(); }
  function finish() { if (mode !== 'h' && pts.length >= (mode === 'a' ? 3 : 2)) { done = true; changed(); } }

  // ─── copy & share: plain text and a link that reopens it ───
  function code() {
    const r = (v, d) => +v.toFixed(d);
    if (mode === 'h') return heights.length ? 'h:' + heights.map((H) => { const [la, lo] = toLL(H.foot); return `${r(la, 6)},${r(lo, 6)},${r(H.base, 2)},${r(H.top, 2)}${H.ground ? ',g' : ''}`; }).join(';') : '';
    return pts.length ? `${mode}${done ? '!' : ''}:` + pts.map((q) => { const [la, lo] = toLL(q.p); return `${r(la, 6)},${r(lo, 6)},${r(q.p.y, 2)}`; }).join(';') : '';
  }
  function link() { const c = code(); const u = new URL(location.href); if (c) u.searchParams.set('medir', c); else u.searchParams.delete('medir'); return u.toString(); }
  function syncUrl() { try { history.replaceState(history.state, '', on ? link() : (() => { const u = new URL(location.href); u.searchParams.delete('medir'); return u.toString(); })()); } catch { /* sandboxed */ } }
  function text() {
    const L = [];
    const ll = (p) => { const [la, lo] = toLL(p); return `${la.toFixed(6)}, ${lo.toFixed(6)}`; };
    if (mode === 'h') {
      heights.forEach((H, i) => L.push(H.ground ? `Ponto ${i + 1}: altitude ${nf(H.top, 1)} m (${ll(H.foot)})` : `Edifício ${i + 1}: ${nf(H.top - H.base, 1)} m de altura (topo ${nf(H.top, 1)} m, base ${nf(H.base, 1)} m de altitude) · ${ll(H.foot)}`));
    } else {
      const st = stats();
      if (mode === 'a') L.push(`Área: ${areaS(st.area)} (${nf(st.area)} m²) · perímetro ${lenS(st.per)}`);
      else {
        const dz = pts[pts.length - 1].p.y - pts[0].p.y;
        L.push(`Distância: ${lenS(st.d3)} (horizontal ${lenS(st.dh)}${profile ? `, pelo chão ${lenS(profile.ground)}` : ''})`);
        L.push(`Desnível: ${sgn(dz)}${st.dh > 0.5 ? ` · declive médio ${pct(dz / st.dh)}` : ''}${profile ? ` · sobe ${lenS(profile.up)}, desce ${lenS(profile.down)} · declive máx. ${pct(Math.abs(profile.maxG))}` : ''}`);
      }
      L.push('Pontos (lat, lon, altitude):');
      pts.forEach((q, i) => L.push(`  ${i + 1}. ${ll(q.p)} · ${nf(q.p.y, 1)} m`));
    }
    L.push('Alturas: LiDAR DGT 2024, metros acima do nível médio do mar (aprox.)');
    L.push(link());
    return L.join('\n');
  }
  async function copy() {
    const b = $('[data-a="copy"]'), t = text();
    let ok = false;
    try { await navigator.clipboard.writeText(t); ok = true; } catch {
      const ta = Object.assign(document.createElement('textarea'), { value: t }); ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { /* nothing else to try */ } ta.remove();
    }
    window.__measureCopied = t;
    b.textContent = ok ? 'Copiado ✓' : 'Não deu'; setTimeout(() => { b.textContent = 'Copiar'; }, 1600);
  }

  // ─── pointer: tap to add, drag a point to move it, hover to preview (mouse) ───
  let down = null, drag = null, nTouch = 0, hoverXY = null;
  const isMap = (e) => e.target === canvas;
  function handleAt(x, y, touch) {
    const R = touch ? 24 : 11, sc = {};
    let best = -1, bd = R;
    pts.forEach((q, i) => { toScreen(q.p, sc); const d = Math.hypot(sc.x - x, sc.y - y); if (sc.ok && d < bd) { bd = d; best = i; } });
    return best;
  }
  addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') nTouch++;
    if (!on || !isMap(e) || blocked()) return;
    const touch = e.pointerType === 'touch';
    const i = nTouch <= 1 && (e.pointerType !== 'mouse' || e.button === 0) ? handleAt(e.clientX, e.clientY, touch) : -1;
    if (i >= 0 && mode !== 'h') {   // grab a point: the map stays still
      drag = { i, id: e.pointerId, moved: false, x: e.clientX, y: e.clientY };
      e.stopPropagation(); e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      return;
    }
    down = { x: e.clientX, y: e.clientY, t: e.timeStamp, multi: nTouch > 1 };
    if (nTouch > 1) down = null;
  }, true);
  addEventListener('pointermove', (e) => {
    if (drag && e.pointerId === drag.id) {
      e.stopPropagation();
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 3) return;
      drag.moved = true;
      // a finger hides what it drags: aim a little above it
      const oy = e.pointerType === 'touch' ? -36 : 0;
      const h = hit(e.clientX, e.clientY + oy, e.pointerType === 'touch', drag.i);
      if (h) { pts[drag.i].p.copy(h.p); pts[drag.i].kind = h.kind; hover = { ...h, sx: e.clientX, sy: e.clientY + oy, drag: true }; draw(); render(); }
      return;
    }
    if (!on || e.pointerType !== 'mouse') return;
    if (e.buttons || !isMap(e)) { if (hover) { hover = null; draw(); } return; }
    hoverXY = [e.clientX, e.clientY];
  }, true);
  const lift = (e) => {
    if (e.pointerType === 'touch') nTouch = Math.max(0, nTouch - 1);
    if (drag && e.pointerId === drag.id) {
      e.stopPropagation();
      const { moved, i } = drag; drag = null; hover = null;
      claimTap('measure');
      if (moved) changed();
      else if (!done && mode === 'a' && i === 0 && pts.length >= 3) { done = true; changed(); }   // a tap on the first corner closes the area
      else if (!done && mode === 'd' && i === pts.length - 1 && pts.length >= 2) finish();        // on the last point ends the path
      else draw();
      return true;
    }
    return false;
  };
  addEventListener('pointerup', (e) => {
    if (lift(e) || !on || !down || !isMap(e) || blocked()) { down = null; return; }
    const d = down; down = null;
    if (d.multi || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || e.timeStamp - d.t > 600) return;
    claimTap('measure');   // nothing else answers this tap (src/pick.js): no landmark card, no vehicle to follow
    const h = hit(e.clientX, e.clientY, e.pointerType === 'touch');
    if (h) add(h);
  }, true);
  addEventListener('pointercancel', (e) => { lift(e); down = null; }, true);
  canvas.addEventListener('pointerleave', () => { hoverXY = null; if (hover) { hover = null; draw(); } });
  canvas.addEventListener('dblclick', (e) => { if (on) { e.preventDefault(); finish(); } });
  addEventListener('keydown', (e) => {
    if (!on || e.target.closest?.('input, textarea, [contenteditable]')) return;
    if (e.key === 'Escape') { if (pts.length || heights.length) clear(); else layer?.setOn(false); }
    else if (e.key === 'Backspace' || e.key === 'Delete' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); undo(); }
    else if (e.key === 'Enter') finish();
    else if (e.key === 'c' && (e.ctrlKey || e.metaKey) && !getSelection()?.toString()) { e.preventDefault(); copy(); }
  });

  // ─── frame loop while open: hover picking (one per frame), redraw when the view moves, BVHs warmed in the background ───
  const lastM = new Float32Array(17);
  let raf = 0;
  function tick() {
    raf = on ? requestAnimationFrame(tick) : 0;
    if (!on) return;
    refresh();
    if (hoverXY && !drag) {
      const [x, y] = hoverXY; hoverXY = null;
      const h = blocked() ? null : hit(x, y, false);
      hover = h ? { ...h, sx: x, sy: y } : null;
      canvas.style.cursor = h ? 'crosshair' : '';
      draw(); return;
    }
    const m = camera.matrixWorld.elements, P = camera.projectionMatrix.elements;
    let same = lastM[16] === innerWidth * 10000 + innerHeight;
    for (let i = 0; i < 16; i++) if (lastM[i] !== m[i] + P[i] * 1e-3) { same = false; lastM[i] = m[i] + P[i] * 1e-3; }
    lastM[16] = innerWidth * 10000 + innerHeight;
    if (!same) { if (hover && !drag) hover = null; draw(); }
    else warm();
    // ground that was not loaded when the profile was taken: take it again
    if (profGaps && performance.now() - profT > 2500) { buildProfile(); render(); }
  }

  let nestAt = '';
  function nest(v) {
    if (v === nestAt) return;
    nestAt = v; document.documentElement.style.setProperty('--ms-top', v);
    dispatchEvent(new Event('alf:resit'));
  }
  function setOn(v) {
    on = v;
    document.body.classList.toggle('measuring', v);
    if (!v) { nestAt = ''; dispatchEvent(new Event('alf:resit')); }
    panel.hidden = layerEl.hidden = !v;
    if (v) { refresh(true); render(); if (!raf) raf = requestAnimationFrame(tick); }
    else { hover = null; scrub = null; canvas.style.cursor = ''; draw(); }
    syncUrl();
    invalidate();
  }

  // set a whole measurement from lat/lon (the assistant, checks): distance and area points sit on the ground, heights on what stands there
  function place(kind, list) {
    const m = { distance: 'd', area: 'a', height: 'h' }[kind] || kind;
    if (!MODES[m]) return { error: `unknown kind ${kind}` };
    refresh(true);
    const P = [];
    for (const q of list || []) {
      if (!Number.isFinite(q?.lat) || !Number.isFinite(q?.lon)) return { error: 'every point needs lat and lon' };
      const p = fromLL(q.lat, q.lon, 0);
      if (Math.abs(p.x) > 60000 || Math.abs(p.z) > 60000) return { error: `point ${q.lat},${q.lon} is outside the 3D map` };
      const g = probe(p.x, p.z, true) ?? groundAt?.(p.x, -p.z), s = probe(p.x, p.z, false);
      if (g == null && s == null) return { error: `the map is not loaded at ${q.lat},${q.lon} yet` };
      const G = Math.max(g ?? s, waterY);   // on the river: its surface
      P.push({ p, g: G, s: Math.max(s ?? G, G) });
    }
    if (m === 'h' ? P.length < 1 : P.length < (m === 'a' ? 3 : 2)) return { error: m === 'a' ? 'an area needs 3+ points' : m === 'd' ? 'a distance needs 2+ points' : 'give a point' };
    mode = m; pts = []; heights = []; scrub = null; done = m !== 'd' || P.length >= 2;
    if (m === 'h') for (const q of P) { const building = q.s - q.g > 2; heights.push({ top: building ? q.s : q.g, base: q.g, ground: !building, foot: q.p.clone().setY(q.g), top3: q.p.clone().setY(building ? q.s : q.g) }); }
    else for (const q of P) pts.push({ p: q.p.clone().setY(q.g), kind: 'ground' });
    if (!on) layer.setOn(true);
    changed();
    return summary();
  }
  // the measurement as small JSON
  function summary() {
    const r = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d, geoP = (p) => { const [la, lo] = toLL(p); return { lat: r(la, 6), lon: r(lo, 6), alt_m: r(p.y) }; };
    const src = 'iLisboa 3D model: DGT 2024 LiDAR building heights and terrain (Copernicus DEM where no LiDAR); altitudes ≈ metres above mean sea level';
    if (mode === 'h') return { kind: 'height', unit: 'm', results: heights.map((H) => ({ ...geoP(H.foot), building: !H.ground, height_m: H.ground ? 0 : r(H.top - H.base), top_alt_m: r(H.top), base_alt_m: r(H.base) })), source: src };
    const st = stats();
    if (mode === 'a') return { kind: 'area', area_m2: Math.round(st.area), area_ha: r(st.area / 1e4, 2), perimeter_m: r(st.per), points: pts.map((q) => geoP(q.p)), source: src };
    const a = pts[0].p, b = pts[pts.length - 1].p;
    return { kind: 'distance', straight_3d_m: r(st.d3), horizontal_m: r(st.dh), along_ground_m: profile ? r(profile.ground) : null, rise_m: r(b.y - a.y),
      climb_m: profile ? r(profile.up) : null, descent_m: profile ? r(profile.down) : null, mean_slope_pct: st.dh > 0.5 ? r(((b.y - a.y) / st.dh) * 100) : null,
      max_ground_slope_pct: profile ? r(Math.abs(profile.maxG) * 100) : null, lowest_m: profile ? r(profile.lo) : null, highest_m: profile ? r(profile.hi) : null,
      points: pts.map((q) => geoP(q.p)), source: src };
  }

  layer = registerLayer({
    id: 'medir', label: 'Medir', group: 'analysis', icon: ICON, set: setOn, exclusive: 'tap-tool',   // one tap tool at a time (Medir · Alcance · Linha de vista)
    about: 'Measuring tool on the 3D city: distances (straight, horizontal, along the ground), rise/fall and slopes with an elevation profile, plan areas and perimeters, building heights. Taps snap to the drawn LiDAR-height buildings and terrain.',
    ask: [{
      name: 'measure_on_map', label: ['a medir no mapa 3D', 'measuring on the 3D map'],
      description: 'Measure on the 3D city model and draw the measurement on screen for the user (opens the Medir tool). kind "distance": 2+ points along a path → straight 3D, horizontal and along-the-ground length, rise, climb/descent, mean and max ground slope (good for "how steep is this street", "how far from A to B as the crow flies"). kind "area": 3+ corners → plan area and perimeter. kind "height": 1+ points → height of the building standing there (LiDAR) and ground/top altitudes; a point on open ground returns its altitude. Give lat/lon you are confident of (landmarks, street ends); points are snapped onto the model.',
      input_schema: { type: 'object', properties: {
        kind: { type: 'string', enum: ['distance', 'area', 'height'] },
        points: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' } }, required: ['lat', 'lon'] } },
      }, required: ['kind', 'points'] },
      run: ({ kind, points }) => { try { return place(kind, points); } catch (e) { return { error: String(e?.message || e) }; } },
    }],
    status: () => {
      if (mode === 'h') { const H = heights[heights.length - 1]; return H ? (H.ground ? `${nf(H.top, 0)} m alt.` : `${nf(H.top - H.base, 1)} m`) : MODES.h; }
      const st = stats();
      if (mode === 'a') return st && pts.length >= 3 ? areaS(st.area) : MODES.a;
      return pts.length >= 2 ? lenS(st.d3) : MODES.d;
    },
  });

  // a shared link: ?medir=d:lat,lon,alt;…  (a: area, a! closed, h: heights lat,lon,base,top[,g])
  const shared = new URLSearchParams(location.search).get('medir');
  if (shared) {
    const m = /^([dah])(!?):(.+)$/.exec(shared);
    if (m) {
      mode = m[1]; done = !!m[2];
      for (const s of m[3].split(';')) {
        const v = s.split(',');
        if (mode === 'h') {
          const [la, lo, base, top] = v.map(Number); if (![la, lo, base, top].every(Number.isFinite)) continue;
          const foot = fromLL(la, lo, base); heights.push({ base, top, ground: v[4] === 'g', foot, top3: foot.clone().setY(top) });
        } else {
          const [la, lo, h] = v.map(Number); if ([la, lo, h].every(Number.isFinite)) pts.push({ p: fromLL(la, lo, h), kind: 'point' });
        }
      }
      profGaps = true; profT = -1e9;   // the profile waits for the ground to stream in
      layer.setOn(true);
    }
  }

  const api = {
    get on() { return on; }, get mode() { return mode; }, get points() { return pts.map((q) => q.p.clone()); }, get heights() { return heights; },
    get profile() { return profile; }, stats, hit, place, summary, setMode, clear, undo, finish, text, link,
    open: () => layer.setOn(true), close: () => layer.setOn(false),
    // for checks: add a point under a screen position, or at lat/lon (snapped onto the surface below)
    tap: (x, y) => { const h = hit(x, y); if (h) add(h); return h; },
    at: (lat, lon) => { const p = fromLL(lat, lon, 0); const y = probe(p.x, p.z, false); if (y == null) return null; p.y = y; add({ p, n: new THREE.Vector3(0, 1, 0), kind: 'roof', on: 'roof', building: y - (probe(p.x, p.z, true) ?? y) > 2 }); return p; },
    exclude: (e) => !!drag || (on && e.target === canvas && mode !== 'h' && handleAt(e.clientX, e.clientY, e.pointerType === 'touch') >= 0),
  };
  return api;
}
