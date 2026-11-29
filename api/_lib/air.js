// Air quality over the diorama (served as /api/weather?kind=air — Vercel Hobby caps us at 12 functions), one CDN-cached answer for every viewer (15 min):
//  · model: CAMS Europe (Copernicus, ~10 km) hourly NO₂, PM2.5, PM10 and O₃ on its own 0.1° grid nodes around Lisbon,
//    yesterday → tomorrow, through Open-Meteo's air-quality API (free, keyless, non-commercial);
//  · stations: the measured hourly readings of APA's QualAr network (CCDR-LVT stations in Lisboa, Amadora, Odivelas,
//    Loures, Oeiras, Cascais, Sintra, Almada, Seixal, Barreiro…), the last ~30 h of each pollutant.
// The client (src/layers/air.js) fits the model to the stations and adds the street-level traffic increment.
import { fwd } from './geo.js';

// CAMS Europe grid nodes (0.1°) covering the map, west to Cabo da Roca and south over the Tagus
const LATS = [38.4, 38.5, 38.6, 38.7, 38.8, 38.9, 39.0];
const LONS = [-9.6, -9.5, -9.4, -9.3, -9.2, -9.1, -9.0, -8.9, -8.8, -8.7];
const VARS = { no2: 'nitrogen_dioxide', pm25: 'pm2_5', pm10: 'pm10', o3: 'ozone' };
// QualAr pollutant ids → ours
const POL = { 8: 'no2', 6001: 'pm25', 5: 'pm10', 7: 'o3' };
const BOX = { S: 38.45, N: 39.0, W: -9.55, E: -8.75 };
const QA = 'https://qualar.apambiente.pt/api/app.php';

const UA = { 'user-agent': 'iLisboa diorama (air quality layer)' };
const timed = (url, ms = 9000) => fetch(url, { signal: AbortSignal.timeout(ms), headers: UA });
const json = (url, ms) => timed(url, ms).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${new URL(url).host} ${r.status}`))));

// Lisbon wall-clock → UTC epoch seconds (QualAr dates and hours are local time)
const lisbonDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date(ms));
function lisbonOffsetMin(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Lisbon', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map((q) => [q.type, q.value]));
  return (Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(ms / 60000) * 60000) / 60000;
}
const utcOf = (date, hour) => { const [y, m, d] = date.split('-').map(Number), g = Date.UTC(y, m - 1, d, hour); return (g - lisbonOffsetMin(g) * 60000) / 1000; };

async function pool(items, n, f) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { out[k] = await f(items[k]); } catch { out[k] = null; } } }));
  return out;
}

async function stations(now) {
  const today = lisbonDate(now), yday = lisbonDate(now - 86400000);
  const m = await json(`${QA}?type=medicoes&data=${today}&en=0`);
  const list = (m.estacoes || []).filter((s) => s.estado === 'q' && s.latitude > BOX.S && s.latitude < BOX.N && s.longitude > BOX.W && s.longitude < BOX.E);
  const days = await pool(list.flatMap((s) => [[s, yday], [s, today]]), 8, ([s, d]) => json(`${QA}?type=dados&data=${d}&estacao_id=${s.estacao_id}&range=1&en=0`, 8000).then((r) => ({ s, d, r })));
  const since = now / 1000 - 30 * 3600;
  return list.map((s) => {
    const series = {};
    for (const q of days) {
      if (!q || q.s !== s || !q.r?.cols) continue;
      for (const v of q.r.vals || []) {
        const key = POL[q.r.cols[v.p]?.poluente_id]; if (!key || !(v.v >= 0)) continue;
        const t = utcOf(q.d, +v.x); if (t < since) continue;
        (series[key] ||= []).push([t, Math.round(v.v * 10) / 10]);
      }
    }
    for (const k in series) series[k].sort((a, b) => a[0] - b[0]);
    const [x, y] = fwd(s.latitude, s.longitude);
    return {
      id: s.estacao_id, name: s.estacao_nome, place: s.concelho_nome, type: { 1: 'traffic', 2: 'industrial', 3: 'background' }[s.influencia_id] || 'background',
      env: s.ambiente_nome, lat: s.latitude, lon: s.longitude, x: Math.round(x), y: Math.round(y), series,
    };
  });
}

async function model() {
  const lat = [], lon = [];
  for (const a of LATS) for (const o of LONS) { lat.push(a); lon.push(o); }
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.join(',')}&longitude=${lon.join(',')}&hourly=${Object.values(VARS).join(',')}&domains=cams_europe&past_days=1&forecast_days=2&timezone=GMT&timeformat=unixtime`;
  const r = await json(url, 12000), pts = Array.isArray(r) ? r : [r], h0 = pts[0].hourly;
  const out = { nx: LONS.length, ny: LATS.length, t0: h0.time[0], dt: 3600, nt: h0.time.length,
    x: LONS.map((o) => Math.round(fwd(LATS[3], o)[0])), y: LATS.map((a) => Math.round(fwd(a, LONS[4])[1])) };
  // [pollutant][time][node], node = j * nx + i (south → north, west → east)
  for (const [k, v] of Object.entries(VARS)) out[k] = h0.time.map((_, t) => pts.map((p) => { const q = p.hourly[v]?.[t]; return q == null ? null : Math.round(q * 10) / 10; }));
  return out;
}

export async function airHandler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  const now = Date.now();
  const [mo, st] = await Promise.allSettled([model(), stations(now)]);
  if (mo.status !== 'fulfilled' && st.status !== 'fulfilled') {
    res.setHeader('Cache-Control', 'public, s-maxage=60');
    return res.status(502).send(JSON.stringify({ error: String(mo.reason?.message || mo.reason), stations: String(st.reason?.message || st.reason) }));
  }
  const out = { t: Math.round(now / 1000), src: [] };
  if (mo.status === 'fulfilled') { out.model = mo.value; out.src.push('CAMS (Copernicus) via Open-Meteo'); } else out.modelError = String(mo.reason?.message || mo.reason);
  if (st.status === 'fulfilled') { out.stations = st.value; out.src.push('QualAr (APA / CCDR-LVT)'); } else out.stationsError = String(st.reason?.message || st.reason);
  res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
  res.status(200).send(JSON.stringify(out));
}
