// Emergência: how long fire crews, an ambulance and the police take to reach every street, and how long a drive to the
// nearest public urgência takes, coloured over the whole city with a line every minute. Tap a place for the card:
// which quartel / base / esquadra answers, in how long, and the route drawn on the streets.
//
// Router: the shared whole-map travel-time worker (src/reach, via ./router.js), with live TomTom flow when available.
// Model (honest and simple, stated in the legend):
//   response = turnout (crew leaves the station) + drive under siren from the station along the real street graph.
//   Drive speed is the road class's free-flow speed × 1.1, and congestion is only half felt (traffic pulls aside):
//   v = vFree · 1.1 · (0.55 + 0.45 · rel), rel = live TomTom speed / free flow when the router has it.
//   Turnout: Sapadores (professional, 24 h) 60 s, voluntários 120 s, INEM / Cruz Vermelha 60 s, police 60 s.
//   Police usually answers from a car already on patrol, so its map is an upper bound from the esquadra.
//   Ambulances leave from INEM and Cruz Vermelha bases, from the hospitals with an urgência (INEM's VMER and SIV
//   bases sit there) and from every bombeiros quartel (they crew most of the 112 ambulances in Portugal).
//   Urgência: the reverse drive (one-way streets respected) from the place to the nearest public 24 h urgência.
// Routes on tap follow the time field downhill (steepest descent on the grid the router returns), so they work with
// any router that gives a time grid, and always agree with the colours.
import * as THREE from 'three';
import { createOverlay } from '../layers/overlay.js';
import { overlayUniforms as U } from '../materials.js';
import { ramp, rampCss } from '../layers/palette.js';
import { createLabels } from '../layers/labels.js';
import { buildRibbons, ribbonMaterial, drape } from '../live/ribbons.js';
import './emergency.css';
import { registerLayer, GROUPS, geo } from '../layers/registry.js';
import { createRouter } from './router.js';

const SCALE = 1200;   // colour scale and contour code run 0 → 20 min
const STOPS = ['#1a9850', '#66bd63', '#d9ef8b', '#fee08b', '#fdae61', '#f46d43', '#d73027', '#a50f5b', '#5e0a6e'];
const TURN = { rsb: 60, bv: 120, inem: 60, cvp: 60, psp: 60, gnr: 60, sns: 60 };

export const SERVICES = {
  fire: { label: 'Bombeiros', short: 'Bombeiros', target: 10, col: '#d7301f', note: 'do quartel, com saída de 1 min (Sapadores) ou 2 min (voluntários)' },
  amb: { label: 'Ambulância', short: 'Ambulância', target: 15, col: '#f0b400', note: 'INEM, Cruz Vermelha, hospitais e quartéis de bombeiros · saída 1–2 min' },
  police: { label: 'Polícia', short: 'Polícia', target: 10, col: '#1b4c9c', note: 'a partir da esquadra / posto (PSP, GNR) · patrulhas na rua chegam antes' },
  er: { label: 'Urgência', short: 'Até à urgência', target: 20, col: '#7b2a8c', note: 'de carro até à urgência geral pública 24 h mais próxima' },
};
const ORDER = ['fire', 'amb', 'police', 'er'];
const ICONS = {
  fire: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.4 1.2-3.8 2.4-5 .2 1.8 1 2.8 2.1 3.2C11 8.8 11 6 12 3z"/>',
  amb: '<rect x="3" y="7" width="13" height="9" rx="1.5"/><path d="M16 10h3l2 3v3h-5"/><circle cx="7" cy="17.5" r="1.6"/><circle cx="17.5" cy="17.5" r="1.6"/><path d="M9.5 9.5v4M7.5 11.5h4"/>',
  police: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M12 8.5l1.2 2.4 2.6.4-1.9 1.8.5 2.6-2.4-1.3-2.4 1.3.5-2.6-1.9-1.8 2.6-.4z"/>',
  er: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>',
};
export const EMERGENCY_ICON = '<path d="M5 18h14"/><path d="M7 18v-5a5 5 0 0 1 10 0v5"/><path d="M12 3v2M4.2 6.2l1.4 1.4M19.8 6.2l-1.4 1.4"/>';

const fmt = (s) => {
  if (!Number.isFinite(s)) return '—';
  const m = Math.floor(s / 60), r = Math.round(s - m * 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : m ? `${m} min${r >= 5 ? ` ${String(r).padStart(2, '0')} s` : ''}` : `${r} s`;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// engine: async run({ sources: [[x, y, t0]], reverse, siren, box, res }) → { W, H, box, res, t: Float32Array (s), label: Int16Array }
//         optional .status() → 'trânsito ao vivo' | 'trânsito típico' …
export function createEmergency({ engine, ground, camera, canvas, bounds, mobile, card, invalidate = () => {} }) {
  let on = false, svc = 'fire', stations = null, busy = false, scene = null;
  const grids = {}, srcs = {}, inflight = {};
  const owner = {};
  // a box over the whole street map, cells sized so the grid stays within a phone's memory
  const box = [bounds.minX - 500, bounds.minY - 500, bounds.maxX + 500, bounds.maxY + 500];
  const area = (box[2] - box[0]) * (box[3] - box[1]);
  const res = Math.max(15, Math.ceil(Math.sqrt(area / (mobile ? 2.2e6 : 5e6))));
  const W = Math.ceil((box[2] - box[0]) / res), H = Math.ceil((box[3] - box[1]) / res);
  const ov = createOverlay([box[0], box[1], box[0] + W * res, box[1] + H * res], W, H);
  const labels = createLabels(camera, canvas, 'emg');

  // ─── legend: service chips, colour bar, target and model note ───
  const legend = document.createElement('div'); legend.className = 'wx-legend emg-legend';
  legend.innerHTML = `<div class="emg-chips" role="radiogroup" aria-label="Serviço">${ORDER.map((k) => `<button type="button" role="radio" data-k="${k}">${esc(SERVICES[k].label)}</button>`).join('')}</div>`
    + `<div class="bar" style="background:${rampCss(STOPS)}"></div><div class="ends"><span>0</span><span>5</span><span>10</span><span>15</span><span>20+ min</span></div><small class="emg-note"></small>`;
  legend.addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) { e.stopPropagation(); pick(b.dataset.k); } });
  function paintLegend() {
    for (const b of legend.querySelectorAll('button[data-k]')) b.setAttribute('aria-checked', String(b.dataset.k === svc));
    const g = grids[svc], S = SERVICES[svc];
    const cov = g ? `${Math.round(g.within * 100)} % das ruas a menos de ${S.target} min · ` : 'a calcular… · ';
    legend.querySelector('.emg-note').textContent = `${cov}${S.note}. ${svc === 'er' ? '' : 'Melhor caso: a unidade livre mais próxima, sem o tempo de atender e triar a chamada. '}Ruas OSM${engine.status?.() ? ', ' + engine.status() : ''}.`;
  }

  async function load() {
    if (stations) return;
    const d = await (await fetch('/layers/emergency.json')).json();
    stations = d.stations;
    const by = (k, s) => stations.filter((o) => o.k === k && (!s || s.includes(o.s)));
    const src = (list) => list.map((o) => ({ ...o, t0: TURN[o.s] ?? 60 }));
    srcs.fire = src(by('fire'));
    srcs.amb = src([...by('amb'), ...by('er', ['sns']), ...by('fire')]).map((o) => (o.k === 'fire' ? { ...o, t0: o.s === 'rsb' ? 90 : 120 } : o));
    srcs.police = src(by('police'));
    srcs.er = by('er', ['sns', 'sub']).map((o) => ({ ...o, t0: 0 }));
    labels.set(stations.map((o) => ({
      x: o.x, y: o.y, z: ground.at(o.x, o.y) + 4, maxD: o.k === 'er' ? 14000 : mobile ? 4500 : 7000,
      cls: `emg-st ${o.k}`, html: `<i title="${esc(o.n)}">${svgIcon(o.k)}</i>`, onClick: () => stationCard(o),
    })));
  }
  const KIND = { fire: { rsb: 'Regimento de Sapadores Bombeiros (profissional, 24 h)', bv: 'Bombeiros voluntários / mistos' }, amb: { inem: 'Base de ambulâncias INEM', cvp: 'Cruz Vermelha Portuguesa' },
    police: { psp: 'PSP', gnr: 'GNR' }, er: { sns: 'Urgência geral pública (SNS), 24 h', sub: 'Urgência básica pública (SUB)', ped: 'Urgência pediátrica pública', priv: 'Urgência privada' } };
  function stationCard(o) {
    const S = { fire: 'Bombeiros', amb: 'Ambulância', police: 'Polícia', er: 'Hospital' }[o.k];
    const rows = [['Tipo', KIND[o.k]?.[o.s] || S]];
    if (o.k !== 'er') rows.push(['Saída (modelo)', fmt(TURN[o.s] ?? 60)]);
    if (o.k === 'er' && o.s !== 'sns' && o.s !== 'sub') rows.push(['', 'Não entra no mapa de urgência (só públicas gerais)']);
    card.show({ title: o.n, sub: S, rows, src: 'OpenStreetMap' });
  }
  const svgIcon = (k) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>`;

  // ─── compute: one router run per service, cached until the traffic changes ───
  let gen = 0;
  async function compute(k) {
    const S = srcs[k], my = gen;
    const r = await engine.run({ sources: S.map((o) => [o.x, o.y, o.t0]), reverse: k === 'er', siren: k !== 'er', box: ov.box, res, W, H });
    if (my !== gen) return null;
    if (r.W !== W || r.H !== H) { console.warn('emergência: grid size mismatch', r.W, r.H, W, H); return null; }
    // near the edge of the map the stations just beyond it are missing from our data: leave a 3 km band blank
    // rather than show false gaps there
    const E = 3000;
    for (let j = 0; j < H; j++) {
      const y = r.box[1] + (j + 0.5) * res, dy = Math.min(y - bounds.minY, bounds.maxY - y);
      for (let i = 0; i < W; i++) {
        const x = r.box[0] + (i + 0.5) * res;
        if (Math.min(dy, x - bounds.minX, bounds.maxX - x) < E) r.t[j * W + i] = Infinity;
      }
    }
    // share of street cells within the target (cells the router painted, i.e. reachable, within ~a block of a street)
    let n = 0, ok = 0; const tgt = SERVICES[k].target * 60;
    for (let i = 0; i < r.t.length; i++) { const t = r.t[i]; if (Number.isFinite(t)) { n++; if (t <= tgt) ok++; } }
    return (grids[k] = { ...r, within: n ? ok / n : 0 });
  }
  async function ensure(k) {
    await load();
    if (!grids[k]) {
      busy = true; refresh();
      const p = (inflight[k] ||= compute(k).finally(() => { delete inflight[k]; }));
      await p; busy = Object.keys(inflight).length > 0;
    }
    return grids[k];
  }
  function paint() {
    const g = grids[svc]; if (!g) return;
    const d = ov.data, c = [0, 0, 0];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const t = g.t[j * W + i], o = (j * W + i) * 4;
      if (!Number.isFinite(t)) { d[o] = d[o + 1] = d[o + 2] = d[o + 3] = 0; continue; }
      const f = Math.min(1, t / SCALE); ramp(STOPS, f, c);
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = Math.round(f * 255);
    }
    ov.upload();
  }
  async function show() {
    if (!on) return;
    const k = svc, g = await ensure(k);
    if (!on || k !== svc || !g) return;
    paint(); ov.show(owner, { k: 0.78, lev: SCALE / 60, mode: 2 });
    paintLegend(); refresh(); invalidate();
    // warm the others for the tap card, one after another, without blocking the frame
    for (const o of ORDER) if (!grids[o]) { await new Promise((r) => setTimeout(r, 30)); if (!on) return; await ensure(o); paintLegend(); refresh(); }
  }
  function pick(k) {
    if (!SERVICES[k] || k === svc) return;
    svc = k; paintLegend(); if (sel) drawRoute(sel); show();
  }
  let refreshCb = () => {};
  const refresh = () => refreshCb();

  // ─── tap: card with all four times + the route of the chosen service ───
  const at = (g, x, y) => {
    const i = Math.floor((x - g.box[0]) / g.res), j = Math.floor((y - g.box[1]) / g.res);
    return i >= 0 && j >= 0 && i < g.W && j < g.H ? j * g.W + i : -1;
  };
  // steepest descent on the time grid from (x, y) to the station it was reached from (or, reversed, to the hospital)
  function trace(g, x, y) {
    let k = at(g, x, y); if (k < 0 || !Number.isFinite(g.t[k])) return null;
    const pts = [[x, y]], seen = new Set();
    for (let it = 0; it < 20000; it++) {
      const i = k % g.W, j = (k - i) / g.W; let best = -1, bt = g.t[k];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue; const ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= g.W || nj >= g.H) continue;
        const n = nj * g.W + ni; if (g.t[n] < bt - 1e-3) { bt = g.t[n]; best = n; }
      }
      if (best < 0 || seen.has(best)) break;
      seen.add(best); k = best;
      const bi = k % g.W, bj = (k - bi) / g.W; pts.push([g.box[0] + (bi + 0.5) * g.res, g.box[1] + (bj + 0.5) * g.res]);
    }
    // light smoothing (the grid's staircase) keeping the ends
    for (let pass = 0; pass < 2; pass++) for (let i = 1; i + 1 < pts.length; i++) pts[i] = [(pts[i - 1][0] + 2 * pts[i][0] + pts[i + 1][0]) / 4, (pts[i - 1][1] + 2 * pts[i][1] + pts[i + 1][1]) / 4];
    return pts;
  }
  let sel = null, routeMesh = null;
  const routeMat = ribbonMaterial({ px: 3.2, minW: 1.6, opacity: 0.95, casing: 0.45 });
  function drawRoute(p) {
    if (routeMesh) { scene?.remove(routeMesh); routeMesh.geometry.dispose(); routeMesh = null; }
    const g = grids[svc]; if (!p || !g || !scene) return;
    const pts = trace(g, p[0], p[1]); if (!pts || pts.length < 2) return;
    const c = new THREE.Color(SERVICES[svc].col);
    const geo = buildRibbons([{ pts, color: [c.r, c.g, c.b], w: 1 }]); drape(geo, ground, 2.5);
    routeMesh = new THREE.Mesh(geo, routeMat); routeMesh.renderOrder = 6; routeMesh.frustumCulled = false; scene.add(routeMesh);
    invalidate();
  }
  function tapAt(p) {
    if (!grids[svc]) return;
    sel = p; drawRoute(p);
    const rows = ORDER.map((k) => {
      const g = grids[k]; if (!g) return [SERVICES[k].short, 'a calcular…'];
      const i = at(g, p[0], p[1]); const t = i >= 0 ? g.t[i] : NaN, L = i >= 0 ? g.label[i] : -1;
      const who = L >= 0 && srcs[k][L] ? srcs[k][L].n : '';
      const late = Number.isFinite(t) && t > SERVICES[k].target * 60 ? ' ⚠' : '';
      return [SERVICES[k].short, Number.isFinite(t) ? `${fmt(t)}${late}${who ? ' · ' + who : ''}` : 'sem acesso por estrada'];
    });
    card.show({
      title: 'Tempo de resposta', sub: `${SERVICES[svc].label}: rota desenhada no mapa`,
      rows: [...rows, ['', `⚠ acima da meta (${ORDER.map((k) => `${SERVICES[k].short.toLowerCase()} ${SERVICES[k].target} min`).join(', ')}). Estimativa por rede viária, não dados de despacho.`]],
      src: 'OSM · modelo iLisboa', onClose: () => { sel = null; drawRoute(null); },
    });
  }
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function groundHit(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction; if (d.y > -1e-3) return null;
    let h = 0, t = 0;
    for (let it = 0; it < 4; it++) { t = (h - o.y) / d.y; h = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t))); }
    return [o.x + d.x * t, -(o.z + d.z * t)];
  }
  const liveCard = () => document.querySelector('.live-card:not([hidden])')?.innerHTML || '';
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), card: liveCard() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!on || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY, before = down.card;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const now = liveCard(); if (now && now !== before) return;
      const p = groundHit(cx, cy); if (p) tapAt(p);
    }, 0);
  });

  // traffic changes: recompute every 5 minutes while shown (the router reads the live flow)
  setInterval(() => {
    if (!on || !engine.live?.()) return;
    gen++; for (const k of ORDER) delete grids[k];
    show();
  }, 300000);

  return {
    attach(s) { scene = s; },
    get on() { return on; },
    onRefresh(cb) { refreshCb = cb; },
    status: () => {
      if (!on) return '';
      const g = grids[svc];
      return g ? `${SERVICES[svc].label} · ${Math.round(g.within * 100)} % < ${SERVICES[svc].target} min` : busy ? 'a calcular…' : SERVICES[svc].label;
    },
    legend,
    set(v) {
      on = v; labels.show(v);
      if (v) { paintLegend(); show(); }
      else { ov.hide(owner); card.hide(); sel = null; drawRoute(null); }
    },
    update() { labels.update(); },
    // test / assistant hooks
    async ready() { await load(); },
    grid: (k) => ensure(k),
    sourceName: (k, L) => (L >= 0 && srcs[k]?.[L] ? srcs[k][L].n : null),
    answer(k, x, y) {
      const g = grids[k]; const i = g ? at(g, x, y) : -1, t = i >= 0 ? g.t[i] : NaN;
      return { seconds: ROUND(t), within_target: Number.isFinite(t) ? t <= SERVICES[k].target * 60 : null, from: i >= 0 ? (srcs[k][g.label[i]]?.n ?? null) : null };
    },
    pick, tapAt, get service() { return svc; }, grids, stations: () => stations,
    timeAt(k, x, y) { const g = grids[k]; const i = g ? at(g, x, y) : -1; return i >= 0 ? g.t[i] : NaN; },
  };
}

// ─── registration: dock layer + Alfacinha tools ───
const ROUND = (s) => (Number.isFinite(s) ? Math.round(s) : null);
export function initEmergency({ scene, ground, camera, canvas, bounds, mobile, card, invalidate }) {
  const em = createEmergency({ engine: createRouter(), ground, camera, canvas, bounds, mobile, card, invalidate });
  em.attach(scene);
  const reqService = { type: 'string', enum: ORDER, description: 'fire = bombeiros, amb = ambulance (112), police = PSP/GNR, er = drive from the place to the nearest public 24 h urgência' };
  const def = {
    id: 'emergencia', label: 'Emergência', group: GROUPS.analysis ? 'analysis' : 'city', icon: EMERGENCY_ICON, exclusive: 'map',
    set: (v) => { em.set(v); invalidate(); }, status: em.status, legend: em.legend,
    about: 'Emergency response times: minutes for fire crews (bombeiros), an ambulance and the police (PSP/GNR) to reach every street from their stations, and the drive to the nearest public urgência; tap a place for the card and route. OSM stations + street graph, siren-speed model.',
    ask: [
      {
        name: 'emergency_response_at', label: ['a calcular tempos de resposta', 'computing response times'],
        description: 'Estimated time for fire crews, an ambulance and the police to reach a place, and the drive from it to the nearest public urgência, with the station/hospital that answers. Model: turnout (60–120 s) + drive along the OSM street graph at siren speed. Also selects that service on the map and draws the route.',
        input_schema: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' }, service: { ...reqService, description: 'Which route to draw (default fire)' } }, required: ['lat', 'lon'] },
        async run({ lat, lon, service = 'fire' }) {
          const [x, y] = geo.toLocal(lat, lon); if (!Number.isFinite(x)) return { error: 'Map not ready.' };
          await em.ready();
          if (SERVICES[service]) em.pick(service);
          const out = {};
          for (const k of ORDER) { await em.grid(k); out[k] = em.answer(k, x, y); }
          em.tapAt([x, y]);
          return { place: { lat, lon }, minutes_target: Object.fromEntries(ORDER.map((k) => [k, SERVICES[k].target])), times: out, model: 'turnout + siren-speed drive on OSM streets; estimate, not dispatch data', source: 'OpenStreetMap stations and streets' };
        },
      },
      {
        name: 'emergency_gaps', label: ['a procurar falhas de cobertura', 'finding coverage gaps'],
        description: 'Places on the map where a service arrives slowest (coverage gaps), spread out, optionally only near a point; plus the share of streets reached within the target. Use for "where do ambulances take longest", "which areas of Lisbon are far from a fire station".',
        input_schema: { type: 'object', properties: { service: reqService, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'Only within this distance of lat/lon (default whole map)' } }, required: ['service'] },
        async run({ service, lat, lon, radius_m = 4000 }) {
          if (!SERVICES[service]) return { error: 'Unknown service.' };
          await em.ready(); em.pick(service);
          const g = await em.grid(service); if (!g) return { error: 'Not computed yet.' };
          const c = Number.isFinite(lat) && Number.isFinite(lon) ? geo.toLocal(lat, lon) : null, R = Math.max(500, Math.min(20000, radius_m));
          const step = Math.max(1, Math.round(150 / g.res)), pts = [];
          for (let j = 0; j < g.H; j += step) for (let i = 0; i < g.W; i += step) {
            const t = g.t[j * g.W + i]; if (!Number.isFinite(t)) continue;
            const x = g.box[0] + (i + 0.5) * g.res, y = g.box[1] + (j + 0.5) * g.res;
            if (c && Math.hypot(x - c[0], y - c[1]) > R) continue;
            pts.push({ x, y, t, l: g.label[j * g.W + i] });
          }
          if (!pts.length) return { error: 'No streets in that area.' };
          const tgt = SERVICES[service].target * 60, within = pts.filter((p) => p.t <= tgt).length / pts.length;
          pts.sort((a, b) => b.t - a.t);
          const top = []; for (const p of pts) { if (top.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 1500)) top.push(p); if (top.length >= 6) break; }
          return {
            service, target_min: SERVICES[service].target, share_within_target: Math.round(within * 100) / 100, sampled_points: pts.length,
            slowest: top.map((p) => { const [la, lo] = geo.toLatLon(p.x, p.y); return { lat: la, lon: lo, seconds: ROUND(p.t), from: em.sourceName(service, p.l) }; }),
            model: 'turnout + siren-speed drive on OSM streets; estimate, not dispatch data', source: 'OpenStreetMap',
          };
        },
      },
    ],
  };
  const h = registerLayer(def);
  em.ask = def.ask;
  em.onRefresh(() => h.refresh());
  em.layer = h;
  window.__emergency = em;
  return em;
}
