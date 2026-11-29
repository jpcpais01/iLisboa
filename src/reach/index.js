// "Alcance": tap a place and the city colours itself by how many minutes away everything is, on foot (with Lisbon's
// hills), by public transport at the time on the clock (every bus, tram, Metro, train and ferry), or by car (live
// traffic when the clock is live). Tap again anywhere for how to get there, drawn on the map. The work happens in a
// Web Worker (src/reach/worker.js); this file is the layer: controls, the coloured overlay, the pins and the route card.
import * as THREE from 'three';
import { registerLayer, geo } from '../layers/registry.js';
import { createOverlay } from '../layers/overlay.js';
import { overlayUniforms } from '../materials.js';
import { claimTap } from '../pick.js';
import { getFlow } from '../live/flow.js';
import { buildRibbons, drape, ribbonMaterial } from '../live/ribbons.js';

const MODES = {
  walk: { label: 'A pé', icon: '<circle cx="13" cy="4.5" r="1.8"/><path d="M10 21l2.2-6.5L10 11l1.5-4 3.5 3 3 1M9 11.5l-2 3.5M12.2 14.5L15 21"/>' },
  transit: { label: 'Transportes', icon: '<rect x="5" y="3.5" width="14" height="13" rx="3"/><path d="M5 11h14M8.5 20l1.5-3.5M15.5 20L14 16.5"/><circle cx="8.8" cy="13.8" r=".6"/><circle cx="15.2" cy="13.8" r=".6"/>' },
  car: { label: 'Carro', icon: '<path d="M4 15.5V12l2-5h12l2 5v3.5"/><rect x="3" y="12" width="18" height="5" rx="1.5"/><circle cx="7.5" cy="17.5" r="1.6"/><circle cx="16.5" cy="17.5" r="1.6"/>' },
};
const ICON = '<circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="12" r="5.6" stroke-dasharray="2.4 2"/><circle cx="12" cy="12" r="9" stroke-dasharray="2 2.6"/>';
// bands, one colour each: close (green), mid (amber), far (coral); within a band the colour deepens with time
const BAND = [[0.0, 0.66, 0.46], [0.97, 0.75, 0.18], [0.92, 0.33, 0.2], [0.62, 0.26, 0.6]];
const CSS = BAND.map((c) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`);
const LEG = { walk: '🚶', wait: '⏱', bus: '🚌', tram: '🚋', lift: '🚡', metro: 'Ⓜ', train: '🚆', lightrail: '🚈', ferry: '⛴', transfer: '🚶', car: '🚗', park: 'Ⓟ' };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mins = (m) => (m < 1 ? '<1' : String(Math.round(m)));

export function initReach({ scene, camera, canvas, ground, hud, mobile, invalidate = () => {} }) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const pending = new Map(); let seq = 0;
  worker.onmessage = (e) => {
    const m = e.data, p = pending.get(m.id); if (!p) return;
    if (m.type === 'progress') { p.progress?.(m.stage); return; }
    pending.delete(m.id); m.type === 'error' ? p.reject(new Error(m.error)) : p.resolve(m);
  };
  const call = (msg, progress) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject, progress }); worker.postMessage({ ...msg, id }); });

  let on = false, mode = load('mode', 'transit'), maxMin = +load('max', 45), origin = null, picking = false, grid = null, ov = null;
  let handle = null;   // the dock entry (registered below; set() may run during registration)
  let busyCalc = false, stage = '', err = '', flowT = 0, reveal = 1, revealT0 = 0, lastHour = null, hourTimer = 0, lastPath = null;
  function load(k, d) { try { return localStorage.getItem('ilisboa.reach.' + k) ?? d; } catch { return d; } }
  function save(k, v) { try { localStorage.setItem('ilisboa.reach.' + k, v); } catch { /* private mode */ } }

  // ─── controls (they live in the dock legend, so they stay up while the dock is folded) ───
  const ui = document.createElement('div'); ui.className = 'wx-legend reach-ui';
  ui.innerHTML = `<div class="seg">${Object.entries(MODES).map(([k, m]) => `<button type="button" data-m="${k}" title="${m.label}"><svg viewBox="0 0 24 24" aria-hidden="true">${m.icon}</svg><span>${m.label}</span></button>`).join('')}</div>`
    + `<div class="bands">${[15, 30, 45, 60].map((v, i) => `<button type="button" data-t="${v}" style="--c:${CSS[i]}">${v}</button>`).join('')}<em>min</em></div>`
    + '<small class="st"></small><div class="acts"><button type="button" class="pick">📍 Escolher partida</button><button type="button" class="gps" title="A minha localização">◎</button></div>';
  const st = ui.querySelector('.st');
  ui.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { mode = b.dataset.m; save('mode', mode); sync(); run(); }));
  ui.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { maxMin = +b.dataset.t; save('max', maxMin); sync(); run(); }));
  ui.querySelector('.pick').onclick = () => { picking = true; sync(); };
  ui.querySelector('.gps').onclick = () => navigator.geolocation?.getCurrentPosition((p) => {
    const [x, y] = geo.toLocal(p.coords.latitude, p.coords.longitude);
    if (!isFinite(x) || Math.abs(x) > 60000 || Math.abs(y) > 60000) { err = 'A tua localização está fora do mapa'; sync(); return; }
    setOrigin(x, y);
  }, () => { err = 'Sem acesso à localização'; sync(); }, { enableHighAccuracy: true, timeout: 8000 });
  function sync() {
    ui.querySelectorAll('[data-m]').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
    ui.querySelectorAll('[data-t]').forEach((b) => { b.classList.toggle('on', +b.dataset.t <= maxMin); b.classList.toggle('cap', +b.dataset.t === maxMin); });
    ui.querySelector('.pick').classList.toggle('on', picking);
    st.textContent = err || (busyCalc ? `a calcular: ${stage}…` : picking || !origin ? 'Toca no mapa para escolher a partida' : summary());
    handle?.refresh();
  }
  function summary() {
    if (!grid) return '';
    const s = grid.stats, when = departLabel();
    if (mode === 'walk') return `A pé ${when} · subidas contam · toca num sítio para ver o caminho`;
    if (mode === 'car') return `Carro ${when} · ${s.live ? 'trânsito ao vivo (TomTom)' : 'trânsito típico desta hora'} · +2 min para estacionar`;
    return `Transportes ${when} · ${s.stops} paragens ao alcance · Metro e comboios em horário típico`;
  }
  const lisbonParts = () => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  function depart() {
    const p = lisbonParts(), day = `${p.year}${p.month}${p.day}`;
    const live = !hud || hud.live();
    const sec = live ? +p.hour * 3600 + +p.minute * 60 + +p.second : Math.round(hud.hour() * 3600);
    return { day, sec, live };
  }
  function departLabel() { const d = grid?.dep; if (!d) return ''; const h = Math.floor(d.sec / 3600) % 24, m = Math.floor((d.sec % 3600) / 60); return `${d.live ? 'agora' : 'às'} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; }

  // ─── compute and paint ───
  let runId = 0;
  async function run() {
    if (!on || !origin) return;
    const my = ++runId, dep = depart();
    busyCalc = true; err = ''; stage = 'ruas'; sync();
    let flow;
    if (mode === 'car' && dep.live) {
      const f = await getFlow().catch(() => null);
      if (f?.source === 'tomtom' && f.t !== flowT) { flow = f.segs; flowT = f.t; }
    }
    try {
      const g = await call({ type: 'reach', mode, sources: [[origin.x, origin.y]], maxT: maxMin * 60, sec: dep.sec, day: dep.day, live: mode === 'car' && dep.live && flowT > 0, flow }, (s) => { if (my === runId) { stage = s; sync(); } });
      if (my !== runId) return;
      g.dep = dep; g.mode = mode; g.maxMin = maxMin; grid = g; paint(g); clearPath();
    } catch (e) { if (my === runId) { err = /alcance|ruas/.test(e.message) ? 'Não há ruas perto deste ponto' : 'Erro a calcular'; console.warn('reach', e); } }
    if (my === runId) { busyCalc = false; sync(); invalidate(); }
  }
  function paint(g) {
    const maxT = g.maxMin * 60;
    const o = createOverlay(g.box, g.W, g.H), D = o.data, T = g.t;
    for (let k = 0; k < T.length; k++) {
      const t = T[k], q = k * 4;
      if (!(t <= maxT)) { D[q] = D[q + 1] = D[q + 2] = 128; D[q + 3] = 255; continue; }
      const b = Math.min(3, Math.floor(t / 900)), f = (t - b * 900) / 900, c = BAND[b];
      const shade = 1 - 0.22 * f;   // deeper towards the band's far edge
      D[q] = Math.round(c[0] * shade * 255); D[q + 1] = Math.round(c[1] * shade * 255); D[q + 2] = Math.round(c[2] * shade * 255);
      D[q + 3] = Math.round((t / maxT) * 254);
    }
    o.upload();
    const old = ov; ov = o; if (on) ov.show(owner, { k: 0.78, lev: g.maxMin / 15, mode: 3 }); old?.dispose?.();
    reveal = 0; revealT0 = performance.now();
  }
  const owner = {};
  function hide() { ov?.hide(owner); }

  // ─── pins (HTML, projected each frame) and the route ribbon ───
  const pinA = Object.assign(document.createElement('div'), { className: 'reach-pin', hidden: true, innerHTML: '<i></i>' });
  const pinB = Object.assign(document.createElement('div'), { className: 'reach-pin to', hidden: true, innerHTML: '<i></i><b></b>' });
  document.body.append(pinA, pinB);
  const v3 = new THREE.Vector3();
  function place(el, p) {
    if (!p || !on) { el.hidden = true; return; }
    v3.set(p.x, ground.at(p.x, p.y) + 2, -p.y).project(camera);
    if (v3.z > 1 || Math.abs(v3.x) > 1.2 || Math.abs(v3.y) > 1.2) { el.hidden = true; return; }
    const r = canvas.getBoundingClientRect();
    el.hidden = false; el.style.transform = `translate(${r.left + ((v3.x + 1) / 2) * r.width}px, ${r.top + ((1 - v3.y) / 2) * r.height}px)`;
  }
  const routeMat = ribbonMaterial({ px: 3.4, minW: 2.2, opacity: 0.95, casing: 0.6 });
  let ribbon = null, dest = null;
  function clearPath() { if (ribbon) { scene.remove(ribbon); ribbon.geometry.dispose(); ribbon = null; } dest = null; card.hidden = true; lastPath = null; }
  function drawPath(p) {
    if (ribbon) { scene.remove(ribbon); ribbon.geometry.dispose(); ribbon = null; }
    const hex = (h, d) => { const c = new THREE.Color(h || d); return [c.r, c.g, c.b]; };
    const lines = (p.line || []).filter((l) => l.pts?.length >= 2).map((l) => ({
      pts: l.pts, w: l.kind === 'walk' ? 0.75 : 1.15, color: l.kind === 'walk' ? [1, 1, 1] : l.kind === 'car' ? [0.1, 0.45, 0.95] : hex(l.colour, '#1b4c9c'),
    }));
    if (!lines.length) return;
    const g = buildRibbons(lines); drape(g, ground, 1.5);
    ribbon = new THREE.Mesh(g, routeMat); ribbon.renderOrder = 12; ribbon.frustumCulled = false; scene.add(ribbon); invalidate();
  }

  // ─── the route card ───
  const card = Object.assign(document.createElement('div'), { className: 'map-card reach-card', hidden: true });
  document.body.appendChild(card);
  async function explain(x, y) {
    if (!grid) return;
    const p = await call({ type: 'explain', x, y }).catch(() => null);
    dest = { x, y };
    if (!p || p.total == null || p.total > grid.maxMin + 0.5) {
      card.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">Mais de ${grid.maxMin} min</b><small>${esc(MODES[grid.mode].label)} · ${esc(departLabel())}</small>`;
      card.hidden = false; card.querySelector('.x').onclick = () => clearPath(); if (ribbon) { scene.remove(ribbon); ribbon = null; }
      pinB.querySelector('b').textContent = `>${grid.maxMin}′`; return;
    }
    lastPath = p; drawPath(p);
    pinB.querySelector('b').textContent = `${mins(p.total)}′`;
    const rows = (p.legs || []).filter((l) => l.min >= 0.5 || /bus|tram|lift|metro|train|lightrail|ferry|car/.test(l.kind)).map((l) => {
      let what = '';
      if (l.kind === 'walk') what = `A pé${l.to && l.to !== 'destino' ? ` até ${esc(l.to)}` : ''}${l.up >= 8 ? ` <span class="up">↑ ${Math.round(l.up)} m</span>` : ''}`;
      else if (l.kind === 'wait') what = 'Espera';
      else if (l.kind === 'transfer') what = `Transbordo a pé até ${esc(l.to)}`;
      else if (l.kind === 'car') what = `De carro · ${l.km.toFixed(1)} km${l.live ? ' · trânsito ao vivo' : ''}`;
      else if (l.kind === 'park') what = 'Estacionar';
      else what = `<span class="ln" style="background:${esc(l.colour || '#1b4c9c')}">${esc(l.line)}</span> ${esc(l.from)} → ${esc(l.to)}<br><small>${esc(l.dep)}–${esc(l.arr)} · ${l.stops} ${l.stops === 1 ? 'paragem' : 'paragens'} · dir. ${esc(l.head)}</small>`;
      return `<li><i>${LEG[l.kind] || '•'}</i><span>${what}</span><b>${mins(l.min)}′</b></li>`;
    }).join('');
    card.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">${mins(p.total)} min</b>`
      + `<small>${esc(MODES[grid.mode].label)} · ${p.depart ? `sai ${p.depart} · chega ${p.arrive}` : esc(departLabel())}</small><ol>${rows}</ol>`
      + `<em>${grid.mode === 'transit' ? 'Horários GTFS Carris · Carris Metropolitana · TTSL; Metro, CP, Fertagus e MTS em horário típico' : grid.mode === 'car' ? (grid.stats.live ? 'Velocidades TomTom ao vivo · ruas OSM' : 'Trânsito típico da hora · ruas OSM') : 'Ruas e escadas OSM · declives LiDAR DGT 2024 · Tobler'}</em>`;
    card.hidden = false; card.querySelector('.x').onclick = () => clearPath();
    invalidate();
  }

  function setOrigin(x, y) { origin = { x, y }; picking = false; clearPath(); run(); }

  // ─── taps: the first (or after "Escolher partida") sets the start; later taps ask how to get there ───
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function groundHit(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction; if (d.y > -1e-3) return null;
    let h = 0, t = 0;
    for (let it = 0; it < 5; it++) { t = (h - o.y) / d.y; h = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t))); }
    return [o.x + d.x * t, -(o.z + d.z * t)];
  }
  const liveCard = () => document.querySelector('.live-card:not([hidden])')?.innerHTML || '';
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), card: liveCard() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!on || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 450) return;
    const cx = e.clientX, cy = e.clientY, before = down.card;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const now = liveCard(); if (now && now !== before) return;
      const p = groundHit(cx, cy); if (!p) return;
      claimTap('reach');
      if (picking || !origin) setOrigin(p[0], p[1]); else explain(p[0], p[1]);
    }, 0);
  });

  handle = registerLayer({
    id: 'alcance', label: 'Alcance', group: 'analysis', icon: ICON, legend: ui,
    set(v) {
      on = v; pinA.hidden = pinB.hidden = true;
      if (v) { if (grid && ov) { ov.show(owner, { k: 0.78, lev: grid.maxMin / 15, mode: 3 }); reveal = 1; } else if (!origin) picking = true; sync(); }
      else { hide(); clearPath(); picking = false; }
      invalidate();
    },
    status: () => (!on ? '' : busyCalc ? 'a calcular…' : grid ? `${MODES[grid.mode].label} · ${grid.maxMin} min` : 'toca no mapa'),
    about: 'Travel-time map (isochrones): from one point, minutes to everywhere on foot (Tobler on LiDAR slopes), by public transport at the clock time (Carris/Carris Metropolitana/TTSL GTFS, Metro/CP/Fertagus/MTS typical headways, RAPTOR) or by car (TomTom live speeds when live). Computed in the browser.',
    ask: [{
      name: 'travel_time', label: ['a calcular o tempo de viagem', 'working out the travel time'],
      description: 'Door-to-door travel time between two places in the Lisbon region by walk, transit (bus/tram/Metro/train/ferry at a given departure time; default now) or car, computed in the browser on OSM streets with LiDAR slopes, GTFS timetables (Metro/CP/Fertagus typical headways) and TomTom live speeds. Also draws the isochrone map from the origin and the route on the 3D map. Returns minutes, the legs (lines, stops, times) and the area reachable within max_minutes.',
      input_schema: { type: 'object', properties: {
        from_lat: { type: 'number' }, from_lon: { type: 'number' }, to_lat: { type: 'number' }, to_lon: { type: 'number' },
        mode: { type: 'string', enum: ['walk', 'transit', 'car'] }, max_minutes: { type: 'integer', enum: [15, 30, 45, 60], description: 'Isochrone limit (default 45; raise to 60 for long trips)' },
      }, required: ['from_lat', 'from_lon', 'mode'] },
      async run({ from_lat, from_lon, to_lat, to_lon, mode: m, max_minutes = 45 }) {
        const [x, y] = geo.toLocal(from_lat, from_lon); if (!isFinite(x)) return { error: 'origin outside the map' };
        mode = MODES[m] ? m : 'transit'; maxMin = [15, 30, 45, 60].includes(max_minutes) ? max_minutes : 45; sync();
        origin = { x, y }; picking = false; clearPath(); await run();
        if (!grid) return { error: err || 'could not compute' };
        let cells = [0, 0, 0, 0]; for (const t of grid.t) if (t <= grid.maxMin * 60) cells[Math.min(3, Math.floor(t / 900))]++;
        const km2 = cells.map((c) => Math.round((c * grid.cell * grid.cell) / 1e5) / 10);
        const out = { mode, depart: departLabel(), reachable_km2_by_15min_band: km2.slice(0, Math.ceil(grid.maxMin / 15)), source: summary() };
        if (isFinite(to_lat) && isFinite(to_lon)) {
          const [tx, ty] = geo.toLocal(to_lat, to_lon); await explain(tx, ty);
          const p = lastPath;
          out.to = p ? { minutes: Math.round(p.total), depart: p.depart, arrive: p.arrive, legs: p.legs.filter((l) => l.min >= 0.5 || l.line).map((l) => ({ kind: l.kind, line: l.line, from: l.from, to: l.to, dep: l.dep, arr: l.arr, minutes: Math.round(l.min), climb_m: l.up ? Math.round(l.up) : undefined, typical_timetable: l.estimated || undefined })) } : { minutes: `more than ${grid.maxMin}` };
        }
        return out;
      },
    }],
  });
  sync();

  return {
    get on() { return on; },
    get busy() { return on && reveal < 1; },
    setOrigin, run, explain, get grid() { return grid; }, get path() { return lastPath; },
    set mode(m) { mode = m; sync(); }, set max(v) { maxMin = v; sync(); },
    update() {
      if (!on) return;
      if (reveal < 1) {
        reveal = Math.min(1, (performance.now() - revealT0) / 1400);
        overlayUniforms.uOvCut.value = 1 - (1 - reveal) ** 3;   // the minutes spread out from the start
        if (reveal >= 1) overlayUniforms.uOvCut.value = 1;
      }
      place(pinA, origin); place(pinB, dest);
      // the clock slider moved: the timetable and the traffic follow it
      if (hud && origin && mode !== 'walk') {
        const h = hud.live() ? 'live' : Math.round(hud.hour() * 12) / 12;
        if (lastHour !== null && h !== lastHour) { clearTimeout(hourTimer); hourTimer = setTimeout(run, 450); }
        lastHour = h;
      }
    },
  };
}
