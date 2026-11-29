// Map layers: weather (Temperatura, Vento, Chuva) and city (Nomes, Freguesias, Densidade). Registered in the layer dock;
// each costs nothing until switched on. main.js calls update() on every rendered frame and keeps full frame rate
// while busy (the wind and the rain move).
import './overlay.js';
import { overlayUniforms } from '../materials.js';
import { registerLayer, geo } from './registry.js';
import { createWeather } from './weather.js';
import { createLabels } from './labels.js';
import { createTemperature, createHumidity } from './temperature.js';
import { createWind } from './wind.js';
import { createRain } from './rain.js';
import { createRegions } from './freguesias.js';
import { createPlaces } from './places.js';
import { initEmergency } from '../analysis/emergency.js';
import { createVegetation } from './veg/index.js';

const ICON = {
  temp: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 11v6"/>',
  hum: '<path d="M12 3.5c3.2 4 5.5 7.1 5.5 10a5.5 5.5 0 0 1-11 0c0-2.9 2.3-6 5.5-10z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>',
  wind: '<path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h16a3 3 0 1 1-3 3"/><path d="M3 16h7"/>',
  rain: '<path d="M7 15a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 7.5a4 4 0 0 1-.5 7.5"/><path d="M9 17l-1 3M13 17l-1 3M17 17l-1 3"/>',
  frg: '<path d="M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2z"/><path d="M9 4v14M15 6v14"/>',
  names: '<path d="M12 3v18"/><path d="M5 5.5h11l2.5 2.5L16 10.5H5z"/><path d="M19 12.5H8L5.5 15 8 17.5h11z"/>',
  veg: '<path d="M12 21v-7"/><path d="M12 14c-4 0-7-2.6-7-6.2C5 5 7.6 3 12 3s7 2 7 4.8C19 11.4 16 14 12 14z"/><path d="M9.5 9.5L12 12l3-3.5"/>',
  ndvi: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M3.5 12h17" opacity=".35"/><path d="M8 15c0-3.5 2-6 6-7-0.5 4-2.5 6.5-6 7z"/>',
  dens: '<circle cx="8" cy="8" r="2.2"/><circle cx="16" cy="8" r="2.2"/><circle cx="12" cy="15" r="2.2"/><path d="M4 20c.6-2 2-3 4-3M20 20c-.6-2-2-3-4-3"/>',
};

export function initLayers({ scene, camera, controls, canvas, ground, bounds, mobile, curve, night = { value: 0 }, sky = null, hud = null, onCloud = () => {}, invalidate = () => {} }) {
  const box = [-14500, -8800, 11000, 11600];   // the 36 areas and a margin, local metres
  const weather = createWeather(); weather.setGround(ground);
  const card = createCard();
  const labels = { t: createLabels(camera, canvas, 'wx'), h: createLabels(camera, canvas, 'wx'), f: createLabels(camera, canvas, 'frg'), d: createLabels(camera, canvas, 'dens') };
  const temp = createTemperature({ weather, ground, bounds, labels: labels.t, box });
  const hum = createHumidity({ weather, ground, bounds, labels: labels.h, box });
  const wind = createWind({ weather, ground, camera, controls, canvas, mobile }); wind.attach(scene);
  const rain = createRain({ ground, camera, controls, canvas, box, mobile }); rain.attach(scene);
  const regions = createRegions({ ground, camera, controls, canvas, labelsF: labels.f, labelsD: labels.d, box, mobile, card }); regions.attach(scene);
  const veg = createVegetation({ scene, camera, controls, canvas, ground, mobile, card }); window.__veg = veg.debug;

  const places = createPlaces({ camera, canvas, ground, curve, bounds, mobile, invalidate });

  const h = {};
  const reg = (id, label, group, icon, l, extra = {}) => { h[id] = registerLayer({ id, label, group, icon, set: (v) => { l.set(v); invalidate(); }, status: l.status, legend: l.legend, ...extra }); };
  reg('temperatura', 'Temperatura', 'weather', ICON.temp, temp, { exclusive: 'map', about: 'Air temperature across the city as a colour map with values (Open-Meteo model grid; the slider hour)', ask: [fieldTool(weather, ground, box)] });
  reg('humidade', 'Humidade', 'weather', ICON.hum, hum, { exclusive: 'map', about: 'Relative humidity across the city as a colour map (Open-Meteo model grid)' });
  reg('vento', 'Vento', 'weather', ICON.wind, wind, { about: 'Wind as animated streaks over the city, speed and direction (Open-Meteo)' });
  reg('chuva', 'Chuva', 'weather', ICON.rain, rain, { exclusive: 'map', about: 'Rain: precipitation radar/forecast over the city, with falling rain where it rains' });
  reg('nomes', 'Nomes', 'city', ICON.names, places);
  reg('freguesias', 'Freguesias', 'city', ICON.frg, regions.freguesias, { about: 'Parish (freguesia) and municipality borders with their names' });
  reg('vegetacao', 'Vegetação', 'analysis', ICON.veg, veg.vegetacao, { exclusive: 'map', about: veg.vegetacao.about, ask: veg.vegetacao.ask });
  reg('ndvi', 'Vigor (NDVI)', 'analysis', ICON.ndvi, veg.ndvi, { exclusive: 'map', about: veg.ndvi.about, ask: veg.ndvi.ask });
  reg('densidade', 'Densidade', 'city', ICON.dens, regions.densidade, { exclusive: 'map', about: 'Population density per parish (INE Census 2021) as a colour map with values' });
  const emg = initEmergency({ scene, ground, camera, canvas, bounds, mobile, card, invalidate });   // Análise: Emergência
  weather.on(() => { for (const k in h) h[k].refresh(); });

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
    get busy() { return wind.busy || rain.busy; },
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
      wind.update(dt); rain.update(dt); regions.update(); places.update(now); emg.update(); veg.update();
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
    show({ title, sub, rows, src, onClose: oc }) {
      onClose = oc;
      el.innerHTML = `<button type="button" class="x" aria-label="Fechar">×</button><b class="ti">${esc(title)}</b><small>${esc(sub || '')}</small>`
        + `<dl>${rows.map(([k, v]) => `<div${k ? '' : ' class="note"'}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl><em>${esc(src || '')}</em>`;
      el.hidden = false;
      el.querySelector('.x').onclick = () => { el.hidden = true; onClose?.(); };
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
