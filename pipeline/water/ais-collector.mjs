// Always-on AIS collector for the boats layer: node pipeline/water/ais-collector.mjs
// The ais-collector Action keeps one aisstream.io websocket open for hours (a Vercel function can only listen for a few
// seconds, and aisstream takes 15–20 s just to accept a connection, so ships alongside, which report every 3 min, were
// mostly missed and the port looked empty). Every minute it publishes what it has heard as a release asset
// (releases/download/ais-live/ships.json, plus tracks.json every 5 min), which /api/ships serves to the viewer.
// It also keeps the intelligence the viewer shows on a ship's card:
//  · track: where each ship has been over the last 24 h (a point every 25 m of movement, or 10 min)
//  · dwell: since when a ship has been stopped, and where (port terminal, marina, or at anchor)
//  · anomalies: 'gap' (a moving ship well inside the coverage went silent) and 'loiter' (an hour circling slowly
//    inside a small area, away from any quay, marina or anchorage, without saying it is anchored)
// State survives restarts: each run starts from the last published snapshot and tracks.
// Env: AISSTREAM_KEY (repo secret), GH_TOKEN (Action token, to upload), DURATION s (how long to run), GITHUB_REPOSITORY.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import WS from 'ws';
import { fwd, inv } from '../../api/_lib/geo.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const KEY = process.env.AISSTREAM_KEY, REPO = process.env.GITHUB_REPOSITORY || 'jpcpais01/iLisboa', TAG = 'ais-live';
const DURATION = +(process.env.DURATION || 20700) * 1000, T0 = Date.now();
const BOX = [[38.30, -9.80], [39.05, -8.50]];   // the whole diorama and its sea, the bar to Alcochete
const OUT = '/tmp/ais'; fs.mkdirSync(OUT, { recursive: true });
if (!KEY) { console.log('AISSTREAM_KEY not set: add it as a repository secret (Settings → Secrets → Actions). Nothing to do.'); process.exit(0); }

const DRY = !!process.env.DRY;   // local test: no GitHub, websocket from AIS_URL
const gh = (...a) => DRY ? '' : execFileSync('gh', a, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env }).toString();
const now = () => Math.round(Date.now() / 1000);

// ─── places: where a stopped ship is ───
const W = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/water/ships.json'), 'utf8'));
const segD = (x, y, [x0, y0, x1, y1]) => {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l2));
  return Math.hypot(x0 + t * dx - x, y0 + t * dy - y);
};
function placeAt(x, y) {
  let best = null, bd = 300;
  for (const p of W.ports) for (const q of p.quays) { const d = segD(x, y, q); if (d < bd) { bd = d; best = p.name.replace(/^Porto de Lisboa - /, ''); } }
  if (best) return best;
  for (const m of W.marinas) if (Math.hypot(m.c[0] - x, m.c[1] - y) < 450) return m.name;
  for (const t of W.terminals || []) if (Math.hypot(t.c?.[0] - x, t.c?.[1] - y) < 250) return `terminal fluvial ${t.name}`;
  return '';
}

// ─── state ───
const ships = new Map();   // mmsi → { mmsi, name, type, dim, dest, call, lat, lon, x, y, sog, cog, hdg, nav, t, trk: [t,x,y,…], stop: {since,x,y}|null }
function restore() {
  try {
    gh('release', 'download', TAG, '-R', REPO, '-p', 'ships.json', '-p', 'tracks.json', '-D', OUT, '--clobber');
    const s = JSON.parse(fs.readFileSync(path.join(OUT, 'ships.json'), 'utf8'));
    let tr = {}; try { tr = JSON.parse(fs.readFileSync(path.join(OUT, 'tracks.json'), 'utf8')).tracks || {}; } catch { /* none yet */ }
    for (const r of s.s || []) {
      const [mmsi, name, type, x, y, sog, cog, hdg, nav, L, B, dest, age, call, stopSince] = r;
      const [lat, lon] = inv(x, y);
      ships.set(mmsi, { mmsi, name, type, dim: L ? { A: L / 2, B: L / 2, C: B / 2, D: B / 2 } : null, dest, call, lat, lon, x, y, sog, cog, hdg, nav,
        t: s.t - age, trk: tr[mmsi] || [], stop: stopSince ? { since: stopSince, x, y } : null });
    }
    console.log(`restored ${ships.size} ships from the last snapshot`);
  } catch (e) { console.log('no previous snapshot:', String(e.message).slice(0, 200)); }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function take(m) {
  const md = m.MetaData || {}, mmsi = md.MMSI ?? md.mmsi, ty = m.MessageType, b = m.Message?.[ty];
  if (!mmsi || !b) return;
  const s = ships.get(mmsi) || { mmsi, name: '', type: 0, dim: null, dest: '', call: '', trk: [], stop: null, t: 0 };
  const nm = (md.ShipName || '').trim(); if (nm) s.name = nm;
  if (ty === 'PositionReport' || ty === 'StandardClassBPositionReport' || ty === 'ExtendedClassBPositionReport') {
    const lat = num(b.Latitude) ?? num(md.latitude), lon = num(b.Longitude) ?? num(md.longitude);
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    const t = now(), [x, y] = fwd(lat, lon), sog0 = num(b.Sog), sog = (sog0 != null && sog0 < 102 ? sog0 : 0) * 0.5144,   /* 102.3 kn = 'not available' */ nav = num(b.NavigationalStatus) ?? 15;
    Object.assign(s, { lat, lon, x, y, sog, cog: num(b.Cog), hdg: num(b.TrueHeading), nav, t });
    if (ty === 'ExtendedClassBPositionReport') { if (b.Name) s.name = b.Name.trim(); if (b.Type) s.type = b.Type; if (b.Dimension) s.dim = b.Dimension; }
    // track: a point every 25 m moved, or every 10 min
    const k = s.trk.length;
    if (!k || Math.hypot(x - s.trk[k - 2], y - s.trk[k - 1]) > 25 || t - s.trk[k - 3] > 600) s.trk.push(t, Math.round(x), Math.round(y));
    while (s.trk.length && t - s.trk[0] > 86400) s.trk.splice(0, 3);
    // dwell: stopped (or says moored/anchored) and staying within 150 m
    const still = sog < 0.3 || nav === 1 || nav === 5;
    if (still) { if (!s.stop || Math.hypot(x - s.stop.x, y - s.stop.y) > 150) s.stop = { since: t, x, y }; }
    else if (sog > 1) s.stop = null;
  } else if (ty === 'ShipStaticData') {
    if (b.Name) s.name = b.Name.trim(); if (b.Type) s.type = b.Type; if (b.Dimension) s.dim = b.Dimension;
    if (b.Destination) s.dest = b.Destination.replace(/@+/g, '').trim(); if (b.CallSign) s.call = b.CallSign.trim();
  } else if (ty === 'StaticDataReport') {
    if (b.ReportA?.Valid && b.ReportA.Name) s.name = b.ReportA.Name.trim();
    if (b.ReportB?.Valid) { if (b.ReportB.ShipType) s.type = b.ReportB.ShipType; if (b.ReportB.Dimension) s.dim = b.ReportB.Dimension; if (b.ReportB.CallSign) s.call = b.ReportB.CallSign.trim(); }
  }
  ships.set(mmsi, s);
}

// ─── anomalies ───
const edgeDist = (lat, lon) => Math.min((lat - BOX[0][0]) * 111000, (BOX[1][0] - lat) * 111000, (lon - BOX[0][1]) * 87000, (BOX[1][1] - lon) * 87000);
function flags(s, t) {
  const f = [];
  const age = t - s.t;
  // a moving ship well inside the coverage that stopped reporting (switched off, or a receiver blind spot)
  if (age > 900 && s.sog > 1 && edgeDist(s.lat, s.lon) > 5000) f.push(`gap:${age}`);
  // an hour or more drifting slowly inside 800 m, not alongside, not at a marina, not declaring anchor
  if (s.nav !== 1 && s.nav !== 5 && age < 600) {
    const tr = s.trk, from = t - 3600;
    let n = 0, cx = 0, cy = 0, first = Infinity;
    for (let i = 0; i < tr.length; i += 3) if (tr[i] >= from - 600) { n++; cx += tr[i + 1]; cy += tr[i + 2]; first = Math.min(first, tr[i]); }
    if (n >= 4 && first <= from) {
      cx /= n; cy /= n; let r = 0;
      for (let i = 0; i < tr.length; i += 3) if (tr[i] >= from - 600) r = Math.max(r, Math.hypot(tr[i + 1] - cx, tr[i + 2] - cy));
      if (r < 800 && r > 60 && !placeAt(cx, cy)) f.push(`loiter:${t - first}`);
    }
  }
  return f.join(' ');
}

// ─── publishing ───
const r1 = (v) => Math.round(v * 10) / 10;
function snapshot() {
  const t = now(), rows = [];
  for (const [mmsi, s] of ships) {
    if (!s.t) continue;
    const age = t - s.t, fl = flags(s, t);
    if (age > (fl.includes('gap') ? 7200 : 3600)) { if (age > 86400) ships.delete(mmsi); continue; }
    const d = s.dim || {}, L = (d.A || 0) + (d.B || 0), B = (d.C || 0) + (d.D || 0);
    const dwell = s.stop && t - s.stop.since > 600 ? s.stop.since : 0;
    // [mmsi, name, AIS type, x, y, speed m/s, course °, heading °, nav status, length, beam, destination, age s, call sign, stopped since (unix s, 0), place, flags]
    rows.push([mmsi, s.name, s.type || 0, r1(s.x), r1(s.y), r1(s.sog), s.cog != null && s.cog < 360 ? r1(s.cog) : null, s.hdg != null && s.hdg < 360 ? s.hdg : null,
      s.nav, L > 0 && L < 500 ? L : 0, B > 0 && B < 80 ? B : 0, s.dest, age, s.call, dwell, dwell ? (s.nav === 1 && !placeAt(s.x, s.y) ? 'fundeado' : placeAt(s.x, s.y)) : '', fl]);
  }
  return { t, since: Math.round(T0 / 1000), src: 'aisstream.io · coletor contínuo', s: rows };
}
function upload(files) {
  try { gh('release', 'upload', TAG, '-R', REPO, '--clobber', ...files.map((f) => path.join(OUT, f))); }
  catch (e) { console.log('upload failed:', String(e.stderr || e.message).slice(0, 300)); }
}
let lastTracks = 0;
function publish() {
  const snap = snapshot();
  fs.writeFileSync(path.join(OUT, 'ships.json'), JSON.stringify(snap));
  const files = ['ships.json'];
  if (Date.now() - lastTracks > 300000) {
    const tracks = {};
    for (const [mmsi, s] of ships) if (s.trk.length > 3) tracks[mmsi] = s.trk;
    fs.writeFileSync(path.join(OUT, 'tracks.json'), JSON.stringify({ t: snap.t, tracks }));
    files.push('tracks.json'); lastTracks = Date.now();
  }
  upload(files);
  console.log(new Date().toISOString(), `${snap.s.length} ships (${snap.s.filter((r) => r[14]).length} stopped, ${snap.s.filter((r) => r[16]).length} flagged), ${ships.size} heard in all, ${stats.msgs} msgs, connection #${stats.conns}`);
}

// ─── the websocket, reconnecting forever ───
const stats = { msgs: 0, conns: 0 };
function connect() {
  return new Promise((resolve) => {
    stats.conns++;
    const ws = new WS(process.env.AIS_URL || 'wss://stream.aisstream.io/v0/stream', { perMessageDeflate: true, handshakeTimeout: 60000 });
    let alive = Date.now();
    const watchdog = setInterval(() => { if (Date.now() - alive > 120000) { console.log('silent for 2 min, reconnecting'); ws.terminate(); } }, 15000);
    ws.on('open', () => {
      console.log(`connected (#${stats.conns})`);
      ws.send(JSON.stringify({ APIKey: KEY, BoundingBoxes: [BOX], FilterMessageTypes: ['PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport', 'ShipStaticData', 'StaticDataReport'] }));
    });
    ws.on('message', (data) => {
      alive = Date.now();
      let m; try { m = JSON.parse(data.toString()); } catch { return; }
      if (m.error) { console.log('aisstream:', m.error); ws.close(); return; }
      stats.msgs++; take(m);
    });
    const done = (why) => { clearInterval(watchdog); console.log('closed:', why); resolve(); };
    ws.on('close', (c, r) => done(`${c} ${r}`));
    ws.on('error', (e) => { console.log('error:', e.message); try { ws.terminate(); } catch { /* gone */ } });
  });
}

try { gh('release', 'view', TAG, '-R', REPO); }
catch { gh('release', 'create', TAG, '-R', REPO, '--prerelease', '--title', 'AIS live snapshot (machine-written)', '--notes', 'Written every minute by the ais-collector Action. Read by /api/ships. Not a software release.'); }
restore();
const tick = setInterval(publish, 60000);
(async () => {
  let wait = 5000;
  while (Date.now() - T0 < DURATION) {
    const t = Date.now();
    await connect();
    wait = Date.now() - t > 300000 ? 5000 : Math.min(120000, wait * 2);
    if (Date.now() - T0 < DURATION) await new Promise((r) => setTimeout(r, wait));
  }
})();
setTimeout(() => { clearInterval(tick); publish(); lastTracks = 0; publish(); console.log('done'); process.exit(0); }, DURATION);
