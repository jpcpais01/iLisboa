// Housing prices by freguesia from INE (Estatísticas de Preços da Habitação ao nível local + Estatísticas de Rendas):
//   sale  = median € per m² of family dwellings sold in the last 12 months (quarterly)
//   rent  = median € per m² of new lease contracts of family dwellings in the last 12 months (quarterly)
//   plus the number of sales / contracts behind each median, so thin samples read as such.
// Run by the fetch-housing GitHub Action (the city sandbox can't reach INE):  node pipeline/layers/housing.mjs
// The indicator codes are found by title in INE's catalogue, so a re-based series (new NUTS, new parishes) is picked up.
// → public/layers/housing.json      one series per freguesia / concelho on the map, keyed like freguesias.json (lvl|name)
// → pipeline/layers/probe/housing-*.txt   what was found, matched and missed
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const OUT = 'public/layers', PROBE = 'pipeline/layers/probe';
mkdirSync(OUT, { recursive: true }); mkdirSync(PROBE, { recursive: true });
const UA = { 'user-agent': 'iLisboa map layers (github.com/jpcpais01/iLisboa)' };
const ROOT = 'https://www.ine.pt/ine';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
const say = (...a) => { const s = a.join(' '); console.log(s); log.push(s); };

// INE answers 429 to bursts: one request at a time, ~1 s apart, backing off when told to
let lastT = 0;
async function get(url, tries = 6) {
  for (let k = 0; k < tries; k++) {
    const wait = lastT + 1100 - Date.now(); if (wait > 0) await sleep(wait);
    lastT = Date.now();
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120000) });
      const t = await r.text();
      if (r.status === 429 || r.status >= 500) { say('  retry', r.status, url.slice(0, 120)); await sleep(4000 * 2 ** k); continue; }
      // INE answers an empty 200 for a code that doesn't exist (and, now and then, under load): two quick tries, no more
      if (r.status === 200 && !t.length && k < 2) { await sleep(2500); continue; }
      return { status: r.status, text: t };
    } catch (e) { say('  retry ERR', e.message); await sleep(4000 * 2 ** k); }
  }
  return { status: 0, text: '' };
}
const json = async (url) => { const r = await get(url); try { return JSON.parse(r.text); } catch { return null; } };
const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/^uniao das freguesias (de |do |da |dos |das )?/, '').replace(/[^a-z0-9]+/g, ' ').trim();

// several series match a title (by NUTS version, parish level, category, period); keep those reaching freguesias and
// rank by the most recent last period, the meta tells us
const metaOf = new Map();
async function meta(code) {
  if (metaOf.has(code)) return metaOf.get(code);
  const j = await json(`${ROOT}/json_indicador/pindicaMeta.jsp?varcd=${code}&lang=PT`), m = Array.isArray(j) ? j[0] : j;
  metaOf.set(code, m || null); return m || null;
}
function periodsOf(m) {
  const out = [];
  for (const d of m?.Dimensoes?.Categoria_Dim || []) for (const [k, arr] of Object.entries(d)) {
    if (!k.startsWith('Dim_Num1_')) continue;
    for (const c of arr) out.push({ id: c.cat_id, label: c.categ_dsg, ord: +c.categ_ord });
  }
  return out.sort((a, b) => a.ord - b.ord);
}
// ─── 0. is INE's JSON API answering at all? (on 2026-11-29 it returned empty 200s to everyone, all day) ───
// It comes and goes (empty, 502, refused for hours), so a run keeps knocking for up to an hour before giving up.
{
  let r = { text: '' };
  for (let k = 0; k < 9 && !r.text.length; k++) {
    if (k) await sleep(7 * 60000);
    r = await get(`${ROOT}/json_indicador/pindicaMeta.jsp?varcd=0012234&lang=PT`, 2);
    say('INE check', new Date().toISOString().slice(11, 16), r.status, r.text.length, 'bytes');
  }
  if (!r.text.length) { say('INE API answers empty: keeping the current housing.json'); writeFileSync(`${PROBE}/housing-log.txt`, log.join('\n')); process.exit(0); }
}
// ─── 1. find the indicators by title ───
// INE titles read like "Valor mediano das vendas de alojamentos familiares nos últimos 12 meses (Metodologia 2022 - €/ m²)
// por Localização geográfica (NUTS - 2024) e Categoria do alojamento familiar; Trimestral". Variants by city, typology,
// buyer sector or domicile, apartments only, or annual are other tables: skipped.
const WANT = {
  sale: /^valor mediano das vendas de alojamentos familiares nos .ltimos 12 meses .*€\/ ?m/i,
  rent: /^valor mediano das rendas (por m.? )?de novos contratos de arrendamento .*€\/ ?m/i,
  nSale: /^(n.mero de )?vendas de alojamentos familiares nos .ltimos 12 meses .*n\.º/i,
  nRent: /^(n.mero de )?novos contratos de arrendamento de alojamentos familiares .*n\.º/i,
};
const SKIP = /cidade|apartamento|moradia|tipologia|setor institucional|domic|nacionalidade|munic.pios com mais|; mensal/i;
// the sale medians come quarterly; INE publishes the parish-level rent medians once a year (0009631, NUTS 2013)
const ANNUAL_OK = { rent: true, nRent: true };
const REQUIRED = ['sale', 'rent'];
// INE's catalogue (xml_indic.jsp) answers empty to scripts, so the codes are found by scanning blocks of indicator codes
// once and kept in housing-codes.json; later runs only re-read those.
const CODES = 'pipeline/layers/housing-codes.json';
let known = {}; try { known = JSON.parse(readFileSync(CODES, 'utf8')); } catch { /* first run */ }
const found = [];
const scan = async (a, b) => { for (let c = a; c <= b; c++) { const code = String(c).padStart(7, '0'), m = await meta(code); if (m?.IndicadorNome) found.push({ code, title: m.IndicadorNome.replace(/\s+/g, ' ').trim() }); } };
if (REQUIRED.every((k) => known[k])) for (const code of Object.values(known)) { const m = await meta(code); if (m?.IndicadorNome) found.push({ code, title: m.IndicadorNome.replace(/\s+/g, ' ').trim() }); }
else {
  // the 2022-methodology sale tables sit at 0012227–0012255; rents and counts were published separately
  if (known.sale) { const m = await meta(known.sale); if (m?.IndicadorNome) found.push({ code: known.sale, title: m.IndicadorNome.replace(/\s+/g, ' ').trim() }); } else await scan(12227, 12256);
  // rents (Estatísticas de Rendas ao nível local, since 2017) were first published around 0009631
  // INE suspended the rent statistics in 2024 and resumed them in June 2026 under new codes: the newest block first
  for (const [a, b] of [[12421, 12800], [9600, 9760], [10000, 10160], [10900, 11060], [11800, 12226], [12257, 12420]]) {
    if (REQUIRED.every((k) => found.some((f) => WANT[k].test(f.title) && !SKIP.test(f.title) && !/metodologia 2021/i.test(f.title)))) break;
    await scan(a, b);
  }
}
say('scanned', found.length, 'indicators');
writeFileSync(`${PROBE}/housing-catalogue.txt`, found.filter((f) => /aloja|arrendamento|renda/i.test(f.title)).map((h) => `${h.code} ${h.title}`).join('\n'));
const hits = found.filter((f) => Object.values(WANT).some((re) => re.test(f.title)));
writeFileSync(`${PROBE}/housing-hits.txt`, hits.map((h) => `${h.code} ${h.title}`).join('\n'));

const pick = {};
for (const [key, re] of Object.entries(WANT)) {
  const cands = hits.filter((h) => re.test(h.title) && !SKIP.test(h.title) && (ANNUAL_OK[key] || !/; anual/i.test(h.title)));
  say(key, 'candidates', cands.map((c) => c.code).join(' ') || 'none');
  let best = null;
  for (const c of cands.slice(0, 8)) {
    const m = await meta(c.code); if (!m) continue;
    const ps = periodsOf(m), last = ps.at(-1);
    say('  ', c.code, m.Periodic, m.PrimeiroPeriodo, '→', m.UltimoPeriodo, '|', m.DataUltimaAtualizacao, '|', (m.Dimensoes?.Descricao_Dim || []).map((d) => d.abrv).join(' / '));
    const quarterly = /trimestral/i.test(m.Periodic || '') || /trimestral/i.test(c.title);
    // a parish-level table lists thousands of places in its geography dimension
    const nGeo = (m.Dimensoes?.Categoria_Dim || []).reduce((n, d) => n + Object.keys(d).filter((k) => k.startsWith('Dim_Num2_')).length, 0);
    const nDims = (m.Dimensoes?.Descricao_Dim || []).length;
    say('     geo', nGeo, 'dims', nDims, 'last', last?.label);
    // parish level first (a table of NUTS regions or big cities only lists a few dozen places), then the freshest
    const score = (nGeo > 400 ? 1e12 : 0) + (last?.ord || 0) * 10 + (quarterly ? 5 : 0) + (/12 meses/i.test(c.title) ? 3 : 0) - nDims;
    if (!best || score > best.score) best = { ...c, m, ps, score };
  }
  if (best) pick[key] = best;
}
writeFileSync(CODES, JSON.stringify({ ...known, ...Object.fromEntries(Object.entries(pick).map(([k, p]) => [k, p.code])) }, null, 1));
writeFileSync(`${PROBE}/housing-picked.txt`, Object.entries(pick).map(([k, p]) => `${k} ${p.code} ${p.m.Periodic} ${p.m.UltimoPeriodo} ${p.m.DataUltimaAtualizacao}\n  ${p.m.IndicadorNome}\n  dims: ${JSON.stringify(p.m.Dimensoes?.Descricao_Dim)}`).join('\n\n'));

// ─── 2. the map's regions (freguesias.json) to match against ───
const regions = JSON.parse(readFileSync(`${OUT}/freguesias.json`, 'utf8'));
// the concelhos of Greater Lisbon: names repeat across the country (Alvalade, São Vicente, Seixal…)
const AREA = /^(1105|1106|1107|1109|1110|1111|1114|1115|1116|1502|1503|1504|1506|1507|1508|1510|1511|1512)/;
// geocod = NUTS III prefix (3 chars) + DTMN (concelho, 4) or DTMNFR (freguesia, 6); bare codes for older tables
const dtmnfr = (g) => { g = String(g); if (/^\d{4}$|^\d{6}$/.test(g)) return g; if (g.length === 7) return /^\d{4}$/.test(g.slice(3)) ? g.slice(3) : null; if (g.length === 9) return /^\d{6}$/.test(g.slice(3)) ? g.slice(3) : null; return null; };

// ─── 3. fetch every quarter since 2019 for each indicator (each call returns the whole country for one period) ───
const SINCE = 2019;
const series = {};   // key → Map(code → { name, v: { periodId: { total, existing, new } } })
const periods = {};
for (const [key, p] of Object.entries(pick)) {
  const ps = p.ps.filter((q) => +(String(q.label).match(/(\d{4})/)?.[1] || 0) >= SINCE);
  periods[key] = ps.map((q) => ({ id: q.id, label: q.label }));
  const by = new Map(); series[key] = by;
  let rowsSeen = 0;
  for (const q of ps) {
    const j = await json(`${ROOT}/json_indicador/pindica.jsp?op=2&varcd=${p.code}&Dim1=${q.id}&lang=PT`);
    const d = Array.isArray(j) ? j[0]?.Dados : null;
    const rows = d ? Object.values(d).flat() : [];
    if (!rowsSeen && rows.length) writeFileSync(`${PROBE}/housing-rows-${key}.txt`, JSON.stringify(rows.slice(0, 8), null, 1));
    rowsSeen += rows.length;
    for (const r of rows) {
      const code = r.geocod === 'PT' ? 'PT' : dtmnfr(r.geocod);
      if (!code || !(code === 'PT' || AREA.test(code) || /^(1A|1B|170|17)$/.test(r.geocod))) continue;
      // a category dimension (Total / existentes / novos) when there is one
      const catT = norm(r.dim_3_t || 'total'), slot = /novo/.test(catT) ? 'new' : /existente/.test(catT) ? 'existing' : /total|^t$/.test(catT) || !r.dim_3 ? 'total' : null;
      if (!slot) continue;
      const v = r.valor == null || r.valor === '' || isNaN(+r.valor) ? null : +r.valor;
      const k = r.geocod === 'PT' ? 'PT' : /^(1A|1B|170|17)$/.test(r.geocod) ? `NUTS${r.geocod}` : code;
      if (!by.has(k)) by.set(k, { name: r.geodsg, v: {} });
      const e = by.get(k); (e.v[q.id] ||= {})[slot] = v;
    }
    say('  ', key, q.label, rows.length, 'rows');
  }
  say(key, p.code, ps.length, 'periods,', by.size, 'places,', rowsSeen, 'rows');
}

// ─── 4. join to the map's regions by name (codes when OSM carries them) ───
const conc = regions.filter((r) => r.lvl === 7);
const out = {}, miss = [];
const anySeries = Object.values(series)[0] || new Map();
const places = [...anySeries.entries()].map(([code, e]) => ({ code, name: e.name, n: norm(e.name) }));
for (const r of regions) {
  const n = norm(r.name);
  let c = r.ine && anySeries.has(r.ine) ? r.ine : null;
  if (!c) {
    const same = places.filter((p) => p.n === n && p.code.length === (r.lvl === 8 ? 6 : 4));
    c = same[0]?.code || null;
    // a parish whose name INE writes differently: the only one in its concelho that contains every word of ours
    if (!c && r.lvl === 8) {
      const words = n.split(' ').filter((w) => w.length > 2);
      const near = places.filter((p) => p.code.length === 6 && words.every((w) => p.n.includes(w)));
      if (near.length === 1) c = near[0].code;
    }
  }
  if (!c) { miss.push(`${r.lvl} ${r.name}`); continue; }
  const rec = { code: c, ine: anySeries.get(c)?.name };
  for (const [key, by] of Object.entries(series)) {
    const e = by.get(c); if (!e) continue;
    rec[key] = periods[key].map((q) => e.v[q.id]?.total ?? null);
    if (key === 'sale' && periods[key].some((q) => e.v[q.id]?.existing != null)) {
      rec.saleOld = periods[key].map((q) => e.v[q.id]?.existing ?? null);
      rec.saleNew = periods[key].map((q) => e.v[q.id]?.new ?? null);
    }
  }
  out[`${r.lvl}|${r.name}`] = rec;
}
const ref = {};
for (const k of ['PT', 'NUTS1A', 'NUTS170', 'NUTS17', 'NUTS1B']) {
  const rec = {};
  for (const [key, by] of Object.entries(series)) { const e = by.get(k); if (e) { rec.name = e.name; rec[key] = periods[key].map((q) => e.v[q.id]?.total ?? null); } }
  if (rec.name) ref[k] = rec;
}
writeFileSync(`${PROBE}/housing-match.txt`, `matched ${Object.keys(out).length} of ${regions.length}\nmissing:\n${miss.join('\n')}\n\nINE places in the area:\n${places.filter((p) => p.code.length === 6).map((p) => `${p.code} ${p.name}`).join('\n')}`);
say('matched', Object.keys(out).length, 'of', regions.length, '; missing', miss.length);

const src = Object.fromEntries(Object.entries(pick).map(([k, p]) => [k, { code: p.code, name: p.m.IndicadorNome, updated: p.m.DataUltimaAtualizacao }]));
if (Object.keys(out).length) {
  writeFileSync(`${OUT}/housing.json`, JSON.stringify({ fetched: new Date().toISOString().slice(0, 10), src, periods: Object.fromEntries(Object.entries(periods).map(([k, ps]) => [k, ps.map((q) => q.label)])), ref, regions: out }));
  say('wrote', `${OUT}/housing.json`);
}
writeFileSync(`${PROBE}/housing-log.txt`, log.join('\n'));
