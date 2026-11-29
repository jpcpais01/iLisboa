// Infraestrutura: the region's critical infrastructure on the 3D map, from OpenStreetMap (pipeline/infra/build.mjs):
//  · the power grid: every line ≥ 30 kV as real pylons and sagging wires near the camera (map bands further out, cables
//    dashed), every substation and power plant as a pin coloured by voltage;
//  · what hangs off it: water works, pumping stations and reservoirs, telecom masts, exchanges and data centres, fuel
//    depots and stations, hospitals, fire and ambulance stations.
// Tap anything for its card: what it is, what feeds it (and whether that is a single point of failure), what depends on
// it, drawn as live dependency arcs on the map, with the area it serves lit up. "Simular falha" hands it to the
// cascade simulator (src/infra/sim.js).
import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { registerLayer, geo } from '../layers/registry.js';
import { createOverlay } from '../layers/overlay.js';
import { createLabels } from '../layers/labels.js';
import { createBeacons } from '../live/beacons.js';
import { buildRibbons, drape, ribbonMaterial, setLineColor } from '../live/ribbons.js';
import { claimTap } from '../pick.js';
import { prepare, energise, parseSvc, feeds, BACKUP, LABEL, SUBKIND, CAT, cellOf } from './model.js';
import { createSim } from './sim.js';
import './infra.css';

export const KV_COL = (kv) => (kv >= 400 ? '#e0362c' : kv >= 220 ? '#f07d16' : kv >= 150 ? '#b04fd8' : kv >= 60 ? '#1f7fd6' : '#16a37f');
export const CAT_COL = { p: '#1f7fd6', w: '#17a2c4', t: '#7b55d6', f: '#e09a00', h: '#e5356f', e: '#d23a26', a: '#56677a' };
const PYLON_H = (kv) => (kv >= 400 ? 52 : kv >= 220 ? 42 : kv >= 150 ? 36 : kv >= 60 ? 25 : 15);
const ICON = '<path d="M13 2.5 5.5 13.5h5.5L9.5 21.5 18.5 9.5H13z"/>';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const fmtN = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} M` : n >= 1e4 ? `${Math.round(n / 1e3)} mil` : n >= 1000 ? `${(n / 1e3).toFixed(1).replace('.', ',')} mil` : String(Math.round(n)));
const CHIPS = [['p', 'Energia'], ['w', 'Água'], ['t', 'Telecom'], ['f', 'Combustível'], ['h', 'Saúde e socorro']];

export function initInfra({ scene, camera, controls, canvas, live, mobile = false, invalidate = () => {}, night }) {
  const ground = live.ground;
  const group = new THREE.Group(); group.visible = false; group.name = 'infra'; scene.add(group);
  let on = false, d = null, M = null, svc = null, loading = null, err = '';
  let cats; try { cats = new Set(JSON.parse(localStorage.getItem('ilisboa.infra.cats') || 'null') || ['p', 'w', 't', 'f', 'h']); } catch { cats = new Set(['p', 'w', 't', 'f', 'h']); }
  let selected = null;   // { type: 'sub' | 'asset' | 'plant', i }
  let impact = null;     // set by the simulator: { failed:{subs,groups}, on, assets: Map(i → state), dead groups, ... }

  // ─── data ───
  function load() {
    return (loading ||= Promise.all([
      fetch('/infra/infra.json').then((r) => { if (!r.ok) throw new Error(`infra.json ${r.status}`); return r.json(); }),
      fetch('/infra/svc.bin').then((r) => r.arrayBuffer()),
    ]).then(([j, b]) => {
      d = j; M = prepare(d); svc = parseSvc(b);
      d.base = energise(M);
      buildLines(); buildPylonIndex();
      ov = createOverlay([svc.x0, svc.y0, svc.x0 + svc.W * svc.cell, svc.y0 + svc.H * svc.cell], svc.W, svc.H);
      placedAt.set(1e9, 0, 0); handle?.refresh(); invalidate();
      return d;
    }).catch((e) => { err = String(e.message || e); console.warn('infra', e); loading = null; handle?.refresh(); throw e; }));
  }

  // ─── lines as map bands (every line, any distance) ───
  let bands = null, bandsCable = null, bandV = -1;
  const bandMat = ribbonMaterial({ px: 1.5, minW: 0.7, opacity: 0.85, casing: 0.6 }), cableMat = ribbonMaterial({ px: 1.3, minW: 0.6, dash: 3, opacity: 0.75, casing: 0.7 });
  bandMat.depthTest = cableMat.depthTest = true;
  let bandIx = [];   // line index → [mesh, local line index]
  function buildLines() {
    const oh = [], cb = [];
    bandIx = d.lines.map((L) => {
      const pts = []; for (let i = 0; i < L.p.length; i += 2) pts.push([L.p[i], L.p[i + 1]]);
      const c = new THREE.Color(KV_COL(L.kv));
      const arr = L.c ? cb : oh; arr.push({ pts, color: c.toArray(), w: L.kv >= 150 ? 1.1 : 0.8 });
      return [L.c ? 1 : 0, arr.length - 1];
    });
    bands = new THREE.Mesh(buildRibbons(oh), bandMat); bandsCable = new THREE.Mesh(buildRibbons(cb), cableMat);
    for (const m of [bands, bandsCable]) { m.frustumCulled = false; m.renderOrder = 6; group.add(m); }
    bandV = -1;
  }
  function recolourLines() {
    if (!bands) return;
    d.lines.forEach((L, li) => {
      const [k, j] = bandIx[li], g = (k ? bandsCable : bands).geometry;
      let c = new THREE.Color(KV_COL(L.kv));
      if (impact) {
        if (impact.failedGroups?.has(L.g)) c = new THREE.Color('#111');
        else if (L.g >= 0 && !impact.gOn[L.g]) c = new THREE.Color('#8b8f96');
      } else if (highlight.groups.size && highlight.groups.has(L.g)) c = c.clone().lerp(new THREE.Color('#fff'), 0.35);
      else if (highlight.groups.size) c = c.clone().lerp(new THREE.Color('#9aa0a8'), 0.55);
      setLineColor(g, j, c.r, c.g, c.b);
    });
    bands.geometry.attributes.aColor.needsUpdate = true; bandsCable.geometry.attributes.aColor.needsUpdate = true;
  }

  // ─── pylons and wires, near the camera ───
  let pyl = [];   // { x, y, kv, ux, uy (along the line), li, k (vertex index) }
  function buildPylonIndex() {
    pyl = [];
    // a line's end vertices are towers too (OSM splits lines at towers), except where it ends inside a substation
    const SC = 300, sg = new Map();
    for (const s of d.subs) { const k = `${Math.floor(s.x / SC)},${Math.floor(s.y / SC)}`; (sg.get(k) || sg.set(k, []).get(k)).push(s); }
    const inSub = (x, y) => { const cx = Math.floor(x / SC), cy = Math.floor(y / SC); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of sg.get(`${cx + i},${cy + j}`) || []) if (Math.hypot(s.x - x, s.y - y) < s.r + 25) return true; return false; };
    const seenT = new Set();
    d.lines.forEach((L, li) => {
      if (L.c) return;
      const n = L.p.length / 2;
      for (let k = 0; k < n; k++) {
        const x = L.p[k * 2], y = L.p[k * 2 + 1];
        const tk = `${x},${y}`, endV = k === 0 || k === n - 1;
        if (endV && (seenT.has(tk) || inSub(x, y))) { pyl.push({ x, y, kv: L.kv, ux: 1, uy: 0, li, k, end: true }); continue; }
        seenT.add(tk);
        const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1);
        let ux = L.p[b * 2] - L.p[a * 2], uy = L.p[b * 2 + 1] - L.p[a * 2 + 1]; const l = Math.hypot(ux, uy) || 1; ux /= l; uy /= l;
        pyl.push({ x, y, kv: L.kv, ux, uy, li, k, end: false });
      }
    });
  }
  const steel = new THREE.MeshStandardMaterial({ color: 0x9aa1a6, roughness: 0.55, metalness: 0.55 });
  const NEAR_N = mobile ? 500 : 1400, FAR_N = mobile ? 1500 : 4000;
  const pylNear = new THREE.InstancedMesh(pylonGeometry(true), steel, NEAR_N), pylFar = new THREE.InstancedMesh(pylonGeometry(false), steel, FAR_N);
  for (const m of [pylNear, pylFar]) { m.count = 0; m.frustumCulled = false; m.castShadow = !mobile; m.receiveShadow = true; group.add(m); }
  const wireGeo = new THREE.BufferGeometry(), WMAX = mobile ? 60000 : 200000;
  wireGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(WMAX * 3), 3).setUsage(THREE.DynamicDrawUsage));
  const wireMat = new THREE.LineBasicMaterial({ color: 0x3d4247, transparent: true, opacity: 0.85 });
  const wires = new THREE.LineSegments(wireGeo, wireMat); wires.frustumCulled = false; group.add(wires);
  const placedAt = new THREE.Vector3(1e9, 0, 0); let placedV = -1;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pv = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  function placePylons() {
    const cx = camera.position.x, cy = -camera.position.z, h = Math.max(0, camera.position.y - (ground.at(cx, cy) || 0));
    const R = Math.min(mobile ? 3000 : 5000, 900 + h * 3), RN = Math.min(900, 250 + h * 1.5);
    let nN = 0, nF = 0, nw = 0;
    const pos = wireGeo.attributes.position.array;
    const att = new Map();   // pylon index → its wire attach points (world)
    for (let i = 0; i < pyl.length; i++) {
      const p = pyl[i], dd = Math.hypot(p.x - cx, p.y - cy);
      if (dd > R) continue;
      const z = ground.at(p.x, p.y); if (!(z > -50)) continue;
      if (p.end) {   // into a substation (a gantry ~ 0.4 H) or onto a tower another way already drew: wires only
        const H = PYLON_H(p.kv) * 0.45, px = -pyl[i + (pyl[i + 1]?.li === p.li ? 1 : -1)]?.uy || 0, py = pyl[i + (pyl[i + 1]?.li === p.li ? 1 : -1)]?.ux || 1, w = H * 0.5;
        att.set(i, [[p.x + px * w, p.y + py * w, z + H], [p.x - px * w, p.y - py * w, z + H], [p.x + px * w * 0.75, p.y + py * w * 0.75, z + H * 1.15], [p.x, p.y, z + H * 1.3]]);
        continue;
      }
      const H = PYLON_H(p.kv), ang = Math.atan2(p.uy, p.ux);
      q.setFromAxisAngle(UP, ang); sc.set(H, H, H); pv.set(p.x, z - 0.3, -p.y);
      m4.compose(pv, q, sc);
      if (dd < RN && nN < NEAR_N) pylNear.setMatrixAt(nN++, m4); else if (nF < FAR_N) pylFar.setMatrixAt(nF++, m4); else continue;
      // conductors hang from the crossarm tips, perpendicular to the line; an earth wire on top
      const px = -p.uy, py = p.ux, w = H * 0.24;
      att.set(i, [[p.x + px * w, p.y + py * w, z + H * 0.72], [p.x - px * w, p.y - py * w, z + H * 0.72], [p.x + px * w * 0.75, p.y + py * w * 0.75, z + H * 0.86], [p.x, p.y, z + H * 1.0]]);
    }
    // spans between consecutive placed pylons of the same line
    const SEG = 8;
    for (let i = 1; i < pyl.length && nw + SEG * 8 * 2 < WMAX; i++) {
      const A = att.get(i - 1), B = att.get(i);
      if (!A || !B || pyl[i].li !== pyl[i - 1].li) continue;
      const span = Math.hypot(pyl[i].x - pyl[i - 1].x, pyl[i].y - pyl[i - 1].y), sag = Math.min(PYLON_H(pyl[i].kv) * 0.35, (span * span) / 9000);
      for (let c = 0; c < 4; c++) {
        const a = A[c], b = B[c], s = c === 3 ? sag * 0.8 : sag;
        for (let k = 0; k < SEG; k++) {
          for (const t of [k / SEG, (k + 1) / SEG]) {
            const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, zz = a[2] + (b[2] - a[2]) * t - 4 * s * t * (1 - t);
            pos[nw * 3] = x; pos[nw * 3 + 1] = zz; pos[nw * 3 + 2] = -y; nw++;
          }
        }
      }
    }
    pylNear.count = nN; pylFar.count = nF; pylNear.instanceMatrix.needsUpdate = pylFar.instanceMatrix.needsUpdate = true;
    wireGeo.setDrawRange(0, nw); wireGeo.attributes.position.needsUpdate = true;
    wireGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, 0, -cy), R + 100);
    placedAt.copy(camera.position); placedV = ground.version;
  }

  // ─── pins ───
  const pinsBig = createBeacons(1200, { size: 13, lift: 8 }), pinsSmall = createBeacons(4000, { size: 8, lift: 4 });
  group.add(pinsBig.obj, pinsSmall.obj);
  const labels = createLabels(camera, canvas, 'inf');
  let vis = [];   // pickable: { type, i, x, y, z }
  const C = (h) => new THREE.Color(h);
  const COL = { dark: C('#6f747c'), fail: C('#111111'), backup: C('#f2b705'), down: C('#e02424'), sel: C('#ffffff') };
  function subCol(s) { return C(s.k === 'R' ? '#7a5a3a' : s.k === 'I' ? '#5f6b78' : KV_COL(s.kv[0] || 30)); }
  function pinState(type, i) {
    if (!impact) return null;
    if (type === 'sub') return impact.failedSubs.has(i) ? 'fail' : M.baseOn[i] && !impact.on[i] ? 'dark' : null;
    if (type === 'asset') { const s = impact.assets.get(i); return s ? s.state : null; }
    return null;
  }
  function placePins() {
    pinsBig.begin(); pinsSmall.begin(); vis = [];
    const cx = camera.position.x, cy = -camera.position.z, h = Math.max(0, camera.position.y - (ground.at(cx, cy) || 0));
    // high up, only the big things keep their pins (a city-wide view of 3,000 dots says nothing)
    const reach = (base, big) => (big ? base * Math.max(1, h / 1500) : base);
    const push = (type, i, x, y, col, big, maxD, size = 1) => {
      const dd = Math.hypot(x - cx, y - cy);
      const st = pinState(type, i), sel = selected && selected.type === type && selected.i === i;
      if (dd > maxD && !st && !sel && !(highlight.pins.has(type + i))) return;
      const z = ground.at(x, y); if (!(z > -50)) return;
      const c = sel ? COL.sel : st ? COL[st] : col;
      (big ? pinsBig : pinsSmall).push(x, z + (big ? 6 : 3), -y, c, sel ? 1.35 * size : size);
      vis.push({ type, i, x, y, z: z + (big ? 14 : 7) });
    };
    if (cats.has('p')) {
      d.subs.forEach((s, i) => { if (s.k === 'X' && !s.n) return; const big = s.k === 'T' || s.p; push('sub', i, s.x, s.y, subCol(s), big, reach(s.k === 'T' ? 60000 : s.p ? 9000 : 5000, s.k === 'T'), s.k === 'T' ? 1.25 : 1); });
      d.plants.forEach((p, i) => push('plant', i, p.x, p.y, C('#5fb84a'), p.mw >= 20, reach(p.mw >= 20 ? 20000 : 5000, p.mw >= 20)));
    }
    d.assets.forEach((a, i) => {
      if (!cats.has(a.k === 'e' ? 'h' : a.k === 'a' ? 'p' : a.k)) return;
      const big = a.s === 'urg' || a.s === 'dc' || a.s === 'ix' || a.s === 'cls' || a.s === 'eta' || a.s === 'depot' || a.s === 'tanks' || a.s === 'airport';
      const maxD = a.s === 'mast' ? 2500 : a.s === 'station' ? 1800 : a.s === 'res' || a.s === 'tower' ? 3500 : big ? 12000 : 6000;
      push('asset', i, a.x, a.y, C(CAT_COL[a.k]), big, reach(maxD, big));
    });
    pinsBig.end(); pinsSmall.end();
    // names on the big transmission substations and on whatever is selected or failed
    const L = [];
    d.subs.forEach((s, i) => { if ((s.k === 'T' && cats.has('p')) || (selected?.type === 'sub' && selected.i === i) || impact?.failedSubs.has(i)) { const z = ground.at(s.x, s.y); if (z > -50) L.push({ x: s.x, y: s.y, z: z + 34, html: esc(shortName(s.n) || 'Subestação'), maxD: s.k === 'T' ? 30000 : 9000, cls: impact?.failedSubs.has(i) ? 'fail' : '' }); } });
    labels.set(L); labels.show(on);
  }
  const shortName = (n) => String(n || '').replace(/^Subestação (de |da |do |dos |das )?/i, '').replace(/^Posto de (Corte|Seccionamento) (de |da |do )?/i, 'PC ');

  // ─── dependency arcs: animated flow from supplier to consumer ───
  const arcMat = new LineMaterial({ linewidth: mobile ? 2.2 : 2.6, vertexColors: true, dashed: true, dashSize: 26, gapSize: 16, transparent: true, opacity: 0.95, depthTest: false, worldUnits: false });
  arcMat.defines.USE_DASH = '';
  const arcs = new LineSegments2(new LineSegmentsGeometry(), arcMat); arcs.frustumCulled = false; arcs.renderOrder = 14; arcs.visible = false; group.add(arcs);
  const highlight = { groups: new Set(), pins: new Set(), area: -1 };
  function setArcs(list) {   // [{ a:[x,y], b:[x,y], col }]
    if (!list.length) { arcs.visible = false; return; }
    const P = [], Cc = [];
    for (const { a, b, col } of list) {
      const za = (ground.at(a[0], a[1]) || 0) + 18, zb = (ground.at(b[0], b[1]) || 0) + 12, D = Math.hypot(b[0] - a[0], b[1] - a[1]), lift = Math.min(700, 25 + D * 0.12);
      const c = new THREE.Color(col), N = 28;
      let prev = null;
      for (let k = 0; k <= N; k++) {
        const t = k / N, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, z = za + (zb - za) * t + lift * 4 * t * (1 - t);
        if (prev) { P.push(...prev, x, z, -y); Cc.push(c.r, c.g, c.b, c.r, c.g, c.b); }
        prev = [x, z, -y];
      }
    }
    const g = new LineSegmentsGeometry(); g.setPositions(P); g.setColors(Cc);
    arcs.geometry.dispose(); arcs.geometry = g; arcs.computeLineDistances(); arcs.visible = true;
  }

  // ─── the overlay (service area of the selection; the simulator's blackout and response delays) ───
  let ov = null;
  const OWNER = 'infra';
  function paintOverlay() {
    if (!ov) return;
    const D = ov.data, a = svc.a, sel = highlight.area;
    let any = false;
    for (let c = 0; c < a.length; c++) {
      const r = impact?.dark?.[c] ? 255 : 0, g = impact?.delay ? impact.delay[c] : 0, b = !impact && sel >= 0 && a[c] === sel ? 255 : 0;
      D[c * 4] = r; D[c * 4 + 1] = g; D[c * 4 + 2] = b; D[c * 4 + 3] = 255;
      if (r || g || b) any = true;
    }
    ov.upload();
    if (any && on) ov.show(OWNER, { k: 1, mode: 5 }); else ov.hide(OWNER);
  }

  // ─── graph questions for the card ───
  function upstream(s) {   // the substations and groups feeding s: neighbours that are live without s
    const out = [];
    for (const gi of M.adj[s]) { const g = d.groups[gi]; out.push({ gi, kv: g.kv, cable: !!g.c, entry: !!g.e, len: g.len, subs: g.s.filter((t) => t !== s) }); }
    for (const [t, k] of M.inf[s]) out.push({ inf: k, subs: [t], kv: d.subs[t].kv[0] });
    return out;
  }
  const spofCache = new Map();
  function spof(s) {   // the single points of failure upstream of s: elements whose loss alone darkens it
    if (spofCache.has(s)) return spofCache.get(s);
    const res = [];
    if (d.base.on[s]) {
      for (let t = 0; t < d.subs.length; t++) if (t !== s && d.base.on[t] && !energise(M, { subs: new Set([t]) }).on[s]) res.push({ sub: t });
      for (const gi of M.adj[s]) if (!energise(M, { groups: new Set([gi]) }).on[s]) res.push({ group: gi });
    }
    spofCache.set(s, res); return res;
  }
  function dependents(s) {   // assets whose supply is s (its service area, or its own fence)
    const out = [];
    const pi = M.primIx.get(s);
    d.assets.forEach((a, i) => { if (a.sub === s) out.push(i); else if (pi != null) { const c = cellOf(svc, a.x, a.y); if (c >= 0 && svc.a[c] === pi) out.push(i); } });
    return out;
  }
  function downstream(s) {   // substations that go dark if s fails
    const r = energise(M, { subs: new Set([s]) }); const out = [];
    d.subs.forEach((t, i) => { if (i !== s && t.on && !r.on[i]) out.push(i); });
    return out;
  }

  // ─── card ───
  const card = document.createElement('div'); card.className = 'inf-card'; card.hidden = true; document.body.appendChild(card);
  function rowsHtml(rows) { return rows.map(([k, v, cls]) => `<div class="${cls || ''}"><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join(''); }
  function select(sel, { fly = false } = {}) {
    selected = sel; highlight.groups.clear(); highlight.pins.clear(); highlight.area = -1;
    if (!sel) { card.hidden = true; setArcs([]); recolourLines(); paintOverlay(); placePins(); invalidate(); return; }
    let title = '', sub = '', rows = [], arcsL = [], note = '';
    if (sel.type === 'sub') {
      const s = d.subs[sel.i], kvs = s.kv.length ? s.kv.join(' / ') + ' kV' : '';
      title = s.n || 'Subestação'; sub = `${SUBKIND[s.k] || 'Subestação'}${kvs ? ' · ' + kvs : ''}${s.op ? ' · ' + esc(s.op) : ''}`;
      const up = upstream(sel.i), sp = spof(sel.i), dn = downstream(sel.i), dep = dependents(sel.i);
      if (s.p) { rows.push(['Abastece (est.)', `${fmtN(s.pop)} residentes`]); highlight.area = M.primIx.get(sel.i); }
      const nf = feeds(M, sel.i);
      rows.push(['Alimentação', !M.baseOn[sel.i] ? 'sem ligação conhecida' : `${nf} ${nf === 1 ? 'ligação' : 'ligações'}${up.some((u) => u.inf != null) ? ' (inclui ligações inferidas)' : ''}`]);
      rows.push(['Ponto único de falha', sp.length ? sp.slice(0, 3).map((x) => (x.sub != null ? esc(shortName(d.subs[x.sub].n) || 'subestação') : `linha ${d.groups[x.group].kv} kV`)).join(', ') + (sp.length > 3 ? ` +${sp.length - 3}` : '') : 'nenhum: aguenta a perda de qualquer elemento (N-1)', sp.length ? 'warn' : 'ok']);
      if (dn.length) rows.push(['Se falhar, apaga também', dn.slice(0, 4).map((t) => esc(shortName(d.subs[t].n) || 'subestação')).join(', ') + (dn.length > 4 ? ` +${dn.length - 4}` : '')]);
      const byCat = {}; for (const i of dep) { const a = d.assets[i]; byCat[a.s] = (byCat[a.s] || 0) + 1; }
      const depTxt = Object.entries(byCat).sort((a, b) => (BACKUP[a[0]] ?? 0) - (BACKUP[b[0]] ?? 0)).map(([k, n]) => `${n} × ${esc(LABEL[k] || k)}`).join(' · ');
      if (depTxt) rows.push(['Dependem dela', depTxt]);
      // arcs: feeders → this (blue), this → what depends on it (orange)
      for (const u of up) for (const t of u.subs.slice(0, 6)) arcsL.push({ a: [d.subs[t].x, d.subs[t].y], b: [s.x, s.y], col: u.inf != null ? '#8fb7ff' : '#4aa3ff' });
      for (const u of up) if (u.gi != null) highlight.groups.add(u.gi);
      const crit = dep.filter((i) => !['station', 'mast', 'res', 'tower'].includes(d.assets[i].s)).slice(0, 40), masts = dep.filter((i) => d.assets[i].s === 'mast').slice(0, 12);
      for (const i of [...crit, ...masts]) { const a = d.assets[i]; arcsL.push({ a: [s.x, s.y], b: [a.x, a.y], col: CAT_COL[a.k] }); highlight.pins.add('asset' + i); }
      for (const t of dn) arcsL.push({ a: [s.x, s.y], b: [d.subs[t].x, d.subs[t].y], col: '#ff7a45' });
      if (up.some((u) => u.inf != null)) note = 'Ligações tracejadas são inferidas: o OSM não tem todos os cabos subterrâneos de 60 kV; assumimos duas alimentações (N-1) a partir das subestações mais próximas com essa tensão.';
    } else if (sel.type === 'plant') {
      const p = d.plants[sel.i]; title = p.name || 'Central'; sub = `Central ${({ solar: 'solar', wind: 'eólica', gas: 'a gás', biogas: 'a biogás', biomass: 'a biomassa', waste: 'de resíduos' })[p.src] || ''} · ${String(p.mw).replace('.', ',')} MW${p.op ? ' · ' + esc(p.op) : ''}`;
      rows.push(['Papel na rede', 'Injeta na rede; sem a rede, dispara (não abastece a cidade em ilha)']);
      if (p.sub >= 0) { rows.push(['Ligada a', esc(d.subs[p.sub].n || 'subestação')]); arcsL.push({ a: [p.x, p.y], b: [d.subs[p.sub].x, d.subs[p.sub].y], col: '#5fb84a' }); }
    } else {
      const a = d.assets[sel.i]; title = a.name || LABEL[a.s] || 'Infraestrutura'; sub = `${esc(LABEL[a.s] || a.s)}${a.op ? ' · ' + esc(a.op) : ''}`;
      if (a.sub >= 0) {
        const s = d.subs[a.sub], own = 'IR'.includes(s.k);
        rows.push(['Energia de', `${esc(s.n || 'subestação')}${own ? ' (rede própria)' : ' (área de serviço estimada)'}`]);
        const sp = spof(a.sub); rows.push(['Ponto único de falha a montante', sp.length ? sp.slice(0, 3).map((x) => (x.sub != null ? esc(shortName(d.subs[x.sub].n)) : `linha ${d.groups[x.group].kv} kV`)).join(', ') : 'nenhum (N-1)', sp.length ? 'warn' : 'ok']);
        arcsL.push({ a: [s.x, s.y], b: [a.x, a.y], col: CAT_COL[a.k] });
        for (const u of upstream(a.sub)) { for (const t of u.subs.slice(0, 4)) arcsL.push({ a: [d.subs[t].x, d.subs[t].y], b: [s.x, s.y], col: '#4aa3ff' }); if (u.gi != null) highlight.groups.add(u.gi); }
        highlight.pins.add('sub' + a.sub);
      }
      const b = BACKUP[a.s] ?? 0;
      rows.push(['Sem rede elétrica', b ? `gerador / baterias, ~${b} h (típico)` : 'para de imediato (sem reserva típica)', b ? '' : 'warn']);
      if (a.s === 'res' || a.s === 'tower') rows.push(['', 'Água por gravidade: as torneiras aguentam enquanto o reservatório tiver água (~12 h); depois, falta pressão nas zonas que ele serve.', 'note']);
      if (a.s === 'mast') rows.push(['', 'Uma estação base aguenta 2–4 h em baterias; depois, buraco de rede móvel à volta.', 'note']);
    }
    card.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">${esc(title)}</b><small>${sub}</small><dl>${rowsHtml(rows)}</dl>`
      + `${note ? `<p class="nt">${esc(note)}</p>` : ''}<div class="acts">${sel.type !== 'plant' ? '<button type="button" class="go fail">⚡ Simular falha</button>' : ''}</div><em>OpenStreetMap · Censos 2021 · modelo iLisboa (estimativa)</em>`;
    card.hidden = false;
    card.querySelector('.x').onclick = () => select(null);
    card.querySelector('.fail')?.addEventListener('click', () => { sim.fail(sel); });
    setArcs(arcsL); recolourLines(); paintOverlay(); placePins();
    if (fly) flyTo(sel.type === 'sub' ? d.subs[sel.i] : sel.type === 'plant' ? d.plants[sel.i] : d.assets[sel.i]);
    invalidate();
  }
  function flyTo(p, dist = 2600) {
    if (!p) return;
    const z = ground.at(p.x, p.y) || 0, t = new THREE.Vector3(p.x, z, -p.y), off = camera.position.clone().sub(controls.target);
    off.setLength(dist); if (off.y < dist * 0.5) off.y = dist * 0.6;
    controls.target.copy(t); camera.position.copy(t).add(off); controls.update?.(); invalidate();
  }

  // ─── taps ───
  const v3 = new THREE.Vector3();
  function pickPin(cx, cy) {
    const r = canvas.getBoundingClientRect(); let best = null, bd = mobile ? 26 : 18;
    for (const p of vis) {
      v3.set(p.x, p.z, -p.y).project(camera); if (v3.z > 1) continue;
      const sx = r.left + ((v3.x + 1) / 2) * r.width, sy = r.top + ((1 - v3.y) / 2) * r.height, dd = Math.hypot(sx - cx, sy - cy);
      if (dd < bd) { bd = dd; best = p; }
    }
    return best;
  }
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function groundHit(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, dd = ray.ray.direction; if (dd.y > -1e-3) return null;
    let hh = 0, t = 0;
    for (let it = 0; it < 5; it++) { t = (hh - o.y) / dd.y; hh = Math.max(0, ground.at(o.x + dd.x * t, -(o.z + dd.z * t))); }
    return [o.x + dd.x * t, -(o.z + dd.z * t)];
  }
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!on || !d || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 450) return;
    const cx = e.clientX, cy = e.clientY;
    // pins win over the live vehicles and landmarks only when one is right under the finger
    const p = pickPin(cx, cy);
    if (p) { claimTap('infra'); e.stopImmediatePropagation?.(); if (sim.picking) sim.fail({ type: p.type, i: p.i }); else select({ type: p.type, i: p.i }); return; }
    if (sim.picking) setTimeout(() => { if (window.__tapClaimed?.()) return; const g = groundHit(cx, cy); if (g) { claimTap('infra'); sim.pickStreet(g[0], g[1]); } }, 0);
  }, true);

  // ─── the simulator ───
  const api = {
    get d() { return d; }, get M() { return M; }, get svc() { return svc; }, load, select, flyTo, shortName, fmtN,
    setImpact(I) { impact = I; recolourLines(); paintOverlay(); placePins(); invalidate(); },
    showArcs: setArcs, ground, camera, controls, canvas, group, live, mobile, invalidate,
    ensureOn: () => { if (!on) handle.setOn(true); },
    get on() { return on; },
  };
  const sim = createSim(api);

  // ─── layer ───
  const legend = document.createElement('div'); legend.className = 'wx-legend inf-legend';
  const drawLegend = () => {
    legend.innerHTML = `<div class="inf-chips">${CHIPS.map(([k, n]) => `<button type="button" data-k="${k}" aria-checked="${cats.has(k)}"><i style="background:${CAT_COL[k === 'h' ? 'h' : k]}"></i>${n}</button>`).join('')}</div>`
      + `<div class="inf-kv">${[[400, '400 kV'], [220, '220'], [150, '150'], [60, '60'], [30, '≤30']].map(([v, t]) => `<span><i style="background:${KV_COL(v)}"></i>${t}</span>`).join('')}<span class="cb"><i></i>cabo</span></div>`
      + `<button type="button" class="inf-sim-open">⚡ Simular falhas em cascata</button><small>OSM · estimativas onde os dados abertos faltam</small>`;
  };
  drawLegend();
  legend.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (b) { e.stopPropagation(); const k = b.dataset.k; cats.has(k) ? cats.delete(k) : cats.add(k); try { localStorage.setItem('ilisboa.infra.cats', JSON.stringify([...cats])); } catch { /* */ } drawLegend(); if (d) placePins(); invalidate(); return; }
    if (e.target.closest('.inf-sim-open')) { e.stopPropagation(); sim.open(); }
  });
  const handle = registerLayer({
    id: 'infra', label: 'Infraestrutura', group: 'analysis', icon: ICON, legend,
    about: 'Critical infrastructure from OpenStreetMap: the power grid (REN/E-Redes substations, lines ≥30 kV as 3D pylons and wires, plants) and what depends on it (water works, pumping stations, reservoirs, telecom masts/exchanges/data centres, fuel depots/stations, hospitals, fire stations), with dependency links and single points of failure; plus a cascade simulator for failures (substations, lines, bridges, tunnels, streets, Metro lines)',
    status: () => (!on ? '' : err ? 'erro a carregar' : !d ? 'a carregar…' : impact ? sim.status() : `${d.subs.filter((s) => 'TD'.includes(s.k)).length} subestações · ${d.lines.length} linhas · ${d.assets.length} ativos`),
    set(v) {
      on = v; group.visible = v; labels.show(v);
      if (v) load().then(() => { placePylons(); placePins(); paintOverlay(); invalidate(); }).catch(() => {});
      else { select(null); ov?.hide(OWNER); sim.close(); }
      invalidate();
    },
    ask: sim.askTools(),
  });
  api.handle = handle;

  let t0 = 0;
  return {
    update(dt, now) {
      if (!on || !d) return;
      if (bands && bandV !== ground.version) { drape(bands.geometry, ground, 0.6); drape(bandsCable.geometry, ground, 0.4); bandV = ground.version; }
      const moved = camera.position.distanceToSquared(placedAt);
      if (placedV !== ground.version || moved > Math.max(150 * 150, camera.position.y * camera.position.y * 0.04)) { placePylons(); placePins(); }
      labels.update();
      if (arcs.visible) { arcMat.resolution.set(canvas.width, canvas.height); arcMat.dashOffset -= dt * 60; }
      sim.update(dt, now);
    },
    get busy() { return on && (arcs.visible || sim.busy); },
    get on() { return on; },
    // test hooks
    select: (type, name) => { const L = type === 'sub' ? d.subs : type === 'plant' ? d.plants : d.assets; const i = L.findIndex((x) => (x.n || x.name) === name); if (i >= 0) select({ type, i }, { fly: true }); return i; },
    sim, get data() { return d; }, get vis() { return vis.length; }, get stats() { return { near: pylNear.count, far: pylFar.count, wires: wireGeo.drawRange.count, pyl: pyl.length }; },
  };
}

// a lattice pylon, 1 m tall (scaled by the instance): four tapered legs, two crossarms and a peak; the near version adds
// the X bracing on each face
function pylonGeometry(detail) {
  const parts = [];
  const beam = (a, b, w) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz);
    const g = new THREE.BoxGeometry(w, L, w);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx, dy, dz).normalize()));
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    parts.push(g.toNonIndexed());
  };
  const B = 0.09, T = 0.022, W = 0.006;   // half-widths at the base and the top; beam width
  const at = (h) => B + (T - B) * h;
  const corners = (h) => { const r = at(h); return [[r, h, r], [-r, h, r], [-r, h, -r], [r, h, -r]]; };
  const c0 = corners(0), c1 = corners(0.86);
  for (let k = 0; k < 4; k++) beam(c0[k], c1[k], W * 1.4);
  beam([0, 0.86, 0], [0, 1, 0], W);
  // crossarms across the line (local z)
  for (const [h, w] of [[0.72, 0.26], [0.86, 0.2]]) { beam([0, h, -w], [0, h, w], W * 1.2); beam([at(h), h - 0.03, 0], [0, h, w * 0.9], W * 0.6); beam([at(h), h - 0.03, 0], [0, h, -w * 0.9], W * 0.6); }
  // insulators
  for (const z of [-0.24, 0.24]) beam([0, 0.72, z], [0, 0.69, z], W * 2);
  if (detail) {
    for (let l = 0; l < 5; l++) {
      const h0 = l * 0.16, h1 = (l + 1) * 0.16, a = corners(h0), b = corners(h1);
      for (let k = 0; k < 4; k++) { const k2 = (k + 1) % 4; beam(a[k], b[k2], W * 0.5); beam(a[k2], b[k], W * 0.5); }
    }
  }
  return mergeGeometries(parts);
}
