// Live ships on the Tagus from AIS, via aisstream.io (free key, websocket only, no browser connections).
// Each call listens to the Lisbon box for a few seconds and answers with everything this instance has heard in the last
// 20 minutes: moving ships report every 2–10 s, so a few seconds catches all of them, while ships at anchor or alongside
// report every 3–6 min and names/types/destinations every 6 min, so a warm instance keeps what it heard before
// (in memory) and the client keeps merging too. CDN-cached for 60 s (served stale while it refreshes), so many viewers share one websocket.
// Needs AISSTREAM_KEY in the Vercel environment; without it answers { error: 'nokey' } (the boats layer then shows the
// timetable ferries and illustrative traffic).
import { fwd, r1 } from './_lib/geo.js';
import WS from 'ws';   // (Node's built-in WebSocket never completed the handshake with aisstream from Vercel)

const BOX = [[38.55, -9.55], [38.90, -8.85]];   // the bar to Alcochete, Cascais to Seixal
const LISTEN = 14000, CONNECT = 22000,   // aisstream answers the websocket upgrade slowly (15–18 s measured from a datacentre, 2026-11-27)
      KEEP = 20 * 60 * 1000;
const mem = (globalThis.__ais ??= { pos: new Map(), stat: new Map(), t: 0, err: '', diag: {} });

function listen(key, box = BOX, ms = LISTEN, onMsg = take, types = ['PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport', 'ShipStaticData', 'StaticDataReport']) {
  return new Promise((resolve) => {
    let ws, done = false;
    const t0 = Date.now(), dg = (mem.diag = { opened: false, msgs: 0, types: {}, close: null, ms: 0 });
    const finish = (err) => { if (done) return; done = true; clearTimeout(timer); dg.ms = Date.now() - t0; try { ws?.close(); } catch { /* closed */ } if (err) mem.err = err; resolve(); };
    let timer = setTimeout(() => finish('aisstream: no connection'), CONNECT);
    try { ws = new WS('wss://stream.aisstream.io/v0/stream', { perMessageDeflate: true }); } catch (e) { return finish(`websocket: ${e.message}`); }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { dg.opened = true; dg.openMs = Date.now() - t0; clearTimeout(timer); timer = setTimeout(() => finish(), ms); ws.send(JSON.stringify({ APIKey: key, BoundingBoxes: [box],
      FilterMessageTypes: types })); };
    ws.onerror = (e) => finish(`websocket error ${e?.message || e?.error?.message || ''}`);
    ws.onclose = (e) => { dg.close = [e?.code, e?.reason]; finish(); };
    const dec = new TextDecoder();
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : dec.decode(ev.data)); } catch { return; }
      if (m.error) return finish(`aisstream: ${m.error}`);
      dg.msgs++; dg.types[m.MessageType] = (dg.types[m.MessageType] || 0) + 1;
      onMsg(m);
    };
  });
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function take(m) {
  const md = m.MetaData || {}, mmsi = md.MMSI ?? md.mmsi, t = m.MessageType, b = m.Message?.[t];
  if (!mmsi || !b) return;
  const now = Date.now(), st = mem.stat.get(mmsi) || {};
  const name = (md.ShipName || '').trim();
  if (name) st.name = name;
  if (t === 'PositionReport' || t === 'StandardClassBPositionReport' || t === 'ExtendedClassBPositionReport') {
    const lat = num(b.Latitude) ?? num(md.latitude) ?? num(md.Latitude), lon = num(b.Longitude) ?? num(md.longitude) ?? num(md.Longitude);
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    mem.pos.set(mmsi, { lat, lon, sog: num(b.Sog) < 102 ? num(b.Sog) : 0, cog: num(b.Cog), hdg: num(b.TrueHeading), nav: num(b.NavigationalStatus) ?? 15, t: now });
    if (t === 'ExtendedClassBPositionReport') { if (b.Name) st.name = b.Name.trim(); if (b.Type) st.type = b.Type; if (b.Dimension) st.dim = b.Dimension; }
  } else if (t === 'ShipStaticData') {
    if (b.Name) st.name = b.Name.trim(); if (b.Type) st.type = b.Type; if (b.Dimension) st.dim = b.Dimension;
    if (b.Destination) st.dest = b.Destination.trim(); if (b.CallSign) st.call = b.CallSign.trim();
  } else if (t === 'StaticDataReport') {
    if (b.ReportA?.Valid && b.ReportA.Name) st.name = b.ReportA.Name.trim();
    if (b.ReportB?.Valid) { if (b.ReportB.ShipType) st.type = b.ReportB.ShipType; if (b.ReportB.Dimension) st.dim = b.ReportB.Dimension; if (b.ReportB.CallSign) st.call = b.ReportB.CallSign.trim(); }
  }
  st.t = now; mem.stat.set(mmsi, st);
}

// The always-on collector (pipeline/water/ais-collector.mjs, ais-collector Action) publishes a snapshot every minute as a
// release asset: that is the main source (it hears every ship, also those alongside, and keeps tracks, dwell and anomalies).
// The direct listen below is only the fallback while the collector isn't running.
const REL = 'https://github.com/jpcpais01/iLisboa/releases/download/ais-live/';
const col = (globalThis.__aisCol ??= { snap: null, at: 0, tracks: null, tat: 0 });
async function asset(name) {
  const r = await fetch(REL + name + '?t=' + Math.floor(Date.now() / 20000), { redirect: 'follow', signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  return r.json();
}
async function collector() {
  if (Date.now() - col.at > 20000) { col.at = Date.now(); try { col.snap = await asset('ships.json'); } catch { /* keep the last good one */ } }
  return col.snap && Date.now() / 1000 - col.snap.t < 300 ? col.snap : null;
}

// ─── ?world=1: the whole world (CORVO's globe). One ~10 s global listen per 2 min (CDN), whatever aisstream's terrestrial
// receivers hear: coastal waters and busy lanes, not the open ocean (that needs satellite AIS). A warm instance keeps
// what it heard for 30 min, so successive listens add up. [mmsi, name, AIS type, lat, lon, sog kn, cog°, age s, destination]
const world = (globalThis.__aisW ??= { pos: new Map(), stat: new Map(), t: 0, err: '' });
function takeWorld(m) {
  const md = m.MetaData || {}, mmsi = md.MMSI ?? md.mmsi, t = m.MessageType, b = m.Message?.[t];
  if (!mmsi || !b) return;
  const st = world.stat.get(mmsi) || {};
  const name = (md.ShipName || '').trim(); if (name) st.name = name;
  if (t === 'PositionReport' || t === 'StandardClassBPositionReport') {
    const lat = num(b.Latitude), lon = num(b.Longitude);
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;
    world.pos.set(mmsi, { lat, lon, sog: num(b.Sog) < 102 ? num(b.Sog) : 0, cog: num(b.Cog), t: Date.now() });
  } else if (t === 'ShipStaticData') { if (b.Type) st.type = b.Type; if (b.Destination) st.dest = b.Destination.trim(); if (b.Name) st.name = b.Name.trim(); }
  st.t = Date.now(); world.stat.set(mmsi, st);
}
const wcol = (globalThis.__aisWCol ??= { snap: null, at: 0 });
async function worldShips(res) {
  // the collector's world snapshot (every 2 min) first; a direct listen only while it isn't there
  if (Date.now() - wcol.at > 30000) { wcol.at = Date.now(); try { wcol.snap = await asset('world.json'); } catch { /* keep */ } }
  if (wcol.snap && Date.now() / 1000 - wcol.snap.t < 600) {
    const d = Math.round(Date.now() / 1000 - wcol.snap.t);
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).send(JSON.stringify({ ...wcol.snap, t: Math.round(Date.now() / 1000), s: wcol.snap.s.map((r) => { const o = r.slice(); o[7] += d; return o; }) }));
  }
  const key = process.env.AISSTREAM_KEY;
  if (!key) { res.setHeader('Cache-Control', 'public, s-maxage=300'); return res.status(200).send(JSON.stringify({ error: 'nokey' })); }
  if (Date.now() - world.t > 60000) {
    const before = mem.err; mem.err = '';
    await listen(key, [[-90, -180], [90, 180]], 9000, takeWorld, ['PositionReport', 'StandardClassBPositionReport', 'ShipStaticData']);
    world.err = mem.err; mem.err = before; world.t = Date.now();
  }
  const now = Date.now(), out = [];
  for (const [mmsi, p] of world.pos) {
    if (now - p.t > 30 * 60000) { world.pos.delete(mmsi); continue; }
    const s = world.stat.get(mmsi) || {};
    out.push([mmsi, s.name || '', s.type || 0, +p.lat.toFixed(4), +p.lon.toFixed(4), p.sog != null ? +p.sog.toFixed(1) : null, p.cog != null && p.cog < 360 ? Math.round(p.cog) : null, Math.round((now - p.t) / 1000), s.dest || '']);
  }
  for (const [mmsi, s] of world.stat) if (now - s.t > 3 * 3600000) world.stat.delete(mmsi);
  if (!out.length && world.err) { res.setHeader('Cache-Control', 'public, s-maxage=20'); return res.status(502).send(JSON.stringify({ error: world.err })); }
  out.sort((a, b) => a[7] - b[7]);
  res.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=600');
  res.status(200).send(JSON.stringify({ t: Math.round(now / 1000), s: out.slice(0, 15000), n: out.length, note: 'AIS terrestre: águas costeiras', err: world.err || undefined }));
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  if (req.query?.world) return worldShips(res);
  if (req.query?.track) {   // one ship's last 24 h: [t, x, y, …]
    if (Date.now() - col.tat > 60000) { col.tat = Date.now(); try { col.tracks = await asset('tracks.json'); } catch { /* keep */ } }
    res.setHeader('Cache-Control', 'public, s-maxage=60');
    return res.status(200).send(JSON.stringify({ t: col.tracks?.t || 0, trk: col.tracks?.tracks?.[req.query.track] || [] }));
  }
  const snap = await collector();
  if (snap) {
    const now = Date.now() / 1000, d = Math.round(now - snap.t);
    res.setHeader('Cache-Control', 'public, s-maxage=20, stale-while-revalidate=60');
    return res.status(200).send(JSON.stringify({ t: Math.round(now), src: 'collector', since: snap.since, cover: snap.cover, s: snap.s.map((r) => { const o = r.slice(); o[12] += d; return o; }) }));
  }
  const key = process.env.AISSTREAM_KEY;
  if (!key) { res.setHeader('Cache-Control', 'public, s-maxage=300'); return res.status(200).send(JSON.stringify({ error: 'nokey' })); }
  mem.err = '';
  if (Date.now() - mem.t > 40000) { await listen(key); mem.t = Date.now(); }
  const now = Date.now(), out = [];
  for (const [mmsi, p] of mem.pos) {
    if (now - p.t > KEEP) { mem.pos.delete(mmsi); continue; }
    const s = mem.stat.get(mmsi) || {}, d = s.dim || {};
    const L = (d.A || 0) + (d.B || 0), B = (d.C || 0) + (d.D || 0);
    const [x, y] = fwd(p.lat, p.lon);
    // [mmsi, name, AIS type, x, y, speed m/s, course °, heading ° (null if unknown), nav status, length m, beam m, destination, age s, call sign]
    out.push([mmsi, s.name || '', s.type || 0, r1(x), r1(y), r1(p.sog * 0.5144), p.cog != null && p.cog < 360 ? r1(p.cog) : null,
      p.hdg != null && p.hdg < 360 ? p.hdg : null, p.nav, L > 0 && L < 500 ? L : 0, B > 0 && B < 80 ? B : 0, s.dest || '', Math.round((now - p.t) / 1000), s.call || '']);
  }
  for (const [mmsi, s] of mem.stat) if (now - s.t > 6 * KEEP) mem.stat.delete(mmsi);
  if (!out.length && mem.err) { res.setHeader('Cache-Control', 'public, s-maxage=20'); return res.status(502).send(JSON.stringify({ error: mem.err })); }
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  res.status(200).send(JSON.stringify({ t: Math.round(now / 1000), s: out, err: mem.err || undefined, diag: req.query?.diag ? mem.diag : undefined }));
}
