// Ar: live air quality over the whole city — NO₂, PM2.5, PM10, O₃ and the European Air Quality Index — down to the street.
//
// How the map is made, honestly:
//  1. Background: CAMS Europe (Copernicus), the regional chemistry model, hour by hour on its own ~10 km grid (/api/weather?kind=air).
//  2. Traffic: every street of the road graph is a line source (lanes × the class's volume × this hour's demand), spread
//     by a kerbside plume (σ ≈ 35 m) and a neighbourhood increment (σ ≈ 300 m) — src/layers/air-roads.worker.js.
//  3. Fit to reality: at the chosen hour, the measured QualAr stations (APA) decide how much of each to take —
//     value = a·model + k·traffic, weighted least squares with a gentle prior (a = 1, k = typical), so a traffic station
//     on Av. da Liberdade and a background one in Restelo both pull the right term. What the fit still misses at each
//     station spreads around it (inverse distance, fading over ~2.5 km).
// Stations are measured; everything between them is estimated. Colours are the EEA's fixed index bands (never
// stretched: a clean day must look clean), with contour lines on the band edges.
import { createOverlay } from './overlay.js';
import { ramp } from './palette.js';
import { loadNetwork } from '../live/network.js';
import { geo } from './registry.js';

const POLS = {
  no2: { label: 'NO₂', name: 'Dióxido de azoto', edges: [40, 90, 120, 230, 340], k0: 45, sign: 1, dec: 0 },
  pm25: { label: 'PM2.5', name: 'Partículas finas < 2,5 µm', edges: [10, 20, 25, 50, 75], k0: 4, sign: 1, dec: 0 },
  pm10: { label: 'PM10', name: 'Partículas < 10 µm', edges: [20, 40, 50, 100, 150], k0: 8, sign: 1, dec: 0 },
  o3: { label: 'O₃', name: 'Ozono', edges: [50, 100, 130, 240, 380], k0: -18, sign: -1, dec: 0 },
};
const KEYS = Object.keys(POLS);
export const BANDS = ['Bom', 'Razoável', 'Moderado', 'Mau', 'Muito mau', 'Extremamente mau'];
// EEA index colours, one per band edge so the colour flows through each band
export const AIR_STOPS = ['#50f0e6', '#50ccaa', '#f0e641', '#ff5050', '#960032', '#7d2181', '#4b1350'];
const BAND_CSS = ['#50f0e6', '#50ccaa', '#f0e641', '#ff5050', '#960032', '#7d2181'];
// traffic demand by Lisbon hour (0 … 1), working days and weekends (same tables the ambient cars drive by)
const DAY = [0.17, 0.1, 0.07, 0.05, 0.05, 0.09, 0.26, 0.62, 0.95, 0.86, 0.68, 0.66, 0.72, 0.72, 0.68, 0.72, 0.8, 0.94, 1, 0.88, 0.66, 0.48, 0.37, 0.26];
const END = [0.26, 0.19, 0.13, 0.08, 0.06, 0.06, 0.1, 0.17, 0.27, 0.4, 0.52, 0.6, 0.64, 0.62, 0.58, 0.58, 0.6, 0.62, 0.6, 0.55, 0.48, 0.42, 0.36, 0.3];
const QMAX = [1700, 1500, 900, 750, 600, 220, 70], LANES = [4, 4, 3, 2, 2, 1.6, 1.2];   // per class: veh/h/lane at peak, both directions
const R0 = 2500, AGE = 2 * 3600, NOW = 3 * 3600, LEARN = 12 * 3600, MAXAGE = 30 * 3600;

// band position 0 … 6 (integer part = band) of a concentration
export function bandOf(p, v) {
  const e = POLS[p].edges;
  if (!(v > 0)) return 0;
  let lo = 0;
  for (let i = 0; i < 5; i++) { if (v < e[i]) return i + (v - lo) / (e[i] - lo); lo = e[i]; }
  return Math.min(5.999, 5 + (v - e[4]) / (e[4] * 0.5));
}

const lisbon = (ms, o) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', hourCycle: 'h23', ...o }).formatToParts(new Date(ms)).map((q) => [q.type, q.value]));
const hhmm = (s) => { const p = lisbon(s * 1000, { hour: '2-digit', minute: '2-digit' }); return `${p.hour}:${p.minute}`; };
function demand(s) {   // traffic demand at epoch seconds s, interpolated between Lisbon hours
  const p = lisbon(s * 1000, { weekday: 'short', hour: '2-digit', minute: '2-digit' }), T = /Sat|Sun/.test(p.weekday) ? END : DAY;
  const h = +p.hour + p.minute / 60, i = Math.floor(h) % 24, f = h - Math.floor(h);
  return T[i] + (T[(i + 1) % 24] - T[i]) * f;
}

export function createAir({ ground, bounds, labels, card, hud, mobile, box, onChange = () => {} }) {
  // the road graph's extent; ~16 m cells on desktop, ~32 m on phones
  const cell = mobile ? 32 : 16, W = Math.round((box[2] - box[0]) / cell), H = Math.round((box[3] - box[1]) / cell);
  const ov = createOverlay(box, W, H);
  const SC = 8, CW = Math.ceil(W / SC) + 1, CH = Math.ceil(H / SC) + 1;   // coarse grid for the smooth terms
  let data = null, R = null, roadsP = null, on = false, pol = 'index', loading = null, loadedAt = 0;
  let painted = '', fits = {}, range = null, err = '';

  // ─── data ───
  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const r = await fetch('/api/weather?kind=air'); if (!r.ok) throw new Error(r.status);
        data = await r.json(); err = data.model ? '' : 'sem modelo';
      } catch {
        // without the API route (vite dev): the CAMS model straight from Open-Meteo, no stations
        try { data = await modelDirect(); err = ''; } catch (e) { err = 'sem dados'; }
      }
      loadedAt = Date.now(); loading = null; painted = ''; onChange();
    })();
    return loading;
  }
  function roads() {
    return (roadsP ||= loadNetwork().then((net) => {
      const seg = [];
      for (const e of net.edges) {
        if (e.k === 2 || e.cls > 6 || e.tunnel) continue;   // rails, no-car ways; tunnels vent at their portals
        const w = (QMAX[e.cls] * (e.lanes ? e.lanes * (e.oneway ? 1 : 2) : LANES[e.cls])) / 1000;
        for (let j = 0; j + 1 < e.pts.length; j++) seg.push(e.pts[j][0], e.pts[j][1], e.pts[j + 1][0], e.pts[j + 1][1], w);
      }
      return new Promise((res) => {
        const wk = new Worker(new URL('./air-roads.worker.js', import.meta.url), { type: 'module' });
        wk.onmessage = ({ data: d }) => { R = d.R; wk.terminate(); painted = ''; res(R); onChange(); };
        const f = new Float32Array(seg);
        wk.postMessage({ box, W, H, seg: f }, [f.buffer]);
      });
    }));
  }

  // ─── fields ───
  const M = () => data?.model;
  // CAMS at (x, y) and epoch s: bilinear over the grid nodes, linear between hours
  function cams(p, x, y, s) {
    const m = M(); if (!m?.[p]) return NaN;
    const ft = Math.max(0, Math.min(m.nt - 1.001, (s - m.t0) / m.dt)), t = Math.floor(ft), u = ft - t;
    const fi = Math.max(0, Math.min(m.nx - 1.001, ((x - m.x[0]) / (m.x[m.nx - 1] - m.x[0])) * (m.nx - 1)));
    const fj = Math.max(0, Math.min(m.ny - 1.001, ((y - m.y[0]) / (m.y[m.ny - 1] - m.y[0])) * (m.ny - 1)));
    const i = Math.floor(fi), j = Math.floor(fj), tx = fi - i, ty = fj - j, k = j * m.nx + i;
    const at = (A) => (A[k] * (1 - tx) + A[k + 1] * tx) * (1 - ty) + (A[k + m.nx] * (1 - tx) + A[k + m.nx + 1] * tx) * ty;
    const a = at(m[p][t]), b = at(m[p][t + 1]);
    return a + (b - a) * u;
  }
  function roadAt(x, y) {
    if (!R) return 0;
    const fx = (x - box[0]) / cell - 0.5, fy = (y - box[1]) / cell - 0.5, i = Math.floor(fx), j = Math.floor(fy);
    if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) return 0;
    const tx = fx - i, ty = fy - j, q = j * W + i;
    return (R[q] * (1 - tx) + R[q + 1] * tx) * (1 - ty) + (R[q + W] * (1 - tx) + R[q + W + 1] * tx) * ty;
  }
  // the reading of pollutant p nearest in time to s (within MAXAGE), or null
  function reading(st, p, s) {
    let best = null;
    for (const [t, v] of st.series?.[p] || []) if (Math.abs(t - s) <= MAXAGE && (!best || Math.abs(t - s) < Math.abs(best[0] - s))) best = [t, v];
    return best;
  }
  // value = a·CAMS + k·traffic·demand. The two coefficients are learnt from every station reading of the last ~30 h
  // (the nearer in time, the more weight), so the street term stays calibrated even when the network is slow to report;
  // what the fit still misses at each station NOW (readings within 3 h) spreads around it by inverse distance.
  function fit(p, s) {
    const P = POLS[p], D = demand(s), obs = [], pts = [];
    for (const st of data?.stations || []) {
      const X0 = roadAt(st.x, st.y);
      for (const [t, o] of st.series?.[p] || []) {
        const C = cams(p, st.x, st.y, t); if (!(C >= 0)) continue;
        obs.push({ o, C, X: X0 * demand(t), w: Math.max(0.15, Math.exp(-Math.abs(t - s) / LEARN)) });
      }
      const r = reading(st, p, s);
      if (r && Math.abs(r[0] - s) <= NOW) {
        const C = cams(p, st.x, st.y, r[0]);
        if (C >= 0) pts.push({ x: st.x, y: st.y, o: r[1], C, X: X0 * demand(r[0]), w: Math.exp(-Math.abs(r[0] - s) / AGE), st, t: r[0] });
      }
    }
    let a = 1, k = P.k0;
    if (obs.length) {
      let sw = 0, cc = 0, xx = 0;
      for (const q of obs) { sw += q.w; cc += q.w * q.C * q.C; xx += q.w * q.X * q.X; }
      // a prior worth about three readings
      const la = (3 * cc) / sw || 1, lk = Math.max((3 * xx) / sw, 0.02);
      let A11 = la, A12 = 0, A22 = lk, b1 = la, b2 = lk * P.k0;
      for (const q of obs) { A11 += q.w * q.C * q.C; A12 += q.w * q.C * q.X; A22 += q.w * q.X * q.X; b1 += q.w * q.C * q.o; b2 += q.w * q.X * q.o; }
      const det = A11 * A22 - A12 * A12;
      if (Math.abs(det) > 1e-9) { a = (b1 * A22 - b2 * A12) / det; k = (A11 * b2 - A12 * b1) / det; }
      a = Math.min(3, Math.max(0.3, a)); k = P.sign > 0 ? Math.max(0, k) : Math.min(0, k);
    }
    for (const q of pts) q.r = q.o - (a * q.C + k * q.X);
    return { p, s, a, k, kD: k * D, pts, nObs: obs.length };
  }
  function smooth(F, x, y) {   // a·CAMS + station residuals at (x, y), hour F.s
    let sw = 1 / (R0 * R0), sr = 0;
    for (const q of F.pts) { const w = q.w / ((q.x - x) ** 2 + (q.y - y) ** 2 + 150 * 150); sw += w; sr += w * q.r; }
    return F.a * cams(F.p, x, y, F.s) + sr / sw;
  }
  const valueAt = (F, x, y) => Math.max(0, smooth(F, x, y) + F.kD * roadAt(x, y));

  // the hour the map shows: now when the clock is live, else the slider's hour today (epoch seconds)
  function when() {
    const now = Date.now() / 1000;
    if (!hud || hud.live?.() !== false) return now;
    const p = lisbon(now * 1000, { hour: '2-digit', minute: '2-digit' });
    return now + (hud.hour() - (+p.hour + p.minute / 60)) * 3600;
  }

  // ─── paint ───
  function paint() {
    if (!M() || !R) return false;
    const s = when();
    fits = {}; for (const p of KEYS) fits[p] = fit(p, s);
    const list = pol === 'index' ? KEYS : [pol];
    // smooth terms on a coarse grid, then per cell: bilinear of those + the street term at full resolution
    const base = list.map((p) => { const F = fits[p], B = new Float32Array(CW * CH); for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) B[j * CW + i] = smooth(F, box[0] + (i * SC + 0.5) * cell, box[1] + (j * SC + 0.5) * cell); return B; });
    const { data: px } = ov, c = [0, 0, 0];
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < H; j++) {
      const gj = j / SC, j0 = Math.min(CH - 2, Math.floor(gj)), ty = gj - j0;
      const inY = ov.y(j) > bounds.minY && ov.y(j) < bounds.maxY;
      for (let i = 0; i < W; i++) {
        const gi = i / SC, i0 = Math.min(CW - 2, Math.floor(gi)), tx = gi - i0, q = j * W + i, g = j0 * CW + i0;
        let b = 0;
        for (let l = 0; l < list.length; l++) {
          const B = base[l], sm = (B[g] * (1 - tx) + B[g + 1] * tx) * (1 - ty) + (B[g + CW] * (1 - tx) + B[g + CW + 1] * tx) * ty;
          const v = Math.max(0, sm + fits[list[l]].kD * R[q]);
          if (list.length === 1) { if (inY && R[q] > 0.02) { if (v < lo) lo = v; if (v > hi) hi = v; } b = bandOf(list[l], v); } else b = Math.max(b, bandOf(list[l], v));
        }
        if (list.length > 1 && inY && R[q] > 0.02) { if (b < lo) lo = b; if (b > hi) hi = b; }
        ramp(AIR_STOPS, b / 6, c);
        const o = q * 4; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = Math.round((b / 6) * 255);
      }
    }
    ov.upload();
    range = isFinite(lo) ? [lo, hi] : null;
    pinStations(s);
    paintLegend();
    painted = key();
    return true;
  }
  const key = () => `${pol}|${data?.t}|${!!R}|${Math.round(when() / 900)}`;
  function show() { ov.show(api, { k: 0.8, lev: 6, mode: 0 }); }

  // ─── stations ───
  const fmt = (p, v) => (v == null ? '—' : v.toLocaleString('pt-PT', { maximumFractionDigits: p === 'pm25' ? 1 : 0 }));
  const ago = (dt) => (dt < 5400 ? 'agora' : dt < 86400 ? `há ${Math.round(dt / 3600)} h` : `há ${Math.round(dt / 86400)} d`);
  // worst sub-index among the pollutants a station measured nearest to s; fresh = within 3 h
  function stationBand(st, s) {
    let b = -1, t = 0;
    for (const p of KEYS) { const r = reading(st, p, s); if (r) { const x = bandOf(p, r[1]); if (x > b) b = x; t = Math.max(t, r[0]); } }
    return b < 0 ? null : { b, t };
  }
  function pinStations(s) {
    const out = [];
    for (const st of data?.stations || []) {
      let b, val, t;
      if (pol === 'index') { const sb = stationBand(st, s); if (!sb) continue; b = sb.b; val = BANDS[Math.floor(b)]; t = sb.t; }
      else { const r = reading(st, pol, s); if (!r) continue; b = bandOf(pol, r[1]); val = fmt(pol, r[1]); t = r[0]; }
      const stale = Math.abs(t - s) > NOW;
      const html = `<b><i style="background:${BAND_CSS[Math.floor(b)]}"></i>${val}</b><span>${st.name}${stale ? ` · ${ago(s - t)}` : ''}</span>`;
      out.push({ x: st.x, y: st.y, z: ground.at(st.x, st.y) + 22, maxD: 14000, cls: `wx-st air-st${stale ? ' stale' : ''}`, html, onClick: () => stationCard(st) });
    }
    labels.set(out);
  }
  function stationCard(st) {
    const s = when(), rows = [];
    for (const p of KEYS) {
      const r = reading(st, p, s); if (!r) continue;
      rows.push([POLS[p].label, `${fmt(p, r[1])} µg/m³ · ${BANDS[Math.floor(bandOf(p, r[1]))]} · ${hhmm(r[0])}${Math.abs(r[0] - s) > NOW ? ` (${ago(s - r[0])})` : ''}`]);
    }
    if (!rows.length) rows.push(['', 'Sem medições nas últimas 30 horas']);
    const kind = { traffic: 'Estação de tráfego', background: 'Estação de fundo', industrial: 'Estação industrial' }[st.type];
    card.show({ title: st.name, sub: `${kind} · ${st.place}`, rows, src: 'QualAr (APA / CCDR-LVT) · média horária medida' });
  }
  // a tap anywhere: the estimate at that spot, every pollutant
  function spotCard(x, y) {
    if (!M() || !R) return;
    const s = when(), rows = [];
    let worst = 0;
    for (const p of KEYS) { const v = valueAt(fits[p] || fit(p, s), x, y), b = bandOf(p, v); worst = Math.max(worst, b); rows.push([POLS[p].label, `${fmt(p, v)} µg/m³ · ${BANDS[Math.floor(b)]}`]); }
    const n = new Set(KEYS.flatMap((p) => (fits[p]?.pts || []).map((q) => q.st.id))).size, learnt = (data?.stations || []).filter((st) => KEYS.some((p) => st.series?.[p]?.length)).length;
    const near = roadAt(x, y);
    rows.push(['', near > 0.35 ? 'Junto a rua movimentada: o trânsito pesa muito aqui' : near > 0.12 ? 'Rua com algum trânsito por perto' : 'Longe das vias principais']);
    card.show({ title: `Ar aqui: ${BANDS[Math.floor(worst)]}`, sub: `estimativa às ${hhmm(s)}`, rows,
      src: n ? `modelo CAMS ajustado a ${n} estações QualAr a medir agora + trânsito nas ruas` : learnt ? `modelo CAMS calibrado com ${learnt} estações QualAr (últimas 30 h) + trânsito nas ruas` : 'modelo CAMS + trânsito nas ruas (sem estações)' });
  }

  // ─── legend ───
  const legend = document.createElement('div'); legend.className = 'wx-legend air-legend';
  legend.addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (!b) return; e.stopPropagation(); pol = b.dataset.p; painted = ''; api.tick(); onChange(); });
  function paintLegend() {
    const chips = [['index', 'Índice'], ...KEYS.map((p) => [p, POLS[p].label])].map(([p, l]) => `<button type="button" data-p="${p}" class="${p === pol ? 'on' : ''}">${l}</button>`).join('');
    const bands = BANDS.map((b, i) => `<span style="background:${BAND_CSS[i]}" title="${b}"></span>`).join('');
    const ends = pol === 'index' ? '<span>Bom</span><span>Extremamente mau</span>' : `<span>0</span><span>${POLS[pol].edges.join(' · ')} µg/m³</span>`;
    const n = new Set(KEYS.flatMap((p) => (fits[p]?.pts || []).map((q) => q.st.id))).size, all = (data?.stations || []).length;
    const what = pol === 'index' ? 'Índice europeu (EEA): o pior dos quatro poluentes' : `${POLS[pol].name}, média horária`;
    legend.innerHTML = `<div class="chips">${chips}</div><div class="bands">${bands}</div><div class="ends">${ends}</div>`
      + `<small>${what} · ${n ? `${n} estações QualAr a medir agora` : all ? `estações QualAr sem dados recentes (a rede publica com atraso), calibração das últimas 30 h` : 'sem estações'}; entre elas, modelo CAMS + trânsito de cada rua. Toque no mapa para ver um sítio.</small>`;
  }
  paintLegend();

  const api = {
    get on() { return on; },
    legend,
    set(v) {
      on = v; labels.show(v);
      if (!v) { ov.hide(api); card.hide?.(); return; }
      if (!data || Date.now() - loadedAt > 15 * 60 * 1000) load();
      roads();
      if (painted !== key()) paint();
      if (painted) show();
    },
    status() {
      if (!on) return '';
      if (!painted) return err || 'a carregar…';
      if (!range) return '';
      if (pol === 'index') { const a = Math.floor(range[0]), b = Math.floor(range[1]); return a === b ? BANDS[a] : `${BANDS[a]} a ${BANDS[b].toLowerCase()}`; }
      return `${POLS[pol].label} ${fmt(pol, range[0])}–${fmt(pol, range[1])} µg/m³`;
    },
    // repaint when the data, the hour (15 min steps) or the pollutant changes; refetch every 15 min
    tick() {
      if (!on) return false;
      if (data && Date.now() - loadedAt > 15 * 60 * 1000) load();
      if (painted !== key() && paint()) { show(); return true; }
      return false;
    },
    tap(x, y) { if (on) spotCard(x, y); },
    // for the assistant
    value: valueAt,
    ready: () => !!(M() && R),
    load: () => Promise.all([load(), roads()]),
    get data() { return data; },
    when, reading, roadAt, fit, POLS, KEYS,
  };
  return api;
}

// dev fallback: the CAMS grid straight from Open-Meteo (CORS, keyless)
async function modelDirect() {
  const LATS = [38.4, 38.5, 38.6, 38.7, 38.8, 38.9, 39.0], LONS = [-9.6, -9.5, -9.4, -9.3, -9.2, -9.1, -9.0, -8.9, -8.8, -8.7];
  const V = { no2: 'nitrogen_dioxide', pm25: 'pm2_5', pm10: 'pm10', o3: 'ozone' }, lat = [], lon = [];
  for (const a of LATS) for (const o of LONS) { lat.push(a); lon.push(o); }
  const r = await (await fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=${Object.values(V)}&domains=cams_europe&past_days=1&forecast_days=2&timezone=GMT&timeformat=unixtime`)).json();
  const pts = Array.isArray(r) ? r : [r], h0 = pts[0].hourly;
  const toXY = (la, lo) => geo.toLocal(la, lo);
  const m = { nx: LONS.length, ny: LATS.length, t0: h0.time[0], dt: 3600, nt: h0.time.length, x: LONS.map((o) => toXY(LATS[3], o)[0]), y: LATS.map((a) => toXY(a, LONS[4])[1]) };
  for (const [k, v] of Object.entries(V)) m[k] = h0.time.map((_, t) => pts.map((p) => p.hourly[v][t]));
  return { t: Math.round(Date.now() / 1000), src: ['CAMS (Copernicus) via Open-Meteo'], model: m, stations: [] };
}
