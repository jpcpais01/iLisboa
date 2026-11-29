// Served at /api/quakes (vercel.json rewrites it to /api/weather?kind=quakes: the Hobby plan caps the project at 12 functions).
// Earthquakes around Portugal, merged from the three public feeds:
//   IPMA  (the national seismic network, the authority for Portugal: best locations and magnitudes there, felt reports)
//   EMSC  (European-Mediterranean Seismological Centre, seismicportal.eu FDSN)
//   USGS  (ComCat FDSN; also carries the 'felt' count from Did You Feel It?)
// One event reported by several agencies is merged (origin times within 30 s and epicentres within 60 km), keeping
// IPMA's solution when it has one, then EMSC's, then USGS's, and listing every source. Keyless; CDN-cached 60 s.
//   GET /api/quakes?days=30&min=1.5
const BOX = { S: 29.5, N: 44.5, W: -32.5, E: 1.0 };   // Iberia, Madeira, the Azores, the Gulf of Cádiz and the Gorringe bank (IPMA reports all of it)
const UA = { 'User-Agent': 'iLisboa (https://i-lisboa.vercel.app)' };

async function get(url, ms = 9000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { headers: UA, signal: ctl.signal }); if (!r.ok) throw new Error(`${r.status}`); return await r.json(); } finally { clearTimeout(t); }
}
const num = (v) => { const x = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v; return Number.isFinite(x) ? x : null; };
const iso = (t) => { if (!t) return null; const s = String(t); const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z'); return Number.isNaN(+d) ? null : d.getTime(); };

async function ipma() {
  const out = [];
  for (const area of [7, 3]) {   // 7 mainland + Madeira, 3 Azores
    const j = await get(`https://api.ipma.pt/open-data/observation/seismic/${area}.json`);
    for (const e of j.data || []) {
      const lat = num(e.lat), lon = num(e.lon), m = num(e.magnitud), mag = m != null && m > -9 ? m : null, t = iso(e.time);   // −99 = not yet computed; times are UTC
      if (lat == null || lon == null || t == null) continue;
      out.push({ id: `ipma:${e.sismoId || `${t}:${lat}`}`, t, lat, lon, depth: num(e.depth), mag, magType: e.magType ? `M${String(e.magType).toLowerCase()}` : 'M',
        place: e.obsRegion || e.local || '', felt: e.sensed === true || e.sensed === 'true' ? (e.degree || true) : null,   // degree: the felt intensity as IPMA writes it ('III') src: 'IPMA',
        url: e.shakemapref || null });
    }
  }
  return out;
}
async function emsc(days, min) {
  const start = new Date(Date.now() - days * 864e5).toISOString().slice(0, 19);
  const j = await get(`https://www.seismicportal.eu/fdsnws/event/1/query?format=json&start=${start}&minlat=${BOX.S}&maxlat=${BOX.N}&minlon=${BOX.W}&maxlon=${BOX.E}&minmag=${min}&limit=1000`);
  return (j.features || []).map((f) => { const p = f.properties || {}; return { id: `emsc:${p.unid || f.id}`, t: iso(p.time), lat: num(p.lat), lon: num(p.lon), depth: num(p.depth),
    mag: num(p.mag), magType: p.magtype ? `M${String(p.magtype).replace(/^m/i, '').toLowerCase()}` : 'M', place: p.flynn_region || '', src: 'EMSC',
    url: p.unid ? `https://www.seismicportal.eu/eventdetails.html?unid=${p.unid}` : null }; }).filter((e) => e.t && e.lat != null);
}
async function usgs(days, min) {
  const start = new Date(Date.now() - days * 864e5).toISOString().slice(0, 19);
  const j = await get(`https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${start}&minlatitude=${BOX.S}&maxlatitude=${BOX.N}&minlongitude=${BOX.W}&maxlongitude=${BOX.E}&minmagnitude=${Math.max(min, 2)}&orderby=time&limit=1000`);
  return (j.features || []).map((f) => { const p = f.properties || {}, [lon, lat, depth] = f.geometry?.coordinates || []; return { id: `usgs:${f.id}`, t: p.time, lat: num(lat), lon: num(lon), depth: num(depth),
    mag: num(p.mag), magType: p.magType ? `M${String(p.magType).replace(/^m/i, '').toLowerCase()}` : 'M', place: p.place || '', felt: p.felt || null, mmi: num(p.mmi), src: 'USGS', url: p.url || null }; }).filter((e) => e.t && e.lat != null);
}

const kmBetween = (a, b) => { const kx = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180) * 111.2; return Math.hypot((a.lon - b.lon) * kx, (a.lat - b.lat) * 111.2); };

export default async function handler(req, res) {
  const q = new URL(req.url, 'http://x').searchParams;
  const days = Math.min(90, Math.max(1, +q.get('days') || 30)), min = Math.min(6, Math.max(0, +(q.get('min') ?? 1.5)));
  const names = ['IPMA', 'EMSC', 'USGS'];
  const got = await Promise.allSettled([ipma(), emsc(days, min), usgs(days, min)]);
  const status = {}; const lists = got.map((g, i) => { status[names[i]] = g.status === 'fulfilled' ? g.value.length : `erro: ${g.reason?.message || g.reason}`; return g.status === 'fulfilled' ? g.value : []; });
  const t0 = Date.now() - days * 864e5;
  const merged = [];
  for (const list of lists) for (const e of list) {   // lists in order of trust: IPMA, EMSC, USGS
    if (e.t < t0 || (e.mag != null && e.mag < min)) continue;
    const m = merged.find((x) => Math.abs(x.t - e.t) < 30000 && kmBetween(x, e) < 60);
    if (m) { if (!m.srcs.includes(e.src)) m.srcs.push(e.src); m.links[e.src] = e.url; if (e.felt && !m.felt) m.felt = e.felt; if (e.mmi != null) m.mmi = e.mmi; if (!m.place && e.place) m.place = e.place; m.alt.push({ src: e.src, mag: e.mag, magType: e.magType, depth: e.depth }); continue; }
    merged.push({ ...e, srcs: [e.src], links: { [e.src]: e.url }, alt: [] });
  }
  merged.sort((a, b) => b.t - a.t);
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).json({ at: Date.now(), days, min, status, quakes: merged.slice(0, 600).map(({ url, alt, ...e }) => ({ ...e, alt: alt.length ? alt : undefined })) });
}
