// Map layers: weather (Temperatura, Vento, Chuva) and city (Nomes, Freguesias, Densidade, Habitação). Registered in the layer dock;
// each costs nothing until switched on. main.js calls update() on every rendered frame and keeps full frame rate
// while busy (the wind and the rain move).
import './overlay.js';
import './sight.js';   // (its chunk rides after the overlay's)
import { overlayUniforms } from '../materials.js';
import { registerLayer, getLayer, geo } from './registry.js';
import { createWeather } from './weather.js';
import { createLabels } from './labels.js';
import { createTemperature, createHumidity } from './temperature.js';
import { createWind } from './wind.js';
import { createRain } from './rain.js';
import { createRegions } from './freguesias.js';
import { createPlaces } from './places.js';
import { createFlood } from './flood.js';
import { initEmergency } from '../analysis/emergency.js';
import { createVegetation } from './veg/index.js';
import { createAir, BANDS, bandOf } from './air.js';
import * as THREE from 'three';
import { createCrowds } from './crowds.js';
import { createSatellite } from './satellite.js';
import { initPattern } from '../analysis/pattern.js';
import { initSeismic } from './seismic/index.js';

const ICON = {
  temp: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 11v6"/>',
  hum: '<path d="M12 3.5c3.2 4 5.5 7.1 5.5 10a5.5 5.5 0 0 1-11 0c0-2.9 2.3-6 5.5-10z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>',
  wind: '<path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h16a3 3 0 1 1-3 3"/><path d="M3 16h7"/>',
  rain: '<path d="M7 15a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 7.5a4 4 0 0 1-.5 7.5"/><path d="M9 17l-1 3M13 17l-1 3M17 17l-1 3"/>',
  frg: '<path d="M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2z"/><path d="M9 4v14M15 6v14"/>',
  names: '<path d="M12 3v18"/><path d="M5 5.5h11l2.5 2.5L16 10.5H5z"/><path d="M19 12.5H8L5.5 15 8 17.5h11z"/>',
  veg: '<path d="M12 21v-7"/><path d="M12 14c-4 0-7-2.6-7-6.2C5 5 7.6 3 12 3s7 2 7 4.8C19 11.4 16 14 12 14z"/><path d="M9.5 9.5L12 12l3-3.5"/>',
  ndvi: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M3.5 12h17" opacity=".35"/><path d="M8 15c0-3.5 2-6 6-7-0.5 4-2.5 6.5-6 7z"/>',
  air: '<path d="M4 9h9a3 3 0 1 0-3-3"/><path d="M4 13h13a3 3 0 1 1-3 3"/><circle cx="19" cy="8" r="1.3"/><circle cx="7" cy="18" r="1.1"/><circle cx="20" cy="13" r=".9"/>',
  crowd: '<circle cx="12" cy="6.5" r="2.5"/><circle cx="5.5" cy="9" r="2"/><circle cx="18.5" cy="9" r="2"/><path d="M7.5 20v-3.5a4.5 4.5 0 0 1 9 0V20"/><path d="M2.5 18.5v-2a3 3 0 0 1 4-2.8M21.5 18.5v-2a3 3 0 0 0-4-2.8"/>',
  change: '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.7"/><path d="M20 4v4.7h-4.7"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.3"/><path d="M4 20v-4.7h4.7"/>',
  heat: '<path d="M12 3c1 3.5 4.5 5.5 4.5 10a4.5 4.5 0 0 1-9 0c0-2.4 1.2-3.8 2.3-5 .3 1.6 1 2.6 2.2 3.1C11.6 8.6 11.3 5.6 12 3z"/>',
  hab: '<path d="M3.5 11.5L12 4l8.5 7.5"/><path d="M5.5 10v10h13V10"/><path d="M14.2 12.6a2.6 2.6 0 1 0 0 4.3M9.6 14h3.6M9.6 15.6h3.2"/>',
  flood: '<path d="M3 17c1.5 0 1.5-1 3-1s1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1"/><path d="M3 21c1.5 0 1.5-1 3-1s1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1"/><path d="M12 3c2.2 2.8 3.6 4.8 3.6 6.6a3.6 3.6 0 0 1-7.2 0C8.4 7.8 9.8 5.8 12 3z"/>',
  dens: '<circle cx="8" cy="8" r="2.2"/><circle cx="16" cy="8" r="2.2"/><circle cx="12" cy="15" r="2.2"/><path d="M4 20c.6-2 2-3 4-3M20 20c-.6-2-2-3-4-3"/>',
};

export function initLayers({ renderer, scene, camera, controls, canvas, ground, bounds, mobile, curve, night = { value: 0 }, sky = null, hud = null, onCloud = () => {}, invalidate = () => {} }) {
  const box = [-14500, -8800, 11000, 11600];   // the 36 areas and a margin, local metres
  const weather = createWeather(); weather.setGround(ground);
  const card = createCard();
  const labels = { t: createLabels(camera, canvas, 'wx'), h: createLabels(camera, canvas, 'wx'), f: createLabels(camera, canvas, 'frg'), d: createLabels(camera, canvas, 'dens'), a: createLabels(camera, canvas, 'wx'), c: createLabels(camera, canvas, 'dens'), hb: createLabels(camera, canvas, 'dens') };
  const temp = createTemperature({ weather, ground, bounds, labels: labels.t, box });
  const hum = createHumidity({ weather, ground, bounds, labels: labels.h, box });
  const wind = createWind({ weather, ground, camera, controls, canvas, mobile }); wind.attach(scene);
  const rain = createRain({ ground, camera, controls, canvas, box, mobile }); rain.attach(scene);
  const regions = createRegions({ ground, camera, controls, canvas, labelsF: labels.f, labelsD: labels.d, labelsH: labels.hb, box, mobile, card }); regions.attach(scene);
  const veg = createVegetation({ scene, camera, controls, canvas, ground, mobile, card }); window.__veg = veg.debug;
  const air = createAir({ ground, bounds, labels: labels.a, card, hud, mobile, box: [-15000, -8500, 13500, 13300], onChange: () => { h.ar?.refresh(); invalidate(); } });
  airTaps({ air, canvas, camera, ground });

  const flood = createFlood({ renderer, camera, controls, canvas, ground, mobile, rain, card, invalidate });
  const places = createPlaces({ camera, canvas, ground, curve, bounds, mobile, invalidate });
  const crowds = createCrowds({ ground, camera, canvas, labels: labels.c, card, hud, mobile });

  const h = {};
  const reg = (id, label, group, icon, l, extra = {}) => { h[id] = registerLayer({ id, label, group, icon, set: (v) => { l.set(v); invalidate(); }, status: l.status, legend: l.legend, ...extra }); };
  reg('temperatura', 'Temperatura', 'weather', ICON.temp, temp, { exclusive: 'map', about: 'Air temperature across the city as a colour map with values (Open-Meteo model grid; the slider hour)', ask: [fieldTool(weather, ground, box)] });
  reg('humidade', 'Humidade', 'weather', ICON.hum, hum, { exclusive: 'map', about: 'Relative humidity across the city as a colour map (Open-Meteo model grid)' });
  reg('vento', 'Vento', 'weather', ICON.wind, wind, { about: 'Wind as animated streaks over the city, speed and direction (Open-Meteo)' });
  reg('chuva', 'Chuva', 'weather', ICON.rain, rain, { exclusive: 'map', about: 'Rain: precipitation radar/forecast over the city, with falling rain where it rains' });
  reg('ar', 'Ar', 'weather', ICON.air, air, { exclusive: 'map', about: 'Live air quality (NO2, PM2.5, PM10, O3 and the European AQI) down to street level: CAMS Europe model (Copernicus) fitted hour by hour to the measured QualAr/APA stations, plus a traffic plume from every street of the road graph. Stations are measured, the rest estimated. Tap the map for the estimate at a spot.', ask: [airTool(air, ground)] });
  reg('nomes', 'Nomes', 'city', ICON.names, places);
  reg('freguesias', 'Freguesias', 'city', ICON.frg, regions.freguesias, { about: 'Parish (freguesia) and municipality borders with their names' });
  reg('vegetacao', 'Vegetação', 'analysis', ICON.veg, veg.vegetacao, { exclusive: 'map', about: veg.vegetacao.about, ask: veg.vegetacao.ask });
  reg('ndvi', 'Vigor (NDVI)', 'analysis', ICON.ndvi, veg.ndvi, { exclusive: 'map', about: veg.ndvi.about, ask: veg.ndvi.ask });
  reg('densidade', 'Densidade', 'city', ICON.dens, regions.densidade, { exclusive: 'map', about: 'Population density per parish (INE Census 2021) as a colour map with values' });
  const emg = initEmergency({ scene, ground, camera, canvas, bounds, mobile, card, invalidate });   // Análise: Emergência
  reg('pessoas', 'Pessoas', 'analysis', ICON.crowd, crowds, { exclusive: 'map', ask: crowds.ask,
    about: 'Estimated people present per 156 m block now or at the slider hour (a model: census residents + building floor area by use + shops, bars, stations, sights; hourly rhythms learned from Vodafone phone counts published by Lisbon council; ±11 % per freguesia). Tap a block for its breakdown and typical day.' });
  const sat = createSatellite({ ground, camera, canvas, card });
  reg('mudanca', 'Mudança', 'analysis', ICON.change, sat.change, { exclusive: 'map', about: 'Change detection from Sentinel-2 yearly composites 2017–2026: new construction, cleared land, burn scars and new vegetation, each with the year it appeared; the user picks the year range', ask: sat.ask.mudanca });
  reg('calor', 'Calor', 'analysis', ICON.heat, sat.calor, { exclusive: 'map', about: 'Urban heat islands: Landsat 8/9 summer midday land-surface temperature, as degrees above/below the city median (surface, not air temperature)', ask: sat.ask.calor });
  sat.hooks(invalidate, () => { h.mudanca.refresh(); h.calor.refresh(); });
  window.__sat = sat;
  const pat = initPattern({ scene, ground, camera, canvas, bounds, mobile, invalidate });   // Análise: Padrões (pattern of life)
  // Habitação shows up once its data exists (public/layers/housing.json, written by the fetch-housing Action)
  regions.habitacao.load().then((ok) => {
    if (!ok) return;
    reg('habitacao', 'Habitação', 'city', ICON.hab, regions.habitacao, { exclusive: 'map', about: 'Housing prices per parish: median € per m² of homes sold and of new rental contracts over the last 12 months (INE), as a colour map with values; tap a parish for its card and Comparar to set two side by side', ask: [regions.habitacao.tool] });
    regions.habitacao.onChange(() => { h.habitacao.refresh(); invalidate(); });
  });
  reg('cheias', 'Cheias', 'analysis', ICON.flood, flood, { about: 'Flood runoff: a live shallow-water simulation of where rain runs and pools on the real ground (DGT 2024 LiDAR, 4–16 m cells; roofs drain to the street, drains take ~30 mm/h), driven by the radar of the last 2 h or a design/historic storm, with the Tagus level (tide, surge, 2100 sea-level rise). Sewers are inferred (pipes follow the ground to tide-gated outfalls, sized for the design rate), so riverside/Baixa flooding from undersized old collectors is underestimated: say so', ask: [flood.tool] });
  flood.bind(h.cheias); window.__flood = flood;
  weather.on(() => { for (const k in h) h[k].refresh(); });
  const seismic = initSeismic({ scene, camera, controls, canvas, ground, mobile, invalidate, registerLayer });

  // the sky's clouds follow the real cloud cover: now when the clock is live, the forecast hour when the slider is moved
  const pinned = new URLSearchParams(location.search).has('clouds');
  let cover = null, coverT = 0;
  function cloudTarget() {
    const pick = hud?.weatherPick?.(); if (pick) return pick.cover;   // the HUD's weather picker overrides the real cover
    const d = weather.data; if (!d) return null;
    if (!hud || hud.live()) return d.current?.cloud_cover ?? null;
    const hr = d.hourly; if (!hr?.cloud_cover) return d.current?.cloud_cover ?? null;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date()), h = hud.hour();
    const i0 = hr.time.indexOf(`${day}T${String(Math.floor(h) % 24).padStart(2, '0')}:00`);
    if (i0 < 0) return d.current?.cloud_cover ?? null;
    const i1 = Math.min(i0 + 1, hr.time.length - 1), f = h - Math.floor(h);
    return hr.cloud_cover[i0] + (hr.cloud_cover[i1] - hr.cloud_cover[i0]) * f;
  }
  let st = 0;
  return {
    weather, places,
    get busy() { return flood.busy || wind.busy || rain.busy; },
    update(dt, now) {
      overlayUniforms.uOvLift.value = night.value * 0.045;
      if (sky && !pinned && now - coverT > 500) {
        coverT = now;
        const c = cloudTarget();
        if (c != null) {
          const u = coverOf(c / 100);
          cover = cover == null ? u : cover + (u - cover) * 0.25;   // eases over a couple of seconds when the slider jumps
          sky.clouds = cover;
          onCloud(c / 100);   // the light re-solves once per real change (the clouds above ease on their own)
        }
      }
      if (temp.tick()) h.temperatura.refresh();
      if (hum.tick()) h.humidade.refresh();
      if (crowds.tick(now)) h.pessoas.refresh();
      if (air.tick()) { h.ar.refresh(); invalidate(); }
      wind.update(dt); rain.update(dt); flood.update(dt); regions.update(); places.update(now); emg.update(); veg.update(); pat.update(); seismic.update();
      for (const l of Object.values(labels)) l.update();
      if (now - st > 3000) { st = now; h.chuva.refresh(); h.vento.refresh(); }
    },
  };
}

// sky.js draws its deck where a 4-octave value noise exceeds 1 − uCover, with a soft edge. This table (Monte Carlo over
// that same noise and ramp) gives the uCover whose mean cloud opacity equals each tenth of reported cloud cover.
const COVER = [0, 0.498, 0.567, 0.621, 0.668, 0.713, 0.76, 0.81, 0.871, 0.955, 1.15];
function coverOf(f) {
  const x = Math.min(1, Math.max(0, f)) * 10, i = Math.min(9, Math.floor(x));
  return COVER[i] + (COVER[i + 1] - COVER[i]) * (x - i);
}

// a small card for a picked freguesia (or anything else the layers want to say about a place)
function createCard() {
  const el = document.createElement('div'); el.className = 'map-card'; el.hidden = true; document.body.appendChild(el);
  let onClose = null;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return {
    // html: trusted markup the layer built (and escaped) itself (a chart, a table); rows: [[k, v]] as text; actions: [{ label, run, on? }]
    show({ title, sub, rows = [], html = '', note = '', actions = [], src, onClose: oc }) {
      onClose = oc;
      el.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">${esc(title)}</b><small>${esc(sub || '')}</small>`
        + html + (rows.length ? `<dl>${rows.map(([k, v]) => `<div${k ? '' : ' class="note"'}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : '')
        + (note ? `<p class="card-note">${esc(note)}</p>` : '')
        + (actions.length ? `<div class="card-acts">${actions.map((a, i) => `<button type="button" data-i="${i}"${a.on ? ' class="on"' : ''}>${esc(a.label)}</button>`).join('')}</div>` : '')
        + `<em>${esc(src || '')}</em>`;
      el.hidden = false;
      el.querySelector('.x').onclick = () => { el.hidden = true; onClose?.(); };
      for (const b of el.querySelectorAll('.card-acts button')) b.onclick = (e) => { e.stopPropagation(); actions[+b.dataset.i].run(); };
    },
    hide() { el.hidden = true; },
  };
}

// "ask the map": where is it warmest / coolest / most humid right now. Samples the same fields the maps draw (model lattice
// brought onto the terrain by the lapse rate, corrected to the IPMA stations) on a 500 m grid over land.
function fieldTool(weather, ground, box) {
  return {
    name: 'weather_extremes', label: ['a medir a temperatura no mapa', 'measuring temperature across the map'],
    description: 'Where it is warmest, coolest, most or least humid RIGHT NOW across the 3D map, from the same field the Temperatura/Humidade maps draw: Open-Meteo model lattice corrected by terrain height (lapse rate) and by the measured IPMA stations, sampled every 500 m over land. Optionally only near a point. Returns the top spots with lat/lon and values, and the range.',
    input_schema: { type: 'object', properties: {
      field: { type: 'string', enum: ['temperature', 'humidity'] }, find: { type: 'string', enum: ['highest', 'lowest'] },
      lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'Only within this distance of lat/lon (default whole map)' },
    }, required: ['field', 'find'] },
    run({ field, find, lat, lon, radius_m = 3000 }) {
      if (!weather.ready()) return { error: 'Weather field not loaded yet (no model lattice from /api/weather).' };
      if (field === 'humidity' && !weather.hasHumidity) return { error: 'No humidity field available right now.' };
      const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null, R = Math.max(500, Math.min(15000, radius_m));
      const pts = [];
      for (let x = box[0]; x <= box[2]; x += 500) for (let y = box[1]; y <= box[3]; y += 500) {
        if (c && Math.hypot(x - c[0], y - c[1]) > R) continue;
        const z = ground.at(x, y); if (!(z > 1)) continue;   // land only (the river and sea sit at 0)
        pts.push({ x, y, v: field === 'humidity' ? weather.humidity(x, y, z) : weather.temp(x, y, z), z });
      }
      if (!pts.length) return { error: 'No land points in that area.' };
      pts.sort((a, b) => (find === 'lowest' ? a.v - b.v : b.v - a.v));
      const top = [];   // spread out: no two picks within 1.5 km
      for (const p of pts) { if (top.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 1500)) top.push(p); if (top.length >= 6) break; }
      const unit = field === 'humidity' ? '%' : '°C', r1 = (v) => Math.round(v * 10) / 10;
      return {
        field, find, unit, samples: pts.length, range: [r1(Math.min(...pts.map((p) => p.v))), r1(Math.max(...pts.map((p) => p.v)))],
        spots: top.map((p) => { const [la, lo] = geo.toLatLon(p.x, p.y); return { lat: la, lon: lo, value: r1(p.v), elevation_m: Math.round(p.z) }; }),
        stations_used: (weather.stations || []).length, source: 'Open-Meteo model lattice + IPMA stations (measured), interpolated; a model estimate between stations',
      };
    },
  };
}

// Ar: a tap on the map (not on a vehicle, landmark, label or freguesia) gives the air estimate at that spot
function airTaps({ air, canvas, camera, ground }) {
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const liveCard = () => document.querySelector('.live-card:not([hidden])')?.innerHTML || '';
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), card: liveCard() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!air.on || getLayer('freguesias')?.on || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY, before = down.card;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const now = liveCard(); if (now && now !== before) return;
      const r = canvas.getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const o = ray.ray.origin, d = ray.ray.direction;
      if (d.y > -1e-3) return;
      let hgt = 0, t = 0;
      for (let it = 0; it < 4; it++) { t = (hgt - o.y) / d.y; hgt = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t))); }
      air.tap(o.x + d.x * t, -(o.z + d.z * t));
    }, 0);
  });
}

// "ask the map": where the air is worst / cleanest, and what the stations measure
function airTool(air, ground) {
  return {
    name: 'air_quality', label: ['a medir a qualidade do ar', 'measuring air quality'],
    description: 'Air quality RIGHT NOW (or at the time-slider hour) across the 3D map, from the same field the Ar layer draws: CAMS Europe model fitted to the measured QualAr (APA) stations, plus a traffic plume from every street. pollutant: index (European AQI band, worst of the four), no2, pm25, pm10 or o3 (µg/m³). find: highest or lowest (sampled every 300 m over land), optionally only near lat/lon. Also returns every station\'s latest measured readings.',
    input_schema: { type: 'object', properties: {
      pollutant: { type: 'string', enum: ['index', 'no2', 'pm25', 'pm10', 'o3'] }, find: { type: 'string', enum: ['highest', 'lowest'] },
      lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'Only within this distance of lat/lon (default 2000 when lat/lon given, else whole map)' },
    }, required: ['pollutant'] },
    async run({ pollutant = 'index', find = 'highest', lat, lon, radius_m = 2000 }) {
      await Promise.race([air.load(), new Promise((r) => setTimeout(r, 15000))]);
      if (!air.ready()) return { error: 'Air-quality data not loaded yet (CAMS model or road field missing).' };
      const s = air.when(), ps = pollutant === 'index' ? air.KEYS : [pollutant];
      const F = Object.fromEntries(ps.map((p) => [p, air.fit(p, s)]));
      const val = (x, y) => (pollutant === 'index' ? Math.max(...ps.map((p) => bandOf(p, air.value(F[p], x, y)))) : air.value(F[pollutant], x, y));
      const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null, R = Math.max(300, Math.min(15000, radius_m));
      const pts = [], step = c && R < 3000 ? 100 : 300;
      for (let x = -15000; x <= 13500; x += step) for (let y = -8500; y <= 13300; y += step) {
        if (c && Math.hypot(x - c[0], y - c[1]) > R) continue;
        if (!(ground.at(x, y) > 1)) continue;
        pts.push({ x, y, v: val(x, y) });
      }
      if (!pts.length) return { error: 'No land points in that area.' };
      pts.sort((a, b) => (find === 'lowest' ? a.v - b.v : b.v - a.v));
      const top = [], gap = c ? Math.min(600, R / 3) : 1500;
      for (const p of pts) { if (top.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > gap)) top.push(p); if (top.length >= 6) break; }
      const show = (v) => (pollutant === 'index' ? BANDS[Math.floor(v)] : Math.round(v));
      const stations = (air.data?.stations || []).map((st) => {
        const r = {}; for (const p of air.KEYS) { const q = air.reading(st, p, s); if (q) r[p] = { ugm3: q[1], at: new Date(q[0] * 1000).toISOString() }; }
        return { name: st.name, type: st.type, lat: st.lat, lon: st.lon, readings: r };
      }).filter((q) => Object.keys(q.readings).length);
      return {
        pollutant, find, unit: pollutant === 'index' ? 'EEA index band' : 'µg/m³', at: new Date(s * 1000).toISOString(), samples: pts.length,
        spots: top.map((p) => { const [la, lo] = geo.toLatLon(p.x, p.y); return { lat: la, lon: lo, value: show(p.v), near_busy_road: air.roadAt(p.x, p.y) > 0.3 }; }),
        stations_measured: stations,
        source: 'CAMS Europe (Copernicus, via Open-Meteo) fitted to QualAr/APA hourly station measurements + street traffic plume model; estimate between stations',
      };
    },
  };
}
