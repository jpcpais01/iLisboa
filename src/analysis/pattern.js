// Padrões (pattern of life): what is unusual in the city right now, against its own normal rhythm.
// The pattern-collector Action (pipeline/pattern/collector.mjs) learns, for every 1 km of main road, every bus line, the
// airport, low-flying helicopters and the reaches of the Tagus, what is normal for each day type and quarter hour, and
// publishes every 15 min what deviates, grouped into events with an explanation (a match nearby, rain, a closure, a
// second sensor that agrees). Data: /api/events?pattern=now (api/_lib/pattern.js).
// On the map: the ground is tinted where traffic is slower (warm) or emptier (cool) than usual for this time, and each
// event stands as a pill coloured by severity; tap one for its card: now vs normal, since when, why, and today's curve
// against the normal band. The legend lists them all. Vehicles and infrastructure only: no individual is tracked.
import { createOverlay } from '../layers/overlay.js';
import { overlayUniforms as U } from '../materials.js';
import { createLabels } from '../layers/labels.js';
import { ramp } from '../layers/palette.js';
import { registerLayer, GROUPS, geo } from '../layers/registry.js';
import './pattern.css';

const ICON = '<path d="M3 12h3l2.5-6 4 12 3-8 2 4H21"/>';
const SEVC = ['#e0a100', '#ef6c00', '#c62828'], SEVN = ['baixo', 'médio', 'alto'];
const KIND = { tr: 'Trânsito', bs: 'Autocarros', ln: 'Carreira', op: 'Operador', ap: 'Aeroporto', lo: 'Helicóptero', sh: 'Rio', sx: 'Navio' };
const UNIT = { tr: (v) => `${Math.round(v * 100)}% do livre`, bs: (v) => `${Math.round(v * 3.6)} km/h`, ln: (v) => `${fmt1(v)} veíc.`, op: (v) => `${Math.round(v)} veíc.`, ap: (v) => `${fmt1(v)} /15 min`, lo: (v) => `${fmt1(v)} min`, sh: (v) => `${fmt1(v)} navios` };
const SLOW = ['#fde39a', '#f98e52', '#e8553f', '#b8234f', '#7a1260'], FAST = ['#cfe8f3', '#7fb8da', '#3d85c6', '#1f4e9c'];
const fmt1 = (v) => (Math.round(v * 10) / 10).toLocaleString('pt-PT');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hm = (t) => new Date(t * 1000).toLocaleTimeString('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' });
const ago = (s) => (s < 90 ? 'agora mesmo' : s < 3600 ? `há ${Math.round(s / 60)} min` : `há ${fmt1(s / 3600)} h`);

export function initPattern({ scene, ground, camera, canvas, bounds, mobile, invalidate = () => {} }) {
  const box = [Math.min(-15000, bounds.minX - 500), Math.min(-9000, bounds.minY - 500), Math.max(12000, bounds.maxX + 500), Math.max(12000, bounds.maxY + 500)];
  const CELL = 1000, W = Math.ceil((box[2] - box[0]) / CELL), H = Math.ceil((box[3] - box[1]) / CELL);
  const ovBox = [box[0], box[1], box[0] + W * CELL, box[1] + H * CELL];
  const ov = createOverlay(ovBox, W, H);
  const labels = createLabels(camera, canvas, 'pat');
  let on = false, data = null, err = '', timer = 0, sel = null;

  const card = document.createElement('div'); card.className = 'map-card pat-card'; card.hidden = true; document.body.appendChild(card);
  const legend = document.createElement('div'); legend.className = 'legend wx-legend pat-legend';

  async function load() {
    try {
      const r = await fetch('/api/events?pattern=now', { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || r.status);
      data = d; err = '';
    } catch (e) { err = String(e.message || e); }
    paint(); h?.refresh(); invalidate();
  }
  function paint() {
    // ground tint: traffic (else bus speed) deviation per 1 km cell; bilinear filtering blends the cells
    ov.data.fill(0);
    const seen = new Set(), c = [0, 0, 0];
    for (const [k, cx, cy, z, learning] of data?.field || []) {
      const i = cx - Math.floor(ovBox[0] / CELL), j = cy - Math.floor(ovBox[1] / CELL);
      if (i < 0 || j < 0 || i >= W || j >= H) continue;
      if (k === 'bs' && seen.has(j * W + i)) continue;
      if (k === 'tr') seen.add(j * W + i);
      const a = Math.min(0.85, Math.max(0, (Math.abs(z) - 1.2) / 3)) * (learning ? 0.5 : 1);
      if (!a) continue;
      ramp(z < 0 ? SLOW : FAST, Math.min(1, (Math.abs(z) - 1.2) / 4), c);
      const o = (j * W + i) * 4; ov.data[o] = c[0]; ov.data[o + 1] = c[1]; ov.data[o + 2] = c[2]; ov.data[o + 3] = Math.round(a * 255);
    }
    ov.upload();
    if (on) { U.uOvBox.value.set(...ovBox); ov.show(api, { k: 0.75, mode: 1 }); }
    // the events, as pills standing over the place
    const evs = data?.events || [];
    labels.set(evs.map((e) => ({
      x: e.x, y: e.y, z: (ground?.at?.(e.x, e.y) || 0) + 45 + Math.min(e.r, 2000) * 0.04, maxD: 60000,
      cls: `pat-pin s${e.sev}${e.learning ? ' learning' : ''}${e.stale ? ' stale' : ''}${sel === e.id ? ' sel' : ''}`,
      html: `<i></i><span>${esc(KIND[e.kind] || '')}</span>`,
      onClick: () => select(e.id, true),
    })));
    labels.show(on);
    paintLegend();
    if (sel) { const e = evs.find((x) => x.id === sel) || (data?.recent || []).find((x) => x.id === sel); if (e) showCard(e); }
  }
  function paintLegend() {
    const evs = data?.events || [], n = evs.length, L = data?.learn || {};
    const days = Math.max(L.tr || 0, L.bs || 0);
    legend.innerHTML = `<b class="pat-h">${err && !data ? 'Sem dados ainda' : n ? `${n} ${n === 1 ? 'anomalia' : 'anomalias'} agora` : 'Tudo dentro do normal'}</b>`
      + `<div class="bar" style="background:linear-gradient(90deg, ${[...SLOW].reverse().join(', ')}, transparent 50%, ${FAST.join(', ')})"></div>`
      + '<div class="pat-ends"><span>mais lento</span><span>normal</span><span>mais fluido</span></div>'
      + (data ? `<small>Normal = ${esc(data.slot?.dtypeName || '')} às ${String(data.slot?.h ?? '').padStart(2, '0')}h, aprendido com ${days < 1 ? 'menos de 1 dia' : `${fmt1(days)} dias`} de histórico${days < 7 ? ' (ainda a aprender: só desvios grandes contam)' : ''}</small>` : `<small>${esc(err ? 'O coletor ainda não publicou (pattern-collector).' : 'a carregar…')}</small>`)
      + (n || data?.recent?.length ? '<button type="button" class="pat-list-btn">Ver lista</button>' : '');
    legend.querySelector('.pat-list-btn')?.addEventListener('click', (ev) => { ev.stopPropagation(); showList(); });
  }

  // ─── cards ───
  function spark(s, kind, dir) {
    if (!s?.e?.length) return '';
    const Wd = 300, Hd = 74, n = s.e.length, f = 1;
    const hi = s.e.map((m, i) => m + 2 * s.sd[i]), lo = s.e.map((m, i) => Math.max(0, m - 2 * s.sd[i]));
    const vals = [...hi, ...lo, ...(s.o || []).filter((v) => v != null)];
    const mx = Math.max(...vals) * 1.05 * f || 1, mn = Math.min(0, ...vals);
    const X = (i) => (i / (n - 1)) * Wd, Y = (v) => Hd - 4 - ((v - mn) / (mx - mn || 1)) * (Hd - 10);
    const band = `M${hi.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('L')}L${lo.map((v, i) => `${X(n - 1 - i).toFixed(1)},${Y(lo[n - 1 - i]).toFixed(1)}`).join('L')}Z`;
    const mean = `M${s.e.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('L')}`;
    let obs = '', seg = false;
    (s.o || []).forEach((v, i) => { if (v == null) { seg = false; return; } obs += `${seg ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; seg = true; });
    const last = (s.o || []).length - 1, lv = s.o?.[last];
    const ticks = [0, 6, 12, 18, 24].map((h) => `<text x="${Math.min(Wd - 8, Math.max(6, (h / 24) * Wd))}" y="${Hd + 10}">${h}h</text>`).join('');
    return `<svg class="pat-spark" viewBox="0 -2 ${Wd} ${Hd + 14}" role="img" aria-label="Hoje contra o normal"><path class="band" d="${band}"/><path class="mean" d="${mean}"/><path class="obs" d="${obs}"/>`
      + (lv != null ? `<circle cx="${X(last)}" cy="${Y(lv)}" r="3.2"/>` : '') + `${ticks}</svg><div class="pat-key"><span class="k-obs">hoje</span><span class="k-band">normal (faixa habitual)</span></div>`;
  }
  function showCard(e) {
    const s0 = e.sigs?.[0], k = e.kind, u = UNIT[k];
    const rows = [];
    if (s0 && u && k !== 'sx') { rows.push(['Agora', u(s0.x)], [`Normal (${e.norm})`, `${u(s0.m)} (±${u(s0.sd).split(' ')[0]})`], ['Desvio', `${s0.z > 0 ? '+' : ''}${fmt1(s0.z)} σ`]); }
    rows.push(['Desde', `${hm(e.since)}${e.stale ? ' · a acalmar' : ''}`]);
    if (e.sigs?.length > 1) rows.push(['Abrange', `${e.sigs.length}${e.sigs.length >= 8 ? '+' : ''} ${k === 'ln' ? 'carreiras' : 'zonas de 1 km'}`]);
    const why = (e.why || []).map((w) => `<li>${esc(w)}</li>`).join('');
    card.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button>`
      + `<span class="pat-sev s${e.sev}">${SEVN[e.sev]}${e.learning ? ' · a aprender' : ''}</span>`
      + `<b class="ti">${esc(e.title)}</b><small>${esc(e.where || '')}</small>`
      + `<dl>${rows.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>`
      + (why ? `<ul class="pat-why">${why}</ul>` : '<p class="pat-why none">Sem explicação conhecida: nada no calendário, sem chuva, sem cortes reportados.</p>')
      + spark(e.series, k, e.dir)
      + `<em>Padrões · normal aprendido por local, tipo de dia e quarto de hora · ${esc(SRC[k] || '')} · ${data ? `atualizado ${ago(Math.max(0, Date.now() / 1000 - data.t))}` : ''}</em>`;
    card.hidden = false;
    card.querySelector('.x').onclick = () => { card.hidden = true; sel = null; paint(); };
  }
  const SRC = { tr: 'TomTom Traffic Flow', bs: 'GPS Carris + Carris Metropolitana', ln: 'GPS Carris/CM vs horário GTFS', op: 'GPS Carris/CM vs horário GTFS', ap: 'ADS-B (adsb.lol)', lo: 'ADS-B (adsb.lol)', sh: 'AIS (aisstream.io)', sx: 'AIS (aisstream.io)' };
  function showList() {
    const evs = data?.events || [], rec = data?.recent || [];
    const row = (e, old) => `<button type="button" class="pat-row s${e.sev}" data-id="${esc(e.id)}"><i></i><span><b>${esc(e.title)}</b><small>${esc(e.where || '')} · ${old ? `${hm(e.since)}–${hm(e.end)}` : `desde ${hm(e.since)}`}</small></span></button>`;
    card.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">Fora do normal</b><small>${evs.length ? 'Agora, do mais grave para o menos' : 'Nada agora'}</small>`
      + `<div class="pat-rows">${evs.map((e) => row(e, false)).join('')}</div>`
      + (rec.length ? `<small class="pat-sub">Últimas 24 h</small><div class="pat-rows">${rec.slice(0, 12).map((e) => row(e, true)).join('')}</div>` : '')
      + '<em>Padrões · tocar numa linha leva ao local</em>';
    card.hidden = false; sel = null;
    card.querySelector('.x').onclick = () => { card.hidden = true; };
    card.querySelectorAll('.pat-row').forEach((b) => b.addEventListener('click', () => select(b.dataset.id, true)));
  }
  function select(id, fly) {
    const e = (data?.events || []).find((x) => x.id === id) || (data?.recent || []).find((x) => x.id === id);
    if (!e) return null;
    sel = id; showCard(e); paint();
    if (fly && !e.sigs?.[0]?.key?.startsWith('op:') && !(e.x === 0 && e.y === 1500)) window.__marks?.flyTo?.(e.x, e.y, Math.min(9000, Math.max(1400, e.r * 2.4)), { orbit: true });
    return e;
  }

  const api = {
    attach() {},
    set(v) {
      on = v;
      if (v) { load(); clearInterval(timer); timer = setInterval(load, 60000); U.uOvBox.value.set(...ovBox); ov.show(api, { k: 0.75, mode: 1 }); }
      else { clearInterval(timer); ov.hide(api); card.hidden = true; sel = null; }
      labels.show(v); invalidate();
    },
    status: () => (!on ? 'o que está fora do normal' : err && !data ? 'sem dados' : !data ? 'a carregar…' : data.events.length ? `${data.events.length} fora do normal` : 'tudo normal'),
    legend,
    update() { if (on) labels.update(); },
    get data() { return data; },
    select, load,
  };

  const kindEnum = Object.keys(KIND);
  const brief = (e) => ({
    id: e.id, kind: KIND[e.kind], severity: SEVN[e.sev], learning: !!e.learning, title: e.title, where: e.where, lat: e.lat, lon: e.lon,
    since: hm(e.since), ended: e.end ? hm(e.end) : undefined, now: e.sigs?.[0] ? e.sigs[0].x : undefined, normal: e.sigs?.[0] ? e.sigs[0].m : undefined,
    z: e.sigs?.[0]?.z, unit: e.sigs?.[0] && UNIT[e.kind] ? UNIT[e.kind](1).replace(/^[\d,.]+\s*/, '') : undefined, why: e.why, corroborated_by: e.corr,
  });
  const h = registerLayer({
    id: 'padroes', label: 'Padrões', group: GROUPS.analysis ? 'analysis' : 'city', icon: ICON, exclusive: 'map',
    set: (v) => api.set(v), status: api.status, legend,
    about: 'Pattern of life: what is unusual in the city right now against its own learned rhythm (per 1 km of main road, bus line, the airport, low helicopters and the Tagus; per day type and quarter hour). Events with severity, since when and a likely explanation (match/concert nearby, rain, closures, a second sensor agreeing). Sources: TomTom flow, Carris/CM GPS vs GTFS timetable, ADS-B, AIS. Vehicles and infrastructure only.',
    ask: [
      {
        name: 'pattern_anomalies', label: ['a ver o que está fora do normal', 'checking what is out of the ordinary'],
        description: 'What is out of the ordinary in Lisbon RIGHT NOW (and optionally in the last 24 h): traffic much slower or emptier than usual for this place and time, bus lines with fewer vehicles than their timetable and normal, an operator-wide shortfall (strike or GPS outage), airport landings/take-offs off their usual rate, helicopters hovering low, unusual river traffic, ships going dark. Each event has severity, since when, now vs normal, z-score and likely explanations. Also switches the Padrões map on and selects the top event. Use for "anything unusual today?", "why is traffic bad near X?", "is there a strike?".',
        input_schema: { type: 'object', properties: {
          kind: { type: 'string', enum: kindEnum, description: 'tr traffic, bs bus speed, ln bus line, op operator, ap airport, lo helicopters, sh river traffic, sx a ship' },
          lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'Only events within this distance of lat/lon (default 3000)' },
          include_recent: { type: 'boolean', description: 'Also events that ended in the last 24 h' },
        } },
        async run({ kind, lat, lon, radius_m = 3000, include_recent = false }) {
          if (!on) h.setOn(true);
          if (!data) await load();
          if (!data) return { error: `Pattern data not available yet (${err || 'loading'}).` };
          const c = Number.isFinite(lat) && Number.isFinite(lon) ? geo.toLocal(lat, lon) : null;
          const ok = (e) => (!kind || e.kind === kind) && (!c || Math.hypot(e.x - c[0], e.y - c[1]) < radius_m + (e.r || 0));
          const now = data.events.filter(ok), rec = include_recent ? (data.recent || []).filter(ok) : [];
          if (now[0]) select(now[0].id, false);
          return {
            as_of: hm(data.t), normal_for: `${data.slot?.dtypeName} ${data.slot?.h}h`, history_days: data.learn,
            feeds_health: data.feeds, now: now.slice(0, 10).map(brief), recent: rec.slice(0, 10).map(brief),
            method: 'normal = learned mean/σ for this place, day type (working day / Saturday / Sunday-holiday) and quarter hour, shrunk to the bus timetable or a prior while history is short; flags by CUSUM on z, grouped in space, ranked up when a second sensor agrees. With little history only large deviations count (learning=true).',
          };
        },
      },
      {
        name: 'pattern_normal', label: ['a ver o ritmo normal deste sítio', 'looking up the normal rhythm here'],
        description: 'The normal daily rhythm near a place versus today, from the Padrões model: for each nearby signal (traffic speed per 1 km of main road, bus speed, bus lines), today\'s values so far and the normal curve for today\'s day type, with the usual worst hours. Use for "when is traffic usually worst on X?", "is today normal at Y?", "how many buses does line 758 normally have now?".',
        input_schema: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' }, kind: { type: 'string', enum: ['tr', 'bs', 'ln', 'ap', 'lo', 'sh'] }, radius_m: { type: 'integer' } }, required: ['lat', 'lon'] },
        async run({ lat, lon, kind, radius_m = 1500 }) {
          const r = await fetch(`/api/events?pattern=near&lat=${lat}&lon=${lon}&r=${radius_m}${kind ? `&kind=${kind}` : ''}`);
          const d = await r.json().catch(() => null);
          if (!r.ok || !d || d.error) return { error: d?.error || 'Pattern data not available yet.' };
          const slot = (s) => `${String(Math.floor(s / 4)).padStart(2, '0')}:${String((s % 4) * 15).padStart(2, '0')}`;
          return {
            date: d.date, day_type: ['working day', 'Saturday', 'Sunday/holiday'][d.dtype],
            signals: d.sigs.map((s) => {
              const k = s.key.slice(0, 2), lowBad = k === 'tr' || k === 'bs';
              const order = s.e.map((v, i) => [v, i]).sort((a, b) => (lowBad ? a[0] - b[0] : b[0] - a[0]));
              const lastI = (s.o || []).map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0).pop();
              return {
                signal: s.key, label: s.label || KIND[k], distance_m: s.d, unit: UNIT[k] ? UNIT[k](1).replace(/^[\d,.]+\s*/, '') : '',
                now: lastI != null ? { at: slot(lastI), value: s.o[lastI], normal: s.e[lastI], sigma: s.sd[lastI] } : null,
                usual_extremes: order.slice(0, 3).map(([v, i]) => ({ at: slot(i), normal: v })),
                normal_hourly: s.e.filter((_, i) => i % 4 === 0),
              };
            }),
            note: 'tr values are current/free-flow speed (1 = free flow); bs in m/s; counts per quarter hour.',
          };
        },
      },
    ],
  });
  window.__pattern = api;
  return api;
}
