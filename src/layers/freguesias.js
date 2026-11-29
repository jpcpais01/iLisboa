// Freguesias and Densidade: the real parish borders (OSM, imported from the official CAOP) standing on the terrain as
// glowing curtains, each parish softly filled in its own colour with its name, and a census choropleth of people per km²
// (INE Censos 2021). Tap anywhere on the map for that freguesia's card. Concelho borders stand taller.
import * as THREE from 'three';
import { createOverlay } from './overlay.js';
import { ramp, rampCss } from './palette.js';
import { createHousing } from './housing.js';
import { geo } from './registry.js';

const FILL = ['#f4a259', '#5b8e7d', '#bc4b51', '#8cb369', '#6c8ead', '#e9c46a', '#a77dc2'];   // 7 colours: neighbours never share
export const DENS_STOPS = ['#fff7d6', '#fde39a', '#fdbf6f', '#f98e52', '#e8553f', '#c22a4f', '#8a1a63', '#4f0f5e'];
const densF = (d) => Math.min(1, Math.max(0, Math.log10(Math.max(d, 1) / 1000) / Math.log10(25000 / 1000)));   // 1 000…25 000 /km², log
const nf = (n) => Math.round(n).toLocaleString('pt-PT');

export function createRegions({ ground, camera, controls, canvas, labelsF, labelsD, labelsH, box, mobile, card }) {
  const ov = createOverlay(box, mobile ? 768 : 1024, mobile ? 600 : 800);
  const id = new Uint8Array(ov.W * ov.H);   // 0 = none, else 1 + index into frg
  let frg = [], conc = [], loaded = null, curtain = null, curtainVer = -1, curtainT = 0, sel = -1;
  let fregOn = false, densOn = false, habOn = false, painted = '', cmpA = -1, cmpPick = false;
  const hab = createHousing();
  const uH = { value: 30 };

  async function load() {
    if (loaded) return loaded;
    loaded = fetch('/layers/freguesias.json').then((r) => r.json()).then((all) => {
      conc = all.filter((r) => r.lvl === 7);
      frg = all.filter((r) => r.lvl === 8).slice(0, 250);
      rasterise();
      for (const f of frg) {
        f.mun = conc.find((c) => insideAny(c, f.lx, f.ly))?.name || '';
        f.km2 = f.area / 1e6; f.dens = f.pop && f.km2 ? f.pop / f.km2 : null;
      }
      colour();
    });
    return loaded;
  }
  // even–odd over every ring of a region (holes included)
  function insideAny(r, x, y) {
    let c = false;
    for (const { p } of r.rings) for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      if ((p[i + 1] > y) !== (p[j + 1] > y) && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
    }
    return c;
  }
  // scanline fill of each freguesia into the id raster; label point = the region's own cell nearest its cell centroid
  function rasterise() {
    const { W, H } = ov, xs = [];
    frg.forEach((f, fi) => {
      let y0 = Infinity, y1 = -Infinity;
      for (const { p } of f.rings) for (let k = 1; k < p.length; k += 2) { y0 = Math.min(y0, p[k]); y1 = Math.max(y1, p[k]); }
      const j0 = Math.max(0, Math.floor(((y0 - box[1]) / (box[3] - box[1])) * H)), j1 = Math.min(H - 1, Math.ceil(((y1 - box[1]) / (box[3] - box[1])) * H));
      let sx = 0, sy = 0, n = 0;
      for (let j = j0; j <= j1; j++) {
        const y = ov.y(j); xs.length = 0;
        for (const { p } of f.rings) for (let i = 0, k = p.length - 2; i < p.length; k = i, i += 2) {
          if ((p[i + 1] > y) !== (p[k + 1] > y)) xs.push(((p[k] - p[i]) * (y - p[i + 1])) / (p[k + 1] - p[i + 1]) + p[i]);
        }
        xs.sort((a, b) => a - b);
        for (let q = 0; q + 1 < xs.length; q += 2) {
          const i0 = Math.max(0, Math.ceil(((xs[q] - box[0]) / (box[2] - box[0])) * W - 0.5)), i1 = Math.min(W - 1, Math.floor(((xs[q + 1] - box[0]) / (box[2] - box[0])) * W - 0.5));
          for (let i = i0; i <= i1; i++) { id[j * W + i] = fi + 1; sx += i; sy += j; n++; }
        }
      }
      f.cells = n;
      if (!n) { f.lx = f.rings[0].p[0]; f.ly = f.rings[0].p[1]; return; }
      let ci = sx / n, cj = sy / n, best = 1e18;
      for (let j = j0; j <= j1; j++) for (let i = 0; i < W; i++) if (id[j * W + i] === fi + 1) { const d = (i - ci) ** 2 + (j - cj) ** 2; if (d < best) { best = d; f.li = i; f.lj = j; } }
      f.lx = ov.x(f.li); f.ly = ov.y(f.lj);
    });
  }
  // greedy colouring on the raster's adjacency, biggest first
  function colour() {
    const { W, H } = ov, adj = frg.map(() => new Set());
    for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
      const a = id[j * W + i]; if (!a) continue;
      for (const b of [id[j * W + i + 1], id[(j + 1) * W + i]]) if (b && b !== a) { adj[a - 1].add(b - 1); adj[b - 1].add(a - 1); }
    }
    const order = frg.map((_, k) => k).sort((a, b) => adj[b].size - adj[a].size);
    for (const k of order) { const used = new Set([...adj[k]].map((n) => frg[n].c)); let c = 0; while (used.has(c)) c++; frg[k].c = c % FILL.length; }
  }
  function paint(mode) {
    const key = `${mode}|${sel}|${cmpA}|${hab.metric}|${hab.ready}`; if (painted === key) return; painted = key;
    const cols = frg.map((f) => {
      const c = mode === 'dens' ? (f.dens ? ramp(DENS_STOPS, densF(f.dens)) : [200, 200, 200]) : mode === 'hab' ? hab.colour(f) : ramp([FILL[f.c], FILL[f.c]], 0);
      return c;
    });
    const d = ov.data, { W, H } = ov;
    for (let k = 0; k < W * H; k++) {
      const a = id[k];
      if (!a) { d[k * 4 + 3] = 0; continue; }
      // a thin dark seam where the parish changes, so borders read even from straight above
      const i = k % W, edge = (i + 1 < W && id[k + 1] !== a) || (k + W < W * H && id[k + W] !== a) || (i > 0 && id[k - 1] !== a) || (k >= W && id[k - W] !== a);
      const c = cols[a - 1], s = a - 1 === sel || a - 1 === cmpA;
      d[k * 4] = edge ? c[0] * 0.35 : c[0]; d[k * 4 + 1] = edge ? c[1] * 0.35 : c[1]; d[k * 4 + 2] = edge ? c[2] * 0.35 : c[2];
      d[k * 4 + 3] = mode !== 'fill' ? (s ? 255 : 215) : edge ? 230 : s ? 200 : sel >= 0 ? 70 : 120;
    }
    ov.upload();
  }

  // ─── curtains: every border as a vertical band standing on the terrain, glowing at the foot, fading upwards ───
  function buildCurtains() {
    const pos = [], top = [], kk = [], col = [];
    const add = (r, lvl) => {
      const c = lvl === 7 ? [0.16, 0.36, 0.78] : [0.3, 0.56, 1], hk = lvl === 7 ? 1.8 : 1;   // azulejo cobalt; concelhos darker and taller
      for (const { p } of r.rings) {
        for (let i = 0; i + 3 < p.length; i += 2) {
          const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3], L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(L / 40));
          for (let s = 0; s < n; s++) {
            const x0 = ax + ((bx - ax) * s) / n, y0 = ay + ((by - ay) * s) / n, x1 = ax + ((bx - ax) * (s + 1)) / n, y1 = ay + ((by - ay) * (s + 1)) / n;
            const z0 = Math.max(0, ground.at(x0, y0)) - 2, z1 = Math.max(0, ground.at(x1, y1)) - 2;
            pos.push(x0, z0, -y0, x1, z1, -y1, x1, z1, -y1, x0, z0, -y0, x1, z1, -y1, x0, z0, -y0);
            top.push(0, 0, 1, 0, 1, 1);
            for (let q = 0; q < 6; q++) kk.push(hk);
            for (let q = 0; q < 6; q++) col.push(...c);
          }
        }
      }
    };
    for (const f of frg) add(f, 8);
    for (const c of conc) add(c, 7);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aTop', new THREE.Float32BufferAttribute(top, 1));
    g.setAttribute('aK', new THREE.Float32BufferAttribute(kk, 1));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (!curtain) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uH }, transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexColors: true,
        vertexShader: /* glsl */`
          attribute float aTop, aK; uniform float uH; varying float vT; varying vec3 vC;
          void main() { vec3 p = position; p.y += aTop * aK * uH; vT = aTop; vC = color;
            gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
        fragmentShader: /* glsl */`
          varying float vT; varying vec3 vC;
          void main() { float a = .62 * pow(1. - vT, 1.8) + .5 * smoothstep(.9, 1., vT); gl_FragColor = vec4(mix(vC, vec3(1.), vT * .35), a); }`,
      });
      curtain = new THREE.Mesh(g, mat); curtain.frustumCulled = false; curtain.renderOrder = 4; curtain.name = 'freguesias';
      scene.add(curtain);
    } else { curtain.geometry.dispose(); curtain.geometry = g; }
    curtainVer = ground.version; curtainT = performance.now();
  }

  function setLabels() {
    labelsF.set([
      ...frg.filter((f) => f.cells > 30).map((f) => ({ x: f.lx, y: f.ly, z: ground.at(f.lx, f.ly) + 40, maxD: 7500, cls: 'frg', html: `<b>${f.name}</b>${f.pop ? `<span>${nf(f.pop)} hab.</span>` : ''}`, onClick: () => select(frg.indexOf(f)) })),
      ...conc.map((c) => { const f = frg.find((q) => q.mun === c.name && q.cells > 30); return f ? { x: f.lx, y: f.ly + 300, z: ground.at(f.lx, f.ly) + 120, minD: 7000, maxD: 30000, cls: 'conc', html: `<b>${c.name}</b>` } : null; }).filter(Boolean),
    ]);
    setHabLabels();
    labelsD.set(frg.filter((f) => f.cells > 30 && f.dens).map((f) => ({ x: f.lx, y: f.ly, z: ground.at(f.lx, f.ly) + 40, maxD: 7500, cls: 'frg dens', html: `<b>${nf(f.dens)}</b><span>${f.name}</span>`, onClick: () => select(frg.indexOf(f)) })));
  }

  function setHabLabels() {
    labelsH.set(frg.filter((f) => f.cells > 30 && hab.label(f)).map((f) => ({ x: f.lx, y: f.ly, z: ground.at(f.lx, f.ly) + 40, maxD: 7500, cls: 'frg dens hab', html: hab.label(f), onClick: () => select(frg.indexOf(f)) })));
  }
  // Habitação card: one freguesia, or two side by side once "Comparar" is on and a second one is tapped
  function habCard(k) {
    const f = frg[k];
    if (cmpPick && cmpA >= 0 && k !== cmpA) {
      const a = frg[cmpA];
      cmpPick = false;
      card.show({
        title: `${a.name} · ${f.name}`, sub: 'comparação', html: hab.compare(a, f), src: hab.source(),
        actions: [{ label: 'Trocar', run: () => { const t = cmpA; cmpA = k; sel = t; painted = ''; cmpPick = true; habCard(t); } }, { label: 'Nova comparação', run: () => { cmpA = sel; cmpPick = true; habCard(sel); } }],
        onClose: () => { sel = -1; cmpA = -1; cmpPick = false; painted = ''; },
      });
      return;
    }
    card.show({
      title: f.name, sub: f.mun ? `freguesia · ${f.mun}` : 'freguesia', html: hab.card(f, frg), src: hab.source(),
      note: cmpPick ? 'Toque noutra freguesia para comparar' : '',
      actions: [{ label: cmpPick ? 'Cancelar comparação' : 'Comparar', on: cmpPick, run: () => { cmpPick = !cmpPick; cmpA = cmpPick ? k : -1; painted = ''; habCard(k); } }],
      onClose: () => { sel = -1; cmpA = -1; cmpPick = false; painted = ''; },
    });
  }

  function select(k) {
    sel = k; painted = '';
    if (k < 0) { cmpA = -1; cmpPick = false; card.hide(); return; }
    if (habOn) { habCard(k); return; }
    const f = frg[k], rank = f.dens ? frg.filter((q) => q.dens && q.dens > f.dens).length + 1 : null, nDens = frg.filter((q) => q.dens).length;
    card.show({
      title: f.name, sub: f.mun ? `freguesia · ${f.mun}` : 'freguesia',
      rows: [
        f.pop ? ['População', `${nf(f.pop)}`] : null,
        ['Área', `${f.km2.toLocaleString('pt-PT', { maximumFractionDigits: 2 })} km²`],
        f.dens ? ['Densidade', `${nf(f.dens)} hab./km²`] : null,
        rank ? ['', `${rank}.ª mais densa de ${nDens} no mapa`] : null,
      ].filter(Boolean),
      src: `${f.popSrc || 'Censos 2021'} · limites OSM/CAOP`, onClose: () => { sel = -1; painted = ''; },
    });
  }
  // a tap on the map (not on a vehicle, landmark or label) picks the freguesia under it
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
  // the vehicle card (src/live) answers taps first; if it changed, this tap was a vehicle's
  const liveCard = () => document.querySelector('.live-card:not([hidden])')?.innerHTML || '';
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), card: liveCard() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!(fregOn || densOn || habOn) || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 400) return;
    const cx = e.clientX, cy = e.clientY, before = down.card;
    // after the other tap handlers had their turn (vehicles, landmarks): they claim the tap
    setTimeout(() => {
      if (window.__tapClaimed?.() || window.__chase?.active || window.__drive?.active) return;
      const now = liveCard(); if (now && now !== before) return;
      const p = groundHit(cx, cy); if (!p) return;
      const i = Math.floor(((p[0] - box[0]) / (box[2] - box[0])) * ov.W), j = Math.floor(((p[1] - box[1]) / (box[3] - box[1])) * ov.H);
      const a = i >= 0 && j >= 0 && i < ov.W && j < ov.H ? id[j * ov.W + i] : 0;
      if (cmpPick && !a) return;   // picking the second freguesia: a tap outside the map keeps the first
      select(a ? (a - 1 === sel && !cmpPick ? -1 : a - 1) : -1);
    }, 0);
  });

  let scene = null;
  const mode = () => (densOn ? 'dens' : habOn ? 'hab' : 'fill');
  function sync() {
    const any = fregOn || densOn || habOn;
    if (curtain) curtain.visible = any;
    labelsF.show(fregOn && !densOn && !habOn); labelsD.show(densOn); labelsH.show(habOn);
    if (!habOn) ov.hide(habO);
    if (!any) { ov.hide(fill); ov.hide(dens); if (sel >= 0) select(-1); }
  }
  const fill = {}, dens = {}, habO = {};   // overlay owners
  async function ensure() {
    await load();
    if (!curtain) buildCurtains();
    setLabels(); sync();
  }
  const densLegend = document.createElement('div'); densLegend.className = 'wx-legend';
  densLegend.innerHTML = `<div class="bar" style="background:${rampCss(DENS_STOPS)}"></div><div class="ends"><span>1 000</span><span>5 000</span><span>25 000 hab./km²</span></div><small>residentes por km² de freguesia · INE Censos 2021</small>`;

  return {
    attach(s) { scene = s; },
    freguesias: {
      get on() { return fregOn; },
      status: () => (fregOn && frg.length ? `${frg.length} freguesias` : ''),
      set(v) { fregOn = v; if (v) ensure(); else { ov.hide(fill); sync(); } },
    },
    densidade: {
      get on() { return densOn; }, legend: densLegend,
      status: () => (densOn && frg.length ? 'Censos 2021' : ''),
      set(v) {
        densOn = v; painted = '';
        if (v) ensure().then(() => { if (densOn) { paint('dens'); ov.show(dens, { k: 0.72, mode: 1 }); } });
        else { ov.hide(dens); sync(); }
      },
    },
    habitacao: {
      load: () => hab.load(),
      get on() { return habOn; }, legend: hab.legend,
      status: () => (habOn ? hab.status() : ''),
      set(v) {
        habOn = v; painted = '';
        if (v) Promise.all([ensure(), hab.load()]).then(() => { if (!habOn) return; setHabLabels(); sync(); paint('hab'); ov.show(habO, { k: 0.74, mode: 1 }); if (sel >= 0) select(sel); });
        else { ov.hide(habO); if (sel >= 0) select(-1); sync(); }
      },
      // "ask the map": Alfacinha can rank, look up and compare parishes by housing price
      tool: {
        name: 'housing_prices', label: ['a consultar preços da habitação (INE)', 'looking up housing prices (INE)'],
        description: 'Housing prices per freguesia (parish) on the 3D map, from INE local housing statistics: sale = median € per m² of family dwellings sold in the last 12 months; rent = median € per m² per MONTH of new lease contracts in the last 12 months. Each result has both values, change over one year, the number of deals behind the median, gross rental yield, and lat/lon of the parish. Use to rank parishes (highest/lowest, optionally near a point) or to look up / compare named parishes.',
        input_schema: { type: 'object', properties: {
          measure: { type: 'string', enum: ['sale', 'rent'], description: 'What to rank by (default sale)' },
          order: { type: 'string', enum: ['highest', 'lowest'], description: 'Ranking order (default highest)' },
          names: { type: 'array', items: { type: 'string' }, description: 'Only these parishes (accent-insensitive, partial match ok), e.g. to compare two' },
          lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer', description: 'Only parishes whose centre is within this distance of lat/lon (default 3000)' },
          limit: { type: 'integer', description: 'Max results (default 8)' },
        } },
        async run({ measure = 'sale', order = 'highest', names, lat, lon, radius_m = 3000, limit = 8 }) {
          await Promise.all([load(), hab.load()]);
          if (!hab.ready) return { error: 'Housing data not available (public/layers/housing.json missing).' };
          const nn = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null;
          let list = frg.filter((f) => hab.stat(f, measure));
          if (names?.length) list = list.filter((f) => names.some((q) => nn(f.name).includes(nn(q))));
          if (c) list = list.filter((f) => Math.hypot(f.lx - c[0], f.ly - c[1]) <= Math.max(500, radius_m));
          list.sort((a, b) => (order === 'lowest' ? 1 : -1) * (hab.stat(a, measure).v - hab.stat(b, measure).v));
          const r1 = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
          return {
            measure, order, total_on_map: frg.filter((f) => hab.stat(f, measure)?.own).length,
            parishes: list.slice(0, Math.min(30, limit)).map((f) => {
              const s = hab.stat(f, 'sale'), r = hab.stat(f, 'rent'), [la, lo] = geo.toLatLon(f.lx, f.ly);
              return { name: f.name, municipality: f.mun, lat: r1(la, 5), lon: r1(lo, 5),
                sale_eur_m2: s ? Math.round(s.v) : null, sale_change_1y_pct: s?.yoy != null ? r1(s.yoy * 100) : null, sales_12m: s?.n ?? null,
                rent_eur_m2_month: r ? r1(r.v, 2) : null, rent_change_1y_pct: r?.yoy != null ? r1(r.yoy * 100) : null, contracts_12m: r?.n ?? null,
                gross_yield_pct: s && r ? r1(((r.v * 12) / s.v) * 100) : null, period: (s || r)?.period, municipality_value_used: (s || r)?.own === false };
            }),
            source: hab.source(),
          };
        },
      },
      onChange(cb) { hab.onMetric(() => { painted = ''; setHabLabels(); if (sel >= 0 && habOn && !(cmpA >= 0 && !cmpPick)) habCard(sel); cb(); }); },
    },
    update() {
      if (!(fregOn || densOn || habOn) || !frg.length) return;
      const dist = camera.position.distanceTo(controls.target);
      uH.value = THREE.MathUtils.clamp(dist * 0.011, 10, 110);
      if (ground.version !== curtainVer && performance.now() - curtainT > 15000) buildCurtains();
      // the soft fill takes the overlay whenever no map (temperature, rain, density) holds it
      const m = mode();
      if (m === 'dens') { paint('dens'); if (!ov.owns(dens)) ov.show(dens, { k: 0.72, mode: 1 }); }
      else if (m === 'hab') { if (hab.ready) { paint('hab'); if (!ov.owns(habO)) ov.show(habO, { k: 0.74, mode: 1 }); } }
      else if (fregOn && ov.idle()) { paint('fill'); ov.show(fill, { k: 0.42, mode: 1 }); }
      else if (fregOn && ov.owns(fill)) paint('fill');
    },
  };
}
