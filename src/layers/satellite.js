// Análise · satellite layers draped over the whole map (every area, ground, walls and roofs take the colour):
//   Mudança: what changed on the ground between two years you pick (Sentinel-2, 2017→now): new construction, cleared
//            land, burn scars, new vegetation. One raster holds every change with its year, so picking dates only
//            rewrites a 256-entry palette (instant, no download).
//   Calor:   urban heat islands: how much hotter each 20 m of the surface runs than the city's own median on a clear
//            summer midday (Landsat 8/9 thermal, every clear summer pass since 2021, averaged).
// Both rasters are built offline by pipeline/analysis (change.py, heat.py) on the shared 20 m grid (grid.py) and ship as
// 8-bit PNGs in public/layers/analise. They load only when switched on. Tap the map for the numbers under your finger.
import * as THREE from 'three';
import { createIndexOverlay } from './overlay.js';
import { ramp, rampCss } from './palette.js';
import { geo } from './registry.js';

const BASE = '/layers/analise/';
// diverging: cool parks and water blue, the city's median a neutral cream (no tint), hot roofs and tarmac red
export const HEAT_STOPS = ['#2b5fae', '#5fa3d6', '#b9dcea', '#f4ecd2', '#f6c27a', '#ec7a3c', '#c9352b', '#7e1028'];
const nf = (v, d = 1) => v.toLocaleString('pt-PT', { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn = (v, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${nf(Math.abs(v), d)}`;
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// an 8-bit grayscale PNG → bytes, row 0 = SOUTH (the overlay's order)
async function loadIndex(url, W, H) {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  if (bmp.width !== W || bmp.height !== H) throw new Error(`${url}: ${bmp.width}×${bmp.height}, expected ${W}×${H}`);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0); bmp.close?.();
  const out = new Uint8Array(W * H);
  for (let r0 = 0; r0 < H; r0 += 256) {   // in strips: one full-size getImageData is ~50 MB on a phone
    const h = Math.min(256, H - r0), px = g.getImageData(0, r0, W, h).data;
    for (let r = 0; r < h; r++) {
      const dst = (H - 1 - (r0 + r)) * W, src = r * W * 4;
      for (let i = 0; i < W; i++) out[dst + i] = px[src + i * 4];
    }
  }
  c.width = c.height = 0;
  return out;
}

export function createSatellite({ ground, camera, canvas, card }) {
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function groundHit(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    if (d.y > -1e-3) return null;
    let h = 0, t = 0;
    for (let it = 0; it < 4; it++) { t = (h - o.y) / d.y; h = Math.max(0, ground.at(o.x + d.x * t, -(o.z + d.z * t))); }
    return [o.x + d.x * t, -(o.z + d.z * t)];
  }

  // one raster layer: meta json + index png, an overlay, a legend; pick(i, j) answers a tap
  function rasterLayer(name, { nearest, k, onLoad, legendHtml, pick, status }) {
    let meta = null, ov = null, loading = null, on = false, err = '';
    const legend = document.createElement('div'); legend.className = 'wx-legend sat-legend';
    legend.innerHTML = '<small>a carregar…</small>';
    const L = {
      get on() { return on; }, get meta() { return meta; }, get ov() { return ov; }, legend,
      async load() {
        if (!loading) loading = (async () => {
          meta = await (await fetch(`${BASE}${name}.json`)).json();
          const [x0, y0, x1, y1] = meta.box, W = Math.round((x1 - x0) / meta.res), H = Math.round((y1 - y0) / meta.res);
          const data = await loadIndex(`${BASE}${name}.png?v=${meta.v || ''}`, W, H);
          ov = createIndexOverlay(meta.box, W, H, { nearest });
          ov.data.set(data); ov.upload();
          onLoad(L); legendHtml(L);
        })().catch((e) => { err = 'sem dados'; legend.innerHTML = '<small>Não foi possível carregar os dados de satélite.</small>'; console.error(e); throw e; });
        return loading;
      },
      set(v, after) {
        on = v;
        if (!v) { ov?.hide(L); if (selected === L) { card.hide(); selected = null; } return; }
        L.load().then(() => { if (on) { ov.show(L, { k }); after?.(); } }).catch(() => {});
      },
      status: () => (on ? (err || (meta ? status(L) : 'a carregar…')) : ''),
      cell(x, y) {
        if (!ov) return -1;
        const [x0, y0, x1, y1] = meta.box, i = Math.floor((x - x0) / meta.res), j = Math.floor((y - y0) / meta.res);
        return i >= 0 && j >= 0 && i < ov.W && j < ov.H ? j * ov.W + i : -1;
      },
      pick,
    };
    return L;
  }

  // ───────────── Mudança ─────────────
  // index = 1 + (yi·NC + c)·NM + m: yi = first year the change is seen (meta.years[yi + 1]), c = class, m = strength 0…NM−1
  const CLS = [
    { id: 'build', label: 'Construção nova', col: '#ff3b6b', long: 'Terreno que era verde ou solo e passou a construído/impermeabilizado (edifícios, estradas, parques de estacionamento, estaleiros que ficaram).' },
    { id: 'clear', label: 'Terreno limpo', col: '#ffb020', long: 'Vegetação removida: desmatação, terraplanagem ou obra em curso, ainda sem construção visível.' },
    { id: 'burn', label: 'Área ardida', col: '#a020f0', long: 'Queda brusca do índice de queimada (NBR) num verão: incêndio. A vegetação pode já estar a recuperar.' },
    { id: 'green', label: 'Vegetação nova', col: '#19c37d', long: 'Solo nu ou construído que ficou verde: parques, jardins, árvores novas, campos que voltaram a crescer.' },
  ];
  const showCls = new Set(CLS.map((c) => c.id));
  let from = 0, to = 0;
  const change = rasterLayer('mudanca', {
    nearest: true, k: 0.85,
    onLoad(L) { const y = L.meta.years; from = y[0]; to = y[y.length - 1]; },
    legendHtml: (L) => renderChangeLegend(L),
    status: (L) => (from === L.meta.years[0] && to === L.meta.years.at(-1) ? `desde ${from}` : `${from} → ${to}`),
    pick(L, x, y) {
      const c = L.cell(x, y); if (c < 0) return false;
      const v = L.ov.data[c]; if (!v) return false;
      const { NC, NM, years } = L.meta, q = v - 1, m = q % NM, cl = Math.floor(q / NM) % NC, yi = Math.floor(q / NM / NC), yr = years[yi + 1];
      if (yr <= from || yr > to || !showCls.has(CLS[cl].id)) return false;
      const ha = patchArea(L, c, (u) => u && Math.floor((u - 1) / NM) % NC === cl && within(L, u));
      card.show({
        title: CLS[cl].label, sub: `entre o verão de ${yr - 1} e o de ${yr}`,
        rows: [['Intensidade', ['fraca', 'fraca', 'média', 'média', 'forte', 'muito forte'][Math.min(5, Math.round((m / (NM - 1)) * 5))]],
          ['Mancha', ha < 1 ? `${nf(ha * 10000, 0)} m²` : `${nf(ha, ha < 10 ? 1 : 0)} ha`], ['', CLS[cl].long]],
        src: `Sentinel-2 (Copernicus/ESA) · compósitos anuais de ${years[0]} a ${years.at(-1)} · 20 m`, onClose: () => { selected = null; },
      });
      return true;
    },
  });
  const within = (L, u) => { const { NC, NM, years } = L.meta, yr = years[Math.floor((u - 1) / NM / NC) + 1]; return yr > from && yr <= to; };
  // area of the connected patch around cell c (4-neighbour flood fill, capped)
  function patchArea(L, c, same) {
    const { W, H, data } = L.ov, seen = new Set([c]), st = [c];
    while (st.length && seen.size < 200000) {
      const p = st.pop(), i = p % W, j = (p - i) / W;
      for (const q of [i > 0 ? p - 1 : -1, i < W - 1 ? p + 1 : -1, j > 0 ? p - W : -1, j < H - 1 ? p + W : -1]) if (q >= 0 && !seen.has(q) && same(data[q])) { seen.add(q); st.push(q); }
    }
    return (seen.size * L.meta.res * L.meta.res) / 10000;
  }
  function paintChange() {
    const L = change; if (!L.ov) return;
    const { NC, NM, years } = L.meta, pal = L.ov.pal; pal.fill(0);
    for (let yi = 0; yi < years.length - 1; yi++) for (let c = 0; c < NC; c++) {
      const yr = years[yi + 1], show = yr > from && yr <= to && showCls.has(CLS[c].id), rgb = hex(CLS[c].col);
      for (let m = 0; m < NM; m++) {
        const k = (1 + (yi * NC + c) * NM + m) * 4;
        if (k >= pal.length || !show) continue;
        pal[k] = rgb[0]; pal[k + 1] = rgb[1]; pal[k + 2] = rgb[2]; pal[k + 3] = Math.round(255 * (0.55 + 0.45 * (m / (NM - 1))));
      }
    }
    L.ov.uploadPalette(); if (selected === change) { card.hide(); selected = null; }
    invalidate(); refresh();
  }
  function renderChangeLegend(L) {
    const ys = L.meta.years, opt = (sel, list) => list.map((y) => `<option${y === sel ? ' selected' : ''}>${y}</option>`).join('');
    const counts = L.meta.ha || {};
    L.legend.innerHTML = `<div class="sat-dates"><label>De <select data-k="from">${opt(from, ys.slice(0, -1))}</select></label>`
      + `<label>a <select data-k="to">${opt(to, ys.slice(1))}</select></label></div>`
      + `<div class="sat-cls">${CLS.map((c) => `<button type="button" data-c="${c.id}" aria-pressed="${showCls.has(c.id)}"><i style="background:${c.col}"></i>${c.label}</button>`).join('')}</div>`
      + `<small>Verões ${ys[0]}–${ys.at(-1)} · Sentinel-2, 20 m · toque no mapa para ver o ano${counts.build ? ` · ${nf(counts.build, 0)} ha construídos no mapa` : ''}</small>`;
    for (const s of L.legend.querySelectorAll('select')) s.onchange = () => {
      const v = +s.value;
      if (s.dataset.k === 'from') { from = v; if (to <= from) to = Math.min(ys.at(-1), from + 1); } else { to = v; if (from >= to) from = Math.max(ys[0], to - 1); }
      renderChangeLegend(L); paintChange();
    };
    for (const b of L.legend.querySelectorAll('button[data-c]')) b.onclick = () => {
      const id = b.dataset.c; if (showCls.has(id)) showCls.delete(id); else showCls.add(id);
      b.setAttribute('aria-pressed', String(showCls.has(id))); paintChange();
    };
  }

  // ───────────── Calor ─────────────
  // index 1…255 → anomaly lo…hi K (linear), 0 = no data
  const calor = rasterLayer('calor', {
    nearest: false, k: 0.8,
    onLoad(L) {
      const { lo, hi } = L.meta, pal = L.ov.pal, c = [0, 0, 0];
      for (let v = 1; v < 256; v++) {
        const a = lo + ((v - 1) / 254) * (hi - lo), f = Math.min(1, Math.max(0, (a - L.meta.show[0]) / (L.meta.show[1] - L.meta.show[0])));
        ramp(HEAT_STOPS, f, c); pal.set([c[0], c[1], c[2], 255], v * 4);
      }
      L.ov.uploadPalette();
    },
    legendHtml(L) {
      const m = L.meta;
      L.legend.innerHTML = `<div class="bar" style="background:${rampCss(HEAT_STOPS)}"></div>`
        + `<div class="ends"><span>${sgn(m.show[0], 0)} °C</span><span>mediana ${nf(m.median, 0)} °C</span><span>${sgn(m.show[1], 0)} °C</span></div>`
        + `<small>Temperatura da superfície (chão, telhados) ao meio-dia num dia limpo de verão, face à mediana da cidade · Landsat 8/9, ${m.scenes} passagens ${m.span} · toque no mapa</small>`;
    },
    status: (L) => `verão, ${nf(L.meta.median, 0)} °C mediana`,
    pick(L, x, y) {
      const c = L.cell(x, y); if (c < 0) return false;
      const v = L.ov.data[c]; if (!v) return false;
      const m = L.meta, a = m.lo + ((v - 1) / 254) * (m.hi - m.lo);
      const pct = m.cdf ? Math.round(m.cdf[v] * 100) : null;
      card.show({
        title: a > 0 ? `${sgn(a)} °C mais quente` : `${nf(-a)} °C mais fresco`, sub: 'que a mediana do mapa, ao meio-dia num dia limpo de verão',
        rows: [['Chão e telhados', `≈ ${nf(m.median + a, 0)} °C`], pct != null ? ['', `mais quente que ${pct} % do mapa`] : null,
          ['', 'Medida do espaço: é a superfície, não o ar (que varia bem menos).']].filter(Boolean),
        src: `Landsat 8/9 (USGS/NASA) · ${m.scenes} passagens limpas, ${m.span} · ${m.sharp ? 'afinado a 20 m com Sentinel-2' : 'resolução 30 m'}`, onClose: () => { selected = null; },
      });
      return true;
    },
  });

  // taps: after the other handlers (vehicles, landmarks, freguesias) had their turn
  let selected = null, down = null, invalidate = () => {}, refresh = () => {};
  const liveCard = () => document.querySelector('.live-card:not([hidden])')?.innerHTML || '';
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), card: liveCard() }; });
  canvas.addEventListener('pointerup', (e) => {
    const L = [change, calor].find((l) => l.on && l.ov);
    if (!L || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY, before = down.card;
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const now = liveCard(); if (now && now !== before) return;
      const p = groundHit(cx, cy); if (!p) return;
      if (L.pick(L, p[0], p[1])) selected = L; else if (selected === L) { card.hide(); selected = null; }
    }, 0);
  });

  // ───────────── Alfacinha tools (run in the browser on the same rasters) ─────────────
  const r1 = (v) => Math.round(v * 10) / 10;
  // calls f(k, x, y) for every stride-th cell within radius_m of lat/lon (the whole map without a point)
  function cellsAround(L, lat, lon, radius_m, stride, f) {
    const { box, res } = L.meta, W = L.ov.W, H = L.ov.H;
    const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null;
    const R = c ? Math.max(200, Math.min(20000, radius_m || 2000)) : Infinity;
    const i0 = c ? Math.max(0, Math.floor((c[0] - R - box[0]) / res)) : 0, i1 = c ? Math.min(W - 1, Math.ceil((c[0] + R - box[0]) / res)) : W - 1;
    const j0 = c ? Math.max(0, Math.floor((c[1] - R - box[1]) / res)) : 0, j1 = c ? Math.min(H - 1, Math.ceil((c[1] + R - box[1]) / res)) : H - 1;
    for (let j = j0; j <= j1 - (stride - 1); j += stride) for (let i = i0; i <= i1 - (stride - 1); i += stride) {
      const x = box[0] + (i + 0.5) * res, y = box[1] + (j + 0.5) * res;
      if (c && Math.hypot(x - c[0], y - c[1]) > R) continue;
      f(j * W + i, x, y);
    }
  }
  const heatTool = {
    name: 'surface_heat', label: ['a medir o calor do chão por satélite', 'measuring surface heat from satellite'],
    description: 'Urban heat islands from the Calor layer: Landsat 8/9 land-SURFACE temperature (ground and roofs, not air) on clear summer middays 2021–2026, as °C above/below the city median, 20–30 m cells. Find the hottest or coolest spots (optionally within radius_m of lat/lon), or read the value at a point.',
    input_schema: { type: 'object', properties: {
      find: { type: 'string', enum: ['hottest', 'coolest', 'at_point'] }, lat: { type: 'number' }, lon: { type: 'number' },
      radius_m: { type: 'integer', description: 'Search radius around lat/lon (default 2000, max 20000); whole map if no point' },
    }, required: ['find'] },
    async run({ find, lat, lon, radius_m }) {
      try { await calor.load(); } catch { return { error: 'Calor data could not be loaded.' }; }
      const m = calor.meta, d = calor.ov.data, an = (v) => m.lo + ((v - 1) / 254) * (m.hi - m.lo);
      const src = `Landsat 8/9 Collection 2 surface temperature (USGS), ${m.scenes} clear summer passes, ${m.span}; anomaly vs the map's median ${m.median} °C`;
      if (find === 'at_point') {
        if (!isFinite(lat) || !isFinite(lon)) return { error: 'at_point needs lat and lon.' };
        const [x, y] = geo.toLocal(lat, lon), c = calor.cell(x, y), v = c >= 0 ? d[c] : 0;
        if (!v) return { error: 'No data at that point.' };
        return { lat, lon, anomaly_c: r1(an(v)), typical_surface_c: Math.round(m.median + an(v)), hotter_than_pct_of_map: Math.round((m.cdf?.[v] ?? 0) * 100), source: src };
      }
      // 100 m blocks (5×5 cells), land only (the river and sea run ≥ 13 K under the median)
      const W = calor.ov.W, pts = [];
      cellsAround(calor, lat, lon, radius_m, 5, (k, x, y) => {
        let s = 0, n = 0;
        for (let dj = 0; dj < 5; dj++) for (let di = 0; di < 5; di++) { const v = d[k + dj * W + di]; if (v) { const a = an(v); if (a > -13) { s += a; n++; } } }
        if (n >= 15) pts.push({ x: x + 2 * calor.meta.res, y: y + 2 * calor.meta.res, v: s / n });
      });
      if (!pts.length) return { error: 'No land cells in that area.' };
      pts.sort((a, b) => (find === 'coolest' ? a.v - b.v : b.v - a.v));
      const top = [];
      for (const p of pts) { if (top.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 400)) top.push(p); if (top.length >= 8) break; }
      let lo = Infinity, hi = -Infinity, sum = 0;
      for (const p of pts) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); sum += p.v; }
      const mean = sum / pts.length;
      return {
        find, unit: '°C vs city median (surface)', blocks_100m: pts.length, area_mean: r1(mean), range: [r1(lo), r1(hi)],
        spots: top.map((p) => { const [la, lo] = geo.toLatLon(p.x, p.y); return { lat: +la.toFixed(5), lon: +lo.toFixed(5), anomaly_c: r1(p.v), typical_surface_c: Math.round(m.median + p.v) }; }),
        source: src,
      };
    },
  };
  const changeTool = {
    name: 'land_changes', label: ['a procurar mudanças no terreno', 'looking for changes on the ground'],
    description: 'Change detection from the Mudança layer (Sentinel-2 yearly composites, 20 m): new construction/sealed land, cleared land, burn scars and new vegetation, each dated to the year it first appears. Summarise hectares per type and per year, and list the biggest patches with lat/lon, optionally within radius_m of lat/lon and between two years. Also sets the layer\'s year range so the map shows the same.',
    input_schema: { type: 'object', properties: {
      lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'default 2000, max 20000; whole map if no point' },
      from_year: { type: 'integer', description: 'changes AFTER this summer (default first year)' }, to_year: { type: 'integer', description: 'up to this summer (default latest)' },
      kind: { type: 'string', enum: ['all', 'build', 'clear', 'burn', 'green'] },
    } },
    async run({ lat, lon, radius_m, from_year, to_year, kind = 'all' }) {
      try { await change.load(); } catch { return { error: 'Mudança data could not be loaded.' }; }
      const { NC, NM, years, res } = change.meta, ys = years;
      const a = Math.max(ys[0], Math.min(ys.at(-2), from_year ?? ys[0])), b = Math.min(ys.at(-1), Math.max(a + 1, to_year ?? ys.at(-1)));
      from = a; to = b; renderChangeLegend(change); paintChange();
      const d = change.ov.data, W = change.ov.W;
      const inArea = new Set(), ha = {}, byYear = {}, cellHa = (res * res) / 1e4;
      const dec = (v) => { const q = v - 1; return { c: Math.floor(q / NM) % NC, yr: ys[Math.floor(q / NM / NC) + 1] }; };
      cellsAround(change, lat, lon, radius_m, 1, (k) => {
        const v = d[k]; if (!v) return;
        const { c, yr } = dec(v); if (yr <= a || yr > b || (kind !== 'all' && CLS[c].id !== kind)) return;
        inArea.add(k); const id = CLS[c].id;
        ha[id] = (ha[id] || 0) + cellHa; (byYear[id] ||= {})[yr] = (byYear[id][yr] || 0) + cellHa;
      });
      for (const id in byYear) for (const y in byYear[id]) byYear[id][y] = r1(byYear[id][y]);
      // patches: connected cells of one type, biggest first
      const seen = new Set(), patches = [];
      for (const k of inArea) {
        if (seen.has(k)) continue;
        const { c } = dec(d[k]), st = [k]; seen.add(k); let n = 0, sx = 0, sy = 0; const yrs = {};
        while (st.length) {
          const p = st.pop(), i = p % W, j = (p - i) / W; n++; sx += i; sy += j; const y = dec(d[p]).yr; yrs[y] = (yrs[y] || 0) + 1;
          for (const q of [p - 1, p + 1, p - W, p + W]) if (inArea.has(q) && !seen.has(q) && dec(d[q]).c === c) { seen.add(q); st.push(q); }
        }
        patches.push({ c, n, x: change.meta.box[0] + (sx / n + 0.5) * res, y: change.meta.box[1] + (sy / n + 0.5) * res, yr: +Object.entries(yrs).sort((u, w) => w[1] - u[1])[0][0] });
      }
      patches.sort((u, w) => w.n - u.n);
      return {
        between: `summer ${a} → summer ${b}`, hectares: Object.fromEntries(Object.entries(ha).map(([k, v]) => [k, r1(v)])), hectares_by_year: byYear,
        biggest_patches: patches.slice(0, 8).map((p) => { const [la, lo] = geo.toLatLon(p.x, p.y); return { type: CLS[p.c].id, label_pt: CLS[p.c].label, lat: +la.toFixed(5), lon: +lo.toFixed(5), hectares: r1(p.n * cellHa), year: p.yr }; }),
        source: 'Copernicus Sentinel-2 L2A (ESA), dry-season + spring composites per year, 20 m; break detection per cell (one lasting change), patches under 0.16 ha dropped. Estimates: a construction site still bare reads as cleared land.',
      };
    },
  };

  return {
    ask: { calor: [heatTool], mudanca: [changeTool] },
    change: { set: (v) => change.set(v, paintChange), status: change.status, legend: change.legend },
    calor: { set: (v) => calor.set(v, () => { invalidate(); refresh(); }), status: calor.status, legend: calor.legend },
    hooks(inv, ref) { invalidate = inv; refresh = ref; },
    // test hooks
    get state() { return { from, to, cls: [...showCls], change: !!change.ov, calor: !!calor.ov }; },
    setRange(a, b) { from = a; to = b; if (change.ov) { renderChangeLegend(change); paintChange(); } },
    pickAt(x, y) { const L = [change, calor].find((l) => l.on && l.ov); return L ? L.pick(L, x, y) : false; },
  };
}
