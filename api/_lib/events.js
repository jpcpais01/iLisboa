// City events and closures for /api/events: every source is fetched, normalised to one record shape and given a
// crowd + traffic-impact estimate. Pure functions over a `get(url) → Response` so the same code runs on Vercel and in a
// browser console for checks.
//
// Record: { id, k: kind, t: title, s: place / subtitle, a, b: start/end (epoch s), day: true when only the date is
//   known, days?: ['YYYY-MM-DD'] (sparse occurrences), x, y (local metres, see geo.js), path?: [[x,y,…]] lines,
//   poly?: [[x,y,…]] rings, q?: Wikidata id of the venue, n?: people, nk?: how n was estimated,
//   imp?: { r: metres, lvl: 1 light · 2 strong · 3 severe, a, b: window (epoch s) }, src, url?, tag? }
// Kinds: match · concert · show · culture · street (licensed use of public space: races, fairs, markets, parades)
//   · demo (demonstration) · film (filming / photo shoot) · works (public works) · closure · incident (TomTom, live)
import { fwd } from './geo.js';

const DAY = 86400;
const ARC = 'https://services.arcgis.com/1dSrzEWVQn5kHHyK/arcgis/rest/services/';

// ─── Lisbon wall clock ⇄ epoch ───
const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function parts(ms) { const o = {}; for (const p of fmt.formatToParts(new Date(ms))) o[p.type] = p.value; return o; }
export function lisbonDate(ts) { const p = parts(ts * 1000); return `${p.year}-${p.month}-${p.day}`; }
export function lisbonEpoch(date, hm = '00:00') {
  const [y, m, d] = date.split('-').map(Number), [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi || 0);
  const p = parts(guess), shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((guess - (shown - guess)) / 1000);
}
const addDays = (date, n) => lisbonDate(lisbonEpoch(date, '12:00') + n * DAY);

const xy = (lat, lon) => { const [x, y] = fwd(lat, lon); return [Math.round(x), Math.round(y)]; };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const clean = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;|&#8217;/g, '’').replace(/&quot;/g, '"').replace(/&#8211;|&ndash;/g, '–').replace(/<[^>]+>/g, '').replace(/[\s_]+/g, ' ').trim();
const title = (s) => { s = clean(s); return s === s.toUpperCase() && /[A-Z]{4}/.test(s) ? s.toLowerCase().replace(/(^|[\s\-–(/"'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).replace(/\b(De|Da|Do|Dos|Das|E|A|O|Em|No|Na|The|Of|And)\b/g, (w) => w.toLowerCase()).replace(/^./, (c) => c.toUpperCase()) : s; };

// ─── venues with a crowd worth planning for (centroids from public/landmarks.json, Wikidata ids for the glow) ───
export const VENUES = [
  { re: /est[aá]dio da luz|benfica/i, name: 'Estádio da Luz', q: 'Q7875112', lat: 38.75269, lon: -9.18469, cap: 64642 },
  { re: /jos[eé] alvalade/i, name: 'Estádio José Alvalade', q: 'Q287359', lat: 38.76112, lon: -9.16094, cap: 50095 },
  { re: /restelo/i, name: 'Estádio do Restelo', q: 'Q1370811', lat: 38.70262, lon: -9.20798, cap: 19856 },
  { re: /est[aá]dio nacional|jamor/i, name: 'Estádio Nacional', q: 'Q1327324', lat: 38.7088, lon: -9.26097, cap: 37593 },
  { re: /jos[eé] gomes/i, name: 'Estádio José Gomes', q: 'Q3059095', lat: 38.75226, lon: -9.22799, cap: 9288 },
  { re: /coimbra da mota|estoril/i, name: 'Estádio António Coimbra da Mota', q: 'Q1370647', lat: 38.7157, lon: -9.40638, cap: 8015 },
  { re: /meo arena|altice arena|pavilh[aã]o atl[aâ]ntico/i, name: 'MEO Arena', q: 'Q1463929', lat: 38.76847, lon: -9.09392, cap: 20000 },
  { re: /campo pequeno/i, name: 'Campo Pequeno', q: 'Q784174', lat: 38.74255, lon: -9.14541, cap: 8000 },
  { re: /coliseu/i, name: 'Coliseu dos Recreios', q: 'Q1108805', lat: 38.71673, lon: -9.14023, cap: 3800 },
  { re: /centro cultural de bel[eé]m|\bccb\b/i, name: 'Centro Cultural de Belém', q: 'Q1054277', lat: 38.69513, lon: -9.20883, cap: 1400 },
  { re: /tivoli/i, name: 'Teatro Tivoli BBVA', q: 'Q10378931', lat: 38.72046, lon: -9.14502, cap: 1100 },
  { re: /capit[oó]lio/i, name: 'Cineteatro Capitólio', q: 'Q10378812', lat: 38.71881, lon: -9.14671, cap: 1000 },
  { re: /jo[aã]o rocha/i, name: 'Pavilhão João Rocha', q: 'Q28680614', lat: 38.76343, lon: -9.15838, cap: 3000 },
];
const venueOf = (s) => VENUES.find((v) => v.re.test(s || ''));

// traffic footprint of a crowd: 1 000 people ≈ 340 m, 20 000 ≈ 1 km, 60 000 ≈ 1.6 km; level from the size
export function impactOf(n, a, b, { pre = 2 * 3600, post = 3600 } = {}) {
  if (!(n > 0)) return null;
  const r = Math.round(Math.min(1800, 150 + 6 * Math.sqrt(n)) / 10) * 10;
  const lvl = n >= 25000 ? 3 : n >= 5000 ? 2 : 1;
  return { r, lvl, a: a - pre, b: b + post };
}

// ─── football: ESPN's public scoreboard (no key), one call per league per day ───
const LEAGUES = { 'por.1': 'Liga Portugal', 'por.taca.portugal': 'Taça de Portugal', 'uefa.champions': 'Liga dos Campeões', 'uefa.europa': 'Liga Europa', 'uefa.europa.conf': 'Liga Conferência' };
const BIG = /benfica|sporting|porto|braga/i;
export async function football(get, today, days = 21) {
  const out = [], seen = new Set();
  const jobs = [];
  let fails = 0, why = '';
  for (const lg of Object.keys(LEAGUES)) for (let i = 0; i < days; i++) jobs.push([lg, addDays(today, i).replace(/-/g, '')]);
  await Promise.all(jobs.map(async ([lg, d]) => {
    let r; try { r = await get(`https://site.api.espn.com/apis/site/v2/sports/soccer/${lg}/scoreboard?dates=${d}`); } catch (e) { fails++; why = String(e.message || e); return; }
    if (!r.ok) { fails++; why = `HTTP ${r.status}`; return; }
    for (const e of (await r.json()).events || []) {
      const c = e.competitions?.[0], v = /est[aá]dio|stadium/i.test(c?.venue?.fullName || '') && /lisb|amadora|estoril|oeiras|cascais|odivelas|loures|almada/i.test(c?.venue?.address?.city || '') ? venueOf(c.venue.fullName) : null;   // "Coliseum" in Getafe is not our Coliseu
      if (!v || seen.has(e.id)) continue;
      seen.add(e.id);
      const home = c.competitors?.find((t) => t.homeAway === 'home')?.team?.displayName || '', away = c.competitors?.find((t) => t.homeAway === 'away')?.team?.displayName || '';
      const a = Math.round(Date.parse(e.date) / 1000), b = a + 115 * 60;
      // typical fill: the big two at home ~85 % of the bowl (league averages), a top-four visitor or Europe sells out
      let fill = BIG.test(home) && v.cap > 40000 ? (BIG.test(away) ? 0.97 : lg.startsWith('uefa') ? 0.93 : lg === 'por.1' ? 0.85 : 0.72) : (BIG.test(away) ? 0.9 : 0.5);
      const att = c.attendance > 0 ? c.attendance : 0;
      const n = att || Math.round((v.cap * fill) / 100) * 100;
      const st = e.status?.type || {};
      out.push({ id: `fb-${e.id}`, k: 'match', t: `${home} – ${away}`, s: v.name, a, b, ...pos(v), q: v.q, n, nk: att ? 'assistência oficial' : `lotação ${v.cap.toLocaleString('pt-PT')} × ${Math.round(fill * 100)} % (média típica)`,
        imp: impactOf(n, a, b, { pre: 2 * 3600, post: 60 * 60 }), src: 'ESPN', tag: LEAGUES[lg], live: st.state === 'in' ? (c.status?.displayClock || 'a decorrer') : st.completed ? 'terminado' : undefined,
        score: st.state !== 'pre' ? `${c.competitors.find((t) => t.homeAway === 'home')?.score ?? ''}–${c.competitors.find((t) => t.homeAway === 'away')?.score ?? ''}` : undefined,
        url: e.links?.find((l) => l.rel?.includes('summary'))?.href });
    }
  }));
  if (fails === jobs.length) throw new Error(`espn: ${why || 'sem resposta'}`);
  return out;
}
const pos = (v) => { const [x, y] = xy(v.lat, v.lon); return { x, y }; };

// ─── MEO Arena: the venue's own agenda page, plus each upcoming show's page for the start time ───
const MON = { JAN: 1, FEV: 2, MAR: 3, ABR: 4, MAI: 5, JUN: 6, JUL: 7, AGO: 8, SET: 9, OUT: 10, NOV: 11, DEZ: 12 };
export function parseArenaDates(txt) {
  const t = clean(txt).toUpperCase().replace(/\bE\b|,|\bA\b/g, ' ').split(/\s+/).filter(Boolean);
  const days = [], out = [];
  let mon = 0, yr = 0;
  for (let i = t.length - 1; i >= 0; i--) {   // read right to left: "09 E 10 JAN 2027", "31 DEZ 2026 01 JAN 2027"
    const w = t[i];
    if (/^\d{4}$/.test(w)) yr = +w;
    else if (MON[w.slice(0, 3)]) mon = MON[w.slice(0, 3)];
    else if (/^\d{1,2}$/.test(w) && mon && yr) days.push(`${yr}-${String(mon).padStart(2, '0')}-${w.padStart(2, '0')}`);
  }
  for (const d of days.reverse()) out.push(d);
  return out;
}
export async function meoArena(get, today, horizon = 60) {
  const base = 'https://arena.meo.pt';
  const r = await get(`${base}/agenda-completa`);
  if (!r.ok) throw new Error(`arena ${r.status}`);
  const html = await r.text(), v = VENUES.find((x) => x.name === 'MEO Arena'), out = [];
  const re = /<a href="(\/agenda\/[^"]+)" class="destaquesNome">([\s\S]*?)<\/a>\s*<div class="destaquesData">\s*<div class="data-abrev">([\s\S]*?)<\/div>/g;
  const last = addDays(today, horizon), items = [];
  for (let m; (m = re.exec(html));) {
    const days = parseArenaDates(m[3]).filter((d) => d >= today && d <= last);
    if (days.length) items.push({ href: m[1], name: title(m[2]), days });
  }
  await Promise.all(items.slice(0, 24).map(async (it) => {
    let start = '21:00', doors = null;
    try {
      const p = clean(await (await get(base + it.href)).text());
      const s = p.match(/In[ií]cio d[oae] (?:espet[aá]culo|concerto|evento|jogo)\s*:?\s*(\d{1,2})[h:](\d{2})?/i), dr = p.match(/Abertura de portas\s*:?\s*(\d{1,2})[h:](\d{2})?/i);
      if (s) start = `${s[1].padStart(2, '0')}:${s[2] || '00'}`; else if (dr) start = `${String(+dr[1] + 1).padStart(2, '0')}:${dr[2] || '00'}`;
      if (dr) doors = `${dr[1].padStart(2, '0')}:${dr[2] || '00'}`;
      it.timed = !!(s || dr);
    } catch { /* keep the evening default */ }
    const fair = /expo|feira|sal[aã]o|congresso|summit|monster|hot wheels/i.test(it.name), kids = /patrulha|disney|panda|ao vivo -|on ice|circo/i.test(it.name);
    for (const d of it.days) {
      const a = lisbonEpoch(d, fair ? '10:00' : start), b = fair ? lisbonEpoch(d, '20:00') : a + 2.6 * 3600;
      const fill = fair ? 0.45 : kids ? 0.55 : 0.85;
      const n = Math.round((v.cap * fill) / 100) * 100;
      out.push({ id: `meo-${it.href.split('/').pop()}-${d}`, k: fair ? 'show' : 'concert', t: it.name, s: v.name, a, b, day: !it.timed && !fair, ...pos(v), q: v.q, n,
        nk: `lotação ${v.cap.toLocaleString('pt-PT')} × ${Math.round(fill * 100)} % (${fair ? 'feira/exposição, ao longo do dia' : kids ? 'espetáculo familiar' : 'concerto típico'})`,
        imp: impactOf(n, a, b, { pre: fair ? 0 : 2 * 3600, post: fair ? 0 : 3600 }), doors, src: 'MEO Arena', url: base + it.href, tag: fair ? 'Feira / exposição' : 'Espetáculo' });
    }
  }));
  return out;
}

// ─── Agenda Cultural de Lisboa (CML, WordPress JSON): events + venues with coordinates ───
let venueCache = null, venueAt = 0;
export async function agendaLx(get, today, horizon = 21) {
  const base = 'https://www.agendalx.pt/wp-json/agendalx/v1';
  if (!venueCache || Date.now() - venueAt > 12 * 3600e3) {
    const r = await get(`${base}/venues?per_page=3000`);
    if (!r.ok) throw new Error(`agendalx venues ${r.status}`);
    venueCache = new Map();
    for (const v of await r.json()) { const lat = +v.meta?._lat?.[0], lon = +v.meta?._lng?.[0]; if (lat && lon) venueCache.set(v.slug, { name: clean(v.name), lat, lon, cat: v.meta?._venue_category?.[0] || '', addr: clean(v.meta?._address?.[0]) }); }
    venueAt = Date.now();
  }
  const ev = [];
  for (let p = 1; p <= 20; p++) {
    let r = await get(`${base}/events?per_page=50&page=${p}`);
    if (r.status === 429) { await new Promise((z) => setTimeout(z, 1500)); r = await get(`${base}/events?per_page=50&page=${p}`); }
    if (!r.ok) { if (p === 1) throw new Error(`agendalx events ${r.status}`); break; }
    const a = await r.json();
    if (!Array.isArray(a) || !a.length) break;
    ev.push(...a);
    if (a.length < 50) break;
  }
  const last = addDays(today, horizon), out = [];
  for (const e of ev) {
    const days = (e.occurences || []).filter((d) => d >= today && d <= last);
    if (!days.length) continue;
    const hm = (String(e.string_times).match(/(\d{1,2})h(\d{2})?/) || []);
    const span = e.StartDate && e.LastDate ? (Date.parse(e.LastDate) - Date.parse(e.StartDate)) / 864e5 : days.length;
    if (!hm[1] && (span > 14 || days.length > 6)) continue;   // exhibitions open every day for months: a museum, not an event
    const vs = Object.values(e.venue || {}).map((v) => venueCache.get(v.slug)).filter(Boolean);
    const v = vs[0];
    if (!v) continue;
    const big = venueOf(v.name);
    const subj = norm(e.subject);
    const k = /musica|concerto/.test(subj) ? 'concert' : /festa|feira|mercado|desporto/.test(subj) ? 'street' : 'culture';
    const start = hm[1] ? `${hm[1].padStart(2, '0')}:${hm[2] || '00'}` : null;
    const n = big && start ? Math.round((big.cap * 0.75) / 100) * 100 : null;
    const a = lisbonEpoch(days[0], start || '10:00'), b = start ? lisbonEpoch(days.at(-1), start) + 2 * 3600 : lisbonEpoch(days.at(-1), '23:00');
    out.push({ id: `alx-${e.id}`, k, t: clean(e.title?.rendered), s: v.name, a, b, day: !start, days, ...((p) => ({ x: p[0], y: p[1] }))(xy(v.lat, v.lon)), q: big?.q,
      n: n || undefined, nk: n ? `lotação ${big.cap.toLocaleString('pt-PT')} × 75 %` : undefined, imp: n && start ? impactOf(n, lisbonEpoch(days[0], start), lisbonEpoch(days[0], start) + 2 * 3600) : undefined,
      when: clean(e.string_dates) + (e.string_times ? ` · ${clean(e.string_times)}` : ''), src: 'Agenda Cultural de Lisboa', url: e.link, tag: clean(e.subject), img: e.featured_media_large || undefined });
  }
  return out;
}

// ─── CML licensed temporary uses of public space (weekly): races, parades, fairs, filming, demonstrations ───
export function streetCrowd(type, name, spanDays) {
  const s = norm(name);
  if (type === 'Desportivo') {
    if (/maratona|marathon/.test(s) && !/meia|half|mini/.test(s)) return [25000, 'maratona: participantes + público (edições anteriores)'];
    if (/meia|half|sao silvestre|silvestre|corrida|run\b|running|10 ?k|trail|caminhada|marcha|volta/.test(s)) return [12000, 'corrida de estrada: participantes + público (típico)'];
    if (/ciclis|bike|bicicleta|triatlo|triathlon|swim|nata|vela|regata|remo/.test(s)) return [3000, 'prova desportiva ao ar livre (típico)'];
    return [800, 'evento desportivo de rua (típico)'];
  }
  if (type === 'Manifestação') return [3000, 'manifestação (sem número oficial: valor típico)'];
  if (type === 'Cultural' || type === 'Recreativo') {
    if (/passagem de ano|reveillon|viva 20/.test(s)) return [80000, 'passagem de ano no Terreiro do Paço (edições anteriores)'];
    if (/santos populares|marchas|arraial|santo antonio/.test(s)) return [50000, 'festas de Lisboa (edições anteriores)'];
    if (/festival|concerto|rock|jazz|fado|dj|music|musica/.test(s)) return [6000, 'concerto ao ar livre (típico)'];
    if (/desfile|parada|cortejo|procissao|bandas|carnaval/.test(s)) return [5000, 'desfile com público na rua (típico)'];
    if (/mercado|christmas|natal|feira/.test(s)) return [spanDays > 3 ? 2500 : 4000, 'mercado / animação de rua, por dia (típico)'];
    if (/instalacao|iluminac|montagem|exposicao/.test(s)) return [0, ''];
    return [1200, 'evento cultural de rua (típico)'];
  }
  if (type === 'Feira') return [2500, 'feira, por dia (típico)'];
  if (type === 'Oficial') return [600, 'cerimónia oficial (típico)'];
  return [0, ''];
}
export async function ocupacoes(get, today, horizon = 45) {
  const where = `DATA_FIM >= '${today}' AND DATA_INICIO <= '${addDays(today, horizon)}' AND TIPO_EVENTO <> 'Publicidade'`;
  const r = await get(`${ARC}UCT_OcupacoesTemporariasEspacoPublico/FeatureServer/0/query?where=${encodeURIComponent(where)}&outFields=NOME_EVENTO,TIPO_EVENTO,FREGUESIA,DATA_INICIO,DATA_FIM,ID_EVENTO&outSR=4326&resultRecordCount=4000&f=json`);
  if (!r.ok) throw new Error(`ocupacoes ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`ocupacoes ${j.error.message}`);
  const by = new Map();
  for (const f of j.features || []) {
    const A = f.attributes, g = f.geometry;
    if (!g || !isFinite(g.x)) continue;
    const key = A.ID_EVENTO || A.NOME_EVENTO;
    let e = by.get(key);
    if (!e) by.set(key, (e = { A, pts: [], fr: new Set() }));
    e.pts.push(xy(g.y, g.x)); if (A.FREGUESIA) e.fr.add(A.FREGUESIA);
    if (A.DATA_INICIO < e.A.DATA_INICIO) e.A = { ...e.A, DATA_INICIO: A.DATA_INICIO };
    if (A.DATA_FIM > e.A.DATA_FIM) e.A = { ...e.A, DATA_FIM: A.DATA_FIM };
  }
  const out = [];
  for (const [key, e] of by) {
    const A = e.A, span = (lisbonEpoch(A.DATA_FIM) - lisbonEpoch(A.DATA_INICIO)) / DAY + 1;
    const k = A.TIPO_EVENTO === 'Manifestação' ? 'demo' : /Filmagem|Sessão Fotográfica/.test(A.TIPO_EVENTO) ? 'film' : 'street';
    let [n, nk] = k === 'film' ? [0, ''] : streetCrowd(A.TIPO_EVENTO, A.NOME_EVENTO, span);
    if (span > 21 && !/mercado|natal|christmas|feira/i.test(A.NOME_EVENTO)) [n, nk] = [0, ''];   // long installations: a site, not a crowd
    const cx = Math.round(e.pts.reduce((s, p) => s + p[0], 0) / e.pts.length), cy = Math.round(e.pts.reduce((s, p) => s + p[1], 0) / e.pts.length);
    const a = lisbonEpoch(A.DATA_INICIO), b = lisbonEpoch(A.DATA_FIM, '23:59');
    // licences cover set-up and take-down: the crowd itself is on the event day(s), we only know the licence window
    const imp = n ? { ...impactOf(n, a, b, { pre: 0, post: 0 }) } : k === 'film' ? { r: 80, lvl: 1, a, b } : null;
    let imp2 = imp;
    if (/passagem de ano|viva 20/i.test(A.NOME_EVENTO)) {   // the licence runs for two weeks of set-up; the crowd is one night
      const y = A.DATA_FIM.slice(0, 4), nye = lisbonEpoch(`${+y - (A.DATA_FIM.slice(5) < '12-31' ? 1 : 0)}-12-31`, '21:00');
      if (nye >= a && nye <= b) imp2 = { ...imp, a: nye, b: nye + 6 * 3600 };
    }
    const name = title(A.NOME_EVENTO).replace(/[,\s]+\d{1,2}\/\d{1,2}(\/\d{2,4})?[,\s]+\d{1,2}:\d{2}$/, '').trim();
    out.push({ id: `ocp-${key}`, k, t: name || A.TIPO_EVENTO, s: [...e.fr].join(' · '), a, b, day: true, x: cx, y: cy,
      path: e.pts.length > 1 ? [e.pts.flat()] : undefined, n: n || undefined, nk: nk || undefined, imp: imp2 || undefined, lic: true, src: 'CML · ocupações de espaço público licenciadas', tag: A.TIPO_EVENTO, ref: A.ID_EVENTO });
  }
  return out;
}

// ─── CML public works: street interventions (UCT) and urgent utility works (EPAL, gas, telecoms…) ───
function rings(g) {
  const out = [];
  for (const ring of g?.rings || []) { const a = []; for (const [lon, lat] of ring) a.push(...xy(lat, lon)); if (a.length >= 6) out.push(a); }
  return out;
}
function centroid(rs) {
  let sx = 0, sy = 0, n = 0;
  for (const r of rs) for (let i = 0; i < r.length; i += 2) { sx += r[i]; sy += r[i + 1]; n++; }
  return n ? [Math.round(sx / n), Math.round(sy / n)] : null;
}
const area = (rs) => rs.reduce((s, r) => { let A = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) A += (r[j] + r[i]) * (r[j + 1] - r[i + 1]); return s + Math.abs(A) / 2; }, 0);
export async function obras(get, today) {
  const out = [];
  const q = (svc, layer, where, fields) => get(`${ARC}${encodeURIComponent(svc)}/FeatureServer/${layer}/query?where=${encodeURIComponent(where)}&outFields=${fields}&outSR=4326&maxAllowableOffset=0.00003&geometryPrecision=6&resultRecordCount=3000&f=json`).then((r) => r.json());
  const [uct0, uct1, urg] = await Promise.all([
    q('UCT_Intervenções', 0, `ESTADO IN ('Em curso','Previsto') AND CONCLUSAO_OBRA >= DATE '${today}'`, 'OBJECTID,ESTADO,INICIO_OBRA,CONCLUSAO_OBRA,TIPO_INTERVENCAO,FREGUESIA,AREA_M2,NOME_ARRUAMENTO').catch(() => null),
    q('UCT_Intervenções', 1, `ESTADO IN ('Em curso','Previsto') AND CONCLUSAO_OBRA >= DATE '${today}'`, 'OBJECTID,ESTADO,INICIO_OBRA,CONCLUSAO_OBRA,TIPO_INTERVENCAO,FREGUESIA,AREA_M2,NOME_ARRUAMENTO').catch(() => null),
    q('DCIEP_OBRAS_25_gdb', 0, `ESTADO = 'Ativo' AND DTFIM >= DATE '${today}'`, 'OBJECTID,OPERSUB,NOME,LOCAL,EXECU,SITUACAO,PAVTIPO,DTINI,DTFIM').catch(() => null),
  ]);
  if (!uct0?.features && !urg?.features) throw new Error(`obras ${uct0?.error?.message || urg?.error?.message || 'sem resposta'}`);
  for (const [j, L] of [[uct0, 0], [uct1, 1]]) for (const f of j?.features || []) {
    const A = f.attributes, rs = rings(f.geometry), c = centroid(rs);
    if (!c) continue;
    const road = L === 1 || /faixa|rodagem|repavim|pavimenta|arruamento|cruzamento|via/i.test(A.TIPO_INTERVENCAO || '');
    const big = (A.AREA_M2 || area(rs)) > 2500;
    const a = Math.round(A.INICIO_OBRA / 1000), b = Math.round(A.CONCLUSAO_OBRA / 1000);
    out.push({ id: `uct-${L}-${A.OBJECTID}`, k: 'works', t: clean(A.NOME_ARRUAMENTO) || 'Obra', s: [L === 1 ? 'Repavimentação' : clean(A.TIPO_INTERVENCAO), A.FREGUESIA].filter(Boolean).join(' · '), a, b, day: true, x: c[0], y: c[1], poly: rs,
      imp: road ? { r: big ? 250 : 120, lvl: big ? 2 : 1, a, b } : undefined, src: 'CML · intervenções no espaço público', tag: A.ESTADO === 'Previsto' ? 'Prevista' : 'Em curso', m2: Math.round(A.AREA_M2 || area(rs)) });
  }
  for (const f of urg?.features || []) {
    const A = f.attributes, rs = rings(f.geometry), c = centroid(rs);
    if (!c) continue;
    const road = /faixa|rodagem|via/i.test(A.PAVTIPO || '');
    const a = Math.round((A.DTINI || Date.now()) / 1000), b = Math.round((A.DTFIM || Date.now()) / 1000);
    out.push({ id: `urg-${A.OBJECTID}`, k: 'works', t: clean(A.LOCAL) || clean(A.NOME) || 'Obra urgente', s: [clean(A.LOCAL) ? clean(A.NOME) : '', clean(A.OPERSUB)].filter(Boolean).join(' · '), a, b, day: true, x: c[0], y: c[1], poly: rs,
      imp: road ? { r: 90, lvl: 1, a, b } : undefined, src: 'CML · obras no subsolo (operadores)', tag: [clean(A.SITUACAO), clean(A.PAVTIPO)].filter(Boolean).join(' · '), m2: Math.round(area(rs)) });
  }
  return out;
}

// ─── TomTom Traffic Incidents (live, same TOMTOM_KEY as the flow layer): closures, lane closures, roadworks, accidents ───
const CAT = { 1: ['incident', 'Acidente'], 7: ['closure', 'Faixa cortada'], 8: ['closure', 'Estrada cortada'], 9: ['works', 'Obras na via'], 14: ['incident', 'Veículo avariado'], 3: ['incident', 'Perigo na via'], 11: ['incident', 'Inundação'] };
export async function tomtomIncidents(get, key, box) {
  const fields = '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description,code},startTime,endTime,from,to,length,delay,roadNumbers}}}';
  const url = `https://api.tomtom.com/traffic/services/5/incidentDetails?key=${encodeURIComponent(key)}&bbox=${box.W},${box.S},${box.E},${box.N}&fields=${encodeURIComponent(fields)}&language=pt-PT&timeValidityFilter=present,future`;
  const r = await get(url);
  if (!r.ok) throw new Error(`tomtom ${r.status}: ${(await r.text()).slice(0, 120).replaceAll(key, '…')}`);
  const out = [];
  for (const f of (await r.json()).incidents || []) {
    const P = f.properties || {}, c = CAT[P.iconCategory];
    if (!c) continue;
    const lines = f.geometry?.type === 'LineString' ? [f.geometry.coordinates] : f.geometry?.type === 'Point' ? [[f.geometry.coordinates]] : f.geometry?.coordinates || [];
    const path = lines.map((l) => l.flatMap(([lon, lat]) => xy(lat, lon)));
    const all = path.flat(); if (!all.length) continue;
    const mid = Math.floor(all.length / 4) * 2;
    const a = P.startTime ? Math.round(Date.parse(P.startTime) / 1000) : Math.round(Date.now() / 1000), b = P.endTime ? Math.round(Date.parse(P.endTime) / 1000) : a + 6 * 3600;
    const desc = (P.events || []).map((e) => e.description).filter(Boolean);
    const lvl = P.iconCategory === 8 ? 3 : Math.max(1, Math.min(3, P.magnitudeOfDelay || 1));
    out.push({ id: `tt-${P.id}`, k: c[0], t: desc[0] || c[1], s: [P.roadNumbers?.join('/'), P.from && P.to ? `${P.from} → ${P.to}` : P.from || P.to].filter(Boolean).join(' · '), a, b, x: all[mid], y: all[mid + 1],
      path: path.filter((p) => p.length >= 4), imp: { r: 0, lvl, a, b }, delay: P.delay || undefined, len: P.length ? Math.round(P.length) : undefined, live: 'ao vivo', src: 'TomTom (tempo real)', tag: c[1], more: desc.slice(1).join(' · ') || undefined });
  }
  return out;
}
