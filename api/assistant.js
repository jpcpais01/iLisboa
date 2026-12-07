// POST /api/assistant — Alfacinha, the Lisbon guide in the corner. Streams Server-Sent Events:
//   data: {"t":"text","d":"…"} | {"t":"tool","name","label"} | {"t":"action",…} | {"t":"sources","list"} | {"t":"done","usage"} | {"t":"error","msg"}
//         | {"t":"client","calls":[{id,name,input}],"token"} (browser tools: run them, then POST again with resume)
// Body: { messages: [{role, content}], state: { view, hour, live, selected, following, layers, catalog, lang },
//         tools?: [{ name, description, input_schema, label? }]   browser-side tools ("ask the map", from the layer registry)
//         resume?: { token, results: [{ id, content, is_error? }] } }
// Needs ANTHROPIC_API_KEY in the Vercel environment (never sent to the browser). ASSISTANT_MODEL overrides the model.
import { createHash } from 'node:crypto';
import { runAssistant, openTrail, DEFAULT_MODEL, GUIDES } from './_lib/assistant/agent.js';
import { TOOL_DEFS } from './_lib/assistant/tools.js';
import { makeGetter } from './_lib/assistant/data.js';

// ─── abuse limits (per warm instance; Vercel reuses instances, so this holds well for a single site) ───
const PER_MIN = 8, PER_DAY = 60, GLOBAL_PER_HOUR = 600;
const hits = new Map();   // ip → [timestamps]
let global = [];
function limited(ip) {
  const now = Date.now();
  global = global.filter((t) => now - t < 3600e3);
  if (global.length >= GLOBAL_PER_HOUR) return 'busy';
  const a = (hits.get(ip) || []).filter((t) => now - t < 86400e3);
  if (a.filter((t) => now - t < 60e3).length >= PER_MIN) return 'minute';
  if (a.length >= PER_DAY) return 'day';
  a.push(now); hits.set(ip, a); global.push(now);
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v[v.length - 1] > 86400e3) hits.delete(k);
  return null;
}
const ALLOWED = /^(https?:\/\/)?(localhost(:\d+)?|127\.0\.0\.1(:\d+)?|i-lisboa\.vercel\.app|[\w-]+-jpcpais01s-projects\.vercel\.app|ilisboa[\w-]*\.vercel\.app|corvo-peach\.vercel\.app|corvo-intel\.vercel\.app|corvo-[\w-]+-jpcpais01-gmailcoms-projects\.vercel\.app)$/i;

const get = makeGetter();

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'POST only' }); }
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  const from = (req.headers.origin || req.headers.referer || '').replace(/^https?:\/\//, '').split('/')[0];
  if (from && !ALLOWED.test(from) && from !== host) return res.status(403).json({ error: 'origin not allowed' });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured', msg: 'ANTHROPIC_API_KEY is not set in the Vercel environment.' });
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '?').split(',')[0].trim();
  let body = req.body;
  if (typeof body === 'string') try { body = JSON.parse(body); } catch { body = null; }
  // a resumed turn (after browser tools) is the same question: signed, short-lived, at most 4 deep, so it isn't rate-counted
  const secret = process.env.ASSISTANT_SECRET || createHash('sha256').update('alfacinha:' + key).digest();
  let resume = null;
  if (body?.resume) {
    try { resume = openTrail(secret, body.resume.token); } catch { resume = null; }
    if (!resume) return res.status(400).json({ error: 'resume expired' });
    resume.results = (Array.isArray(body.resume.results) ? body.resume.results : []).slice(0, 8).map((r) => ({ id: String(r?.id || ''), content: typeof r?.content === 'string' ? r.content : JSON.stringify(r?.content ?? null), is_error: !!r?.is_error }));
  }
  const lim = resume ? null : limited(ip);
  if (lim) {
    res.setHeader('Retry-After', lim === 'minute' ? '60' : '3600');
    return res.status(429).json({ error: 'rate_limited', scope: lim });
  }
  const raw = Array.isArray(body?.messages) ? body.messages : [];
  // plain-text history, alternating, ending on the user; trimmed to the last turns and a size budget
  let msgs = raw.filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, m.role === 'user' ? 1200 : 2400) })).slice(-14);
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  msgs = msgs.filter((m, i) => i === 0 || m.role !== msgs[i - 1].role);
  let total = 0; for (let i = msgs.length - 1; i >= 0; i--) { total += msgs[i].content.length; if (total > 14000) { msgs = msgs.slice(i + 1); break; } }
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return res.status(400).json({ error: 'last message must be from the user' });
  const s = body.state && typeof body.state === 'object' ? body.state : {};
  const state = {
    view: s.view && isFinite(+s.view.lat) ? { lat: +s.view.lat, lon: +s.view.lon, range: +s.view.range || 0 } : null,
    guide: typeof s.guide === 'string' && GUIDES[s.guide] ? s.guide : null,
    hour: typeof s.hour === 'string' ? s.hour.slice(0, 5) : null, live: s.live !== false,
    selected: typeof s.selected === 'string' ? s.selected.slice(0, 120) : null,
    following: typeof s.following === 'string' ? s.following.slice(0, 120) : null,
    layers: Array.isArray(s.layers) ? s.layers.filter((x) => typeof x === 'string').slice(0, 24).map((x) => x.slice(0, 24)) : [],
    catalog: Array.isArray(s.catalog) ? s.catalog.filter((l) => l && typeof l.id === 'string').slice(0, 40).map((l) => ({ id: l.id.slice(0, 24), label: String(l.label || '').slice(0, 40), about: String(l.about || '').slice(0, 240), status: String(l.status || '').slice(0, 80), on: !!l.on })) : [],
    lang: typeof s.lang === 'string' ? s.lang.slice(0, 12) : 'pt-PT',
  };

  // browser tools: well-formed, small, and never shadowing a server tool
  const taken = new Set([...TOOL_DEFS.map((t) => t.name), 'web_search']);
  const clientTools = (Array.isArray(body.tools) ? body.tools : []).filter((t) => t && /^[a-z][a-z0-9_]{2,39}$/.test(t.name) && !taken.has(t.name) && typeof t.description === 'string' && t.input_schema?.type === 'object' && JSON.stringify(t.input_schema).length < 3000)
    .slice(0, 24).map((t) => ({ name: t.name, description: t.description.slice(0, 900), input_schema: t.input_schema, label: Array.isArray(t.label) ? t.label.slice(0, 2).map((x) => String(x).slice(0, 40)) : undefined }));

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  const send = (ev) => { try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { /* client gone */ } };
  const ac = new AbortController();
  req.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const proto = req.headers['x-forwarded-proto'] || (host.startsWith('localhost') ? 'http' : 'https');
  const origin = process.env.ASSISTANT_DATA_ORIGIN || `${proto}://${host}`;
  try {
    // live state of the parish under the camera is cheap to add here, so the model doesn't need a tool for "aqui"
    const r = await runAssistant({ apiKey: key, model: process.env.ASSISTANT_MODEL || DEFAULT_MODEL, effort: process.env.ASSISTANT_EFFORT || 'low', messages: msgs, state, signal: ac.signal, emit: send, clientTools, resume, secret, ctx: { origin, get, now: () => new Date(), layerIds: state.catalog.map((l) => l.id) } });
    console.log(JSON.stringify({ assistant: 1, ip: ip.replace(/\.\d+$/, '.x'), steps: r.usage.steps, tools: r.usage.tools.map((t) => t.name), in: r.usage.input, out: r.usage.output, ws: r.usage.web_searches }));
  } catch (e) {
    if (!ac.signal.aborted) { console.error('assistant', e?.status || '', e?.message || e); send({ t: 'error', msg: e?.status === 429 || e?.status === 529 ? 'busy' : 'failed' }); }
  }
  res.end();
}
