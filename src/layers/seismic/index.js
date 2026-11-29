// Earthquakes: two layers.
//  · Sismos (live): every earthquake around Portugal in the last 30 days from IPMA, EMSC and USGS (merged by /api/quakes),
//    pinned on the map when in reach and on an inset map of Iberia and the islands otherwise, each with the shaking it
//    would have caused in Lisbon. Any of them can be replayed as a scenario.
//  · Cenário sísmico (analysis): the shaking a chosen earthquake (1755, 1531, 1909, 1969 or one you place) would cause
//    everywhere on the map, on the soil it stands on, and each building coloured by the damage it would most likely take.
//    Tap a building for its odds per damage grade. Methods and their sources are in model.js.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { overlayUniforms as OU, seismicUniforms as SU } from '../../materials.js';
import { createOverlay } from '../overlay.js';
import { createLabels } from '../labels.js';
import { claimTap } from '../../pick.js';
import { intensityAvg, intensityAt, epiKm, siteTerm, roman, EMS, MMI_COL, TYPES, vIndex, meanDamage, damagePmf, GRADES, DMG_COL, SCENARIOS, scenarioBias, typeFor, SIGMA } from './model.js';

// the viewer's local plane (same as api/_lib/geo.js)
const LAT0 = 38.71375, LON0 = -9.13975, P0 = (LAT0 * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * P0) + 1.175 * Math.cos(4 * P0), M_LON = 111412.84 * Math.cos(P0) - 93.5 * Math.cos(3 * P0);
const fwd = (lat, lon) => [(lon - LON0) * M_LON, (lat - LAT0) * M_LAT];
const inv = (x, y) => [LAT0 + y / M_LAT, LON0 + x / M_LON];
const LISBOA = [38.7105, -9.1380];   // Baixa
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f1 = (v) => (v == null ? '—' : v.toLocaleString('pt-PT', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const nf = (v) => Math.round(v).toLocaleString('pt-PT');

export const ICONS = {
  quake: '<path d="M2 12h4l2-5 3 10 3-14 3 12 2-3h3"/>',
  scen: '<path d="M3 20h18"/><path d="M5 20V10l4-3 4 3v10"/><path d="M13 20v-6l3-2 3 2v6"/><path d="M8 4l1 2-2 1 1 2"/>',
};

// ── soil (Vs30) from public/layers/seismic/soil.bin ──
let soilP = null;
function loadSoil() {
  return (soilP ??= Promise.all([fetch('/layers/seismic/soil.json').then((r) => r.json()), fetch('/layers/seismic/soil.bin').then((r) => r.arrayBuffer())]).then(([m, b]) => {
    const a = new Uint8Array(b);
    const at = (lat, lon) => {   // nearest cell; 0 = water / outside
      const i = Math.floor(((lon - m.W) / (m.E - m.W)) * m.w), j = Math.floor(((lat - m.S) / (m.N - m.S)) * m.h);
      return i < 0 || j < 0 || i >= m.w || j >= m.h ? 0 : a[j * m.w + i] * 4;
    };
    return { meta: m, at };
  }));
}

export function initSeismic({ scene, camera, controls, canvas, ground, mobile, invalidate = () => {}, registerLayer }) {
  const stack = document.createElement('div'); stack.className = 'seis-stack'; document.body.appendChild(stack);   // both panels, bottom-left
  // ════════════════════════ live earthquakes ════════════════════════
  const qLabels = createLabels(camera, canvas, 'quake');
  let quakes = [], qStatus = null, qOn = false, qTimer = 0, qSel = null, iberia = null;
  const panel = document.createElement('div'); panel.className = 'seis-panel quake-panel'; panel.hidden = true; stack.appendChild(panel);

  const lisbonI = (q) => (q.mag == null ? null : intensityAvg(q.mag, epiKm(LISBOA[0], LISBOA[1], q), q.depth ?? 10));
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 3600 ? `há ${Math.max(1, Math.round(s / 60))} min` : s < 86400 ? `há ${Math.round(s / 3600)} h` : `há ${Math.round(s / 86400)} d`; };
  const when = (t) => new Date(t).toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const magCol = (m) => (m == null ? '#999' : m < 2 ? '#8fb3d9' : m < 3 ? '#5b8fd1' : m < 4 ? '#f2b134' : m < 5 ? '#ef7d2d' : '#d7301f');

  async function fetchQuakes() {
    try {
      const j = await fetch('/api/quakes?days=30&min=1').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
      quakes = j.quakes || []; qStatus = j.status;
      for (const q of quakes) { q.km = epiKm(LISBOA[0], LISBOA[1], q); q.Ilx = lisbonI(q); }
    } catch (e) { qStatus = { erro: String(e.message || e) }; }
    paintQuakes(); hQ?.refresh(); invalidate();
  }
  function paintQuakes() {
    // in reach of the 3D map (the country view runs ~100 km out): pinned where they happened
    qLabels.set(quakes.filter((q) => q.km < 140 && (q.mag ?? 0) >= 1).map((q) => {
      const [x, y] = fwd(q.lat, q.lon), fresh = Date.now() - q.t < 864e5;
      return { x, y, z: Math.max(0, ground.at(x, y)) + 30, maxD: 260000, cls: `qk${fresh ? ' fresh' : ''}${qSel === q ? ' sel' : ''}`,
        html: `<i style="--c:${magCol(q.mag)};--s:${(10 + (q.mag ?? 1) * 5).toFixed(0)}px"></i><b>${q.mag != null ? f1(q.mag) : '?'}</b>`, onClick: () => select(q) };
    }));
    renderPanel();
  }
  function insetSvg() {
    if (!iberia) return '<div class="inset"></div>';
    const B = iberia.box, X = (lo) => (lo - B.W) * iberia.k * iberia.sc, Y = (la) => (B.N - la) * iberia.sc;
    // mainland, the Gulf of Cádiz and the Gorringe bank; the islands' quakes sit on the edge, faded, towards where they are
    const V = { W: -13.6, E: -4.4, S: 34.6, N: 44.1 }, vx = X(V.W), vy = Y(V.N), vw = X(V.E) - vx, vh = Y(V.S) - vy;
    const dots = quakes.filter((q) => q.mag != null && q.mag >= 1.5).slice().sort((a, b) => a.t - b.t).map((q) => {
      const out = q.lon < V.W || q.lon > V.E || q.lat < V.S || q.lat > V.N, cx = Math.min(X(V.E) - 1.5, Math.max(vx + 1.5, X(q.lon))), cy = Math.min(Y(V.S) - 1.5, Math.max(vy + 1.5, Y(q.lat)));
      const r = Math.max(0.6, (q.mag - 1) * 0.55), age = (Date.now() - q.t) / 864e5, op = out ? 0.35 : age < 1 ? 1 : age < 7 ? 0.8 : 0.5;
      return `<circle data-id="${esc(q.id)}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(2)}" fill="${magCol(q.mag)}" fill-opacity="${op}"${qSel === q ? ' class="sel"' : ''}/>`;
    }).join('');
    const lx = X(LISBOA[1]), ly = Y(LISBOA[0]);
    return `<svg class="inset" viewBox="${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}" role="img" aria-label="Mapa de sismos">
      <path class="land" d="${iberia.land}"/><path class="pt" d="${iberia.pt}"/><path class="bd" d="${iberia.borders}"/>${dots}
      <circle class="lx" cx="${lx}" cy="${ly}" r="0.9"/><text class="lxt" x="${lx + 1.4}" y="${ly - 1}">Lisboa</text></svg>`;
  }
  let qFilter = 'all';
  function renderPanel() {
    if (!qOn) { panel.hidden = true; return; }
    panel.hidden = false;
    const ok = qStatus && Object.values(qStatus).filter((v) => typeof v === 'number').length;
    const list = quakes.filter((q) => (qFilter === 'felt' ? q.felt || (q.Ilx ?? 0) >= 2.5 : qFilter === 'pt' ? q.km < 450 : (q.mag ?? 0) >= 2)).slice(0, 60);
    const big = quakes.reduce((b, q) => (q.mag != null && (!b || q.mag > b.mag) ? q : b), null);
    panel.innerHTML = `<div class="hd"><b>Sismos</b><small>${quakes.length ? `${quakes.length} nos últimos 30 dias${big ? ` · maior M${f1(big.mag)}` : ''}` : qStatus ? 'sem dados' : 'a carregar…'}</small>
        <button class="fold" type="button" aria-label="Recolher">▾</button><button class="x" type="button" aria-label="Fechar">×</button></div>
      <div class="body">${insetSvg()}
      <div class="tabs">${[['all', 'M ≥ 2'], ['pt', 'Perto (≤450 km)'], ['felt', 'Sentidos']].map(([k, l]) => `<button type="button" data-f="${k}"${qFilter === k ? ' class="on"' : ''}>${l}</button>`).join('')}</div>
      <ol class="qlist">${list.map((q) => `<li data-id="${esc(q.id)}"${qSel === q ? ' class="sel"' : ''}><span class="m" style="background:${magCol(q.mag)}">${q.mag != null ? f1(q.mag) : '?'}</span>
        <span class="pl"><b>${esc(q.place || '—')}</b><small>${ago(q.t)} · ${Math.round(q.depth ?? 0)} km prof. · ${nf(q.km)} km de Lisboa</small></span>
        <span class="il" title="Intensidade estimada em Lisboa">${q.Ilx != null && q.Ilx >= 1.5 ? roman(q.Ilx) : '·'}</span></li>`).join('') || '<li class="none">Nenhum sismo com estes filtros.</li>'}</ol>
      <em>${ok ? `IPMA · EMSC · USGS (${Object.entries(qStatus).map(([k, v]) => `${k} ${typeof v === 'number' ? v : '✕'}`).join(', ')})` : 'IPMA · EMSC · USGS'} · a coluna à direita é a intensidade estimada em Lisboa</em></div>`;
    panel.querySelector('.x').onclick = () => hQ.setOn(false);
    panel.querySelector('.fold').onclick = () => panel.classList.toggle('folded');
    for (const b of panel.querySelectorAll('.tabs button')) b.onclick = () => { qFilter = b.dataset.f; renderPanel(); };
    for (const li of panel.querySelectorAll('li[data-id]')) li.onclick = () => select(quakes.find((q) => q.id === li.dataset.id));
    for (const c of panel.querySelectorAll('svg circle[data-id]')) c.onclick = () => select(quakes.find((q) => q.id === c.dataset.id));
  }

  // a quake's card
  const qcard = document.createElement('div'); qcard.className = 'map-card seis-card'; qcard.hidden = true; document.body.appendChild(qcard);
  function select(q) {
    qSel = q || null; paintQuakes(); invalidate();
    document.body.classList.toggle('seis-card-open', !!q);
    if (!q) { qcard.hidden = true; return; }
    const I = q.Ilx, felt = q.felt ? (typeof q.felt === 'string' ? `sim, grau ${q.felt} (IPMA)` : typeof q.felt === 'number' ? `${nf(q.felt)} relatos (USGS)` : 'sim (IPMA)') : '—';
    const rows = [
      ['Magnitude', q.mag != null ? `${q.magType || 'M'} ${f1(q.mag)}` : 'por calcular'],
      ['Hora', `${when(q.t)} (${ago(q.t)})`],
      ['Profundidade', q.depth != null ? `${Math.round(q.depth)} km` : '—'],
      ['Distância a Lisboa', `${nf(q.km)} km`],
      ['Intensidade em Lisboa', I != null && I >= 1.5 ? `${roman(I)} · ${EMS[Math.round(Math.min(12, Math.max(1, I)))].toLowerCase()} (estimada, ±1)` : 'não sentido (estimado)'],
      ['Sentido', felt],
    ];
    const alt = (q.alt || []).map((a) => `${a.src} ${a.magType || 'M'} ${f1(a.mag)}`).join(' · ');
    qcard.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">M${q.mag != null ? f1(q.mag) : '?'} · ${esc(q.place || 'sismo')}</b>
      <small>${esc(q.srcs.join(' + '))}${alt ? ` · também ${esc(alt)}` : ''}</small>
      <dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      <div class="acts">${q.mag != null && q.mag >= 3 ? '<button type="button" class="sim">Simular em Lisboa</button>' : ''}${q.km < 140 ? '<button type="button" class="go">Ver no mapa</button>' : ''}
      ${Object.entries(q.links || {}).filter(([, u]) => u).map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(k)} ↗</a>`).join('')}</div>
      <em>Intensidade em Lisboa: Atkinson &amp; Wald (2007), terreno médio. Hora de Lisboa.</em>`;
    qcard.hidden = false;
    qcard.querySelector('.x').onclick = () => select(null);
    qcard.querySelector('.sim')?.addEventListener('click', () => { simulate({ id: 'live', name: `M${f1(q.mag)} · ${q.place || 'sismo'}`, M: q.mag, depth: q.depth ?? 10, lat: q.lat, lon: q.lon, note: `Sismo real de ${when(q.t)} (${q.srcs.join(', ')}), repetido como cenário.` }); select(null); });
    qcard.querySelector('.go')?.addEventListener('click', () => flyTo(q.lat, q.lon, Math.max(4000, q.km * 300)));
  }
  function flyTo(lat, lon, range) {
    const [x, y] = fwd(lat, lon), t = new THREE.Vector3(x, Math.max(0, ground.at(x, y)), -y);
    const off = camera.position.clone().sub(controls.target); off.setLength(range);
    if (off.y < range * 0.5) off.y = range * 0.6;
    controls.target.copy(t); camera.position.copy(t).add(off); controls.update?.(); invalidate();
  }
  const hQ = registerLayer({
    id: 'sismos', label: 'Sismos', group: 'live', icon: ICONS.quake,
    about: 'Earthquakes around Portugal in the last 30 days (IPMA, EMSC, USGS merged), with the estimated shaking intensity in Lisbon',
    status: () => (qOn ? (quakes.length ? `${quakes.length} em 30 dias` : qStatus ? 'sem dados' : 'a carregar') : ''),
    set(v) {
      qOn = v; qLabels.show(v);
      if (v) { if (!iberia) fetch('/layers/seismic/iberia.json').then((r) => r.json()).then((j) => { iberia = j; renderPanel(); }).catch(() => {}); fetchQuakes(); clearInterval(qTimer); qTimer = setInterval(fetchQuakes, 120000); }
      else { clearInterval(qTimer); select(null); }
      renderPanel(); invalidate();
    },
    ask: [{
      name: 'recent_earthquakes', label: ['Sismos recentes', 'Recent earthquakes'],
      description: 'Earthquakes around Portugal (mainland, Madeira, Azores, Gulf of Cádiz, Iberia) from IPMA, EMSC and USGS: time, magnitude, depth, place, distance to Lisbon and the estimated intensity felt in Lisbon (Atkinson & Wald 2007, EMS-98 roman).',
      input_schema: { type: 'object', properties: { days: { type: 'number', description: 'look back this many days (1–30), default 30' }, min_magnitude: { type: 'number', description: 'default 2' }, max_km_from_lisbon: { type: 'number' } } },
      async run({ days = 30, min_magnitude = 2, max_km_from_lisbon = 1e9 } = {}) {
        if (!quakes.length) await fetchQuakes();
        if (!quakes.length) return { error: 'earthquake feeds unavailable right now' };
        const t0 = Date.now() - Math.min(30, days) * 864e5;
        const l = quakes.filter((q) => q.t >= t0 && (q.mag ?? 0) >= min_magnitude && q.km <= max_km_from_lisbon);
        return { count: l.length, sources: qStatus, quakes: l.slice(0, 25).map((q) => ({ time_lisbon: when(q.t), magnitude: q.mag, type: q.magType, depth_km: q.depth, place: q.place, lat: q.lat, lon: q.lon, km_from_lisbon: Math.round(q.km), lisbon_intensity_est: q.Ilx != null && q.Ilx >= 1.5 ? roman(q.Ilx) : 'not felt', felt: q.felt || null, agencies: q.srcs })) };
      },
    }],
  });

  // ════════════════════════ scenario ════════════════════════
  // alpha = (I − 0.5) / 11, so the overlay's contour lines fall between intensity degrees (black on water: untinted)
  // the overlay spans the whole map (areas.txt) on a ~70 m grid (140 m on phones)
  const box = (() => { const [x0, y0] = fwd(38.4205, -9.5095), [x1, y1] = fwd(38.9560, -8.6395); return [x0, y0, x1, y1]; })();
  const W = mobile ? 540 : 1080, H = Math.round((W * (box[3] - box[1])) / (box[2] - box[0]));
  let ov = null, sOn = false, view = 'dmg', shift = 0, src = SCENARIOS[0], soil = null, painted = '', custom = null, picking = false;
  const owner = {};
  const epiLabel = createLabels(camera, canvas, 'quake');
  const spanel = document.createElement('div'); spanel.className = 'seis-panel scen-panel'; spanel.hidden = true; stack.appendChild(spanel);
  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const MMI_RGB = MMI_COL.map(hex);
  function mmiRgb(I) {   // ShakeMap colours, continuous between integer intensities
    const x = Math.max(1, Math.min(11.99, I)), i = Math.floor(x), f = x - i, a = MMI_RGB[i], b = MMI_RGB[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  async function paint() {
    soil = await loadSoil();
    const key = `${src.id}|${src.M}|${src.lat}|${src.lon}|${src.depth}`; if (painted === key) return; painted = key;
    if (!ov) ov = createOverlay(box, W, H);
    src.bias = scenarioBias(src, soil.at);
    const d = ov.data;
    for (let j = 0; j < H; j++) {
      const la = inv(0, ov.y(j))[0];
      for (let i = 0; i < W; i++) {
        const lo = inv(ov.x(i), 0)[1], vs = soil.at(la, lo), I = intensityAt(src, la, lo, vs), c = mmiRgb(I), o = (j * W + i) * 4;
        if (!vs) { d[o] = d[o + 1] = d[o + 2] = 0; d[o + 3] = 0; continue; }   // water: black = no data (overlay mode 2), untinted
        d[o] = Math.max(8, c[0]); d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = Math.round(Math.max(0, Math.min(1, (I - 0.5) / 11)) * 255);
      }
    }
    ov.upload(); setEpi(); renderScen();
  }
  function show() {
    if (!ov || !sOn) return;
    OU.uOvBox.value.set(...box);   // (another layer may have set its own box)
    ov.show(owner, { k: view === 'dmg' ? 0.38 : 0.72, lev: 11, mode: 2 });
    SU.uSeis.value = view === 'dmg' ? 1 : 0; SU.uSeisShift.value = shift;
    invalidate();
  }
  function setEpi() {
    const pts = [];
    if (src.lat != null) { const km = epiKm(LISBOA[0], LISBOA[1], src); if (km < 140) { const [x, y] = fwd(src.lat, src.lon); pts.push({ x, y, z: Math.max(0, ground.at(x, y)) + 40, maxD: 260000, cls: 'qk epi', html: `<i style="--c:#d7301f;--s:22px"></i><b>M${f1(src.M)}</b>` }); } }
    epiLabel.set(pts); epiLabel.show(sOn);
  }
  function simulate(s) {
    custom = { ...s, id: 'custom' }; src = custom; painted = '';
    if (!hS.on) hS.setOn(true); else paint().then(show);
  }
  // Intensity at a point for the current scenario, with the soil there
  const Iat = (lat, lon) => intensityAt(src, lat, lon, soil?.at(lat, lon) ?? 0);

  function renderScen() {
    if (!sOn) { spanel.hidden = true; return; }
    spanel.hidden = false;
    const opts = [...SCENARIOS, ...(custom ? [custom] : [])];
    const IL = soil ? Iat(...LISBOA) : null;
    const dist = src.lat != null ? epiKm(LISBOA[0], LISBOA[1], src) : null;
    spanel.innerHTML = `<div class="hd"><b>Cenário sísmico</b><small>${esc(src.name)}</small><button class="fold" type="button" aria-label="Recolher">▾</button><button class="x" type="button" aria-label="Fechar">×</button></div>
      <div class="body">
      <label class="row"><span>Sismo</span><select class="sc">${opts.map((o) => `<option value="${esc(o.id)}"${o === src ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}<option value="__new">Novo: toque no mapa…</option></select></label>
      ${src.id === 'custom' ? `<label class="row"><span>Magnitude <b>${f1(src.M)}</b></span><input class="mag" type="range" min="4" max="9" step="0.1" value="${src.M}"></label>
        <label class="row"><span>Profundidade <b>${Math.round(src.depth)} km</b></span><input class="dep" type="range" min="2" max="60" step="1" value="${src.depth}"></label>
        <button type="button" class="move${picking ? ' on' : ''}">${picking ? 'Toque no mapa para pôr o epicentro' : 'Mover epicentro'}</button>` : ''}
      <div class="seg view">${[['dmg', 'Danos nos edifícios'], ['int', 'Abalo (intensidade)']].map(([k, l]) => `<button type="button" data-v="${k}"${view === k ? ' class="on"' : ''}>${l}</button>`).join('')}</div>
      <div class="seg unc" title="Incerteza do modelo de abalo (±1 desvio-padrão)">${[[-SIGMA, 'Otimista'], [0, 'Central'], [SIGMA, 'Pessimista']].map(([k, l]) => `<button type="button" data-s="${k}"${Math.abs(shift - k) < 1e-6 ? ' class="on"' : ''}>${l}</button>`).join('')}</div>
      <div class="kpi"><div><b style="color:${MMI_COL[Math.round(Math.min(12, Math.max(1, (IL ?? 0) + shift)))]}">${IL != null ? roman(IL + shift) : '…'}</b><small>na Baixa</small></div>
        <div><b>${dist != null ? nf(dist) : '—'} km</b><small>de Lisboa</small></div><div><b>M${f1(src.M)}</b><small>${Math.round(src.depth)} km prof.</small></div></div>
      ${view === 'dmg' ? `<div class="bar dmg">${DMG_COL.map((c, k) => `<span style="background:${c}" title="${GRADES[k]}">D${k}</span>`).join('')}</div><small class="cap">dano médio esperado (EMS-98): D0 nenhum … D5 colapso · toque num edifício</small>`
        : `<div class="bar mmi">${[4, 5, 6, 7, 8, 9, 10, 11].map((k) => `<span style="background:${MMI_COL[k]}">${roman(k)}</span>`).join('')}</div><small class="cap">intensidade EMS-98 / MMI, cores ShakeMap · linhas a cada grau</small>`}
      <p class="note">${esc(src.note || '')}${src.bias ? ` Modelo ajustado ${src.bias > 0 ? '+' : ''}${f1(src.bias)} graus para coincidir com as intensidades observadas.` : ''}</p>
      <em>Estimativa de rastreio, não uma avaliação estrutural. Abalo: Atkinson &amp; Wald 2007 + solo (Vs30 do relevo, Wald &amp; Allen 2007). Danos: método macrossísmico (Lagomarsino &amp; Giovinazzi 2006) por época e altura de cada edifício (época estimada quando não há dados).</em></div>`;
    spanel.querySelector('.x').onclick = () => hS.setOn(false);
    spanel.querySelector('.fold').onclick = () => spanel.classList.toggle('folded');
    spanel.querySelector('.sc').onchange = (e) => {
      const v = e.target.value;
      if (v === '__new') { picking = true; custom = { id: 'custom', name: 'Personalizado', M: 6.5, depth: 10, lat: 38.85, lon: -9.0, note: 'Sismo à sua escolha. Toque no mapa para mover o epicentro.' }; src = custom; painted = ''; paint().then(show); renderScen(); return; }
      src = opts.find((o) => o.id === v) || SCENARIOS[0]; picking = false; painted = ''; paint().then(show);
    };
    const live = (sel, f) => { const el = spanel.querySelector(sel); if (!el) return; el.oninput = () => { f(+el.value); el.previousElementSibling.querySelector('b').textContent = sel === '.mag' ? f1(+el.value) : `${el.value} km`; }; el.onchange = () => { painted = ''; paint().then(show); }; };
    live('.mag', (v) => { src.M = v; src.name = `Personalizado · M${f1(v)}`; });
    live('.dep', (v) => { src.depth = v; });
    spanel.querySelector('.move')?.addEventListener('click', () => { picking = !picking; renderScen(); });
    for (const b of spanel.querySelectorAll('.view button')) b.onclick = () => { view = b.dataset.v; show(); renderScen(); };
    for (const b of spanel.querySelectorAll('.unc button')) b.onclick = () => { shift = +b.dataset.s; show(); renderScen(); };
  }

  // ── taps: epicentre placement, or a building's damage card ──
  const bcard = document.createElement('div'); bcard.className = 'map-card seis-card'; bcard.hidden = true; document.body.appendChild(bcard);
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), inv4 = new THREE.Matrix4(), lray = new THREE.Ray();
  function groundHit(cx, cy) {
    const o = ray.ray.origin, d = ray.ray.direction;
    if (d.y > -1e-3) return null;
    let h = 0, t = 0;
    for (let it = 0; it < 4; it++) { t = (h - o.y) / d.y; h = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t))); }
    return [o.x + d.x * t, -(o.z + d.z * t)];
  }
  function buildingHit() {
    const cand = [];
    scene.traverse((o) => { if (o.isMesh && o.visible && o.name.startsWith('buildings') && !o.userData.farMerged) { o.geometry.boundingSphere || o.geometry.computeBoundingSphere(); const s = o.geometry.boundingSphere.clone().applyMatrix4(o.matrixWorld); const t = ray.ray.intersectSphere(s, new THREE.Vector3()); if (t) cand.push([ray.ray.origin.distanceTo(s.center) - s.radius, o]); } });
    cand.sort((a, b) => a[0] - b[0]);
    let best = null;
    for (const [near, o] of cand.slice(0, 12)) {
      if (best && near > best.distance) break;
      const g = o.geometry; g.boundsTree ||= new MeshBVH(g, { indirect: true, maxLeafSize: 8, range: { start: 0, count: Infinity } });
      inv4.copy(o.matrixWorld).invert(); lray.copy(ray.ray).applyMatrix4(inv4);
      const hit = g.boundsTree.raycastFirst(lray, THREE.DoubleSide);
      if (!hit) continue;
      hit.point.applyMatrix4(o.matrixWorld); hit.distance = hit.point.distanceTo(ray.ray.origin);
      if (!best || hit.distance < best.distance) best = { ...hit, mesh: o };
    }
    return best;
  }
  function attrsAt(hit) {
    const g = hit.mesh.geometry, v = hit.face?.a ?? (g.index ? g.index.getX(hit.faceIndex * 3) : hit.faceIndex * 3);
    const A = g.attributes, gene = A.aGene ? Math.round(A.aGene.getX(v) * 255) : 0;
    const variant = Math.round(A.aStyle.getY(v) * 8), seed = Math.round(A.aStyle.getZ(v) * 4096) / 4096;
    // walls carry wall height and storey height; roofs only the wall height (storey height: the builder's default per style)
    const h = A.aInfo.getX(v) * 128, fh = A.aInfo.getY(v) * 8 || (variant === 0 ? 3.4 : variant === 3 ? 3.3 : variant === 8 ? 2.9 : variant === 4 ? 4.4 : 3.0);
    return { era: gene % 8, variant, ms: (seed * 23.17) % 1, h, storeys: Math.max(1, Math.round(h / fh)), known: gene % 8 > 0 };
  }
  function buildingCard(hit) {
    const b = attrsAt(hit), [la, lo] = inv(hit.point.x, -hit.point.z), ty = typeFor(b), T = TYPES[ty], V = vIndex(ty, b.storeys);
    const vs = soil.at(la, lo), I = intensityAt(src, la, lo, vs) + shift, mu = meanDamage(I, V), p = damagePmf(mu);
    const lo4 = damagePmf(meanDamage(I - SIGMA, V)), hi4 = damagePmf(meanDamage(I + SIGMA, V));
    const heavy = (q) => q[4] + q[5];
    bcard.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">${esc(T.name)}</b>
      <small>${b.storeys} piso${b.storeys > 1 ? 's' : ''} · ~${Math.round(b.h)} m · classe EMS-98 ${T.ems} · V = ${V.toFixed(2)}${b.known ? '' : ' · época estimada pelo estilo'}</small>
      <dl><div><dt>Solo (Vs30)</dt><dd>${vs ? `${vs} m/s · ${vs < 180 ? 'muito brando' : vs < 360 ? 'brando' : vs < 760 ? 'rijo' : 'rocha'}` : '—'}</dd></div>
      <div><dt>Intensidade aqui</dt><dd>${roman(I)} (${f1(I)} ± ${f1(SIGMA)})</dd></div>
      <div><dt>Dano médio esperado</dt><dd>${f1(mu)} · ${GRADES[Math.min(5, Math.round(mu))].slice(3)}</dd></div>
      <div><dt>Dano muito grave ou colapso</dt><dd>${Math.round(heavy(p) * 100)}% (${Math.round(heavy(lo4) * 100)}–${Math.round(heavy(hi4) * 100)}%)</dd></div></dl>
      <div class="pmf">${p.map((x, k) => `<div><span style="height:${Math.max(2, x * 100)}%;background:${DMG_COL[k]}"></span><small>D${k}</small><b>${Math.round(x * 100)}%</b></div>`).join('')}</div>
      <em>${esc(src.name)} · probabilidades por grau de dano (distribuição beta, Lagomarsino &amp; Giovinazzi 2006). Entre parênteses: ±1σ no abalo.</em>`;
    bcard.hidden = false; document.body.classList.add('seis-card-open'); bcard.querySelector('.x').onclick = () => { bcard.hidden = true; document.body.classList.remove('seis-card-open'); };
  }
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!sOn || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const r = canvas.getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, camera);
      if (picking && src.id === 'custom') {
        const p = groundHit(); if (!p) return;
        [src.lat, src.lon] = inv(p[0], p[1]); picking = false; painted = ''; paint().then(show); return;
      }
      if (view !== 'dmg' || !soil) return;
      const hit = buildingHit(); if (hit) { claimTap('seismic'); buildingCard(hit); } else bcard.hidden = true;
    }, 0);
  });

  const hS = registerLayer({
    id: 'cenario', label: 'Cenário sísmico', group: 'analysis', icon: ICONS.scen, exclusive: 'map',
    about: 'Earthquake scenario (1755, 1531, 1909, 1969 or a custom one): shaking intensity everywhere on the map from magnitude, distance and soil, and each building coloured by its expected damage grade (EMS-98 macroseismic method by era and height). Tap a building for its damage odds.',
    status: () => (sOn ? src.name : ''),
    set(v) {
      sOn = v;
      if (v) paint().then(show);
      else { ov?.hide(owner); SU.uSeis.value = 0; bcard.hidden = true; picking = false; }
      epiLabel.show(v); renderScen(); invalidate();
    },
    ask: [{
      name: 'earthquake_scenario_at', label: ['Cenário sísmico num local', 'Earthquake scenario at a place'],
      description: 'Shaking and expected building damage at a place in the Lisbon area for a historical or custom earthquake. Scenarios: 1755 (Great Lisbon earthquake, Mw 8.5 offshore), 1531 (Lower Tagus, Mw ~6.9), 1909 (Benavente, Mw 6.0), 1969 (Gorringe, Mw 7.8), or custom (give magnitude, epicentre lat/lon, depth). Returns EMS-98 intensity ±1σ, soil Vs30, and the probability of very heavy damage/collapse (D4–D5) per building type and height. Screening-level estimate.',
      input_schema: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' }, scenario: { type: 'string', enum: ['1755', '1531', '1909', '1969', 'custom'] }, magnitude: { type: 'number' }, epicentre_lat: { type: 'number' }, epicentre_lon: { type: 'number' }, depth_km: { type: 'number' } }, required: ['lat', 'lon'] },
      async run({ lat, lon, scenario = '1755', magnitude, epicentre_lat, epicentre_lon, depth_km = 10 }) {
        const s0 = await loadSoil();
        let sc = SCENARIOS.find((x) => x.id === scenario);
        if (scenario === 'custom') { if (magnitude == null || epicentre_lat == null || epicentre_lon == null) return { error: 'custom needs magnitude, epicentre_lat, epicentre_lon' }; sc = { id: 'custom', name: `M${magnitude}`, M: magnitude, depth: depth_km, lat: epicentre_lat, lon: epicentre_lon }; }
        if (!sc) return { error: 'unknown scenario' };
        const s = { ...sc }; s.bias = scenarioBias(s, s0.at);
        const vs = s0.at(lat, lon), I = intensityAt(s, lat, lon, vs);
        const types = [[1, 2], [2, 4], [3, 5], [4, 4], [5, 7], [6, 8], [7, 10]].map(([t, n]) => { const V = vIndex(t, n), q = (x) => { const p = damagePmf(meanDamage(x, V)); return Math.round((p[4] + p[5]) * 100); }; return { type: TYPES[t].name, storeys: n, p_D4_D5_pct: q(I), range_pct: [q(I - SIGMA), q(I + SIGMA)] }; });
        return { scenario: s.name, intensity_ems98: roman(I), intensity: Math.round(I * 10) / 10, sigma: SIGMA, vs30_m_s: vs || null, km_to_source: Math.round(epiKm(lat, lon, s)), calibration_shift: Math.round((s.bias || 0) * 10) / 10, buildings: types,
          method: 'Atkinson & Wald 2007 IPE (CEUS) + Vs30 site term; Lagomarsino & Giovinazzi 2006 macroseismic damage; soil from slope (Wald & Allen 2007) with valley-floor alluvium' };
      },
    }],
  });
  window.__seismic = { simulate, get src() { return src; }, Iat, quakes: () => quakes, select, setView: (v) => { view = v; show(); renderScen(); } };

  return {
    update() { qLabels.update(); epiLabel.update(); if (sOn && ov && !ov.owns(owner)) { SU.uSeis.value = 0; } },
  };
}
