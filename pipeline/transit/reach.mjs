// One timetable for the travel-time maps (src/reach): every bus, tram and lift (Carris, Carris Metropolitana GTFS),
// the Metro (the same typical-headway model the map's trains run on), commuter trains and the Metro Sul do Tejo
// (OSM lines, typical headways: public/reach/rail.json) and the Tejo ferries (TTSL GTFS) as RAPTOR patterns.
//   node pipeline/transit/reach.mjs   (seconds; the fetch-transit Action runs it after build.mjs)
// → public/reach/pt.json: { start, days, svc: [day bitmap per service], stops: [[name, x, y, mode]], pats: [[line, colour, mode, headsign, operator]] }
// → public/reach/pt.bin.gz (little-endian): 'PT01', u32 nPat; per pattern u16 nStops, u16 nProf, u32 nTrips, nStops × u32 stop,
//   nProf × nStops × u16 seconds after the first stop, nTrips × (u32 first-stop time s, u16 service, u16 profile), sorted by time.
// Modes: bus, tram, lift, metro, train, lightrail, ferry.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = path.join(ROOT, 'public/reach');
const J = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const cal = J('public/transit/cal.json'), stopsJ = J('public/transit/stops.json');
const DAYS = cal.days, start = Date.UTC(+cal.start.slice(0, 4), +cal.start.slice(4, 6) - 1, +cal.start.slice(6, 8));
const dow = (i) => new Date(start + i * 864e5).getUTCDay();   // 0 Sunday
const ymdOf = (i) => { const d = new Date(start + i * 864e5); return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(); };

const svc = [], svcIx = new Map();
const service = (key, bits) => { let i = svcIx.get(key); if (i == null) { i = svc.length; svcIx.set(key, i); svc.push(bits); } return i; };
for (const op in cal.svc) cal.svc[op].forEach((b, i) => service(`${op}:${i}`, b));
const bitsWhere = (f) => { let s = ''; for (let i = 0; i < DAYS; i++) s += f(i) ? '1' : '0'; return s; };
const WD = service('wd', bitsWhere((i) => dow(i) >= 1 && dow(i) <= 5)), WE = service('we', bitsWhere((i) => dow(i) === 0 || dow(i) === 6));

const stops = [], stopIx = new Map();
const stop = (key, name, x, y, mode) => { let i = stopIx.get(key); if (i == null) { i = stops.length; stopIx.set(key, i); stops.push([name, Math.round(x), Math.round(y), mode]); } return i; };
const pats = [];   // { meta, stops[], profs[[]], trips[[t0, svc, prof]] }

// ─── buses, trams, lifts (GTFS) ───
const pos = new Map(stopsJ.stops.map(([id, name, x, y]) => [id, [name, x, y]]));
let gtfsTrips = 0;
for (const f of fs.readdirSync(path.join(ROOT, 'public/transit/r'))) {
  const r = J(`public/transit/r/${f}`);
  const mode = /^5\dE$/.test(r.line) ? 'lift' : /^\d+E$/.test(r.line) ? 'tram' : 'bus';
  const opName = stopsJ.ops[r.op] || r.op;
  for (const p of r.patterns) {
    // stops outside the map have no position: drop them (and their column of times)
    const keep = p.stops.map((s) => pos.has(`${r.op}:${s}`));
    const ids = p.stops.map((s, k) => (keep[k] ? stop(`${r.op}:${s}`, pos.get(`${r.op}:${s}`)[0], pos.get(`${r.op}:${s}`)[1], pos.get(`${r.op}:${s}`)[2], mode) : -1)).filter((i) => i >= 0);
    if (ids.length < 2) continue;
    const k0 = keep.indexOf(true);
    const profs = p.prof.map((pr) => pr.filter((_, k) => keep[k]).map((v) => v - pr[k0]));
    const trips = p.trips.map(([, s, t0, pi]) => [t0 + p.prof[pi][k0], svcIx.get(`${r.op}:${s}`), pi]);
    pats.push({ meta: [r.line, r.color ? '#' + r.color : '', mode, p.head || r.name, opName], stops: ids, profs, trips });
    gtfsTrips += trips.length;
  }
}
console.log(`GTFS: ${pats.length} patterns, ${gtfsTrips} trips`);

// ─── Metro: the map's own typical-timetable model (src/live/transit.js: timetable, headway, phase) ───
{
  const metro = J('public/live/metro.json');
  const PEAK = { 'Linha Azul': 330, 'Linha Amarela': 300, 'Linha Verde': 290, 'Linha Vermelha': 390 };
  const headway = (line, h, weekend) => {
    if (h < 6.5 || h >= 25) return null;
    if (weekend) return h >= 7.5 && h < 21 ? 510 : 660;
    if ((h >= 7 && h < 10) || (h >= 17 && h < 20)) return PEAK[line] || 330;
    if (h >= 10 && h < 17) return 450;
    if (h >= 20 && h < 22) return 540;
    return h < 7 ? 540 : 660;
  };
  metro.lines.forEach((l, li) => {
    const cum = [0]; for (let i = 1; i < l.track.length; i++) cum.push(cum[i - 1] + Math.hypot(l.track[i][0] - l.track[i - 1][0], l.track[i][1] - l.track[i - 1][1]));
    const L = cum[cum.length - 1];
    const st = l.stops.slice().sort((a, b) => a.s - b.s).map((s) => ({ ...s, s: s.s * (L / (l.length || L)) }));
    const at = (s) => { let i = 1; while (i < cum.length - 1 && cum[i] < s) i++; const f = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1); return [l.track[i - 1][0] + (l.track[i][0] - l.track[i - 1][0]) * f, l.track[i - 1][1] + (l.track[i][1] - l.track[i - 1][1]) * f]; };
    const T = []; let time = 0;
    for (let i = 0; i < st.length; i++) { T.push(time); time += i ? 25 : 0; if (i + 1 < st.length) time += (st[i + 1].s - st[i].s) / 14 + 18; }
    const ids = st.map((s) => stop(`metro:${s.name}`, s.name, ...at(s.s), 'metro'));
    for (const dir of [0, 1]) {
      const trips = [];
      for (const [weekend, sv] of [[false, WD], [true, WE]]) {
        let dep = 6.5 * 3600 + ((li * 97 + dir * 151) % 240);
        for (;;) { trips.push([Math.round(dep), sv, 0]); const hw = headway(l.name, dep / 3600, weekend); if (!hw) break; dep += hw; }
      }
      // the return trip uses the same timing from its own first station (as the map's trains do)
      pats.push({ meta: [l.name.replace('Linha ', ''), l.colour, 'metro', dir ? st[0].name : st[st.length - 1].name, 'Metropolitano de Lisboa'], stops: dir ? ids.slice().reverse() : ids, profs: [T.map(Math.round)], trips });
    }
  });
}

// ─── commuter trains + Metro Sul do Tejo (OSM lines, typical headways) ───
{
  const rail = fs.existsSync(path.join(OUT, 'rail.json')) ? J('public/reach/rail.json').lines : [];
  rail.forEach((l, li) => {
    const ids = l.stops.map((s) => stop(`${l.mode}:${s.name}`, s.name, s.x, s.y, l.mode));
    const prof = [0]; let t = 0;
    for (let i = 1; i < l.stops.length; i++) { t += (Math.hypot(l.stops[i].x - l.stops[i - 1].x, l.stops[i].y - l.stops[i - 1].y) * 1.08) / l.v + l.loss + (i > 1 ? l.dwell : 0); prof.push(Math.round(t)); }
    const trips = [], phase = (li * 173) % 600;
    for (const [weekend, sv] of [[false, WD], [true, WE]]) {
      for (let dep = l.hours[0] * 3600 + phase; dep < l.hours[1] * 3600;) {
        const h = dep / 3600, peak = !weekend && ((h >= 7 && h < 10) || (h >= 17 && h < 20));
        const hw = (weekend ? l.hw[2] : peak ? l.hw[0] : l.hw[1]) * 60;
        if (!hw) { dep += 600; continue; }
        trips.push([Math.round(dep), sv, 0]); dep += hw;
      }
    }
    if (trips.length) pats.push({ meta: [l.line, l.colour, l.mode, l.stops[l.stops.length - 1].name, l.op], stops: ids, profs: [prof], trips });
  });
}

// ─── ferries (TTSL GTFS, public/water/ferry.json) ───
{
  const F = J('public/water/ferry.json');
  const fsvc = {};
  for (const [id, s] of Object.entries(F.services || {})) {
    const add = new Set(s.add || []), del = new Set(s.del || []);
    fsvc[id] = service(`ferry:${id}`, bitsWhere((i) => { const ymd = ymdOf(i); if (add.has(ymd)) return true; if (del.has(ymd) || ymd < s.from || ymd > s.to) return false; return !!s.d[(dow(i) + 6) % 7]; }));
  }
  const byKey = new Map();
  for (const [ri, , sv, head, st] of F.trips) {
    if (fsvc[sv] == null || st.length < 2) continue;
    const key = `${ri}|${st.map((x) => x[0]).join(',')}`;
    let p = byKey.get(key);
    if (!p) {
      const R = F.routes[ri] || {};
      byKey.set(key, (p = { meta: [R.code || 'Barco', R.col || '#0aa', 'ferry', head, 'Transtejo Soflusa'], stops: st.map((x) => { const s = F.stops[x[0]]; return stop(`ferry:${s.name}`, s.name, s.c[0], s.c[1], 'ferry'); }), profs: [], pk: new Map(), trips: [] }));
    }
    const t0 = st[0][2], prof = st.map((x, k) => (k ? x[1] : x[2]) - t0), k = prof.join(',');
    let pi = p.pk.get(k); if (pi == null) { pi = p.profs.length; p.pk.set(k, pi); p.profs.push(prof); }
    p.trips.push([t0, fsvc[sv], pi]);
  }
  for (const p of byKey.values()) { delete p.pk; pats.push(p); }
  console.log(`ferries: ${byKey.size} patterns, ${[...byKey.values()].reduce((s, p) => s + p.trips.length, 0)} trips`);
}

// ─── write ───
let bytes = 8; for (const p of pats) bytes += 8 + p.stops.length * 4 + p.profs.length * p.stops.length * 2 + p.trips.length * 8;
const buf = Buffer.alloc(bytes); let o = 0;
buf.write('PT01', 0, 'latin1'); buf.writeUInt32LE(pats.length, 4); o = 8;
for (const p of pats) {
  p.trips.sort((a, b) => a[0] - b[0]);
  buf.writeUInt16LE(p.stops.length, o); buf.writeUInt16LE(p.profs.length, o + 2); buf.writeUInt32LE(p.trips.length, o + 4); o += 8;
  for (const s of p.stops) { buf.writeUInt32LE(s, o); o += 4; }
  for (const pr of p.profs) for (const v of pr) { buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(v))), o); o += 2; }
  for (const [t0, s, pi] of p.trips) { buf.writeUInt32LE(Math.max(0, Math.round(t0)), o); buf.writeUInt16LE(s, o + 4); buf.writeUInt16LE(pi, o + 6); o += 8; }
}
if (o !== bytes) throw new Error('size');
fs.mkdirSync(OUT, { recursive: true });
const gz = zlib.gzipSync(buf, { level: 9 });
fs.writeFileSync(path.join(OUT, 'pt.bin.gz'), gz);
fs.writeFileSync(path.join(OUT, 'pt.json'), JSON.stringify({ built: new Date().toISOString().slice(0, 10), start: cal.start, days: DAYS, svc, stops, pats: pats.map((p) => p.meta) }));
const modes = {}; for (const p of pats) modes[p.meta[2]] = (modes[p.meta[2]] || 0) + 1;
console.log(`pt: ${stops.length} stops, ${pats.length} patterns ${JSON.stringify(modes)}, ${pats.reduce((s, p) => s + p.trips.length, 0)} trips, ${(bytes / 1e6).toFixed(1)} MB → ${(gz.length / 1e6).toFixed(2)} MB gz`);
