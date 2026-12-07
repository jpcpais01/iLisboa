// Pessoas: an estimate of how many people are in each 156 m cell of the map right now (or at the slider hour).
//   people = PPD · Σ_k cap_k(cell) · profile_k(day type, hour)
// cap_k (pipeline/crowds/build.py): what each cell holds from open data — census residents, floor area of workplaces and
// services (OSM footprints × DGT LiDAR heights), shops and restaurants, bars, stations and sights. profile_k: the hourly
// rhythm of each kind of place, learned from Vodafone device counts CML published for Lisbon (Sep–Nov 2022). It is a
// model, not a live count: validated per freguesia at ±11 % (median, held-out), see pipeline/crowds/README.md.
import * as THREE from 'three';
import { createOverlay } from './overlay.js';
import { ramp, rampCss } from './palette.js';
import { geo } from './registry.js';

export const CROWD_STOPS = ['#2f6f9f', '#3f9fb0', '#7cc8a0', '#e6e07a', '#f6b24c', '#ee6a3a', '#d42e4b', '#9c0f5c'];   // calm blue → hot magenta
const HA = 0.156 * 0.156 * 100;                                  // hectares per cell (2.43)
const fOf = (pha) => Math.min(1, Math.max(0, Math.log10(Math.max(pha, 1) / 5) / Math.log10(1000 / 5)));   // 5…1 000 people/ha, log
const nf = (n) => Math.round(n).toLocaleString('pt-PT');
const rnd = (n) => (n >= 10000 ? Math.round(n / 1000) * 1000 : n >= 1000 ? Math.round(n / 100) * 100 : n >= 100 ? Math.round(n / 10) * 10 : Math.round(n));
const LAT0 = 38.71375, LON0 = -9.13975;   // the viewer's projection (pipeline/build.mjs)
const p0 = (LAT0 * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * p0) + 1.175 * Math.cos(4 * p0), M_LON = 111412.84 * Math.cos(p0) - 93.5 * Math.cos(3 * p0);

// Portuguese public holidays (and Lisbon's Santo António) run like a Sunday
function dayType(d) {
  const y = d.getFullYear(), md = `${d.getMonth() + 1}-${d.getDate()}`;
  const fixed = ['1-1', '4-25', '5-1', '6-10', '6-13', '8-15', '10-5', '11-1', '12-1', '12-8', '12-25'];
  // Easter (Gregorian computus) → Good Friday, Easter, Corpus Christi
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, dd = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3),
    h = (19 * a + b - dd - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    em = Math.floor((h + l - 7 * m + 114) / 31), ed = ((h + l - 7 * m + 114) % 31) + 1, easter = new Date(y, em - 1, ed);
  const off = (n) => { const q = new Date(easter); q.setDate(q.getDate() + n); return `${q.getMonth() + 1}-${q.getDate()}`; };
  if (fixed.includes(md) || [off(-2), off(0), off(60)].includes(md)) return 'domingo';
  return d.getDay() === 0 ? 'domingo' : d.getDay() === 6 ? 'sabado' : 'util';
}
const lisbonNow = () => { const s = new Date().toLocaleString('en-US', { timeZone: 'Europe/Lisbon' }); return new Date(s); };

export function createCrowds({ ground, camera, canvas, labels, card, hud, mobile }) {
  let meta = null, cap = null, fid = null, ov = null, people = null, loading = null, on = false, painted = '', sel = null, frTot = null;
  const owner = {};
  async function load() {
    if (loading) return loading;
    loading = Promise.all([fetch('/layers/crowds.json').then((r) => r.json()), fetch('/layers/crowds.bin').then((r) => r.arrayBuffer())]).then(([m, buf]) => {
      meta = m; const n = m.H * m.W, K = m.classes.length;
      const u = new Uint16Array(buf, 0, n * K); cap = new Float32Array(n * K);
      for (let k = 0; k < K; k++) for (let i = 0; i < n; i++) cap[k * n + i] = u[k * n + i] * m.q[k];
      fid = new Uint8Array(buf, n * K * 2, n);
      // overlay box: the lattice's cell edges in local metres (lat/lon are linear in the viewer's tangent plane)
      const x0 = (m.lon0 - m.dlon / 2 - LON0) * M_LON, x1 = (m.lon0 + (m.W - 0.5) * m.dlon - LON0) * M_LON;
      const y0 = (m.lat0 - m.dlat / 2 - LAT0) * M_LAT, y1 = (m.lat0 + (m.H - 0.5) * m.dlat - LAT0) * M_LAT;
      ov = createOverlay([x0, y0, x1, y1], m.W, m.H);
      people = new Float32Array(n);
    });
    return loading;
  }
  const cellXY = (r, c) => [(meta.lon0 + c * meta.dlon - LON0) * M_LON, (meta.lat0 + r * meta.dlat - LAT0) * M_LAT];
  const cellAt = (x, y) => { const c = Math.round((x / M_LON + LON0 - meta.lon0) / meta.dlon), r = Math.round((y / M_LAT + LAT0 - meta.lat0) / meta.dlat); return r >= 0 && c >= 0 && r < meta.H && c < meta.W ? r * meta.W + c : -1; };
  const when = (hour) => {   // the slider hour on today's date (the HUD runs today only)
    const d = lisbonNow(), h = hour ?? (hud?.hour?.() ?? d.getHours() + d.getMinutes() / 60);
    return { h: ((h % 24) + 24) % 24, type: dayType(d) };
  };
  // profile value of class k at fractional local hour h
  const prof = (type, k, h) => { const P = meta.profiles[type][k], i = Math.floor(h) % 24, t = h - Math.floor(h); return P[i] + (P[(i + 1) % 24] - P[i]) * t; };
  // ── live nowcast: the hourly model, corrected by what is happening now ──
  //  · events (Eventos layer: matches, concerts, fairs with an expected crowd): people at the venue, arriving over the 2 h
  //    before, leaving over the hour after, spread over the venue and its surroundings (σ = 40 + 2.5·√n m)
  //  · rain (HUD weather): fewer people at sights, stations' squares and out at night (−18 % / −10 % at ≥ 2 mm/h)
  // Each correction is listed on the card, so the number says what moved it. Corrections are estimates, not counts.
  const epochAt = (h) => { const l = lisbonNow(), d = l.getTime() - Date.now(), m = new Date(l); m.setHours(0, 0, 0, 0); return (m.getTime() + h * 3600e3 - d) / 1000; };
  const presence = (e, ts) => {
    if (!(e.n >= 1500) || !isFinite(e.x)) return 0;
    if (e.day) { const lh = new Date((ts * 1000) + (lisbonNow().getTime() - Date.now())).getHours(); return ts >= e.a && ts <= e.b && lh >= 10 && lh < 20 ? 0.35 : 0; }   // all-day: turnover, ~⅓ there at once
    if (ts < e.a - 7200 || ts > e.b + 3600) return 0;
    if (ts < e.a) return ((ts - (e.a - 7200)) / 7200) ** 2;
    if (ts <= e.b) return 1;
    return 1 - (ts - e.b) / 3600;
  };
  let lastCorr = [], evCache = null, evAt = 0;
  const evList = () => {   // the Eventos layer's list if it loaded; else our own copy (15 min)
    const d = window.__events?.data?.ev; if (d) return d;
    if (Date.now() - evAt > 900000) { evAt = Date.now(); fetch('/api/events').then((r) => r.json()).then((j) => { evCache = j.ev || []; painted = ''; }).catch(() => {}); }
    return evCache || [];
  };
  function corrections(t) {
    const ts = epochAt(t.h), out = [];
    for (const e of evList()) { const p = presence(e, ts); if (p > 0.02) out.push({ kind: 'event', e, add: e.n * p, label: `${e.t} · +${nf(rnd(e.n * p))}` }); }
    const w = window.__weather, live = (hud?.live?.() ?? true) && Math.abs((hud?.hour?.() ?? t.h) - (lisbonNow().getHours() + lisbonNow().getMinutes() / 60)) < 0.5;
    const mm = live ? +(w?.current?.precipitation ?? w?.current?.rain ?? 0) : 0;
    if (mm >= 0.3) out.push({ kind: 'rain', k: Math.min(1, mm / 2), label: `chuva ${mm.toFixed(1)} mm/h · menos gente ao ar livre` });
    return out;
  }
  function compute(t, out = people) {
    const n = meta.H * meta.W, K = meta.classes.length, w = [];
    const corr = corrections(t), rain = corr.find((c) => c.kind === 'rain');
    for (let k = 0; k < K; k++) {
      const id = meta.classes[k].id;
      const wet = rain ? 1 - rain.k * (id === 'turistas' || id === 'polos' ? 0.18 : id === 'noite' ? 0.1 : 0) : 1;
      w.push(meta.ppd * prof(t.type, k, t.h) * wet);
    }
    out.fill(0);
    for (let k = 0; k < K; k++) { const wk = w[k], o = k * n; if (wk) for (let i = 0; i < n; i++) out[i] += cap[o + i] * wk; }
    for (const c of corr) {
      if (c.kind !== 'event') continue;
      const sg = 40 + 2.5 * Math.sqrt(c.e.n), R = 3 * sg, cs = cellAt(c.e.x, c.e.y); if (cs < 0) continue;
      const r0 = Math.floor(cs / meta.W), c0 = cs % meta.W, dr = Math.ceil(R / (meta.dlat * M_LAT)), dc = Math.ceil(R / (meta.dlon * M_LON));
      const cells = []; let wsum = 0;
      for (let r = Math.max(0, r0 - dr); r <= Math.min(meta.H - 1, r0 + dr); r++) for (let cc = Math.max(0, c0 - dc); cc <= Math.min(meta.W - 1, c0 + dc); cc++) {
        const [x, y] = cellXY(r, cc), d2 = (x - c.e.x) ** 2 + (y - c.e.y) ** 2; if (d2 > R * R) continue;
        const wt = Math.exp(-d2 / (2 * sg * sg)); cells.push([r * meta.W + cc, wt]); wsum += wt;
      }
      for (const [i, wt] of cells) out[i] += (c.add * wt) / wsum;
    }
    if (out === people) lastCorr = corr;
    return out;
  }
  function paint() {
    const t = when(), key = `${t.type}${Math.round(t.h * 4)}|${Math.floor(Date.now() / 60000)}|${(evList()).length}|${window.__weather?.current?.precipitation ?? ''}`;
    if (key === painted) return; painted = key;
    compute(t);
    const d = ov.data, c = [0, 0, 0];
    for (let i = 0; i < people.length; i++) {
      const pha = people[i] / HA, f = fOf(pha);
      ramp(CROWD_STOPS, f, c); d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2];
      d[i * 4 + 3] = pha < 1 ? 0 : Math.round(255 * (0.12 + 0.88 * Math.min(1, f * 1.4) ** 1.5));   // quiet blocks stay nearly clear, crowds glow
    }
    ov.upload();
    // per-freguesia totals → labels
    frTot = new Float64Array(meta.fr.length + 1);
    for (let i = 0; i < people.length; i++) frTot[fid[i]] += people[i];
    const cen = meta.fr.map(() => [0, 0, 0]);
    for (let i = 0; i < people.length; i++) { const f = fid[i]; if (!f) continue; const r = Math.floor(i / meta.W), cc = i % meta.W; cen[f - 1][0] += r; cen[f - 1][1] += cc; cen[f - 1][2]++; }
    labels.set(meta.fr.map((f, k) => {
      if (!cen[k][2] || f.cells < 30) return null;
      const [x, y] = cellXY(cen[k][0] / cen[k][2], cen[k][1] / cen[k][2]);
      return { x, y, z: ground.at(x, y) + 40, maxD: 7500, cls: 'frg dens', html: `<b>${nf(rnd(frTot[k + 1]))}</b><span>${f.name}</span>` };
    }).filter(Boolean));
    if (sel != null) select(sel);
  }
  // card for a tapped cell: people now, what kind of place holds them, and its typical day
  function select(i) {
    sel = i; if (i == null || i < 0) { sel = null; card.hide(); return; }
    const t = when(), n = meta.H * meta.W, K = meta.classes.length;
    const parts = meta.classes.map((c, k) => [c.label, cap[k * n + i] * meta.ppd * prof(t.type, k, t.h)]);
    const tot = parts.reduce((a, p) => a + p[1], 0);
    const day = Array.from({ length: 24 }, (_, h) => meta.classes.reduce((a, c, k) => a + cap[k * n + i] * meta.ppd * prof(t.type, k, h), 0));
    const mx = Math.max(...day, 1), f = fid[i] ? meta.fr[fid[i] - 1] : null;
    const spark = `<svg class="cr-spark" viewBox="0 0 240 44" preserveAspectRatio="none"><path d="M0 44 ${day.map((v, h) => `L${(h / 23) * 240} ${44 - (v / mx) * 40}`).join(' ')} L240 44Z"/><line x1="${(t.h / 23) * 240}" x2="${(t.h / 23) * 240}" y1="0" y2="44"/></svg><div class="cr-ax"><span>0h</span><span>6h</span><span>12h</span><span>18h</span><span>24h</span></div>`;
    card.show({
      title: `≈ ${nf(rnd(tot))} pessoas`, sub: `neste quarteirão de 156 m · ${nf(rnd(tot / HA))}/ha · ${t.type === 'util' ? 'dia útil' : t.type === 'sabado' ? 'sábado' : 'domingo/feriado'} ${String(Math.floor(t.h)).padStart(2, '0')}h${String(Math.round((t.h % 1) * 60)).padStart(2, '0')}`,
      rows: [
        ...parts.filter((p) => p[1] / tot > 0.04).sort((a, b) => b[1] - a[1]).map((p) => [p[0], `${Math.round((p[1] / tot) * 100)} %`]),
        f && frTot ? ['Freguesia agora', `${nf(rnd(frTot[fid[i]]))} · ${f.name}`] : null,
        f?.pop ? ['', `${nf(f.pop)} residentes (Censos 2021)`] : null,
        ...lastCorr.filter((c) => c.kind === 'rain' || Math.hypot(c.e.x - cellXY(Math.floor(i / meta.W), i % meta.W)[0], c.e.y - cellXY(Math.floor(i / meta.W), i % meta.W)[1]) < 3 * (40 + 2.5 * Math.sqrt(c.e.n))).map((c) => ['Ao vivo', c.label]),
      ].filter(Boolean),
      html: spark,
      src: 'Estimativa ao vivo · modelo horário calibrado com contagens Vodafone/CML (2022, ±11 % por freguesia), corrigido por eventos e meteorologia de agora',
      onClose: () => { sel = null; },
    });
  }
  // taps (after vehicles, stops and landmarks had theirs)
  let down = null;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function groundHit(cx, cy) {   // the tapped point on the terrain (a few fixed-point steps down the ray)
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    if (d.y > -1e-3) return null;
    let h = 0, t = 0;
    for (let it = 0; it < 4; it++) { t = (h - o.y) / d.y; h = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t))); }
    return [o.x + d.x * t, -(o.z + d.z * t)];
  }
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!on || !meta || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const p = groundHit(cx, cy); if (!p) return;
      const i = cellAt(p[0], p[1]); select(i >= 0 && people[i] > 1 ? i : null);
    }, 0);
  });

  const legend = document.createElement('div'); legend.className = 'wx-legend';
  legend.innerHTML = `<div class="bar" style="background:${rampCss(CROWD_STOPS)}"></div><div class="ends"><span>5</span><span>70</span><span>1 000 pessoas/ha</span></div><small>estimativa por hora: censos, edifícios e locais, calibrada com telemóveis (CML/Vodafone)</small>`;
  let lastTick = 0;
  return {
    legend,
    get on() { return on; },
    status: () => { if (!on || !meta) return ''; const t = when(); return `ao vivo (estimado)${lastCorr.length ? ` · ${lastCorr.length} correção(ões)` : ''} · ${t.type === 'util' ? 'dia útil' : t.type === 'sabado' ? 'sábado' : 'domingo'} ${Math.floor(t.h)}h`; },
    set(v) {
      on = v;
      if (v) load().then(() => { if (!on) return; painted = ''; paint(); ov.show(owner, { k: 0.72, mode: 1 }); labels.show(true); });
      else { ov?.hide(owner); labels.show(false); select(null); }
    },
    tick(now) { if (!on || !meta || now - lastTick < 1000) return false; lastTick = now; const was = painted; paint(); if (!ov.owns(owner)) ov.show(owner, { k: 0.72, mode: 1 }); return was !== painted; },
    // "ask the map"
    ask: [{
      name: 'crowd_estimate', label: ['a estimar pessoas no mapa', 'estimating crowds on the map'],
      description: 'Estimated number of people present right now (or at a given hour today) across the 3D map, per 156 m cell: the busiest spots, the total near a point, and per-freguesia totals. A MODEL (census residents + building floor area by use + shops/bars/stations/sights, with hourly profiles learned from Vodafone device counts published by Lisbon city council, 2022), not a live count; about ±11 % per freguesia in validation. Say it is an estimate.',
      input_schema: { type: 'object', properties: {
        lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'Only within this distance of lat/lon (default 1500 if lat/lon given, else whole map)' },
        hour: { type: 'number', description: 'Local hour today 0–24 (default now)' },
      } },
      async run({ lat, lon, radius_m, hour } = {}) {
        try { await load(); } catch { return { error: 'Crowd data not available.' }; }
        const t = when(hour), P = compute(t, new Float32Array(meta.H * meta.W));
        const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null, R = c ? Math.max(200, Math.min(15000, radius_m || 1500)) : Infinity;
        let total = 0; const cand = [];
        for (let i = 0; i < P.length; i++) {
          if (P[i] < 1) continue;
          const [x, y] = cellXY(Math.floor(i / meta.W), i % meta.W);
          if (c && Math.hypot(x - c[0], y - c[1]) > R) continue;
          total += P[i]; cand.push([P[i], x, y, i]);
        }
        cand.sort((a, b) => b[0] - a[0]);
        const top = [];
        for (const q of cand) { if (top.every((s) => Math.hypot(s[1] - q[1], s[2] - q[2]) > 700)) top.push(q); if (top.length >= 6) break; }
        const fr = new Float64Array(meta.fr.length + 1); for (let i = 0; i < P.length; i++) fr[fid[i]] += P[i];
        const frs = meta.fr.map((f, k) => ({ name: f.name, people: Math.round(fr[k + 1]), residents_census: f.pop })).filter((f) => f.people > 0).sort((a, b) => b.people - a.people).slice(0, 8);
        return {
          day_type: t.type, hour: Math.round(t.h * 10) / 10, total_people: Math.round(total), area: c ? `within ${R} m` : 'whole map',
          busiest_cells: top.map(([v, x, y]) => { const [la, lo] = geo.toLatLon(x, y); return { lat: la, lon: lo, people: Math.round(v), per_hectare: Math.round(v / HA) }; }),
          busiest_freguesias: c ? undefined : frs, method: 'model estimate, ±11 % per freguesia (validated against Vodafone/CML counts, Sep–Nov 2022)',
        };
      },
    }],
  };
}
