// Public road and city cameras for the Câmaras layer (src/cameras). One list for every viewer, CDN-cached for a minute:
//  · Lusoponte + Brisa: positions/orientation from api/_lib/cameras.js, refreshed from Via Verde's own camera list when it
//    answers; each image is HEAD-checked here so the map can tell a live camera from one frozen for days.
//  · Windy webcams (city views, beaches, the river) when WINDY_KEY is set in Vercel (free key at api.windy.com/keys).
//    Free tier rules we follow: their image URLs only, at their size or smaller, each linked to the Windy page or player,
//    "Webcams provided by windy.com" in the card. Image tokens last ~15 min, so the list is refetched rather than stored.
import { fwd, r1 } from './_lib/geo.js';
import { LUSOPONTE, BRISA, brisaImage, VIAVERDE_LIST, RADIUS_KM, YOUTUBE, ytThumb, frameSource } from './_lib/cameras.js';
import https from 'node:https';
import tls from 'node:tls';

const C = { lat: 38.72, lon: -9.14 };   // centre of the radius
const km = (lat, lon) => { const [x, y] = fwd(lat, lon); const [cx, cy] = fwd(C.lat, C.lon); return Math.hypot(x - cx, y - cy) / 1000; };
const bearing = (a, b) => { const dx = (b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180), dy = b[0] - a[0]; return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360; };

async function get(url, opt = {}, ms = 5000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opt, signal: ctl.signal, headers: { 'user-agent': 'iLisboa diorama (cameras layer)', ...(opt.headers || {}) } }); }
  finally { clearTimeout(t); }
}

// how old is the picture behind this URL (s), from Last-Modified; null if the server won't say
// (HEAD first; some servers refuse HEAD, so then a 1-byte GET). ok:null = we couldn't ask (the browser may still load it)
async function age(url) {
  for (const opt of [{ method: 'HEAD' }, { headers: { range: 'bytes=0-0' } }]) {
    try {
      const r = await get(url, { ...opt, cache: 'no-store' }, 4000);
      try { await r.body?.cancel(); } catch { /* no body */ }
      if (r.status === 404 || r.status === 410) return { ok: false, code: r.status };
      if (!r.ok) continue;
      const lm = Date.parse(r.headers.get('last-modified') || '');
      return { ok: true, age: Number.isFinite(lm) ? Math.max(0, Math.round((Date.now() - lm) / 1000)) : null };
    } catch { /* try the next way */ }
  }
  return { ok: null };
}

// where each motorway goes beyond our cameras: [_, road, _, lat, lon] — Lisbon ends (the bridge toll, Sacavém) and far ends
const ENDS = {
  A1: [[0, 'A1', 'Lisboa', 38.7905, -9.1158], [0, 'A1', 'Porto', 39.205, -8.789]],
  A2: [[0, 'A2', 'Lisboa', 38.6685, -9.1712], [0, 'A2', 'Algarve', 38.6015, -8.734]],
};

async function brisa() {
  const known = new Map(BRISA.map((c) => [c[0], c]));
  let list = null;
  try {
    const r = await get(VIAVERDE_LIST, { headers: { accept: 'application/json', referer: 'https://www.viaverde.pt/particulares/Ferramentas/informacao-de-transito' } });
    if (r.ok) list = (await r.json()).Items;
  } catch { /* fall back to the list we carry */ }
  const rows = [];
  for (const c of list || []) {
    const lat = +c.coordinates?.latitude, lon = +c.coordinates?.longitude;
    if (c.type !== 'CAMERA' || !Number.isFinite(lat) || km(lat, lon) > RADIUS_KM) continue;
    const k = known.get(c.id);
    rows.push([c.id, c.roadName, String(c.name || '').replace(/^A\d+\s*-\s*/, '').trim(), lat, lon, k ? k[5] : null, c.imageUrl || brisaImage(c.id)]);
    known.delete(c.id);
  }
  for (const c of known.values()) rows.push([...c, brisaImage(c[0])]);   // still in our list, missing from theirs (or theirs failed)
  // which way is "toward Lisboa": along the road to the next camera nearer the city (A1 and A2 both run away from Lisbon)
  const out = [];
  for (const [id, road, name, lat, lon, look, img] of rows) {
    let head = null;
    if (look) {
      const same = rows.filter((o) => o[1] === road && o[0] !== id);
      const d0 = km(lat, lon);
      const toCity = look === 'Lisboa';
      // the next camera that way, else the road's end beyond the last camera
      const pool = [...same, ...(ENDS[road] || [])].filter((o) => (km(o[3], o[4]) < d0) === toCity);
      let best = null, bd = 1e9;
      for (const o of pool) { const d = Math.hypot(o[3] - lat, (o[4] - lon) * 0.78); if (d < bd) { bd = d; best = o; } }
      if (best && bd < 0.25) head = Math.round(bearing([lat, lon], [best[3], best[4]]));
    }
    out.push({ id: `br-${id}`, src: 'brisa', road, name, lat, lon, head, look: look ? `${road} sentido ${look}` : null, img, every: 60,
      link: 'https://www.viaverde.pt/particulares/Ferramentas/informacao-de-transito', credit: 'Brisa · Via Verde' });
  }
  return { cams: out, listed: !!list };
}

function lusoponte() {
  return LUSOPONTE.map(([id, name, place, lat, lon, head, img]) => ({ id, src: 'lusoponte', road: name.startsWith('Ponte 25') ? 'A2' : 'A12', name, place, lat, lon, head, approx: true, img, every: 60,
    link: `https://www.lusoponte.pt/transito/${name.startsWith('Ponte 25') ? '25-de-abril' : 'vasco-da-gama'}`, credit: 'Lusoponte' }));
}

async function windy(key) {
  if (!key) return { cams: [], state: 'nokey' };
  const cams = [];
  try {
    for (let offset = 0; offset < 200; offset += 50) {
      const u = `https://api.windy.com/webcams/api/v3/webcams?nearby=${C.lat},${C.lon},${RADIUS_KM}&limit=50&offset=${offset}&lang=pt&include=location,images,player,urls,categories`;
      const r = await get(u, { headers: { 'x-windy-api-key': key } }, 6000);
      if (!r.ok) throw new Error(`windy ${r.status}`);
      const d = await r.json();
      for (const w of d.webcams || []) {
        if (w.status && w.status !== 'active') continue;
        const L = w.location || {};
        const cat = (w.categories || []).map((c) => c.id);
        cams.push({ id: `wy-${w.webcamId}`, src: 'windy', name: w.title, place: L.city || '', lat: L.latitude, lon: L.longitude, head: null,
          img: w.images?.current?.preview || w.images?.current?.thumbnail || null, every: 600, age: w.lastUpdatedOn ? Math.max(0, Math.round((Date.now() - Date.parse(w.lastUpdatedOn)) / 1000)) : null,
          player: w.player?.live || w.player?.day || null, link: w.urls?.detail || `https://www.windy.com/webcams/${w.webcamId}`, cat, traffic: cat.includes('traffic'), credit: 'windy.com' });
      }
      if ((d.webcams || []).length < 50 || offset + 50 >= (d.total || 0)) break;
    }
    return { cams, state: 'ok' };
  } catch (e) { return { cams, state: String(e.message || e) }; }
}

function youtube() {
  return YOUTUBE.map(([id, name, place, lat, lon, v, link]) => ({ id, src: 'youtube', name, place, lat, lon, head: null, img: ytThumb(v), every: 150,
    link: `https://www.youtube.com/watch?v=${v}`, channel: link, credit: name.split(' · ')[0], ptz: true }));
}

// ─── ?frame=<camera id>: the camera's latest picture, same bytes, with CORS so the 3D view can paint it on the city ───
// (browsers refuse to use another site's pixels in WebGL unless that site allows it; none of these operators do)
// Lusoponte serves an incomplete certificate chain: fetch the missing intermediate from the address its own certificate
// names (AIA) once, and trust it on top of the normal roots — verification stays on.
let lpCA = null;
const getBuf = (url, opt = {}) => new Promise((ok, no) => {
  const r = https.get(url, { timeout: 6000, headers: { 'user-agent': 'Mozilla/5.0 (CORVO camera frames)' }, ...opt }, (res) => {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return getBuf(new URL(res.headers.location, url).href, opt).then(ok, no); }
    const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
  });
  r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', no);
});
async function lusopontePem() {
  if (lpCA) return lpCA;
  const der = await new Promise((ok, no) => {
    import('node:http').then(({ default: http }) => http.get('http://crt.sectigo.com/SectigoPublicServerAuthenticationCAOVR36.crt', (res) => {
      const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok(Buffer.concat(parts)));
    }).on('error', no));
  });
  const pem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return (lpCA = [...tls.rootCertificates, pem]);
}
async function frame(req, res) {
  const src = frameSource(String(req.query.frame || ''));
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!src) { res.status(404).send('unknown camera'); return; }
  try {
    let r;
    try { r = await getBuf(src.url, src.lusoponte ? { ca: await lusopontePem() } : {}); }
    catch (e) { if (!src.lusoponte) throw e; lpCA = null; r = await getBuf(src.url, { ca: await lusopontePem() }); }
    if (r.status !== 200 || !r.body.length) { res.status(502).send(`camera answered ${r.status}`); return; }
    res.setHeader('Content-Type', r.headers['content-type'] || 'image/jpeg');
    if (r.headers['last-modified']) res.setHeader('Last-Modified', r.headers['last-modified']);
    res.setHeader('X-Frame-Age', r.headers['last-modified'] ? String(Math.max(0, Math.round((Date.now() - Date.parse(r.headers['last-modified'])) / 1000))) : '');
    res.setHeader('Access-Control-Expose-Headers', 'Last-Modified, X-Frame-Age');
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${Math.round(src.every / 3)}, stale-while-revalidate=${src.every}`);
    res.status(200).send(r.body);
  } catch (e) { res.status(502).send(String(e.message || e)); }
}

export default async function handler(req, res) {
  if (req.query?.frame) return frame(req, res);
  const [b, w] = await Promise.all([brisa(), windy(process.env.WINDY_KEY)]);
  const official = [...lusoponte(), ...b.cams, ...youtube()];
  await Promise.all(official.map(async (c) => {
    const a = await age(c.img);
    c.age = a.ok ? a.age : null;
    // unchecked: the operator's server wouldn't answer us (datacentre blocks); the viewer's browser loads it directly
    c.status = a.ok === null ? 'unchecked' : !a.ok ? 'down' : a.age == null || a.age < 15 * 60 ? 'live' : 'stale';
  }));
  // a Windy listing of a camera we already show from its operator: keep the operator's
  const near = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 87) < 0.15;
  const extra = w.cams.filter((c) => Number.isFinite(c.lat) && !official.some((o) => near(o, c))).map((c) => ({ ...c, status: c.age != null && c.age > 6 * 3600 ? 'stale' : 'live' }));
  const cams = [...official, ...extra].map((c) => { const [x, y] = fwd(c.lat, c.lon); return { ...c, x: r1(x), y: r1(y) }; });
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120');
  res.setHeader('Content-Type', 'application/json');
  res.status(200).send(JSON.stringify({ t: Math.round(Date.now() / 1000), cams, sources: { viaverde: b.listed ? 'ok' : 'cached list', windy: w.state } }));
}
