// Análise: Horas de sol (direct sun on every street and roof for a chosen day) and Potencial solar (kWh a year
// per roof from Lisbon's measured sunlight, with every real obstruction). Both come from src/analysis/engine.js over
// a square around the view, re-run when the view settles somewhere new. Tap a roof or a street for its numbers.
import * as THREE from 'three';
import { registerLayer, geo } from '../layers/registry.js';
import { claimTap, tapClaimed } from '../pick.js';
import { showTexture, hideOverlay } from '../layers/overlay.js';
import { createEngine, rampTexture } from './engine.js';
import { dayDirections, yearDirections, STEP_MIN, LON } from './directions.js';
import { PVGIS_REF } from './pvgis.js';

const ICON = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
  pv: '<path d="M3.5 18.5 6 9h15l-2.5 9.5z"/><path d="M8.7 9 7.5 18.5M13.6 9l-.4 9.5M4.7 13.8h15.1"/><path d="M8 5.5a2.6 2.6 0 0 1 4.6-1.6"/>',
};
// shade blue → sun yellow. (Orange is avoided on purpose: Lisbon's roofs are terracotta, the map must not look like them.)
const HOURS = ['#1d1f5c', '#2b48a3', '#3f86c6', '#7fc0cf', '#d9e6a0', '#ffe45a', '#fff4a8'];
const KWH = ['#1d1f5c', '#2f55a8', '#3fa0c4', '#8fd3a6', '#ecea6e', '#ffe23c', '#fff6b8'];
const KWH_LO = 700, KWH_HI = 2050;
const PANEL = { eff: 0.21, pr: PVGIS_REF.kWhPerKWp, cover: 0.8, flatCover: 0.5, flatGain: 1.08, minE: 1000, house: 2500 };
const DAYS = {
  hoje: { label: 'Hoje' },
  inverno: { label: '21 dez', doy: 355, off: 0 },
  equinocio: { label: '20 mar', doy: 79, off: 0 },
  verao: { label: '21 jun', doy: 172, off: 1 },
};
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export function initAnalysis({ renderer, scene, camera, controls, canvas, hud, ground, collect, invalidate, mobile }) {
  const N = mobile ? 1024 : 2048;
  let eng = null;
  const ramps = { hours: rampTexture(HOURS), solar: rampTexture(KWH) };
  let mode = null, region = null, settleT = 0, objsN = 0, sel = null;
  let dayKey = 'hoje';
  try { dayKey = localStorage.getItem('ilisboa.sol.dia') || 'hoje'; } catch { /* private mode */ }
  if (!DAYS[dayKey]) dayKey = 'hoje';
  let year = null, dayInfo = null, dayDone = '';
  const card = createCard();

  const ny = (g, k) => Math.sqrt(Math.max(0, 1 - g[k + 1] ** 2 - g[k + 2] ** 2));
  const fmtH = (h) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };
  const clock = (h) => { h = ((h % 24) + 24) % 24; const m = Math.round(h * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  const fmt = (n, d = 0) => n.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });

  const dayOf = () => {
    const D = DAYS[dayKey];
    if (D.doy) return { doy: D.doy, off: D.off, label: D.label };
    const doy = hud?.sunDay?.() ?? 172, off = hud?.utcOffset?.() ?? 1;
    const dt = new Date(Date.UTC(2026, 0, doy));
    return { doy, off, label: `${dt.getUTCDate()} ${MESES[dt.getUTCMonth()]}` };
  };

  function wantRegion() {
    const d = camera.position.distanceTo(controls.target);
    const S = THREE.MathUtils.clamp(d * 1.15, 480, mobile ? 1200 : 1800);
    const size = 480 * Math.SQRT2 ** Math.round(Math.log(S / 480) / Math.log(Math.SQRT2));   // a √2 ladder: small zooms keep the result
    const g = size / 8, cx = Math.round(controls.target.x / g) * g, cy = Math.round(-controls.target.z / g) * g;
    return { box: [cx - size / 2, cy - size / 2, cx + size / 2, cy + size / 2], size, cx, cy };
  }
  const sameRegion = (a, b) => a && b && a.size === b.size && Math.hypot(a.cx - b.cx, a.cy - b.cy) < a.size * 0.22;

  function run(force = false) {
    if (!mode) return;
    const r = wantRegion();
    const objs = collect();
    const n = objs.build.length + objs.ground.length;
    const key = mode === 'hours' ? `${dayOf().doy}|${dayOf().off}` : 'year';
    if (!force && sameRegion(region, r) && region.key === key && region.mode === mode && n <= objsN * 1.15 + 2) return;
    if (!eng) {
      eng = createEngine(renderer, { N, M: mobile ? 2048 : 3072 });
      if (!eng.float) console.warn('[análise] no float render targets: taps give no numbers on this device');
    }
    region = { ...r, key, mode }; objsN = n; sel = null; card.hide();
    // the box's height span (casters well above the roofs count: the light camera reaches 3.5 km toward the sun)
    const job = { scene, objs, box: r.box, y0: (ground?.at?.(r.cx, r.cy) ?? 0) - 60, y1: 260, mode };
    if (mode === 'hours') {
      const D = dayOf(); dayInfo = { ...dayDirections(D.doy, D.off), ...D };
      const dl = legend.hours.el.querySelector('.dl'); if (dl) dl.textContent = `${fmtH(dayInfo.n * STEP_MIN / 60).replace(' 00', '')} · todo o dia`;
      eng.start({ ...job, dirs: dayInfo.dirs, step: STEP_MIN / 60, paint: { ramp: ramps.hours, lo: 0, hi: dayInfo.n * STEP_MIN / 60 }, max: mobile ? 6 : 16 });
    } else {
      year ??= yearDirections();
      eng.start({ ...job, dirs: year.dirs, paint: { ramp: ramps.solar, lo: KWH_LO, hi: KWH_HI, refl: year.refl, roofOnly: true }, max: mobile ? 6 : 16 });
    }
    show();
    for (const h of Object.values(handles)) h.refresh();
  }
  function show() {
    if (!eng || !mode || !region) return;
    showTexture('analysis', eng.OUT.texture, region.box, { k: 0.92, mode: 1, height: eng.G.texture, paint: 0.85 });
  }

  controls.addEventListener('end', () => { settleT = performance.now() + 450; });
  controls.addEventListener('start', () => { settleT = 0; });

  const handles = {};
  const set = (m) => (v) => {
    if (v) { mode = m; region = null; run(true); }
    else if (mode === m) { mode = null; eng?.stop(); hideOverlay('analysis'); card.hide(); }
    invalidate();
  };
  let legendPaint = null;
  const legend = { hours: createLegend('hours'), solar: createLegend('solar') };
  // ─── Alfacinha: questions answered from the analysed square around the view ───
  const until = async (ms) => { const t0 = performance.now(); while (eng?.busy && performance.now() - t0 < ms) await new Promise((r) => setTimeout(r, 250)); return !eng?.busy; };
  const where = () => { const [la, lo] = geo.toLatLon(region.cx, region.cy); return { center: { lat: +la.toFixed(5), lon: +lo.toFixed(5) }, square_m: Math.round(region.size) }; };
  const ll = (x, y) => { const [la, lo] = geo.toLatLon(x, y); return { lat: +la.toFixed(5), lon: +lo.toFixed(5) }; };
  async function prepare(m, day) {
    if (m === 'hours' && day && DAYS[day] && day !== dayKey) { dayKey = day; legend.hours.paint?.(); if (mode === 'hours') run(true); }
    if (mode !== m) (m === 'hours' ? handles.hours : handles.solar).setOn(true);
    await new Promise((r) => setTimeout(r, 50));
    const done = await until(16000);
    if (!eng?.float) return { error: 'This device cannot read the analysis back (no float render targets).' };
    const all = eng.read(0, 0, N, N);
    return { done, all, px: region.size / N, x0: region.box[0], y0: region.box[1] };
  }
  const askHours = {
    name: 'sun_hours_in_view', label: ['a medir as horas de sol', 'measuring sun hours'],
    description: 'Hours of DIRECT sun (clear sky) on the streets and roofs of the square of city currently in view (0.5–1.8 km wide, around the view centre), for a day: today (the HUD day), winter solstice, equinox or summer solstice. Computed in the browser from the 3D city (LiDAR building heights, trees) and the real sun path every 10 min. Returns the street average, the sunniest and darkest street spots and the roof average. Fly the camera to a place first to analyse it.',
    input_schema: { type: 'object', properties: { day: { type: 'string', enum: ['hoje', 'inverno', 'equinocio', 'verao'], description: 'hoje = the HUD day, inverno = 21 Dec, equinocio = 20 Mar, verao = 21 Jun' } } },
    async run({ day } = {}) {
      const P = await prepare('hours', day); if (P.error) return P;
      const { all: { g, a }, px, x0, y0 } = P, n = dayInfo.n, step = STEP_MIN / 60;
      const hrs = (k) => { let c = 0; for (let ch = 0; ch < 4; ch++) { let v = a[k + ch]; while (v > 0) { c += v % 2; v = Math.floor(v / 2); } } return c * step; };
      const G = Math.max(1, Math.round(25 / px)), street = [], roofs = [];
      for (let j = G >> 1; j < N; j += G) for (let i = G >> 1; i < N; i += G) {
        const k = (j * N + i) * 4; if (g[k + 3] < 0.5) continue;
        const h = hrs(k), x = x0 + (i + 0.5) * px, y = y0 + (j + 0.5) * px;
        if (g[k + 3] > 1.5) roofs.push(h); else if (g[k] > 1) street.push({ h, x, y });
      }
      if (!street.length) return { error: 'Nothing analysed in view yet.' };
      const avg = (v) => Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10;
      const pick = (arr) => { const out = []; for (const p of arr) { if (out.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > region.size / 6)) out.push(p); if (out.length >= 4) break; } return out.map((p) => ({ ...ll(p.x, p.y), sun_hours: Math.round(p.h * 10) / 10 })); };
      street.sort((p, q) => q.h - p.h);
      return { ...where(), day: dayInfo.label, daylight_hours: Math.round(n * step * 10) / 10, complete: P.done,
        street_avg_hours: avg(street.map((p) => p.h)), roofs_avg_hours: roofs.length ? avg(roofs) : null,
        street_share_under_2h: Math.round((street.filter((p) => p.h < 2).length / street.length) * 100) + '%',
        sunniest_streets: pick(street), darkest_streets: pick([...street].reverse()),
        source: 'iLisboa 3D city (DGT LiDAR 2024 heights, mapped trees) + astronomical sun every 10 min, clear sky' };
    },
  };
  const askSolar = {
    name: 'rooftop_solar_in_view', label: ['a calcular o potencial solar dos telhados', 'estimating rooftop solar'],
    description: 'Rooftop solar potential of the buildings in the square of city currently in view (0.5–1.8 km wide): yearly sunlight per roof from PVGIS-SARAH3 measured irradiance (2005–2023) with every real obstruction (3D city from DGT LiDAR, trees), turned into kWp and kWh/year with 21 % panels and 14 % losses. Returns the total for the view and the best roofs with lat/lon. Fly the camera to a place first to analyse it.',
    input_schema: { type: 'object', properties: { top: { type: 'integer', description: 'How many best roofs to return (default 6, max 12)' } } },
    async run({ top = 6 } = {}) {
      const P = await prepare('solar'); if (P.error) return P;
      const { all: { g, a }, px, x0, y0 } = P, sc = eng.job.wAll / Math.max(1e-6, eng.job.wDone), refl = year.refl;
      // roofs = connected texels of one building id (ids can repeat across the city, never across a touching neighbour)
      const lab = new Int32Array(N * N).fill(-1), B = []; let totA = 0, totKWh = 0, totKWp = 0;
      const stack = [];
      for (let q0 = 0; q0 < N * N; q0++) {
        if (lab[q0] >= 0 || g[q0 * 4 + 3] < 1.5) continue;
        const id = g[q0 * 4 + 3], b = { area: 0, kWh: 0, kWp: 0, x: 0, y: 0, w: 0, e: 0 }, L = B.length; B.push(b);
        lab[q0] = L; stack.push(q0);
        while (stack.length) {
          const q = stack.pop(), i = q % N, j = (q / N) | 0, k = q * 4;
          if (i > 0 && lab[q - 1] < 0 && Math.abs(g[k - 1] - id) < 2e-5) { lab[q - 1] = L; stack.push(q - 1); }
          if (i < N - 1 && lab[q + 1] < 0 && Math.abs(g[k + 7] - id) < 2e-5) { lab[q + 1] = L; stack.push(q + 1); }
          if (j > 0 && lab[q - N] < 0 && Math.abs(g[k - N * 4 + 3] - id) < 2e-5) { lab[q - N] = L; stack.push(q - N); }
          if (j < N - 1 && lab[q + N] < 0 && Math.abs(g[k + N * 4 + 3] - id) < 2e-5) { lab[q + N] = L; stack.push(q + N); }
          const n = ny(g, k); if (n < 0.17) continue;
          const dA = (px * px) / n, E = a[k] * sc + refl * (1 - n) * 0.5;
          b.area += dA; b.e += E * dA; b.x += i * dA; b.y += j * dA; b.w += dA;
          if (E >= PANEL.minE) { const flat = n > 0.985, cov = (flat ? PANEL.flatCover : PANEL.cover) * dA; b.kWp += cov * PANEL.eff; b.kWh += E * (flat ? PANEL.flatGain : 1) * cov * PANEL.eff * PANEL.pr; }
        }
      }
      const list = B.filter((b) => b.area > 20);
      for (const b of list) { totA += b.area; totKWh += b.kWh; totKWp += b.kWp; }
      list.sort((p, q) => q.kWh - p.kWh);
      return { ...where(), complete: P.done, buildings: list.length, roof_area_m2: Math.round(totA), potential_kWp: Math.round(totKWp), potential_MWh_per_year: Math.round(totKWh / 1000),
        homes_equivalent: Math.round(totKWh / PANEL.house), home_kWh_per_year_assumed: PANEL.house,
        best_roofs: list.slice(0, Math.min(12, top)).map((b) => ({ ...ll(x0 + (b.x / b.w + 0.5) * px, y0 + (b.y / b.w + 0.5) * px), kWh_per_year: Math.round(b.kWh / 100) * 100, kWp: Math.round(b.kWp * 10) / 10, roof_m2: Math.round(b.area), sun_kWh_m2_year: Math.round(b.e / b.area) })),
        source: 'PVGIS-SARAH3 irradiance (EU JRC), Hay–Davies sky, shading from the iLisboa 3D city; 21 % modules, 14 % losses, flat roofs at 15°' };
    },
  };

  handles.hours = registerLayer({ id: 'sol', label: 'Horas de sol', group: 'analysis', icon: ICON.sun, exclusive: 'map', set: set('hours'), legend: legend.hours.el, ask: [askHours],
    about: 'Hours of direct sun (clear sky) on every street and roof around the view, for the HUD day or a solstice/equinox, from the 3D city and the real sun path.',
    status: () => (mode === 'hours' && eng?.busy ? `a calcular ${Math.round(eng.progress * 100)} %` : `${dayOf().label} · céu limpo`) });
  handles.solar = registerLayer({ id: 'solar', label: 'Potencial solar', group: 'analysis', icon: ICON.pv, exclusive: 'map', set: set('solar'), legend: legend.solar.el, ask: [askSolar],
    about: 'Rooftop solar potential: kWh/m² a year on every roof around the view from PVGIS measured sunlight and real shading; tap a roof for kWh/year and kWp.',
    status: () => (mode === 'solar' && eng?.busy ? `a calcular ${Math.round(eng.progress * 100)} %` : 'kWh/m² por ano · toque num telhado') });

  function createLegend(m) {
    const el = document.createElement('div'); el.className = 'wx-legend an-legend';
    if (m === 'hours') {
      el.innerHTML = `<div class="bar" style="background:linear-gradient(90deg, ${HOURS.join(', ')})"></div>`
        + `<div class="ends"><span>0 h</span><span class="dl">—</span></div>`
        + `<div class="chips" role="group" aria-label="Dia">${Object.entries(DAYS).map(([k, d]) => `<button type="button" data-d="${k}">${d.label}</button>`).join('')}</div>`
        + `<small>Sol direto em ruas e telhados, de sombra a sombra, a partir dos edifícios e árvores reais.</small>`;
      const paint = () => el.querySelectorAll('.chips button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.d === dayKey)));
      el.querySelector('.chips').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        dayKey = b.dataset.d; try { localStorage.setItem('ilisboa.sol.dia', dayKey); } catch { /* ignore */ }
        paint(); run(true); handles.hours.refresh();
      });
      paint(); legendPaint = paint;
    } else {
      el.innerHTML = `<div class="bar" style="background:linear-gradient(90deg, ${KWH.join(', ')})"></div>`
        + `<div class="ends"><span>${KWH_LO}</span><span>kWh/m²·ano</span><span>${KWH_HI}</span></div>`
        + `<small>Sol medido em Lisboa (PVGIS-SARAH3, 2005–2023) com as sombras reais de cada telhado.</small>`;
    }
    return { el, get paint() { return m === 'hours' ? legendPaint : null; } };
  }

  // ─── taps: a roof or a street under the finger ───
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  canvas.addEventListener('click', (e) => {
    if (!mode || !eng || !region || eng.busy) return;
    if (tapClaimed() || window.__chase?.active || window.__drive?.active) return;
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = pick(ray.ray);
    if (!hit) { card.hide(); sel = null; return; }
    claimTap('analysis');
    if (mode === 'hours') hoursCard(hit); else solarCard(hit);
    invalidate();
  });

  // march the ray over the coarse roof raster, then refine on the G-buffer's own texels
  function pick(R) {
    const [x0, y0, x1, y1] = region.box, px = (x1 - x0) / N;
    const p = new THREE.Vector3();
    let tHit = -1;
    for (let t = 5; t < 8000; t += 2.5) {
      R.at(t, p); const x = p.x, y = -p.z;
      const top = Math.max(ground?.at?.(x, y) ?? 0, ground?.roofAt?.(x, y) ?? -Infinity);
      if (p.y <= top) { tHit = t; break; }
    }
    if (tHit < 0) return null;
    R.at(tHit, p);
    const W = Math.min(256, Math.ceil(90 / px));
    const ci = Math.floor((p.x - x0) / px), cj = Math.floor((-p.z - y0) / px);
    const i0 = THREE.MathUtils.clamp(ci - (W >> 1), 0, N - W), j0 = THREE.MathUtils.clamp(cj - (W >> 1), 0, N - W);
    if (ci < 0 || cj < 0 || ci >= N || cj >= N) return null;
    const win = eng.read(i0, j0, W, W);
    if (!win) return null;
    let found = null;
    for (let t = tHit - 40; t < tHit + 25; t += px * 0.5) {
      R.at(t, p); const i = Math.floor((p.x - x0) / px) - i0, j = Math.floor((-p.z - y0) / px) - j0;
      if (i < 0 || j < 0 || i >= W || j >= W) continue;
      const k = (j * W + i) * 4;
      if (win.g[k + 3] > 0.5 && p.y <= win.g[k] + 0.05) { found = { i, j, k, x: p.x, y: -p.z }; break; }
    }
    if (!found) return null;
    return { ...found, win, px, i0, j0 };
  }

  function hoursCard(h) {
    const { win, k } = h, a = win.a, b = [a[k], a[k + 1], a[k + 2], a[k + 3]];
    const lit = [];
    for (let s = 0; s < dayInfo.n; s++) lit.push(Math.floor(b[s / 24 | 0] / 2 ** (s % 24)) % 2 === 1);
    const hrs = lit.filter(Boolean).length * STEP_MIN / 60, day = dayInfo.n * STEP_MIN / 60;
    // runs of sun, in clock time
    const runs = []; let st = -1;
    for (let s = 0; s <= lit.length; s++) { if (lit[s] && st < 0) st = s; if (!lit[s] && st >= 0) { runs.push([st, s]); st = -1; } }
    const T = (s) => dayInfo.t0 + s * STEP_MIN / 60;
    const roof = win.g[k + 3] > 1.5 && ny(win.g, k) > 0.17;
    const W = 300, segs = runs.map(([s0, s1]) => `<rect x="${(s0 / lit.length) * W}" y="0" width="${((s1 - s0) / lit.length) * W}" height="14" rx="2"/>`).join('');
    const noon = 12 - LON / 15 + dayInfo.off - dayInfo.t0, noonX = (noon / day) * W;
    sel = roof ? win.g[k + 3] : null; eng.highlight?.(sel);
    card.show({
      title: fmtH(hrs) + ' de sol',
      sub: `${roof ? 'Neste telhado' : 'Neste ponto da rua'} · ${dayInfo.label} · céu limpo`,
      html: `<svg class="an-tl" viewBox="0 0 ${W} 26" preserveAspectRatio="none" aria-hidden="true"><rect class="bg" x="0" y="0" width="${W}" height="14" rx="3"/>${segs}<line x1="${noonX}" x2="${noonX}" y1="15" y2="19"/></svg>`
        + `<div class="an-tl-ax"><span>${clock(dayInfo.t0)}</span><span>meio-dia solar</span><span>${clock(dayInfo.t0 + day)}</span></div>`,
      rows: [
        ['Do dia de luz', `${fmt((hrs / day) * 100)} % de ${fmtH(day)}`],
        ['', runs.length ? 'Sol: ' + runs.slice(0, 4).map(([s0, s1]) => `${clock(T(s0))}–${clock(T(s1))}`).join(' · ') + (runs.length > 4 ? ' …' : '') : 'Sem sol direto neste dia.'],
      ],
      src: 'Sol real de Lisboa e sombras dos edifícios (LiDAR DGT) e árvores; de 10 em 10 min.',
    });
  }

  function solarCard(h) {
    const { win, k, px } = h, g = win.g, a = win.a, W = win.w;
    if (g[k + 3] < 1.5) { sel = null; eng.highlight?.(null); card.show({ title: 'Escolha um telhado', sub: 'Toque num edifício para ver o seu potencial solar.', rows: [], src: '' }); return; }
    const id = g[k + 3], sc = eng.job.wAll / Math.max(1e-6, eng.job.wDone), refl = year.refl;
    // the roof: every texel of the same building reachable from the tap (flood fill over the window)
    const seen = new Uint8Array(W * W), stack = [h.j * W + h.i]; seen[h.j * W + h.i] = 1;
    const same = (q) => Math.abs(g[q * 4 + 3] - id) < 2e-5;
    let area = 0, use = 0, useRaw = 0, eSum = 0, eUse = 0, sh = 0, un = 0, wSh = 0, wUn = 0, flatA = 0, azX = 0, azY = 0, tilt = 0, tiltW = 0, cnt = 0, edge = false;
    const px2 = px * px;
    while (stack.length) {
      const q = stack.pop(), i = q % W, j = (q / W) | 0, kk = q * 4, n = ny(g, kk);
      if (i === 0 || j === 0 || i === W - 1 || j === W - 1) edge = true;
      let inner = true;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= W || jj >= W) { inner = false; continue; }
        const r = jj * W + ii; if (!same(r)) { inner = false; continue; }
        if (!seen[r]) { seen[r] = 1; stack.push(r); }
      }
      if (n < 0.17) continue;   // a wall seen edge-on from above
      cnt++;
      const dA = px2 / n, E = a[kk] * sc + refl * (1 - n) * 0.5;
      area += dA; eSum += E * dA; sh += a[kk] * dA; un += a[kk + 1] * dA; wSh += a[kk + 2] * dA; wUn += a[kk + 3] * dA;
      if (inner && E >= PANEL.minE) {   // panels keep off the roof's very edge and its shaded corners
        const flat = n > 0.985, cov = flat ? PANEL.flatCover : PANEL.cover;
        useRaw += dA; use += dA * cov; eUse += E * (flat ? PANEL.flatGain : 1) * dA * cov;
        if (flat) flatA += dA; else { azX += g[kk + 1] * dA; azY += -g[kk + 2] * dA; tilt += Math.acos(n) * dA; tiltW += dA; }
      }
    }
    if (!cnt) { card.hide(); return; }
    sel = id; eng.highlight?.(id);
    const kWp = use * PANEL.eff, kWh = eUse * PANEL.eff * PANEL.pr;
    const shade = un > 0 ? 1 - sh / un : 0, wShade = wUn > 0 ? 1 - wSh / wUn : 0;
    const pitched = tiltW > flatA;
    const az = (Math.atan2(azX, azY) * 180 / Math.PI + 360) % 360;   // compass bearing the slope faces (0 = N)
    const dir = ['Norte', 'Nordeste', 'Este', 'Sudeste', 'Sul', 'Sudoeste', 'Oeste', 'Noroeste'][Math.round(az / 45) % 8];
    const rows = [
      ['Produção estimada', kWh > 0 ? `${fmt(Math.round(kWh / 10) * 10)} kWh/ano` : 'pouco sol'],
      ['Painéis', kWp > 0 ? `${fmt(kWp, kWp < 10 ? 1 : 0)} kWp · ${Math.max(1, Math.round(kWp / 0.45))} × 450 W` : '—'],
      ['Área com bom sol', `${fmt(useRaw)} de ${fmt(area)} m²`],
      ['Sol no telhado', `${fmt(eSum / area)} kWh/m²·ano`],
      ['Perdido à sombra', `${fmt(shade * 100)} % · inverno ${fmt(wShade * 100)} %`],
      ['Telhado', pitched ? `${dir}, ${fmt((tilt / tiltW) * 180 / Math.PI)}°` : 'plano'],
    ];
    if (kWh > PANEL.house * 0.6) rows.push(['', `≈ consumo de ${fmt(kWh / PANEL.house, kWh < PANEL.house * 3 ? 1 : 0)} casas (${fmt(PANEL.house)} kWh/ano cada)`]);
    if (edge) rows.push(['', 'O telhado continua para lá da janela analisada: valores parciais.']);
    card.show({
      title: kWh > 0 ? `${fmt(Math.round(kWh / 100) * 100)} kWh por ano` : 'Pouco sol aqui',
      sub: `${area > 2500 ? 'Este quarteirão' : 'Este telhado'} · ${fmt(area)} m²`,
      rows,
      src: `Sol PVGIS-SARAH3 (2005–2023), sombras reais (LiDAR DGT, árvores). Painéis 21 %, perdas 14 %${pitched ? '' : ', planos a 15°'}.`,
    });
  }

  function createCard() {
    const el = document.createElement('div'); el.className = 'map-card an-card'; el.hidden = true; document.body.appendChild(el);
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    return {
      show({ title, sub, rows, src, html = '' }) {
        el.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">${esc(title)}</b><small>${esc(sub || '')}</small>${html}`
          + `<dl>${rows.map(([k, v]) => `<div${k ? '' : ' class="note"'}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>${src ? `<em>${esc(src)}</em>` : ''}`;
        el.hidden = false;
        el.querySelector('.x').onclick = () => { el.hidden = true; sel = null; eng?.highlight?.(null); invalidate(); };
      },
      hide() { el.hidden = true; },
    };
  }

  let dayT = 0, refT = 0, growT = 0;
  return {
    get busy() { return !!mode && !!eng?.busy; },
    get _eng() { return eng; },
    ask: { hours: askHours, solar: askSolar },
    update(now) {
      if (!mode) return;
      if (settleT && now > settleT) { settleT = 0; run(); }
      if (!eng?.busy && now - growT > 3000) { growT = now; run(); }   // tiles that streamed in since: run() keeps the result unless the city grew
      if (mode === 'hours' && dayKey === 'hoje' && now - dayT > 1000) {   // the HUD's day (today, or the season picked there)
        dayT = now; const D = dayOf(), k = `${D.doy}|${D.off}`;
        if (k !== dayDone) { dayDone = k; if (region && region.key !== k) run(true); }
      }
      if (eng?.busy) {
        eng.step(mobile ? 5 : 8);
        if (!eng.busy) { for (const h of Object.values(handles)) h.refresh(); }
        else if (now - refT > 400) { refT = now; handles[mode]?.refresh(); }
        invalidate();
      }
    },
  };
}
