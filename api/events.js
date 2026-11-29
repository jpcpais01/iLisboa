// What's on and what's closed: one city-wide list for the Eventos layer (src/events). Sources, all free:
//   · CML ArcGIS (Lisboa Aberta): licensed uses of public space (races, fairs, parades, filming, demonstrations),
//     public-space works and urgent utility works
//   · Agenda Cultural de Lisboa (CML): concerts, theatre, cinema… with venue coordinates
//   · MEO Arena's own agenda (the city's biggest indoor venue)
//   · ESPN public scoreboard: football at the Lisbon-area stadiums
//   · TomTom Traffic Incidents (TOMTOM_KEY, live): road and lane closures, roadworks, accidents
// Each source fails on its own; the answer says which ones answered. 15-min CDN cache (incidents are minutes old at most).
import { BBOX } from './_lib/geo.js';
import { pattern } from './_lib/pattern.js';
import { football, meoArena, agendaLx, ocupacoes, obras, tomtomIncidents, lisbonDate } from './_lib/events.js';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; iLisboa/1.0; +https://i-lisboa.vercel.app)', Accept: 'application/json, text/html;q=0.9, */*;q=0.5', 'Accept-Language': 'pt-PT,pt;q=0.9' };
const get = (url, ms = 12000) => fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
const plain = (url, ms = 12000) => fetch(url, { signal: AbortSignal.timeout(ms) });   // JSON APIs: no browser-ish headers

export default async function handler(req, res) {
  if (req.query?.pattern) return pattern(req, res);   // the Padrões layer (pattern of life), see api/_lib/pattern.js
  const today = lisbonDate(Date.now() / 1000);
  const key = process.env.TOMTOM_KEY?.trim();
  const jobs = {
    ocupacoes: () => ocupacoes(plain, today),
    obras: () => obras(plain, today),
    agenda: () => agendaLx(get, today),
    arena: () => meoArena(get, today),
    futebol: () => football(plain, today),
    transito: () => (key ? tomtomIncidents(get, key, BBOX) : Promise.resolve([])),
  };
  const sources = {}, ev = [];
  await Promise.all(Object.entries(jobs).map(async ([name, f]) => {
    const t0 = Date.now();
    try { const a = await f(); ev.push(...a); sources[name] = { ok: true, n: a.length, ms: Date.now() - t0 }; }
    catch (e) { sources[name] = { ok: false, err: String(e.message || e).slice(0, 160), ms: Date.now() - t0 }; }
  }));
  if (!key) sources.transito = { ok: false, err: 'sem TOMTOM_KEY' };
  // the arena's own page has the start times: drop the agenda's copy of the same show
  const arenaDays = new Set(ev.filter((e) => e.src === 'MEO Arena').map((e) => lisbonDate(e.a)));
  const out = ev.filter((e) => !(e.src === 'Agenda Cultural de Lisboa' && e.q === 'Q1463929' && e.days?.some((d) => arenaDays.has(d))));
  out.sort((a, b) => a.a - b.a);
  const ok = Object.values(sources).some((s) => s.ok && s.n);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', ok ? 'public, s-maxage=900, stale-while-revalidate=1800' : 'public, s-maxage=60');
  res.status(ok ? 200 : 502).send(JSON.stringify({ t: Math.round(Date.now() / 1000), today, sources, ev: out }));
}
