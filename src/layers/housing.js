// Habitação: what a square metre costs in each freguesia, from INE's local housing statistics (public/layers/housing.json,
// refreshed weekly by the fetch-housing Action). Two measures, both medians over the last 12 months:
//   compra  = € per m² of the family dwellings sold (Estatísticas de Preços da Habitação ao nível local)
//   renda   = € per m² per month of the new lease contracts signed (Estatísticas de Rendas da Habitação ao nível local)
// The map paints the chosen measure; a tap gives the freguesia's card (trend since 2019, change in a year, what a T2
// costs, gross yield, rank on the map, how many deals the median rests on) and "Comparar" sets two side by side.
import { ramp, rampCss } from './palette.js';

export const HAB_STOPS = ['#f6f1e1', '#ebe2b4', '#d3d58f', '#98c47e', '#4fa785', '#2a8090', '#2b5a8f', '#2d3577'];
const RANGE = { sale: [1000, 9000], rent: [6, 26] };   // log scale ends until the data sets them (2nd percentile to the dearest parish on the map)
const T2 = 80;   // m² of a typical T2, for the "what it costs" line

const nf = (n, d = 0) => (n == null ? '—' : n.toLocaleString('pt-PT', { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: 'always' }));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// "2.º Trimestre de 2025" / "1.º Semestre de 2024" / "2025" → { y, q } (q in quarters, 0 for a year)
function parseP(label) {
  const s = String(label), y = +(s.match(/(\d{4})/)?.[1] || 0);
  const q = s.match(/([1-4])\D{0,4}trim/i)?.[1], h = s.match(/([12])\D{0,4}sem/i)?.[1];
  return { y, q: q ? +q : h ? +h * 2 : 0, short: q ? `${q}.º T ${y}` : h ? `${h}.º S ${y}` : String(y) };
}

export function createHousing() {
  let data = null, loading = null, metric = 'sale';
  const P = {};   // metric → parsed periods
  function load() {
    loading ||= fetch('/layers/housing.json').then((r) => (r.ok ? r.json() : null)).then((d) => {
      data = d;
      if (d) for (const [k, ps] of Object.entries(d.periods || {})) P[k] = ps.map(parseP);
      // stretch the colours over what the map actually holds, so neighbouring parishes read apart
      if (d) for (const k of ['sale', 'rent']) {
        const v = Object.entries(d.regions).filter(([key]) => key.startsWith('8|')).map(([, r]) => last(r[k])?.v).filter((x) => x > 0).sort((a, b) => a - b);
        if (v.length < 8) continue;
        const q = (f) => v[Math.min(v.length - 1, Math.floor(f * v.length))], st = k === 'sale' ? 100 : 0.5;
        RANGE[k] = [Math.floor(q(0.02) / st) * st, Math.ceil(v.at(-1) / st) * st];   // top end = the dearest parish, so the top ones still read apart
      }
      paintLegend();
      return d;
    }).catch(() => null);
    return loading;
  }
  const last = (a) => { if (!a) return null; for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return { v: a[i], i }; return null; };
  // the same period one year before (works for quarterly and half-yearly series)
  function yearAgo(k, a, i) {
    const p = P[k]?.[i]; if (!p || !a) return null;
    const j = P[k].findIndex((o) => o.y === p.y - 1 && o.q === p.q);
    return j >= 0 && a[j] != null ? a[j] : null;
  }
  // the record for a freguesia; a parish INE doesn't publish (too few deals, or a new name) falls back to its concelho
  function rec(f) {
    if (!data) return null;
    const own = data.regions[`8|${f.name}`];
    if (own && (last(own.sale) || last(own.rent))) return { ...own, own: true };
    const c = f.mun && data.regions[`7|${f.mun}`];
    return c ? { ...c, own: false } : null;
  }
  function stat(f, k = metric) {
    const r = rec(f); if (!r) return null;
    const l = last(r[k]); if (!l) return null;
    const ago = yearAgo(k, r[k], l.i), n = last(r[k === 'sale' ? 'nSale' : 'nRent']);
    return { v: l.v, i: l.i, yoy: ago ? l.v / ago - 1 : null, n: n?.v ?? null, own: r.own, series: r[k], period: P[k]?.[l.i]?.short };
  }
  const value = (f) => stat(f)?.v ?? null;
  const frac = (v, k = metric) => { const [a, b] = RANGE[k]; return Math.min(1, Math.max(0, Math.log(v / a) / Math.log(b / a))); };
  const colour = (f) => { const s = stat(f); return s ? ramp(HAB_STOPS, frac(s.v)) : [205, 205, 205]; };
  const fmt = (v, k = metric) => (k === 'sale' ? `${nf(v)} €/m²` : `${nf(v, 1)} €/m²`);

  // ─── legend with the measure switch (Compra / Arrendamento) ───
  const legend = document.createElement('div'); legend.className = 'wx-legend hab-legend';
  let onMetric = () => {};
  function paintLegend() {
    const [a, b] = RANGE[metric], mid = Math.sqrt(a * b);
    const hasRent = !data || !!P.rent?.length;   // the switch only once INE's rent series is in
    legend.innerHTML = (hasRent ? `<div class="hab-seg" role="group" aria-label="Medida">`
      + `<button type="button" data-m="sale" aria-pressed="${metric === 'sale'}">Compra</button>`
      + `<button type="button" data-m="rent" aria-pressed="${metric === 'rent'}">Arrendamento</button></div>` : '')
      + `<div class="bar" style="background:${rampCss(HAB_STOPS)}"></div>`
      + `<div class="ends"><span>${nf(a)}</span><span>${metric === 'sale' ? nf(Math.round(mid / 100) * 100) : nf(mid, 1)}</span><span>${nf(b)} ${metric === 'sale' ? '€/m²' : '€/m²·mês'}</span></div>`
      + `<small>${metric === 'sale' ? 'mediana das vendas nos últimos 12 meses' : 'mediana das rendas de novos contratos nos últimos 12 meses'} · INE${data ? ` · ${P[metric]?.at(-1)?.short || ''}` : ''}</small>`;
    for (const b of legend.querySelectorAll('button')) b.onclick = (e) => { e.stopPropagation(); setMetric(b.dataset.m); };
  }
  function setMetric(m) { if (m === metric) return; metric = m; paintLegend(); onMetric(m); }
  paintLegend();

  // ─── trend line: the series since 2019, the last point marked ───
  function spark(a, k, w = 132, h = 30) {
    const pts = (a || []).map((v, i) => [i, v]).filter(([, v]) => v != null);
    if (pts.length < 2) return '';
    const n = a.length - 1, lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1])), span = hi - lo || 1;
    const X = (i) => 2 + (i / n) * (w - 4), Y = (v) => h - 3 - ((v - lo) / span) * (h - 6);
    const d = pts.map(([i, v], q) => `${q ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(''), [li, lv] = pts.at(-1);
    const y0 = P[k]?.[pts[0][0]]?.y;
    return `<svg class="hab-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${d}" /><circle cx="${X(li).toFixed(1)}" cy="${Y(lv).toFixed(1)}" r="2.6"/></svg>`
      + `<span class="hab-since">desde ${y0 || ''}: ${pts[0][1] ? `${lv / pts[0][1] >= 1 ? '+' : ''}${nf((lv / pts[0][1] - 1) * 100)} %` : ''}</span>`;
  }
  const yoy = (s) => (s?.yoy == null ? '' : `<span class="hab-yoy ${s.yoy >= 0 ? 'up' : 'down'}">${s.yoy >= 0 ? '▲' : '▼'} ${nf(Math.abs(s.yoy) * 100, 1)} % num ano</span>`);
  function tile(f, k, title) {
    const s = stat(f, k);
    if (!s) return `<div class="hab-tile"><span class="k">${title}</span><b>—</b><span class="hab-n">sem dados INE</span></div>`;
    return `<div class="hab-tile${k === metric ? ' on' : ''}"><span class="k">${title}</span><b>${k === 'sale' ? nf(s.v) : nf(s.v, 1)}<i> €/m²${k === 'rent' ? '/mês' : ''}</i></b>${yoy(s)}${spark(s.series, k)}`
      + `${s.n ? `<span class="hab-n">${nf(s.n)} ${k === 'sale' ? 'vendas em 12 meses' : `novos contratos em ${s.period}`}</span>` : ''}</div>`;
  }
  function rank(f, all, k = metric) {
    const s = stat(f, k); if (!s?.own) return null;
    const vals = all.map((q) => stat(q, k)).filter((q) => q?.own);
    return { r: vals.filter((q) => q.v > s.v).length + 1, n: vals.length };
  }
  function vsRef(v, k) {
    const out = [];
    for (const [key, lab] of [['PT', 'Portugal']]) { const r = data?.ref?.[key]; const l = last(r?.[k]); if (l) out.push(`${v >= l.v ? '+' : ''}${nf((v / l.v - 1) * 100)} % que ${lab}`); }
    return out.join(' · ');
  }
  // the card body for one freguesia (the shared map card adds title and source)
  function card(f, all) {
    const sa = stat(f, 'sale'), re = stat(f, 'rent'), rk = rank(f, all);
    const rows = [];
    if (sa || re) rows.push(`<div class="hab-t2"><span>Um T2 de ${T2} m²</span><b>${sa ? `≈ ${nf(Math.round((sa.v * T2) / 1000) * 1000)} €` : ''}${sa && re ? ' · ' : ''}${re ? `≈ ${nf(Math.round((re.v * T2) / 10) * 10)} €/mês` : ''}</b></div>`);
    // rents and sales can be published for different years: say which rent year the yield uses when they differ
    const ry = (s) => +(String(s?.period).match(/\d{4}/)?.[0] || 0);
    if (sa && re) rows.push(`<div><span>Rendibilidade bruta${ry(re) !== ry(sa) ? ` (rendas ${re.period})` : ''}</span><b>${nf(((re.v * 12) / sa.v) * 100, 1)} % ao ano</b></div>`);
    if (rk) rows.push(`<div><span>${metric === 'sale' ? 'Compra' : 'Renda'}</span><b>${rk.r}.ª mais cara de ${rk.n} no mapa</b></div>`);
    const s = stat(f); if (s) { const v = vsRef(s.v, metric); if (v) rows.push(`<div><span></span><b class="dim">${v}</b></div>`); }
    const own = (sa || re)?.own;
    return `<div class="hab-tiles${P.rent?.length ? '' : ' one'}">${tile(f, 'sale', 'Compra')}${P.rent?.length ? tile(f, 'rent', 'Arrendamento') : ''}</div>`
      + (own === false ? `<p class="hab-warn">O INE não publica esta freguesia (poucas transações ou limites novos): valores do concelho de ${esc(f.mun)}.</p>` : '')
      + `<div class="hab-rows">${rows.join('')}</div>`;
  }
  // two freguesias side by side
  function compare(a, b) {
    const line = (lab, k, fmtv) => {
      const x = stat(a, k), y = stat(b, k);
      const d = x && y ? y.v / x.v - 1 : null;
      return `<tr><th>${lab}</th><td>${x ? fmtv(x.v) : '—'}</td><td>${y ? fmtv(y.v) : '—'}</td><td class="${d == null ? '' : d >= 0 ? 'up' : 'down'}">${d == null ? '' : `${d >= 0 ? '+' : ''}${nf(d * 100)} %`}</td></tr>`;
    };
    const ch = (k) => (f) => { const s = stat(f, k); return s?.yoy == null ? '—' : `${s.yoy >= 0 ? '+' : ''}${nf(s.yoy * 100, 1)} %`; };
    const cmpYoy = (lab, k) => `<tr><th>${lab}</th><td>${ch(k)(a)}</td><td>${ch(k)(b)}</td><td></td></tr>`;
    const yld = (f) => { const x = stat(f, 'sale'), y = stat(f, 'rent'); return x && y ? `${nf(((y.v * 12) / x.v) * 100, 1)} %` : '—'; };
    const t2 = (f) => { const x = stat(f, 'sale'); return x ? `${nf(Math.round((x.v * T2) / 1000))} mil €` : '—'; };
    return `<table class="hab-cmp"><thead><tr><th></th><th>${esc(a.name)}</th><th>${esc(b.name)}</th><th></th></tr></thead><tbody>`
      + line('Compra €/m²', 'sale', (v) => nf(v)) + cmpYoy('num ano', 'sale')
      + (P.rent?.length ? line('Renda €/m²', 'rent', (v) => nf(v, 1)) + cmpYoy('num ano', 'rent') : '')
      + `<tr><th>T2 ${T2} m²</th><td>${t2(a)}</td><td>${t2(b)}</td><td></td></tr>`
      + (P.rent?.length ? `<tr><th>Rend. bruta</th><td>${yld(a)}</td><td>${yld(b)}</td><td></td></tr>` : '')
      + `</tbody></table>`
      + (P.rent?.length && P.sale?.length ? `<p class="hab-warn">Compra até ${P.sale.at(-1).short} · renda até ${P.rent.at(-1).short} (últimos dados de rendas por freguesia do INE).</p>` : '')
      + ((stat(a)?.own === false || stat(b)?.own === false) ? '<p class="hab-warn">Uma delas usa o valor do concelho (o INE não a publica).</p>' : '');
  }
  const source = () => {
    const ps = P[metric]?.at(-1)?.short;
    return metric === 'sale' ? `INE · Preços da Habitação ao nível local · medianas a 12 meses${ps ? ` até ${ps}` : ''}`
      : `INE · Rendas da Habitação ao nível local · medianas a 12 meses${ps ? ` até ${ps}` : ''}`;
  };
  const label = (f) => { const s = stat(f); return s?.own ? `<b>${metric === 'sale' ? nf(s.v) : nf(s.v, 1)} €</b><span>${esc(f.name)}</span>` : null; };

  return {
    load, legend, card, compare, source, label, colour, value, stat, fmt,
    get ready() { return !!data; },
    get metric() { return metric; },
    onMetric(cb) { onMetric = cb; },
    status: () => (data ? `${metric === 'sale' ? 'Compra' : 'Renda'} · ${P[metric]?.at(-1)?.short || 'INE'}` : ''),
  };
}
