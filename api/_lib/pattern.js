// /api/events?pattern=… — the Padrões (pattern of life) layer's data, folded into the events route (Vercel Hobby
// allows 12 functions). The pattern-collector Action publishes it as release assets (pipeline/pattern/collector.mjs);
// this only fetches, trims and caches them for every viewer.
//   ?pattern=now                      current events + deviation field (60 s CDN)
//   ?pattern=log                      events of the last 30 days
//   ?pattern=near&lat&lon[&r][&kind]  today's observed vs normal curves of the signals near a point (Alfacinha)
//   ?pattern=sig&key=tr:3,4           one signal's curve
const REL = 'https://github.com/jpcpais01/iLisboa/releases/download/pattern-live/';
const mem = (globalThis.__pattern ??= { now: null, nowAt: 0, today: null, todayAt: 0, log: null, logAt: 0 });
async function asset(name) {
  const r = await fetch(REL + name + '?t=' + Math.floor(Date.now() / 30000), { redirect: 'follow', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  return r.json();
}
async function cached(k, name, ttl) {
  if (!mem[k] || Date.now() - mem[k + 'At'] > ttl) { try { mem[k] = await asset(name); mem[k + 'At'] = Date.now(); } catch (e) { if (!mem[k]) throw e; } }
  return mem[k];
}
const LAT0 = 38.71375, LON0 = -9.13975, P = (LAT0 * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * P) + 1.175 * Math.cos(4 * P), M_LON = 111412.84 * Math.cos(P) - 93.5 * Math.cos(3 * P);

export async function pattern(req, res) {
  const q = req.query || {}, send = (code, body, s) => { res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', `public, s-maxage=${s}, stale-while-revalidate=${s * 2}`); res.status(code).send(JSON.stringify(body)); };
  try {
    if (q.pattern === 'log') return send(200, await cached('log', 'events.json', 300000), 300);
    if (q.pattern === 'near' || q.pattern === 'sig') {
      const T = await cached('today', 'today.json', 600000), out = [];
      if (q.pattern === 'sig') { const s = T.sig[q.key]; return send(s ? 200 : 404, s ? { t: T.t, date: T.date, dtype: T.dtype, key: q.key, ...s } : { error: 'unknown signal' }, 300); }
      const x = (+q.lon - LON0) * M_LON, y = (+q.lat - LAT0) * M_LAT, R = Math.min(5000, Math.max(300, +q.r || 1500));
      for (const [key, s] of Object.entries(T.sig)) {
        if (q.kind && !key.startsWith(q.kind)) continue;
        const d = Math.hypot(s.x - x, s.y - y);
        if (d <= R + 700) out.push({ key, d: Math.round(d), ...s });
      }
      out.sort((a, b) => a.d - b.d);
      return send(200, { t: T.t, date: T.date, dtype: T.dtype, sigs: out.slice(0, 12) }, 300);
    }
    const now = await cached('now', 'now.json', 45000);
    return send(200, { ...now, age: Math.round(Date.now() / 1000 - now.t) }, 60);
  } catch (e) {
    return send(503, { error: `pattern data not published yet (${e.message})` }, 30);
  }
}
