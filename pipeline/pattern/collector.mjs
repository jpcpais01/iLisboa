// Pattern of life, always on: node pipeline/pattern/collector.mjs   (the pattern-collector Action keeps it running)
//
// Every 30 s–5 min it reads the live feeds the map already uses, folds them into one number per signal per quarter
// hour, and at the end of each quarter hour scores every signal against what is normal for that place, day type and
// time (pipeline/pattern/model.mjs), groups the deviations into events with an explanation, and publishes:
//   releases/download/pattern-live/now.json            current events + deviation field + feed health (every 15 min)
//   releases/download/pattern-live/today.json          today's observed vs normal curve for every signal (hourly)
//   releases/download/pattern-live/events.json         events of the last 30 days (the record the fair test reads)
//   releases/download/pattern-live/baseline.bin.gz     the learned rhythm (hourly and on exit)
//   releases/download/pattern-live/state.json          detector state, so a restart picks up where it left off
//   releases/download/pattern-live/day-YYYY-MM-DD.json.gz  every signal's 96 quarter hours of that day (the archive
//                                                      the backtest replays; 120 days kept)
// Release assets, not git: the history never touches the repository.
//
// Signals (vehicles and infrastructure only; nothing about people):
//   tr:cx,cy   TomTom relative speed (current/free-flow) on main roads in a 1 km cell, length-weighted
//   bs:cx,cy   bus commercial speed in a 1 km cell, from consecutive GPS fixes of the same vehicle (Carris + CM)
//   ln:op:line vehicles a bus/tram line has in service (prior: its timetable, so a cut line flags from day one)
//   op:c|m     vehicles an operator has in service (prior: timetable) — strikes, or a dead GPS feed (said so)
//   ap:arr|dep landings / take-offs at Humberto Delgado per 15 min (ADS-B)
//   lo:cx,cy   minutes of rotorcraft flying below 600 m in a 2 km cell (helicopters hovering over something)
//   sh:zone    ships under way in a reach of the Tagus (AIS, from the ais-collector)
// Env: GH_TOKEN, GITHUB_REPOSITORY, DURATION s, TOMTOM_KEY (optional: else the site's cached /api/traffic),
//      SITE (default https://i-lisboa.vercel.app), SIM=days (offline: synthetic city, fast clock, no uploads).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fwd, inv, inBox } from '../../api/_lib/geo.js';
import { GnssWatch } from './gnss.mjs';
import { Baseline, Detector, alarmsOf, cluster, lisbon, kindOf, KINDS, SLOTS, SLOT_S, SEV, DTYPE, CUSUM } from './model.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const REPO = process.env.GITHUB_REPOSITORY || 'jpcpais01/iLisboa', TAG = 'pattern-live';
const SITE = process.env.SITE || 'https://i-lisboa.vercel.app';
const SIM = +process.env.SIM || 0, DRY = SIM || !!process.env.DRY;
const DURATION = (+(process.env.DURATION || 20400)) * 1000, T0 = Date.now();
const OUT = process.env.OUT || '/tmp/pattern'; fs.mkdirSync(OUT, { recursive: true });
const gh = (...a) => (DRY ? '' : execFileSync('gh', a, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, maxBuffer: 1 << 28 }).toString());
const log = (...a) => console.log(new Date(clock() * 1000).toISOString().slice(0, 19), ...a);
const r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;
const CELL = 1000, CELL_LO = 2000;
const cellOf = (x, y, c = CELL) => [Math.floor(x / c), Math.floor(y / c)];

// ─── clock (SIM runs a synthetic city on a fast clock) ───
let simT = Math.floor(Date.UTC(2026, 10, 30, 0, 0) / 1000);   // SIM starts on a Monday (inside the timetable window)
const clock = () => (SIM ? simT : Math.floor(Date.now() / 1000));

// ─── places: names for where an event is ───
const LIS = fwd(38.7742, -9.1342);
const VENUES = [   // big crowds and the places that explain unusual traffic, helicopters or ships (lat, lon, people)
  ['Estádio da Luz', 38.7527, -9.1847, 64642], ['Estádio José Alvalade', 38.7612, -9.1609, 50095], ['Estádio Nacional (Jamor)', 38.7087, -9.2612, 37593],
  ['Estádio do Restelo', 38.7025, -9.2068, 19856], ['MEO Arena', 38.7685, -9.0939, 20000], ['FIL', 38.7712, -9.0924, 15000],
  ['Campo Pequeno', 38.7428, -9.1453, 9000], ['Coliseu dos Recreios', 38.7155, -9.1406, 4000], ['Parque Eduardo VII', 38.7287, -9.1527, 20000],
  ['Praça do Comércio', 38.7075, -9.1364, 30000], ['Estádio Universitário', 38.7557, -9.1592, 5000], ['Aeroporto Humberto Delgado', 38.7742, -9.1342, 0],
  ['Ponte 25 de Abril', 38.6916, -9.1772, 0], ['Ponte Vasco da Gama', 38.7600, -9.0390, 0], ['Hospital de Santa Maria', 38.7486, -9.1606, 0],
  ['Hospital de São José', 38.7174, -9.1376, 0], ['Porto de Lisboa (Alcântara)', 38.7010, -9.1730, 0], ['Terminal de Cruzeiros', 38.7105, -9.1250, 0],
].map(([name, la, lo, cap]) => { const [x, y] = fwd(la, lo); return { name, x, y, cap }; });
let FREG = [];
try { FREG = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/layers/freguesias.json'), 'utf8')).filter((f) => f.rings); } catch { /* names fall back to venues */ }
const inRing = (p, x, y) => { let c = false; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if ((p[i + 1] > y) !== (p[j + 1] > y) && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c; return c; };
function freguesia(x, y) {
  let best = null;
  for (const f of FREG) { let inside = false; for (const { p, hole } of f.rings) if (inRing(p, x, y)) inside = !hole; if (inside && (!best || +f.lvl > +best.lvl)) best = f; }
  return best?.name || '';
}
const nearest = (x, y, R, f = () => true) => { let b = null, bd = R; for (const v of VENUES) { const d = Math.hypot(v.x - x, v.y - y); if (d < bd && f(v)) { bd = d; b = v; } } return b ? { ...b, d: bd } : null; };
const ZONES = [[-1e9, -9000, 'Barra do Tejo (Caxias–Cascais)'], [-9000, -4500, 'Belém–Algés'], [-4500, -500, 'Alcântara–Cais do Sodré'], [-500, 3500, 'Terreiro do Paço–Xabregas'], [3500, 1e9, 'Mar da Palha']];
const zoneOf = (x) => ZONES.findIndex(([a, b]) => x >= a && x < b);

// ─── timetables: how many vehicles each line should have on the road (public/transit, from the GTFS Action) ───
const SCHED = { cal: null, lines: new Map() };   // line key → [{ svc: [op, idx], s0, dur, frac }]
function loadSchedule() {
  try {
    SCHED.cal = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/transit/cal.json'), 'utf8'));
    const dir = path.join(ROOT, 'public/transit/r');
    for (const f of fs.readdirSync(dir)) {
      const R = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), key = `ln:${R.op}:${R.line}`;
      let L = SCHED.lines.get(key); if (!L) SCHED.lines.set(key, (L = { trips: [], name: R.name, sx: 0, sy: 0, sn: 0 }));
      for (const p of R.patterns) {
        for (const run of p.shape || []) for (let i = 3; i < run.length; i += 2) { L.sx += run[i]; L.sy += run[i + 1]; L.sn++; }
        // every vehicle of the line is counted, wherever it is (api/transit ?all), so every trip counts whole. (Until Dec 7
        // only the in-box share was counted: lines along the box edge flickered, and circular routes, whose stored shape
        // is a 0-length loop, had a timetable of 0 vehicles: "3 veículos, normal 0" alerts all day.)
        const frac = 1;
        for (const [, svc, s0, pi] of p.trips) { const prof = p.prof[pi]; L.trips.push([svc, s0, prof?.[prof.length - 1] || 1800, frac]); }
      }
    }
    log(`timetables: ${SCHED.lines.size} lines`);
  } catch (e) { log('no timetables:', e.message); }
}
// scheduled vehicles in the box for a line at the middle of slot s of date (and late trips from the day before)
const dayIndex = (date) => Math.round((Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) - Date.UTC(+SCHED.cal.start.slice(0, 4), +SCHED.cal.start.slice(4, 6) - 1, +SCHED.cal.start.slice(6, 8))) / 86400000);
const schedMemo = new Map();
function scheduled(key, date, s) {
  const mk = `${key}|${date}|${s}`;
  if (schedMemo.has(mk)) return schedMemo.get(mk);
  if (schedMemo.size > 200000) schedMemo.clear();
  const v = scheduled0(key, date, s); schedMemo.set(mk, v); return v;
}
function scheduled0(key, date, s) {
  const L = SCHED.lines.get(key); if (!L || !SCHED.cal) return null;
  const op = key.split(':')[1], svc = SCHED.cal.svc[op]; if (!svc) return null;
  const di = dayIndex(date); if (di < 1 || di >= SCHED.cal.days) return null;
  let n = 0;
  for (const t of [s * SLOT_S + 300, s * SLOT_S + 600]) for (const [sv, s0, dur, frac] of L.trips) {
    if (svc[sv]?.[di] === '1' && s0 <= t && t < s0 + dur) n += frac / 2;
    else if (svc[sv]?.[di - 1] === '1' && s0 <= t + 86400 && t + 86400 < s0 + dur) n += frac / 2;
  }
  return n;
}

// ─── state ───
let base = new Baseline();
const det = new Detector();
let open = [];        // open events
let log30 = [];       // closed events, 30 days
let day = null;       // { date, dtype, sig: { key: [96] }, meta: { key: {...} }, wx: [96] }
let learnedLate = null;   // a finished day restored from state and learned at start (archived once below)
const metaOf = new Map();   // key → { x, y, cx, cy, label }
let lastNow = null;

function restore() {
  if (DRY) return;
  try {
    gh('release', 'download', TAG, '-R', REPO, '-p', 'baseline.bin.gz', '-p', 'state.json', '-p', 'events.json', '-D', OUT, '--clobber');
  } catch (e) { log('nothing to restore yet:', String(e.stderr || e.message).slice(0, 160)); }
  try { gh('release', 'download', TAG, '-R', REPO, '-p', 'gnss.json', '-D', OUT, '--clobber'); gnss = GnssWatch.fromJSON(JSON.parse(fs.readFileSync(path.join(OUT, 'gnss.json'), 'utf8'))); log(`gnss: ${gnss.buckets.size} buckets restored`); } catch { /* fresh */ }
  try { base = Baseline.fromBuffer(zlib.gunzipSync(fs.readFileSync(path.join(OUT, 'baseline.bin.gz')))); log(`baseline: ${base.m.size} signals, ${base.days().toFixed(1)} days of traffic`); } catch { /* fresh */ }
  // v1 baselines counted only each line's vehicles inside the map box; from v2 lines are counted whole: their history restarts
  let resetLn = false;
  if ((base.v || 1) < 2) { for (const k of [...base.m.keys()]) if (/^(ln|op):/.test(k)) base.m.delete(k); resetLn = true; base.v = 2; log('baseline v1: line/operator counts restart (now counted whole)'); }
  try {
    const st = JSON.parse(fs.readFileSync(path.join(OUT, 'state.json'), 'utf8'));
    for (const [k, v] of st.S || []) if (!(resetLn && /^(ln|op):/.test(k))) det.S.set(k, v);
    open = (st.open || []).filter((e) => !(resetLn && /^(ln|op):/.test(e.main || ''))); for (const [k, m] of st.meta || []) metaOf.set(k, m);
    if (st.day?.date === lisbon(clock()).date) day = st.day;
    // a day that ended while no run was alive (a run stops at 23:50, the next starts at 00:05) is still learned: until
    // Dec 7 it was silently dropped, and the baseline stayed empty (66 bytes) since the first run on Nov 29
    else if (st.day?.date && st.day.date < lisbon(clock()).date && Object.keys(st.day.sig || {}).length) { learnDay(st.day); learnedLate = st.day; }
    log(`state: ${det.S.size} running sums, ${open.length} open events`);
  } catch { /* fresh */ }
  try { log30 = JSON.parse(fs.readFileSync(path.join(OUT, 'events.json'), 'utf8')).events || []; } catch { /* none */ }
}

// ─── accumulating one quarter hour ───
let acc = new Map(), polls = {}, slotOf = null;
const add = (key, v, meta) => { if (!Number.isFinite(v)) return; let a = acc.get(key); if (!a) acc.set(key, (a = { s: 0, w: 0 })); a.s += v; a.w += meta?.w ?? 1; if (meta && !metaOf.has(key)) metaOf.set(key, meta.m); };
const poll = (feed, ok) => { const p = (polls[feed] ||= { ok: 0, n: 0 }); p.n++; if (ok) p.ok++; };
const ctx = { closures: new Map(), wx: null, shipFlags: [], cityEv: [] };

// feeds — each returns nothing and folds its data into acc
const getJSON = async (url, ms = 15000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'user-agent': 'iLisboa pattern-of-life collector' } }); if (!r.ok) throw new Error(`${r.status}`); return r.json(); };
async function call(mod, query = {}) {
  const h = (await import(mod)).default;
  return new Promise((resolve, reject) => {
    const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, send(b) { resolve({ code: this.code, body: JSON.parse(b) }); }, json(o) { resolve({ code: this.code, body: o }); } };
    Promise.resolve(h({ query }, res)).catch(reject);
  });
}
const SRC = SIM ? await import('./sim.mjs').then((m) => m.createSim(clock, { sched: (date, s) => [...SCHED.lines.keys()].map((k) => [k, scheduled(k, date, s) || 0]) })) : {
  traffic: async () => (process.env.TOMTOM_KEY ? (await call('../../api/traffic.js')).body : getJSON(`${SITE}/api/traffic`, 60000)),
  transit: async () => (await call('../../api/transit.js', { all: 1 })).body,   // whole networks: lines are counted whole
  planes: async () => getJSON('https://api.adsb.lol/v2/point/38.73/-9.15/45', 10000),
  ships: async () => getJSON(`https://github.com/${REPO}/releases/download/ais-live/ships.json?t=${clock()}`, 15000),
  events: async () => getJSON(`${SITE}/api/events`, 30000),
  weather: async () => getJSON('https://api.open-meteo.com/v1/forecast?latitude=38.7139&longitude=-9.1394&current=temperature_2m,precipitation,rain,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,visibility&timezone=Europe%2FLisbon'),
};

// GNSS interference (pipeline/pattern/gnss.mjs): wide ADS-B polls over Iberia and the Atlantic approaches, plus the
// European theatres where jamming is routine (Baltic, Black Sea rim, eastern Mediterranean) as a reference.
const GNSS_POINTS = [[39.6, -8.2], [41.5, -4.0], [37.5, -4.5], [41.8, 1.8], [38.5, -15.0], [43.5, -8.5],   // Portugal, Spain, Atlantic
  [55.5, 20.0], [58.5, 24.5], [60.0, 28.5], [54.3, 13.5],   // Baltic
  [45.0, 28.5], [43.0, 25.0], [35.0, 33.0], [33.5, 35.5], [37.5, 26.5]];   // Black Sea rim, Cyprus–Levant, Aegean
let gnss = new GnssWatch(), gnssAt = 0;
async function readGnss() {
  let ok = 0;
  for (const [la, lo] of GNSS_POINTS) {
    try { const d = await getJSON(`https://api.adsb.lol/v2/point/${la}/${lo}/250`, 20000); gnss.ingest(d.ac, clock()); ok++; } catch (e) { log('gnss', la, lo, e.message); }
    await new Promise((r) => setTimeout(r, 1500));   // gentle on the community API
  }
  poll('gnss', ok > GNSS_POINTS.length / 2);
}

async function readTraffic() {
  let d; try { d = await SRC.traffic(); } catch (e) { poll('traffic', false); return log('traffic:', e.message); }
  if (!d?.segs?.length) { poll('traffic', false); return; }
  poll('traffic', true);
  const cells = new Map(); let city = 0, cityL = 0;
  ctx.closures.clear();
  for (const s of d.segs) {
    const lvl = s[0] / 100, cls = s[1];
    if (cls > 3) continue;   // main roads: motorways, major, secondary, connecting
    for (let i = 4; i < s.length; i += 2) {
      const x0 = s[i - 2], y0 = s[i - 1], x1 = s[i], y1 = s[i + 1], L = Math.hypot(x1 - x0, y1 - y0); if (!L) continue;
      const [cx, cy] = cellOf((x0 + x1) / 2, (y0 + y1) / 2), k = `${cx},${cy}`;
      const c = cells.get(k) || cells.set(k, { s: 0, L: 0, cx, cy }).get(k);
      c.s += lvl * L; c.L += L; city += lvl * L; cityL += L;
      if (lvl === 0) ctx.closures.set(k, (ctx.closures.get(k) || 0) + L);
    }
  }
  for (const [k, c] of cells) if (c.L > 400) add(`tr:${k}`, c.s / c.L, { m: { x: (c.cx + 0.5) * CELL, y: (c.cy + 0.5) * CELL, cx: c.cx, cy: c.cy } });
  if (cityL) add('tr:all', city / cityL, { m: { x: 0, y: 1500, city: 1 } });
}

const lastFix = new Map();   // vehicle id → [t, x, y]
async function readTransit() {
  let d; try { d = await SRC.transit(); } catch (e) { poll('carris', false); poll('cm', false); return log('transit:', e.message); }
  const t = d.t || clock(), per = { c: new Map(), m: new Map() }, tot = { c: 0, m: 0 };
  const okC = typeof d.status?.carris === 'number' && d.status.carris > 0, okM = typeof d.status?.cm === 'number' && d.status.cm > 0;
  poll('carris', okC); poll('cm', okM);
  for (const v of d.v || []) {
    const [kind, id, line, x, y, , , age] = v, op = kind === 'cm' ? 'm' : 'c';
    if ((op === 'c' && !okC) || (op === 'm' && !okM) || age > 240) continue;
    // lines on the map only (the timetables we hold): the rest of the metropolitan network is out of scope
    if (SCHED.lines.size && !SCHED.lines.has(`ln:${op}:${line}`)) continue;
    tot[op]++; per[op].set(line, (per[op].get(line) || 0) + 1);
    const f = lastFix.get(id), ts = t - age;
    if (f && ts - f[0] >= 45 && ts - f[0] <= 240 && inBox(...inv(x, y))) {
      const sp = Math.hypot(x - f[1], y - f[2]) / (ts - f[0]);
      if (sp < 25) { const [cx, cy] = cellOf((x + f[1]) / 2, (y + f[2]) / 2); add(`bs:${cx},${cy}`, sp, { m: { x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL, cx, cy } }); add('bs:all', sp, { m: { x: 0, y: 1500, city: 1 } }); }
    }
    if (!f || ts - f[0] >= 45) lastFix.set(id, [ts, x, y]);
  }
  for (const [id, f] of lastFix) if (t - f[0] > 900) lastFix.delete(id);
  // counts are per poll; the slot value is their mean (lines absent in a poll count as 0, see finish())
  for (const op of ['c', 'm']) {
    if (!(op === 'c' ? okC : okM)) continue;
    add(`op:${op}`, tot[op], { m: { x: 0, y: 1500, city: 1, label: op === 'c' ? 'Carris' : 'Carris Metropolitana' } });
    for (const [line, n] of per[op]) add(`ln:${op}:${line}`, n, { m: lineMeta(`ln:${op}:${line}`) });
  }
}
function lineMeta(key) {
  const L = SCHED.lines.get(key), [, op, line] = key.split(':');
  return { x: L?.sn ? L.sx / L.sn : 0, y: L?.sn ? L.sy / L.sn : 1500, line, op, label: `${op === 'c' ? 'Carris' : 'CM'} ${line}${L?.name ? ` (${L.name})` : ''}` };
}

const planeSeen = new Map();   // hex → { t, alt, low, arrAt, depAt }
async function readPlanes() {
  let d; try { d = await SRC.planes(); } catch (e) { poll('planes', false); return log('planes:', e.message); }
  if (!Array.isArray(d?.ac)) { poll('planes', false); return; }
  poll('planes', true);
  const t = clock();
  for (const a of d.ac) {
    if (a.lat == null || (a.seen_pos ?? 0) > 30) continue;
    const [x, y] = fwd(a.lat, a.lon), ground = a.alt_baro === 'ground', alt = ground ? 0 : (+a.alt_baro || 0) * 0.3048;
    const dl = Math.hypot(x - LIS[0], y - LIS[1]);
    const p = planeSeen.get(a.hex) || { t: 0, alt: NaN, arrAt: 0, depAt: 0 };
    const vs = (a.baro_rate ?? a.geom_rate ?? 0) * 0.00508;
    // a movement: crossing 250 m within 6 km of the airport, descending (landing) or climbing (take-off)
    if (dl < 6000 && Number.isFinite(p.alt) && t - p.t < 180) {
      if (p.alt >= 250 && alt < 250 && (vs < 0 || ground) && t - p.arrAt > 1800) { add('ap:arr', 1, { m: { x: LIS[0], y: LIS[1], label: 'aterragens' } }); p.arrAt = t; }
      if (p.alt < 250 && alt >= 250 && vs >= 0 && t - p.depAt > 1800) { add('ap:dep', 1, { m: { x: LIS[0], y: LIS[1], label: 'descolagens' } }); p.depAt = t; }
    }
    // rotorcraft low over the city: minutes per 2 km cell (30 s per poll)
    if (a.category === 'A7' && !ground && alt < 600 && alt > 30) {
      const [cx, cy] = cellOf(x, y, CELL_LO);
      add(`lo:${cx},${cy}`, 0.5, { m: { x: (cx + 0.5) * CELL_LO, y: (cy + 0.5) * CELL_LO, cx, cy, flights: [] } });
      const m = metaOf.get(`lo:${cx},${cy}`); if (m) m.last = [a.flight?.trim() || a.r || a.hex, a.t || ''];
    }
    Object.assign(p, { t, alt }); planeSeen.set(a.hex, p);
  }
  for (const [h, p] of planeSeen) if (t - p.t > 1800) planeSeen.delete(h);
}

async function readShips() {
  let d; try { d = await SRC.ships(); } catch (e) { poll('ships', false); return log('ships:', e.message); }
  if (!Array.isArray(d?.s) || clock() - d.t > 900) { poll('ships', false); return; }
  poll('ships', true);
  const n = ZONES.map(() => 0);
  ctx.shipFlags = [];
  for (const r of d.s) {
    const [mmsi, name, type, x, y, sog, , , nav, L, , , age, , , place, flags] = r;
    if (age > 600) continue;
    if (sog > 1 && nav !== 1 && nav !== 5) { const z = zoneOf(x); if (z >= 0) n[z]++; }
    if (flags) ctx.shipFlags.push({ mmsi, name, type, x, y, flags, place, L });
  }
  ZONES.forEach(([a, b, name], i) => add(`sh:${i}`, n[i], { m: { x: Math.max(-14000, Math.min(9000, (Math.max(a, -14000) + Math.min(b, 9000)) / 2)), y: -1500, label: name } }));
}
// what's on: matches, concerts, licensed street events, works and TomTom incidents (/api/events, the Eventos layer).
// Used to explain deviations, and archived with each day as the ground truth the fair test scores against.
async function readEvents() {
  try {
    const d = await SRC.events(); ctx.cityEv = (d.ev || []).filter((e) => Number.isFinite(e.x) && Number.isFinite(e.a));
    if (day) { day.ev ||= {}; for (const e of ctx.cityEv) if (lisbon(e.a).date <= day.date && lisbon(e.b || e.a).date >= day.date) day.ev[e.id] = [e.k, e.t, e.s, e.a, e.b, Math.round(e.x), Math.round(e.y), e.n || 0, e.imp?.lvl || 0, e.imp?.r || 0]; }
  } catch (e) { log('events:', e.message); }
}
async function readWeather() {
  try { const d = await SRC.weather(); ctx.wx = d.current || null; } catch (e) { log('weather:', e.message); }
}

// ─── end of a quarter hour: value per signal, score, learn, explain, publish ───
const EXPECT = { traffic: 3, carris: 15, cm: 15, planes: 30, ships: 7 };   // polls per slot when all is well
function slotValues() {
  const vals = new Map();
  const healthy = (f) => (polls[f]?.ok || 0) >= 0.5 * EXPECT[f];
  for (const [key, a] of acc) {
    const k = key.slice(0, 2);
    if (k === 'tr') { if (healthy('traffic')) vals.set(key, a.s / a.w); }
    else if (k === 'bs') { if (a.w >= (key === 'bs:all' ? 30 : 3) && (healthy('carris') || healthy('cm'))) vals.set(key, a.s / a.w); }
    else if (k === 'ln' || k === 'op') { const f = key.split(':')[1] === 'c' ? 'carris' : 'cm'; if (healthy(f)) vals.set(key, a.s / polls[f].ok); }
    else if (k === 'ap' || k === 'lo') { if (healthy('planes')) vals.set(key, a.s * (EXPECT.planes / Math.max(polls.planes.ok, 1))); }
    else if (k === 'sh') { if (healthy('ships')) vals.set(key, a.s / polls.ships.ok); }
  }
  // count signals that saw nothing this slot are a real 0 when their feed was up
  for (const key of new Set([...base.m.keys(), ...SCHED.lines.keys(), 'ap:arr', 'ap:dep'])) {
    if (vals.has(key)) continue;
    const k = key.slice(0, 2);
    if (k === 'ln' || k === 'op') { if (healthy(key.split(':')[1] === 'c' ? 'carris' : 'cm')) vals.set(key, 0); }
    else if ((k === 'ap' || k === 'lo') && healthy('planes')) vals.set(key, 0);
  }
  return vals;
}
function priorsFor(vals, L) {
  const pri = new Map(), opSum = { c: 0, m: 0 }, opHave = { c: false, m: false }, sch = new Map();
  for (const key of SCHED.lines.keys()) {
    const n = scheduled(key, L.date, L.slot); if (n == null) continue;
    const op = key.split(':')[1]; opSum[op] += n; opHave[op] = true; sch.set(key, n);
  }
  // the network's own ratio of vehicles seen to vehicles timetabled right now (GPS coverage, buses waiting at a terminus
  // between trips, the timetable's own slack): each line is judged against its timetable × this ratio, i.e. against the
  // rest of its network at this minute, not against a fixed guess (was 0.85 for everyone: CM runs ~1.15, Carris ~0.85)
  const ratio = {};
  for (const op of ['c', 'm']) {
    let o = 0, n = 0;
    for (const [key, v] of sch) if (key[3] === op && vals.has(key)) { n += v; o += vals.get(key); }
    ratio[op] = n >= 20 ? Math.max(0.5, Math.min(1.6, o / n)) : 1;
  }
  // k 1.5: the timetable is where a line starts, but two days of its own history outweigh it (a timetabled line that never
  // runs, like an event shuttle left in the GTFS calendar, stops alerting instead of being "missing" every day)
  for (const [key, n] of sch) if (vals.has(key)) { const m = ratio[key[3]] * n; pri.set(key, { m, sd: Math.max(0.8, 0.3 * m), k: 1.5, strong: true, sched: n }); }   // 0 scheduled is knowledge too
  for (const op of ['c', 'm']) if (opHave[op]) pri.set(`op:${op}`, { m: 0.85 * opSum[op], sd: Math.max(4, 0.15 * opSum[op]), k: 3, strong: true, sched: opSum[op] });
  return pri;
}

const fmtN = (v, k) => { const K = KINDS[k]; if (k === 'tr') return `${Math.round(v * 100)}%`; if (k === 'bs') return `${Math.round(v * 3.6)} km/h`; return v < 10 ? String(r1(v)).replace('.', ',') : String(Math.round(v)); };
const hhmm = (t) => { const L = lisbon(t); return `${String(L.h).padStart(2, '0')}:${String(L.mi).padStart(2, '0')}`; };
function describe(g, L, all) {
  const main = g.slice().sort((a, b) => Math.max(b.up, b.dn) - Math.max(a.up, a.dn))[0], k = main.key.slice(0, 2), dir = main.dir;
  let x = 0, y = 0, w = 0;
  for (const a of g) { const wi = Math.abs(a.z) + 0.1; x += (a.meta?.x ?? 0) * wi; y += (a.meta?.y ?? 0) * wi; w += wi; }
  x /= w; y /= w;
  let r = 0; for (const a of g) r = Math.max(r, Math.hypot((a.meta?.x ?? x) - x, (a.meta?.y ?? y) - y));
  const city = main.meta?.city, fr = city ? '' : freguesia(x, y), v = city ? null : nearest(x, y, k === 'lo' ? 2500 : 1800);
  const pct = main.m ? Math.round(((main.x - main.m) / main.m) * 100) : 0;
  let title;
  if (k === 'bs' && city) title = `Autocarros em toda a cidade ${dir < 0 ? `${-pct}% mais lentos` : `${pct}% mais rápidos`} que o normal`;
  else if (k === 'tr') title = city ? `Trânsito na cidade ${dir < 0 ? `${-pct}% mais lento` : `${pct}% mais fluido`} que o normal` : dir < 0 ? `Trânsito ${-pct}% mais lento que o normal` : `Trânsito invulgarmente fluido (+${pct}%)`;
  else if (k === 'bs') title = dir < 0 ? `Autocarros ${-pct}% mais lentos que o normal` : `Autocarros invulgarmente rápidos`;
  else if (k === 'ln') title = g.length > 1 ? `${g.length} carreiras ${dir < 0 ? 'com menos' : 'com mais'} veículos que o normal` : `${main.meta?.label || main.key}: ${fmtN(main.x, k)} veículos, normal ${fmtN(main.m, k)}`;
  else if (k === 'op') title = `${main.meta?.label}: ${Math.round(main.x)} veículos em serviço, normal ${Math.round(main.m)}`;
  else if (k === 'ap') title = `Aeroporto: ${Math.round(main.x)} ${main.key === 'ap:arr' ? 'aterragens' : 'descolagens'} em 15 min, normal ${fmtN(main.m, k)}`;
  else if (k === 'lo') title = `Helicóptero a voar baixo: ${fmtN(main.x, k)} min neste quarto de hora`;
  else if (k === 'sh') title = `Rio, ${main.meta?.label}: ${fmtN(main.x, k)} navios a navegar, normal ${fmtN(main.m, k)}`;
  const why = [], tNow = lastSlotEnd;
  if (L.holiday) why.push(`Feriado: ${L.holiday}`);
  // a known event in reach, now or within its traffic window (matches and concerts pull crowds hours before and after)
  const known = [];
  if ((!city && k !== 'ln') || k === 'op') for (const e of ctx.cityEv) {
    const w = e.imp || { r: 600, a: e.a - 5400, b: (e.b || e.a + 7200) + 3600 };
    const reach = (w.r || 600) + r + 700;
    if (k !== 'op' && Math.hypot(e.x - x, e.y - y) > reach) continue;
    if (k === 'op' && !/greve|strike|paralisa/i.test(`${e.t} ${e.s}`)) continue;
    if (tNow < (w.a ?? e.a - 5400) - SLOT_S || tNow > (w.b ?? e.b + 3600) + SLOT_S) continue;
    known.push(e);
  }
  known.sort((a, b) => (b.n || 0) - (a.n || 0) || (b.imp?.lvl || 0) - (a.imp?.lvl || 0));
  for (const e of known.slice(0, 2)) why.push(`${{ match: 'Jogo', concert: 'Concerto', show: 'Espectáculo', street: 'Evento na rua', demo: 'Manifestação', works: 'Obra', closure: 'Corte de via', incident: 'Ocorrência TomTom', film: 'Filmagem', culture: 'Evento' }[e.k] || 'Evento'}: ${e.t}${e.s ? ` (${e.s})` : ''}${e.day ? '' : `, ${hhmm(e.a)}${e.b ? '–' + hhmm(e.b) : ''}`}${e.n ? `, ~${Math.round(e.n).toLocaleString('pt-PT')} pessoas` : ''}`);
  if (!known.length && v?.cap >= 9000 && (k === 'tr' || k === 'bs' || k === 'lo')) why.push(`Perto de ${v.name} (${v.cap.toLocaleString('pt-PT')} lugares): jogo, concerto ou evento?`);
  else if (v && !v.cap && k !== 'ln') why.push(`Junto a: ${v.name}`);
  if (k === 'tr' || k === 'bs') {
    let cl = 0; for (const a of g) if (a.meta?.cx != null) cl += ctx.closures.get(`${a.meta.cx},${a.meta.cy}`) || 0;
    if (cl > 50) why.push(`TomTom indica ${cl > 1000 ? (cl / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(cl) + ' m'} de via cortada ou parada aqui`);
  }
  const wx = ctx.wx;
  if (wx && (k === 'tr' || k === 'bs' || k === 'ap') && dir < 0) {
    if (wx.precipitation >= 0.3) why.push(`Está a chover (${String(r1(wx.precipitation)).replace('.', ',')} mm/h): a chuva abranda o trânsito`);
    if (k === 'ap' && wx.visibility != null && wx.visibility < 2000) why.push(`Visibilidade ${Math.round(wx.visibility)} m (nevoeiro?)`);
    if (k === 'ap' && wx.wind_gusts_10m >= 60) why.push(`Rajadas de ${Math.round(wx.wind_gusts_10m)} km/h`);
  }
  if (k === 'op' && dir < 0) why.push('Greve ou serviço reduzido, ou o GPS do operador a falhar: o mapa não consegue distinguir os dois');
  if (k === 'ln' && dir < 0 && main.sched != null) why.push(`O horário prevê ${fmtN(main.sched, 'ln')} veículos nesta altura`);
  if (k === 'lo') { const m = metaOf.get(main.key); if (m?.last) why.push(`Último: ${m.last.filter(Boolean).join(' · ')}`); why.push('Normalmente sem helicópteros a esta hora aqui: polícia, emergência médica, televisão ou obra?'); }
  // corroboration: another kind of sensor deviating in the same place at the same time
  // Only place-bound sensors can corroborate each other (cars, buses, low helicopters in the same km², deviating the same
  // way, both past their learning days). A bus line or the airport has no single place: its "position" is a route
  // centroid, so until Dec 7 every short line was "Confirmado por outro sensor" by whatever cell sat near that centroid.
  const SPATIAL = new Set(['tr', 'bs', 'lo']), corr = new Set();
  if (SPATIAL.has(k) && !city) for (const b of all) {
    const kb = b.key.slice(0, 2); if (kb === k || !SPATIAL.has(kb) || b.meta?.city || b.meta?.x == null || b.learning) continue;
    if (kb !== 'lo' && k !== 'lo' && b.dir !== dir) continue;   // slow cars + slow buses agree; one slow, one fast don't
    if (Math.hypot(b.meta.x - x, b.meta.y - y) < 1500 + r) corr.add(kb);
  }
  for (const c of corr) why.push(`Confirmado por outro sensor: ${KINDS[c].name}`);
  const S = Math.max(...g.map((a) => Math.max(a.up, a.dn)));
  let sev = Math.max(...g.map((a) => a.lv));
  const learning = g.every((a) => a.learning);
  if (corr.size && sev < 2 && !learning) sev++;
  if (g.length >= 3 && SPATIAL.has(k) && sev < 2 && !learning) sev++;
  const [lat, lon] = inv(x, y);
  return {
    kind: k, sev, score: r1(S * (1 + 0.5 * corr.size) * (1 + Math.log(g.length))), title,
    where: k === 'ln' ? 'percurso inteiro da carreira' : k === 'op' || k === 'ap' ? (k === 'ap' ? 'Aeroporto Humberto Delgado' : 'toda a rede') : [fr, v && !city ? (v.d < 400 ? v.name : `perto de ${v.name}`) : ''].filter(Boolean).join(' · ') || (city ? 'Toda a cidade' : ''),
    why, dir, x: Math.round(x), y: Math.round(y), lat: r3(lat * 1000) / 1000, lon: r3(lon * 1000) / 1000, r: Math.round(r + (k === 'lo' ? CELL_LO : CELL) * 0.7),
    learning, corr: [...corr], explained: known.length ? known.slice(0, 2).map((e) => e.id) : undefined,
    sigs: g.slice(0, 8).map((a) => ({ key: a.key, label: a.meta?.label || '', x: r3(a.x), m: r3(a.m), sd: r3(a.sd), z: r1(a.z) })),
    main: main.key, norm: `${DTYPE[L.dtype]} ${String(L.h).padStart(2, '0')}:${String(L.mi).padStart(2, '0')}`,
  };
}

let evN = 0;
function track(evs, t) {
  const next = [];
  for (const e of evs) {
    const keys = new Set(e.sigs.map((s) => s.key));
    const prev = open.find((o) => o.kind === e.kind && o.dir === e.dir && o.sigs.some((s) => keys.has(s.key)));
    if (prev) { open = open.filter((o) => o !== prev); next.push({ ...e, id: prev.id, since: prev.since, peak: Math.max(prev.peak, e.sev), last: t, quiet: 0 }); }
    else next.push({ ...e, id: `${t.toString(36)}-${(evN++).toString(36)}`, since: t, peak: e.sev, last: t, quiet: 0 });
  }
  // events not seen this slot: keep for one quiet slot, then close
  for (const o of open) { if (o.quiet >= 1) { log30.push({ ...o, end: o.last + SLOT_S }); } else next.push({ ...o, quiet: o.quiet + 1, stale: true }); }
  open = next;
  log30 = log30.filter((e) => t - e.end < 30 * 86400);
}

let lastSlotEnd = 0;
// learning happens once a day is over: today is always judged against past days only (a helicopter hovering since
// 18:00 must not become "normal" for 18:30 just because it was there at 18:15)
function learnDay(d) {
  let n = 0;
  for (const [key, v] of Object.entries(d.sig)) v.forEach((x, s) => { if (x != null) { base.update(key, d.dtype, s, x, d.pri?.[key]?.[s] ? { m: d.pri[key][s][0], sd: d.pri[key][s][1], k: 1.5, strong: true } : null); n++; } });
  log(`learned ${d.date} (${DTYPE[d.dtype]}): ${n} values`);
}
function finish(tEnd) {
  lastSlotEnd = tEnd;
  const L = lisbon(tEnd - SLOT_S);   // the slot that just ended (its start)
  if (!day || day.date !== L.date) { if (day) { learnDay(day); saveDay(true); } day = { date: L.date, dtype: L.dtype, holiday: L.holiday, sig: {}, pri: {}, wx: Array(SLOTS).fill(null) }; }
  const vals = slotValues(), pri = priorsFor(vals, L);
  const obs = new Map();
  for (const [key, x] of vals) obs.set(key, { x, meta: metaOf.get(key) || (key.startsWith('ln:') ? lineMeta(key) : null) });
  for (const [key, o] of obs) if (key.startsWith('ln:') && !metaOf.has(key)) metaOf.set(key, o.meta);
  // a slow day everywhere (rain, a bridge closed) is one city-wide event (tr:all / bs:all), not 300 cell events:
  // each cell is scored after taking out the city's own deviation from its normal
  for (const k of ['tr', 'bs']) {
    const c = obs.get(`${k}:all`); if (!c) continue;
    const e = base.expect(`${k}:all`, L.dtype, L.slot, null), f = e.n >= 1 && e.m > 0 ? Math.max(0.6, Math.min(1.4, c.x / e.m)) : 1;
    if (Math.abs(f - 1) > 0.01) for (const [key, o] of obs) if (key.startsWith(k + ':') && key !== `${k}:all`) obs.set(key, { ...o, x: o.x / f, raw: o.x });
  }
  const res = det.step(base, L.dtype, L.slot, obs, pri);
  for (const r of res) { const p = pri.get(r.key); if (p) r.sched = p.sched; }
  const al = alarmsOf(res);
  // a line short of vehicles while its whole operator is short: one operator event, not fifty line events
  const opDown = new Set(al.filter((a) => a.key.startsWith('op:') && a.dir < 0).map((a) => a.key.slice(3)));
  const al2 = al.filter((a) => !(a.key.startsWith('ln:') && a.dir < 0 && opDown.has(a.key.split(':')[1])));
  const evs = cluster(al2).map((g) => describe(g, L, al2));
  // ships the AIS collector flags (gap: went silent while moving inside coverage; loiter: an hour circling slowly)
  for (const f of ctx.shipFlags) {
    const gap = /gap:(\d+)/.exec(f.flags), loit = /loiter:(\d+)/.exec(f.flags), [lat, lon] = inv(f.x, f.y);
    evs.push({ kind: 'sx', sev: 0, score: 5, title: gap ? `${f.name || 'Navio ' + f.mmsi} deixou de emitir AIS há ${Math.round(gap[1] / 60)} min` : `${f.name || 'Navio ' + f.mmsi} às voltas há ${Math.round(loit[1] / 60)} min`,
      where: f.place || ZONES[zoneOf(f.x)]?.[2] || 'Tejo', why: gap ? [`Silêncio mais longo do que ${(() => { const p = +(/(?:^|\s)p:([\d.e-]+)/.exec(f.flags)?.[1] || 0); return p ? `${Math.round((1 - p) * 1000) / 10}%` : '99,5%'; })()} das pausas normais deste feed (os recetores AIS voluntários ouvem cada navio só de 1 a 30 min)`, 'Seguindo o rumo que levava, continuaria dentro da cobertura: transponder desligado, avaria, ou recetor em baixo'] : ['Uma hora a navegar numa área pequena, longe de cais, marina ou fundeadouro, sem se declarar fundeado'],
      dir: 0, x: Math.round(f.x), y: Math.round(f.y), lat: r3(lat * 1000) / 1000, lon: r3(lon * 1000) / 1000, r: 400, learning: false, corr: [], sigs: [{ key: `sx:${f.mmsi}`, label: f.name || String(f.mmsi), x: 0, m: 0, sd: 1, z: 0 }], main: `sx:${f.mmsi}`, norm: '' });
  }
  track(evs, tEnd);
  for (const [key, x] of vals) (day.sig[key] ||= Array(SLOTS).fill(null))[L.slot] = r3(x);
  for (const [key, p] of pri) if (p.strong) (day.pri[key] ||= Array(SLOTS).fill(null))[L.slot] = [r3(p.m), r3(p.sd)];   // the timetable prior, [mean, σ]
  day.wx[L.slot] = ctx.wx ? [r1(ctx.wx.temperature_2m), r1(ctx.wx.precipitation), ctx.wx.weather_code, Math.round(ctx.wx.wind_speed_10m), ctx.wx.visibility != null ? Math.round(ctx.wx.visibility) : null] : null;
  // deviation field for the map: every traffic and bus cell with its z (the overlay tints |z| > 1)
  const field = res.filter((r) => (r.key.startsWith('tr:') || r.key.startsWith('bs:')) && r.meta?.cx != null).map((r) => [r.key.slice(0, 2), r.meta.cx, r.meta.cy, r1(r.z), r.n < 3 ? 1 : 0]);
  const feeds = Object.fromEntries(Object.entries(EXPECT).map(([f, e]) => [f, polls[f] ? r1((polls[f].ok / e) * 100) / 100 : 0]));
  const learn = Object.fromEntries(['tr', 'bs', 'ln', 'ap', 'lo', 'sh'].map((k) => [k, r1(base.days(k))]));
  lastNow = { v: 1, t: tEnd, slot: { date: L.date, h: L.h, mi: L.mi, s: L.slot, dtype: L.dtype, dtypeName: DTYPE[L.dtype], holiday: L.holiday }, learn, feeds, wx: ctx.wx,
    cell: CELL, events: open.map(({ quiet, ...e }) => ({ ...e, series: seriesOf(e.main, L) })).sort((a, b) => b.sev - a.sev || b.score - a.score),
    recent: log30.filter((e) => tEnd - e.end < 86400).slice(-30).reverse().map(({ series, quiet, stale, ...e }) => e), field,
    stats: { signals: vals.size, alarms: al.length, learned: base.m.size } };
  log(`slot ${L.date} ${String(L.h).padStart(2, '0')}:${String(L.mi).padStart(2, '0')} ${DTYPE[L.dtype]}: ${vals.size} signals, ${al.length} alarms → ${evs.length} events (${open.length} open) · polls ${JSON.stringify(polls)}`);
  acc = new Map(); polls = {};
  return lastNow;
}
// today's observed values with the normal band, for the card's sparkline
function seriesOf(key, L) {
  if (!key || key.startsWith('sx:')) return null;
  const o = day?.sig[key] || [], e = [], sd = [];
  for (let s = 0; s < SLOTS; s++) { const x = base.expect(key, L.dtype, s, null); e.push(r3(x.m)); sd.push(r3(x.sd)); }
  return { o: o.slice(0, L.slot + 1), e, sd };
}

// ─── publishing ───
const files = (o) => Object.entries(o).map(([name, data]) => { const f = path.join(OUT, name); fs.writeFileSync(f, data); return f; });
function upload(paths) {
  if (DRY) return;
  try { gh('release', 'upload', TAG, '-R', REPO, '--clobber', ...paths); } catch (e) { log('upload failed:', String(e.stderr || e.message).slice(0, 300)); }
}
function saveState() {
  return JSON.stringify({ t: clock(), S: [...det.S].map(([k, v]) => [k, v.map(r3)]), open, meta: [...metaOf], day });
}
function saveDay(final = false) {
  if (!day) return [];
  const p = files({ [`day-${day.date}.json.gz`]: zlib.gzipSync(JSON.stringify({ ...day, meta: Object.fromEntries([...metaOf].filter(([k]) => day.sig[k])) })) });
  if (final) upload(p);
  return p;
}
function todayJSON(L) {   // every signal: today's observations and normal (mean, σ) at each quarter hour, for /api/pattern?near
  const sig = {};
  for (const key of new Set([...Object.keys(day?.sig || {})])) {
    const e = [], sd = []; for (let s = 0; s < SLOTS; s++) { const x = base.expect(key, L.dtype, s, null); e.push(r3(x.m)); sd.push(r3(x.sd)); }
    const m = metaOf.get(key) || {};
    sig[key] = { o: day.sig[key], e, sd, x: Math.round(m.x ?? 0), y: Math.round(m.y ?? 0), label: m.label || '' };
  }
  return JSON.stringify({ t: clock(), date: L.date, dtype: L.dtype, sig });
}
let lastBase = 0, lastToday = 0;
function publish(final = false) {
  if (!lastNow) return;
  const L = lisbon(lastNow.t - SLOT_S), up = [];
  up.push(...files({ 'now.json': JSON.stringify(lastNow), 'state.json': saveState(), 'events.json': JSON.stringify({ t: clock(), events: log30.map(({ series, ...e }) => e) }) }));
  up.push(...saveDay());
  if (!SIM) up.push(...files({ 'gnss.json': JSON.stringify(gnss.toJSON(clock())) }));
  if (final || clock() - lastToday >= 3600) { up.push(...files({ 'today.json': todayJSON(L) })); lastToday = clock(); }
  if (final || clock() - lastBase >= 3600) { up.push(...files({ 'baseline.bin.gz': zlib.gzipSync(base.toBuffer()) })); lastBase = clock(); }
  upload(up);
}
function prune() {   // day archives older than 120 days
  if (DRY) return;
  try {
    const names = JSON.parse(gh('release', 'view', TAG, '-R', REPO, '--json', 'assets')).assets.map((a) => a.name);
    const cut = new Date((clock() - 120 * 86400) * 1000).toISOString().slice(0, 10);
    for (const n of names) { const m = /^day-(\d{4}-\d\d-\d\d)\.json\.gz$/.exec(n); if (m && m[1] < cut) gh('release', 'delete-asset', TAG, n, '-R', REPO, '-y'); }
  } catch (e) { log('prune:', String(e.message).slice(0, 120)); }
}

// ─── the loop: 30 s ticks ───
const EVERY = { gnss: 180, planes: 30, transit: 60, ships: 120, traffic: 300, weather: 900, events: 900 };
const lastRun = {};
async function tick() {
  const t = clock(), jobs = [];
  const due = (k) => { if (!lastRun[k] || t - lastRun[k] >= EVERY[k] - 5) { lastRun[k] = t; return true; } return false; };
  if (due('weather')) jobs.push(readWeather());
  if (due('events') && SRC.events) jobs.push(readEvents());
  if (due('planes')) jobs.push(readPlanes());
  if (due('transit')) jobs.push(readTransit());
  if (due('ships')) jobs.push(readShips());
  if (due('traffic')) jobs.push(readTraffic());
  if (!SIM && due('gnss')) readGnss().catch((e) => log('gnss:', e.message));   // (not awaited: ~25 s of polite polls)
  await Promise.all(jobs);
  const s = Math.floor(t / SLOT_S);
  if (slotOf == null) slotOf = s;
  if (s !== slotOf) { slotOf = s; finish(s * SLOT_S); publish(); }
}

if (!DRY) {
  try { gh('release', 'view', TAG, '-R', REPO); }
  catch { gh('release', 'create', TAG, '-R', REPO, '--prerelease', '--title', 'Pattern of life (machine-written)', '--notes', 'Written every 15 min by the pattern-collector Action: the learned normal rhythm of traffic, transit, air and river, today\'s deviations, and the daily archive. Read by /api/pattern. Not a software release.'); }
}
loadSchedule();
restore();
if (learnedLate) { const keep = day; day = learnedLate; saveDay(true); day = keep; }
prune();
let stopping = false;
async function stop(why) {
  if (stopping) return; stopping = true;
  log('stopping:', why);
  publish(true); saveDay(true);
  process.exit(0);
}
process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));
if (SIM) {
  const end = simT + SIM * 86400;
  while (simT < end) { await tick(); simT += 30; }
  publish(true);
  fs.writeFileSync(path.join(OUT, 'baseline.bin.gz'), zlib.gzipSync(base.toBuffer()));
  fs.writeFileSync(path.join(OUT, 'events.json'), JSON.stringify({ events: log30 }));
  log('sim done');
} else {
  // align to the 30 s grid, then tick until DURATION
  await tick();
  const iv = setInterval(() => { if (Date.now() - T0 > DURATION) { clearInterval(iv); stop('duration'); } else tick().catch((e) => log('tick:', e.stack)); }, 30000);
}
