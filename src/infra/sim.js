// Cascade simulator: knock something out and watch what follows, now and over the next three days.
//   What can fail: a substation or power line (from its card or a tap), a bridge, tunnel or street (search, or tap the
//   map in "tocar no mapa" mode), a Metro line, or an asset itself (an urgência, a data centre…). Several at once.
//   What it shows, with the timeline (agora → 72 h):
//    · power (src/infra/model.js): substations that lose every path to the grid, their service areas going dark on
//      the map (lit windows and all), feeder switching shrinking the dark area over the first hours, traffic lights
//      out (the cars slow down there), and every asset on its backup until it runs out: hospitals on generators,
//      masts on batteries (mobile coverage lost after ~3 h), pumps stopped, reservoirs emptying, fuel pumps dead;
//    · Metro: lines stopped by a closure or by losing both Metro high-voltage supplies; trains by their traction
//      substations; extra journey times by public transport (src/reach, timetables at the clock's time);
//    · roads: where the closed road's traffic goes (route.worker.js), drawn on the map and fed to the ambient cars,
//      the extra vehicle-hours, and how much slower fire crews and the drive to the urgência get (same siren model as
//      the Emergência layer).
//   Everything is a model on open data; the panel says what is measured, what is typical and what is assumed.
import * as THREE from 'three';
import { registerAskTool, geo } from '../layers/registry.js';
import { buildRibbons, drape, ribbonMaterial } from '../live/ribbons.js';
import { powerCascade, BACKUP, LABEL, restoreKm, cellOf, SUBKIND } from './model.js';
import { lisbonNow } from '../live/clock.js';

const STEPS = [0, 0.5, 1, 4, 12, 24, 72];
const STEP_LABEL = ['Agora', '30 min', '1 h', '4 h', '12 h', '24 h', '72 h'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mins = (s) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// CP / Fertagus / MTS lines and the traction substations they run on (OSM names)
const RAIL = [
  { line: 'Cascais', name: 'Linha de Cascais', subs: /Cais do Sodré|Belém|Cruz Quebrada|Paço de Arcos|Carcavelos|São Pedro do Estoril/ },
  { line: 'Sintra', name: 'Linhas de Sintra e Azambuja', subs: /Tração da Amadora|Tração de Sete Rios/ },
  { line: 'Fertagus', name: 'Fertagus (Eixo Norte-Sul)', subs: /Tração do Fogueteiro|Tração de Sete Rios/ },
  { line: 'MTS', name: 'Metro Sul do Tejo', subs: /Metropolitano Sul do Tejo/ },
];
const METRO = { Amarela: '#F4BC18', Azul: '#4E84C4', Verde: '#00A99D', Vermelha: '#E4003B' };
const HUBS = ['Marquês de Pombal', 'Baixa-Chiado', 'Saldanha', 'Oriente', 'Cais do Sodré', 'Campo Grande'];

export function createSim(api) {
  let open = false, picking = false, fails = [], step = 0, playing = false, playT = 0, busy = false, stage = '';
  let structures = null, metro = null;
  let res = null;          // last computed results
  let worker = null, wseq = 0; const wpend = new Map();
  const call = (op, args) => {
    if (!worker) {
      worker = new Worker(new URL('./route.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => { const p = wpend.get(e.data.id); if (!p) return; wpend.delete(e.data.id); e.data.err ? p.rej(new Error(e.data.err)) : p.res(e.data.r); };
    }
    return new Promise((res2, rej) => { const id = ++wseq; wpend.set(id, { res: res2, rej }); worker.postMessage({ id, op, args }); });
  };
  const roadCache = new Map(), transitCache = new Map();

  // ─── panel ───
  const el = document.createElement('section'); el.className = 'inf-sim'; el.hidden = true; document.body.appendChild(el);
  el.innerHTML = `<header><b>Simulação de falhas</b><button type="button" class="x" aria-label="Fechar">×</button></header>
    <div class="fails"></div>
    <div class="add"><input type="search" placeholder="Subestação, ponte, túnel, linha de Metro…" aria-label="Procurar o que falha"><button type="button" class="tap">📍 Tocar no mapa</button></div>
    <ul class="sugg" hidden></ul>
    <div class="tl"><button type="button" class="play" aria-label="Reproduzir">▶</button><input type="range" min="0" max="${STEPS.length - 1}" step="1" value="0" aria-label="Tempo depois da falha"><div class="ticks">${STEP_LABEL.map((t) => `<span>${t}</span>`).join('')}</div></div>
    <div class="out"><p class="hint">Escolha o que falha: procure acima, toque num elemento no mapa, ou use “Simular falha” no cartão de uma subestação. Pode juntar várias falhas.</p></div>
    <footer>Modelo sobre dados abertos (OpenStreetMap, Censos 2021, horários GTFS). Áreas de serviço, cargas, autonomias e desvios são estimativas, não os planos da REN, E-Redes ou Proteção Civil.</footer>`;
  const $ = (s) => el.querySelector(s);
  const input = $('.add input'), sugg = $('.sugg'), slider = $('.tl input'), out = $('.out'), failsEl = $('.fails');
  $('.x').onclick = () => close();
  $('.tap').onclick = () => { picking = !picking; $('.tap').classList.toggle('on', picking); $('.tap').textContent = picking ? '✋ Toque no que falha…' : '📍 Tocar no mapa'; };
  slider.oninput = () => { step = +slider.value; playing = false; $('.play').textContent = '▶'; recompute(false); };
  $('.play').onclick = () => { playing = !playing; $('.play').textContent = playing ? '❚❚' : '▶'; if (playing && step >= STEPS.length - 1) { step = 0; slider.value = 0; recompute(false); } playT = performance.now(); };
  input.addEventListener('input', () => suggest(input.value));
  input.addEventListener('focus', () => { loadStructures(); suggest(input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const b = sugg.querySelector('button'); if (b) b.click(); } if (e.key === 'Escape') sugg.hidden = true; });
  for (const ev of ['pointerdown', 'wheel', 'touchstart']) el.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });

  function loadStructures() {
    if (!structures) call('structures', {}).then((r) => { structures = r.list; if (document.activeElement === input) suggest(input.value); }).catch((e) => console.warn('infra structures', e));
    if (!metro) fetch('/live/metro.json').then((r) => r.json()).then((m) => { metro = m.lines.map((l) => ({ ...l, short: l.name.replace(/^Linha /, ''), stopsXY: l.stops.map((s) => ({ name: s.name, ...along(l.track, s.s) })) })); if (document.activeElement === input) suggest(input.value); }).catch(() => {});
  }
  function along(track, s) { let acc = 0; for (let i = 1; i < track.length; i++) { const L = Math.hypot(track[i][0] - track[i - 1][0], track[i][1] - track[i - 1][1]); if (acc + L >= s) { const t = (s - acc) / (L || 1); return { x: track[i - 1][0] + (track[i][0] - track[i - 1][0]) * t, y: track[i - 1][1] + (track[i][1] - track[i - 1][1]) * t }; } acc += L; } const p = track[track.length - 1]; return { x: p[0], y: p[1] }; }

  function candidates(q) {
    const d = api.d; if (!d) return [];
    const n = norm(q).trim(), out2 = [];
    const hit = (s) => !n || norm(s).includes(n);
    if (metro) for (const l of metro) if (hit(l.name) || hit('metro')) out2.push({ type: 'metro', line: l.short, name: l.name, icon: 'Ⓜ', sub: 'Linha do Metro', col: l.colour, score: 3 });
    d.subs.forEach((s, i) => { if (s.n && 'TDSRI'.includes(s.k) && hit(s.n)) out2.push({ type: 'sub', i, name: s.n, icon: '⚡', sub: `${SUBKIND[s.k]}${s.kv.length ? ' · ' + s.kv.join('/') + ' kV' : ''}`, score: s.k === 'T' ? 2.5 : 2 }); });
    if (structures) for (const s of structures) if (hit(s.name) || hit(s.kind === 'bridge' ? 'ponte viaduto' : 'túnel')) out2.push({ type: 'road', kind: s.kind, edges: s.edges, name: s.name, x: s.x, y: s.y, icon: s.kind === 'bridge' ? '🌉' : '🚇', sub: `${s.kind === 'bridge' ? 'Ponte / viaduto' : 'Túnel'} · ${(s.L / 1000).toFixed(1).replace('.', ',')} km`, score: (/Ponte /.test(s.name) ? 3 : 1.5) + (s.cls === 0 ? 0.5 : 0) });
    d.assets.forEach((a, i) => { if (a.name && ['urg', 'dc', 'ix', 'cls', 'eta', 'depot', 'tanks', 'airport', 'exch'].includes(a.s) && hit(a.name)) out2.push({ type: 'asset', i, name: a.name, icon: '●', sub: LABEL[a.s], score: 1 }); });
    return out2.sort((a, b) => b.score - a.score).slice(0, n ? 12 : 9);
  }
  function suggest(q) {
    const c = candidates(q);
    sugg.innerHTML = c.map((x, k) => `<li><button type="button" data-k="${k}"><i${x.col ? ` style="color:${x.col}"` : ''}>${x.icon}</i><span>${esc(x.name)}<small>${esc(x.sub || '')}</small></span></button></li>`).join('') || (q ? '<li class="none">Nada encontrado.</li>' : '');
    sugg.hidden = !c.length && !q;
    sugg.querySelectorAll('button').forEach((b) => { b.onclick = () => { const x = c[+b.dataset.k]; input.value = ''; sugg.hidden = true; input.blur(); add(x); }; });
  }

  // ─── failures ───
  const keyOf = (f) => (f.type === 'road' ? 'r' + f.edges.slice(0, 3).join(',') : f.type === 'metro' ? 'm' + f.line : f.type[0] + f.i);
  function add(f) {
    const d = api.d; if (!d) return;
    if (f.type === 'sub') { f.name = d.subs[f.i].n || 'Subestação'; f.x = d.subs[f.i].x; f.y = d.subs[f.i].y; }
    if (f.type === 'asset') { const a = d.assets[f.i]; f.name = a.name || LABEL[a.s]; f.x = a.x; f.y = a.y; }
    if (f.type === 'plant') return;   // plants don't carry the city (they trip with the grid)
    if (fails.some((g) => keyOf(g) === keyOf(f))) return;
    fails.push(f); step = 0; slider.value = 0;
    renderFails(); recompute(true);
  }
  function renderFails() {
    failsEl.innerHTML = fails.map((f, k) => `<span class="chip"><i>${f.type === 'metro' ? 'Ⓜ' : f.type === 'road' ? (f.kind === 'bridge' ? '🌉' : f.kind === 'tunnel' ? '🚇' : '🛣') : f.type === 'asset' ? '●' : '⚡'}</i>${esc(api.shortName(f.name) || f.name)}<button type="button" data-k="${k}" aria-label="Retirar">×</button></span>`).join('')
      + (fails.length ? '<button type="button" class="clear">Limpar</button>' : '');
    failsEl.querySelectorAll('.chip button').forEach((b) => { b.onclick = () => { fails.splice(+b.dataset.k, 1); renderFails(); recompute(true); }; });
    failsEl.querySelector('.clear')?.addEventListener('click', () => { fails = []; renderFails(); recompute(true); });
  }

  // ─── compute ───
  let gen = 0;
  async function recompute(full) {
    const my = ++gen, d = api.d, M = api.M, svc = api.svc;
    if (!d) return;
    const t = STEPS[step];
    if (!fails.length) { res = null; api.setImpact(null); clearRoads(); setCars(null); out.innerHTML = '<p class="hint">Escolha o que falha: procure acima, toque num elemento no mapa, ou use “Simular falha” no cartão de uma subestação. Pode juntar várias falhas.</p>'; api.handle?.refresh(); return; }
    const subs = new Set(fails.filter((f) => f.type === 'sub').map((f) => f.i));
    const P = powerCascade(M, svc, { subs }, t);
    const assets = new Map(P.assets.map((a) => [a.i, a]));
    for (const f of fails) if (f.type === 'asset') assets.set(f.i, { i: f.i, state: 'fail', left: 0 });
    // rail and Metro that stop because their supply is dark
    const dark = (re) => d.subs.some((s, i) => re.test(s.n) && M.baseOn[i] && !P.on[i]);
    const metroHV = d.subs.map((s, i) => [s, i]).filter(([s]) => /Metropolitano de Lisboa/.test(s.op) && s.k === 'I');
    const metroPowerLost = metroHV.length && metroHV.every(([, i]) => !P.on[i]);
    const metroOneLost = metroHV.some(([, i]) => !P.on[i]);
    const railDown = RAIL.filter((r) => dark(r.subs));
    const roadFails = fails.filter((f) => f.type === 'road');
    if (roadFails.some((f) => /25 de Abril/.test(f.name)) && !railDown.some((r) => r.line === 'Fertagus')) railDown.push({ line: 'Fertagus', name: 'Fertagus (Eixo Norte-Sul)', why: 'circula no tabuleiro da Ponte 25 de Abril' });
    const metroDown = new Set(fails.filter((f) => f.type === 'metro').map((f) => f.line));
    if (metroPowerLost) for (const k of Object.keys(METRO)) metroDown.add(k);
    // the delay grid (emergency response) is filled in when the road results arrive
    res = { t, P, assets, railDown, metroDown: [...metroDown], metroPowerLost, metroOneLost, road: res?.roadKey === roadKeyOf(roadFails) ? res.road : null, roadKey: roadKeyOf(roadFails), transit: res?.transitKey === [...metroDown, ...railDown.map((r) => r.line)].join() ? res.transit : null };
    res.transitKey = [...metroDown, ...railDown.map((r) => r.line)].join();
    applyImpact();
    render();
    // the slow parts, once per set of failures (not per timeline step)
    if (roadFails.length && !res.road) {
      busy = true; stage = 'a calcular desvios…'; render();
      try { const r = await roadImpact(roadFails); if (my !== gen && res.roadKey !== roadKeyOf(roadFails)) return; res.road = r; } catch (e) { console.warn(e); res.roadErr = String(e.message || e); }
      busy = false; stage = ''; applyImpact(); render();
    } else if (!roadFails.length) { clearRoads(); }
    if ((res.metroDown.length || res.railDown.length) && !res.transit) {
      busy = true; stage = 'a calcular viagens de transportes…'; render();
      try { const tr = await transitImpact(res.metroDown, res.railDown.map((r) => r.line)); if (res.transitKey === tr.key) res.transit = tr; } catch (e) { console.warn(e); }
      busy = false; stage = ''; render();
    }
  }
  const roadKeyOf = (rf) => rf.map((f) => f.edges.join(',')).sort().join('|');

  function cellPop(svc, c) { const d = api.d, p = svc.a[c]; if (p === 0xffff) return 0; return d.subs[d.prim[p]].pop / (svc.count?.[p] || 1); }

  async function roadImpact(rf) {
    const key = roadKeyOf(rf) + '@' + Math.floor(sceneTime().h); if (roadCache.has(key)) return roadCache.get(key);
    const closed = [...new Set(rf.flatMap((f) => f.edges))];
    const { h, weekend } = sceneTime();
    const DAY = [0.17, 0.1, 0.07, 0.05, 0.05, 0.09, 0.26, 0.62, 0.95, 0.86, 0.68, 0.66, 0.72, 0.72, 0.68, 0.72, 0.8, 0.94, 1, 0.88, 0.66, 0.48, 0.37, 0.26];
    const END = [0.26, 0.19, 0.13, 0.08, 0.06, 0.06, 0.1, 0.17, 0.27, 0.4, 0.52, 0.6, 0.64, 0.62, 0.58, 0.58, 0.6, 0.62, 0.6, 0.55, 0.48, 0.42, 0.36, 0.3];
    const demand = (weekend ? END : DAY)[Math.floor(h) % 24];
    // the hour's congestion by road class, from the ambient cars (live TomTom speeds where they have them)
    const cars = api.live.cars, k = [0.85, 0.8, 0.7, 0.7, 0.72, 0.8, 0.85];
    if (cars?.ready && cars.speedOf) { const net = await import('../live/network.js').then((m) => m.loadNetwork()); const FREE = [92, 70, 50, 45, 40, 30, 20].map((v) => v / 3.6), s = new Float64Array(7), n = new Float64Array(7); net.edges.forEach((E, e) => { if (E.k === 2 || E.cls > 6) return; const v = cars.speedOf(e, 0); if (v > 0) { s[E.cls] += (v / FREE[E.cls]) * E.L; n[E.cls] += E.L; } }); for (let c = 0; c < 7; c++) if (n[c] > 0) k[c] = s[c] / n[c]; }
    const d = api.d;
    const fire = await fetch('/layers/emergency.json').then((r) => r.json()).then((j) => j.stations).catch(() => null);
    const src = (fire || d.assets.filter((a) => a.s === 'fire')).filter((s) => (s.k || 'fire') === 'fire' || s.s === 'fire').map((s) => [s.x, s.y, 75]);
    const er = (fire || []).filter((s) => s.k === 'er').map((s) => [s.x, s.y]);
    const [dv, em] = await Promise.all([call('divert', { closed, k, demand }), call('emerg', { closed, k, sources: src, targets: er.length ? er : d.assets.filter((a) => a.s === 'urg').map((a) => [a.x, a.y]) })]);
    // emergency deltas onto the service grid: the worst junction in each 100 m cell (built cells only)
    const svc = api.svc, delayF = new Float32Array(svc.a.length), delayH = new Float32Array(svc.a.length);
    for (let v = 0; v < em.VX.length; v++) {
      const c = cellOf(svc, em.VX[v], em.VY[v]); if (c < 0 || svc.a[c] === 0xffff) continue;
      if (em.fire && em.fire.d[v] > delayF[c]) delayF[c] = em.fire.d[v];
      if (em.hosp && em.hosp.d[v] > delayH[c]) delayH[c] = em.hosp.d[v];
    }
    const stat = (D) => { let ppl = 0, ppl5 = 0, mx = 0, at = -1; for (let c = 0; c < D.length; c++) { if (D[c] >= 60) { ppl += cellPop(svc, c); if (D[c] >= 300) ppl5 += cellPop(svc, c); } if (D[c] > mx && D[c] < 3600) { mx = D[c]; at = c; } } return { ppl, ppl5, mx, at }; };
    const r = { div: dv, fireStat: stat(delayF), hospStat: stat(delayH), delayF, delayH, closed };
    // detour bands: streets that take a real share of the diverted flow, and the closed ones
    const gain = [];
    const thr = Math.max(8, dv.flow * 0.025);
    for (let a = 0; a < dv.dq.length; a++) if (dv.dq[a] > thr) gain.push(a);
    gain.sort((a, b) => dv.dq[b] - dv.dq[a]);
    const top = gain.slice(0, 2500), edges = [...new Set([...top.map((a) => a >> 1), ...closed])];
    const g = await call('geom', { edges });
    const geomOf = new Map(edges.map((e, i) => [e, g.lines[i]]));
    r.bands = { gain: top.map((a) => ({ e: a >> 1, q: dv.dq[a] })), closed, geomOf };
    // the main detours by name
    const names = await fetch('/infra/roadnames.json').then((x) => x.json()).catch(() => []);
    r.names = names;
    roadCache.set(key, r);
    return r;
  }

  async function transitImpact(metroLines, railLines) {
    const key = [...metroLines, ...railLines].join();
    if (transitCache.has(key)) return transitCache.get(key);
    const { run } = await import('../reach/client.js');
    const closedLines = [...metroLines, ...railLines];
    const hubs = [], seen = new Set();
    for (const l of metro || []) for (const s of l.stopsXY) if (HUBS.includes(s.name) && !seen.has(s.name)) { seen.add(s.name); hubs.push(s); }
    // origins: stations of the closed Metro lines (evenly spread, up to 5)
    const origins = [];
    for (const l of (metro || []).filter((m) => metroLines.includes(m.short))) { const st = l.stopsXY; for (let k = 0; k < 3; k++) { const s = st[Math.round((k * (st.length - 1)) / 2)]; if (!origins.some((o) => o.name === s.name)) origins.push({ ...s, line: l.short }); } }
    const rows = [];
    for (const o of origins.slice(0, 5)) {
      const a = await run({ sources: [[o.x, o.y, 0]], mode: 'transit', maxT: 5400 });
      const b = await run({ sources: [[o.x, o.y, 0]], mode: 'transit', maxT: 5400, closed: { lines: closedLines } });
      const at = (g, x, y) => { const i = Math.floor((x - g.box[0]) / g.res), j = Math.floor((y - g.box[1]) / g.res); return i < 0 || j < 0 || i >= g.W || j >= g.H ? Infinity : g.t[j * g.W + i]; };
      for (const h of hubs) { if (h.name === o.name) continue; const t0 = at(a, h.x, h.y), t1 = at(b, h.x, h.y); if (t0 < Infinity) rows.push({ from: o.name, to: h.name, t0, t1, line: o.line }); }
    }
    const r = { key, rows: rows.filter((x) => x.t1 - x.t0 > 60 || !(x.t1 < Infinity)).sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0)).slice(0, 6), origins: origins.length };
    transitCache.set(key, r);
    return r;
  }

  // ─── draw ───
  let roadMesh = null, closedMesh = null, roadV = -1;
  const gainMat = ribbonMaterial({ px: 2.6, minW: 1.6, opacity: 0.92, casing: 0.55 }), closedMat = ribbonMaterial({ px: 3, minW: 2, dash: 2.2, opacity: 0.95, casing: 0.4 });
  function clearRoads() { for (const m of [roadMesh, closedMesh]) if (m) { api.group.remove(m); m.geometry.dispose(); } roadMesh = closedMesh = null; }
  function drawRoads(r) {
    clearRoads();
    if (!r?.bands) return;
    const toPts = (f) => { const p = []; for (let i = 0; i < f.length; i += 2) p.push([f[i], f[i + 1]]); return p; };
    const max = Math.max(200, ...r.bands.gain.map((g) => g.q));
    const lines = r.bands.gain.map((g) => { const f = r.bands.geomOf.get(g.e); const k = Math.min(1, g.q / max); return f && { pts: toPts(f), color: new THREE.Color().setHSL(0.11 - 0.11 * Math.sqrt(k), 0.95, 0.5).toArray(), w: 0.55 + 1.6 * Math.sqrt(k) }; }).filter(Boolean);
    const cl = r.bands.closed.map((e) => { const f = r.bands.geomOf.get(e); return f && { pts: toPts(f), color: [0.08, 0.08, 0.09], w: 1.4 }; }).filter(Boolean);
    if (lines.length) { roadMesh = new THREE.Mesh(buildRibbons(lines), gainMat); roadMesh.renderOrder = 7; roadMesh.frustumCulled = false; api.group.add(roadMesh); }
    if (cl.length) { closedMesh = new THREE.Mesh(buildRibbons(cl), closedMat); closedMesh.renderOrder = 8; closedMesh.frustumCulled = false; api.group.add(closedMesh); }
    roadV = -1;
  }
  let carsNet = null;
  async function setCars(r, P) {
    const cars = api.live.cars; if (!cars?.setScenario) return;
    if (!r && !P) { cars.setScenario(null); return; }
    carsNet ||= await import('../live/network.js').then((m) => m.loadNetwork());
    const net = carsNet, E = net.edges.length;
    const scen = {};
    if (r?.div) {
      scen.closed = new Set(r.div.carClosed);
      const load = new Float32Array(E * 2).fill(1);
      for (let i = 0; i < E * 2; i++) { const dq = r.div.carDq[i]; if (!dq) continue; const q0 = cars.flowOf(i >> 1, i & 1); load[i] = Math.max(0.15, 1 + dq / Math.max(120, q0)); }
      scen.load = load;
    }
    if (P?.signals) {   // dark traffic lights: junctions become four-way stops, streets in the dark area slow by ~40%
      const slow = new Float32Array(E).fill(1), svc = api.svc;
      for (let e = 0; e < E; e++) { const m = net.edges[e].pts[net.edges[e].pts.length >> 1], c = cellOf(svc, m[0], m[1]); if (c >= 0 && P.dark[c]) slow[e] = 0.6; }
      scen.slow = slow;
    }
    cars.setScenario(scen);
  }
  function applyImpact() {
    const svc = api.svc, P = res.P;
    const delay = res.road ? new Uint8Array(svc.a.length) : null;
    if (delay) for (let c = 0; c < delay.length; c++) { const v = res.road.delayF[c]; if (v >= 30) delay[c] = Math.min(255, Math.round(80 + (Math.min(v, 600) / 600) * 175)); }
    api.setImpact({ failedSubs: new Set(fails.filter((f) => f.type === 'sub').map((f) => f.i)), failedGroups: new Set(), on: P.on, gOn: energiseG(P), assets: res.assets, dark: P.dark, delay });
    if (res.road) drawRoads(res.road);
    setCars(res.road, P.darkSubs.length ? P : null);
    // dependency arcs: failed → dark substations (red), dark substations → stricken assets
    const d = api.d, A = [];
    for (const f of fails) if (f.type === 'sub') for (const s of P.darkSubs.slice(0, 30)) if (s !== f.i) A.push({ a: [d.subs[f.i].x, d.subs[f.i].y], b: [d.subs[s].x, d.subs[s].y], col: '#ff4d3a' });
    for (const [i, a] of res.assets) { if (a.state === 'fail') continue; const as = d.assets[i]; if (['mast', 'station', 'res', 'tower'].includes(as.s) || as.sub < 0) continue; A.push({ a: [d.subs[as.sub].x, d.subs[as.sub].y], b: [as.x, as.y], col: a.state === 'down' ? '#e02424' : '#f2b705' }); if (A.length > 120) break; }
    api.showArcs(A);
    api.handle?.refresh();
  }
  const energiseG = (P) => { const d = api.d, g = new Uint8Array(d.groups.length); d.groups.forEach((G, gi) => { g[gi] = G.s.some((s) => P.on[s]) ? 1 : 0; }); return g; };

  // ─── the impact list ───
  function render() {
    if (!res) return;
    const d = api.d, P = res.P, t = res.t, items = [];
    const ppl = P.people, darkN = P.darkSubs.length;
    const item = (ic, title, body, cls = '', fly = null) => items.push({ ic, title, body, cls, fly });
    const anyPower = fails.some((f) => f.type === 'sub');
    if (anyPower) {
      if (!darkN || P.peopleT0 < 1) item('✅', 'A rede aguenta', 'Nenhuma subestação de distribuição fica sem alimentação: há caminhos alternativos (critério N-1).', 'ok');
      else {
        const restored = P.peopleT0 > 0 ? 1 - ppl / P.peopleT0 : 0;
        item('⚡', `${api.fmtN(ppl)} residentes sem eletricidade`, `${darkN} ${darkN === 1 ? 'subestação fica' : 'subestações ficam'} sem alimentação${t > 0 ? ` · ${Math.round(restored * 100)}% já realimentados por manobras na média tensão (até ${restoreKm(t).toFixed(1).replace('.', ',')} km das zonas com luz)` : ''}.`, 'bad', P.darkSubs[0] != null ? d.subs[P.darkSubs[0]] : null);
        if (P.signals) item('🚦', `${P.signals} semáforos apagados`, 'Cruzamentos passam a cedência manual: o trânsito na zona abranda ~40% (os carros no mapa já o fazem).', 'warn');
      }
    }
    if (anyPower && P.strained.length) item('〰', `${P.strained.length} subestaç${P.strained.length === 1 ? 'ão' : 'ões'} em alimentação de recurso longa`, `${api.fmtN(P.strainedPeople)} residentes passam a depender de cabos de 60 kV de outras zonas (mais ${'≥'}5 km). O modelo só vê ligações, não capacidades: à hora de ponta pode haver cortes de carga rotativos.`, 'warn', d.subs[P.strained[0]]);
    const by = (s, st) => [...res.assets.entries()].filter(([i, a]) => d.assets[i].s === s && (!st || a.state === st));
    const H = [...by('urg'), ...by('hosp')];
    if (H.length) { const dn = H.filter(([, a]) => a.state === 'down'), bk = H.filter(([, a]) => a.state === 'backup'); item('🏥', bk.length ? `${bk.length} hospita${bk.length === 1 ? 'l' : 'is'} em gerador` : `${dn.length} hospita${dn.length === 1 ? 'l' : 'is'} sem energia`, `${H.slice(0, 4).map(([i]) => esc(d.assets[i].name || 'hospital')).join(', ')}${H.length > 4 ? '…' : ''}. ${bk.length ? `Gasóleo para ~${Math.round(Math.min(...bk.map(([, a]) => a.left)))} h (típico).` : 'O combustível dos geradores esgotou: transferência de doentes.'}`, dn.length ? 'bad' : 'warn', d.assets[H[0][0]]); }
    const masts = by('mast');
    if (masts.length) { const dn = masts.filter(([, a]) => a.state === 'down').length; item('📡', dn ? `${dn} antenas sem rede móvel` : `${masts.length} antenas em baterias`, dn ? 'As baterias das estações base esgotaram: buracos de cobertura móvel e dados (e chamadas para o 112) na zona sem luz.' : `Aguentam ~3 h; às ${STEP_LABEL[STEPS.findIndex((x) => x >= 3)] || '4 h'} a rede móvel começa a falhar.`, dn ? 'bad' : 'warn'); }
    const tel = [...by('exch'), ...by('dc'), ...by('ix'), ...by('cls')];
    if (tel.length) item('🖧', `${tel.length} centra${tel.length === 1 ? 'l' : 'is'} de telecomunicações / dados em reserva`, tel.slice(0, 3).map(([i]) => esc(d.assets[i].name || LABEL[d.assets[i].s])).join(', ') + ' · UPS + geradores (~8–48 h).', 'warn', d.assets[tel[0][0]]);
    const pumps = [...by('pump'), ...by('eta')], wres = [...by('res'), ...by('tower')], sew = [...by('epump'), ...by('etar')];
    if (pumps.length || wres.length) item('💧', pumps.length ? `${pumps.length} captações/elevatórias de água paradas` : `${wres.length} reservatório${wres.length === 1 ? '' : 's'} sem bombagem de reposição`, wres.length ? (t < 12 ? `${wres.length} reservatórios mantêm as torneiras por gravidade (~12 h). Depois, falta pressão nos andares altos e nas zonas altas.` : `${wres.length} reservatórios já esgotados: zonas sem água ou com pressão baixa.`) : 'As zonas que dependem de bombagem perdem pressão já.', t >= 12 ? 'bad' : 'warn');
    if (sew.length) item('🚽', `${sew.length} elevatórias de esgoto / ETAR sem energia`, 'Risco de descargas de águas residuais não tratadas no Tejo ao fim de algumas horas.', 'warn');
    const fuel = by('station').length, depots = [...by('depot'), ...by('tanks'), ...by('gas')];
    if (fuel || depots.length) item('⛽', `${fuel} postos de combustível sem bombagem`, depots.length ? `e ${depots.length} depósito(s) / parque(s) de tanques sem energia.` : 'Não há abastecimento de viaturas na zona.', 'warn');
    const fs = [...by('fire'), ...by('amb')]; if (fs.length) item('🚒', `${fs.length} quartéis em gerador`, 'Operacionais; o socorro continua.', '');
    for (const [i, a] of res.assets) if (a.state === 'fail') item('✖', `${esc(d.assets[i].name || LABEL[d.assets[i].s])} fora de serviço`, LABEL[d.assets[i].s] === LABEL.urg ? 'Os doentes urgentes vão para a urgência seguinte (o mapa Emergência mostra os tempos).' : 'Os serviços que dele dependem ficam sem ele.', 'bad', d.assets[i]);
    // trains and Metro
    for (const r of res.railDown) item('🚆', `${r.name} parada`, r.why ? `Sem circulação: ${r.why}.` : 'Subestação de tração sem energia: sem corrente na catenária.', 'bad');
    if (res.metroPowerLost) item('Ⓜ', 'Metro de Lisboa todo parado', 'As duas subestações de alta tensão do Metro (Calvanas, Oriente) ficam sem alimentação: comboios param nos túneis, evacuação a pé.', 'bad');
    else if (res.metroOneLost) item('Ⓜ', 'Metro em alimentação única', 'Uma das subestações do Metro perdeu a alimentação; a outra assume (assumido). Sem margem para outra falha.', 'warn');
    const mDown = res.metroDown.filter((l) => !res.metroPowerLost);
    if (mDown.length) item('Ⓜ', `Linha ${mDown.join(', ')} do Metro fechada`, `${(metro || []).filter((l) => mDown.includes(l.short)).reduce((n, l) => n + l.stops.length, 0)} estações sem serviço.`, 'bad');
    if (res.transit?.rows?.length) item('🕒', 'Viagens mais longas em transportes', `<table>${res.transit.rows.map((r) => `<tr><td>${esc(r.from)} → ${esc(r.to)}</td><td>${Math.round(r.t0 / 60)} → ${r.t1 < Infinity ? Math.round(r.t1 / 60) : '—'} min</td></tr>`).join('')}</table><small>Partida agora, horários GTFS (motor Alcance).</small>`, 'warn');
    // roads
    const R = res.road;
    if (R) {
      const dv = R.div;
      const top = [...new Map(R.bands.gain.map((g) => [R.names[0], 0])).keys()];
      const byName = new Map(); for (const g of R.bands.gain) { const f = R.bands.geomOf.get(g.e); if (!f) continue; }
      item('🚗', `${api.fmtN(dv.flow)} veículos/h desviados`, `Desvio típico +${Math.round(dv.medDetour / 60)} min (até +${Math.round(dv.maxDetour / 60)} min) · ${api.fmtN(dv.vehHours)} horas-veículo perdidas por hora de corte.${dv.lost / Math.max(1, dv.trips) >= 0.005 ? ` ${Math.round((dv.lost / Math.max(1, dv.trips)) * 100)}% das viagens deixam de ter alternativa razoável.` : ''} As ruas a laranja/vermelho recebem o tráfego; os carros no mapa seguem-no.`, 'bad');
      const F = R.fireStat, Hh = R.hospStat;
      if (F.ppl >= 50) item('🚒', `Bombeiros mais lentos para ${api.fmtN(F.ppl)} residentes`, `+1 min ou mais (${api.fmtN(F.ppl5)} com +5 min); pior caso +${mins(F.mx)}. Zona a violeta no mapa.`, F.ppl5 > 1000 ? 'bad' : 'warn');
      if (Hh.ppl >= 50) item('🏥', `Urgência mais longe para ${api.fmtN(Hh.ppl)} residentes`, `Ida de carro à urgência pública mais próxima: +1 min ou mais; pior caso +${mins(Hh.mx)}.`, 'warn');
      if (F.ppl < 50 && Hh.ppl < 50) item('🚒', 'Socorro praticamente igual', 'Há quartéis e urgências dos dois lados do corte.', 'ok');
    } else if (busy) item('⏳', stage, '', '');
    if (res.roadErr) item('⚠', 'Não foi possível calcular os desvios', esc(res.roadErr), 'warn');
    out.innerHTML = `<p class="when">${step ? `${STEP_LABEL[step]} depois da falha` : 'No momento da falha'} · ${lisbonHour()}</p><ul class="imp">${items.map((x, k) => `<li class="${x.cls}"><i>${x.ic}</i><div><b>${x.title}</b><p>${x.body}</p></div>${x.fly ? `<button type="button" class="fly" data-k="${k}" aria-label="Ver no mapa">◎</button>` : ''}</li>`).join('')}</ul>`;
    out.querySelectorAll('.fly').forEach((b) => { b.onclick = () => api.flyTo(items[+b.dataset.k].fly, 4000); });
    api.handle?.refresh();
  }
  // the failure happens at the map's time: the HUD hour when João set one, else the live Lisbon clock
  function sceneTime() {
    const L = lisbonNow(), hud = window.__hud, h = hud && !hud.live() && isFinite(hud.hour()) ? hud.hour() : L.h;
    return { h, weekend: L.weekend };
  }
  const lisbonHour = () => { const h = sceneTime().h, m = Math.round((h % 1) * 60) % 60; return `falha às ${String(Math.floor(h) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };

  // wide screens: the panel lives on the right edge where the layer dock opens, so the dock folds away while it's open
  let dockWas = false;
  const foldDock = (v) => {
    const dock = document.querySelector('.dock'), btn = dock?.querySelector('.dock-toggle');
    if (!btn || !matchMedia('(min-width: 601px)').matches) return;
    if (v) { dockWas = dock.classList.contains('open'); if (dockWas) btn.click(); } else if (dockWas && !dock.classList.contains('open')) { btn.click(); dockWas = false; }
  };
  function close() { if (open) foldDock(false); open = false; picking = false; el.hidden = true; document.body.classList.remove('inf-sim-on'); fails = []; res = null; api.setImpact(null); clearRoads(); setCars(null); renderFails(); api.invalidate(); }

  return {
    get picking() { return open && picking; }, get busy() { return busy || playing; },
    open() { api.ensureOn(); api.load().then(() => { if (!open) foldDock(true); open = true; el.hidden = false; document.body.classList.add('inf-sim-on'); loadStructures(); api.invalidate(); }).catch(() => {}); },
    close,
    fail(sel) { this.open(); api.load().then(() => { add({ ...sel }); api.select(null); }); },
    async pickStreet(x, y) {
      const r = await call('pick', { x, y }); if (r.none || !r.edges?.length) return;
      picking = false; $('.tap').classList.remove('on'); $('.tap').textContent = '📍 Tocar no mapa';
      add({ type: 'road', kind: r.kind, edges: r.edges, name: r.name || (r.kind === 'bridge' ? 'Ponte' : r.kind === 'tunnel' ? 'Túnel' : 'Rua'), x, y });
    },
    status() { if (!res) return 'simulação'; return busy ? stage : res.P.people >= 1 ? `${api.fmtN(res.P.people)} sem luz · ${STEP_LABEL[step]}` : `${fails.length} falha${fails.length === 1 ? '' : 's'} · ${STEP_LABEL[step]}`; },
    update(dt, now) {
      if (roadMesh && roadV !== api.ground.version) { drape(roadMesh.geometry, api.ground, 1.2); if (closedMesh) drape(closedMesh.geometry, api.ground, 1.4); roadV = api.ground.version; }
      if (playing && now - playT > 1400) { playT = now; if (step < STEPS.length - 1) { step++; slider.value = step; recompute(false); } else { playing = false; $('.play').textContent = '▶'; } }
    },
    // ─── Alfacinha ───
    askTools() {
      return [{
        name: 'infra_cascade', label: ['a simular a falha', 'simulating the failure'],
        description: 'Cascade simulator on the 3D map: knock out one or more pieces of infrastructure by name (power substations e.g. "Sete Rios", "Alto de Mira"; bridges/tunnels e.g. "Ponte 25 de Abril", "Túnel do Marquês"; Metro lines "Azul"/"Amarela"/"Verde"/"Vermelha"; assets like a hospital or data centre) and get what follows at a given number of hours after the failure: residents without power (service-area estimate), substations dark (grid graph from OSM with N-1 paths; some feeds inferred), hospitals on generators, mobile masts on batteries, water pumps/reservoirs, fuel stations, trains/Metro stopped, traffic diverted (veh/h, detour minutes, where it goes) and slower fire response / drive to A&E. Draws it all on the map. All model estimates on open data.',
        input_schema: { type: 'object', properties: { targets: { type: 'array', items: { type: 'string' }, description: 'Names of what fails' }, hours: { type: 'number', description: 'Hours after the failure (0, 0.5, 1, 4, 12, 24 or 72; default 0)' } }, required: ['targets'] },
        run: async ({ targets, hours = 0 }) => {
          this.open(); await api.load(); loadStructures();
          for (let k = 0; k < 40 && (!structures || !metro); k++) await new Promise((r) => setTimeout(r, 150));
          fails = []; const missing = [];
          for (const t of targets || []) { const c = candidates(t)[0]; if (c) fails.push(c.type === 'sub' ? { type: 'sub', i: c.i, name: c.name, x: api.d.subs[c.i].x, y: api.d.subs[c.i].y } : c.type === 'asset' ? { type: 'asset', i: c.i, name: c.name } : c); else missing.push(t); }
          if (!fails.length) return { error: `Nothing matched: ${missing.join(', ')}` };
          sugg.hidden = true;
          step = STEPS.reduce((b, s, i) => (Math.abs(s - hours) < Math.abs(STEPS[b] - hours) ? i : b), 0); slider.value = step; renderFails();
          await recompute(true);
          for (let k = 0; k < 120 && busy; k++) await new Promise((r) => setTimeout(r, 250));
          const P = res.P, d = api.d, cnt = (s) => [...res.assets.entries()].filter(([i]) => d.assets[i].s === s);
          const f0 = fails[0]; const [lat, lon] = geo.toLatLon(f0.x ?? api.d.subs[f0.i]?.x ?? 0, f0.y ?? api.d.subs[f0.i]?.y ?? 0);
          return {
            failed: fails.map((f) => f.name), not_found: missing, hours_after: STEPS[step], lat, lon,
            power: { residents_without_power: Math.round(P.people), residents_at_t0: Math.round(P.peopleT0), substations_dark: P.darkSubs.map((i) => d.subs[i].n).filter(Boolean).slice(0, 12), traffic_lights_out: P.signals },
            hospitals: [...cnt('urg'), ...cnt('hosp')].map(([i, a]) => ({ name: d.assets[i].name, state: a.state, backup_hours_left: Math.round(a.left) })).slice(0, 10),
            mobile_masts: { on_battery: cnt('mast').filter(([, a]) => a.state === 'backup').length, down: cnt('mast').filter(([, a]) => a.state === 'down').length },
            water: { pumps_stopped: cnt('pump').length + cnt('eta').length, reservoirs_affected: cnt('res').length + cnt('tower').length },
            fuel_stations_without_power: cnt('station').length,
            rail_stopped: res.railDown.map((r) => r.name), metro_lines_closed: res.metroDown, metro_power_lost: !!res.metroPowerLost,
            transit_slower: res.transit?.rows?.map((r) => ({ from: r.from, to: r.to, min_before: Math.round(r.t0 / 60), min_after: r.t1 < Infinity ? Math.round(r.t1 / 60) : null })) || [],
            traffic: res.road ? { vehicles_per_hour_diverted: Math.round(res.road.div.flow), median_detour_min: Math.round(res.road.div.medDetour / 60), max_detour_min: Math.round(res.road.div.maxDetour / 60), vehicle_hours_lost_per_hour: Math.round(res.road.div.vehHours) } : null,
            emergency: res.road ? { residents_fire_response_1min_slower: Math.round(res.road.fireStat.ppl), residents_5min_slower: Math.round(res.road.fireStat.ppl5), worst_extra_s: Math.round(res.road.fireStat.mx), residents_AE_drive_1min_longer: Math.round(res.road.hospStat.ppl) } : null,
            source: 'iLisboa cascade model on OpenStreetMap (grid, assets, roads), Censos 2021 residents, GTFS timetables; typical backup durations; estimates, not operator plans',
          };
        },
      }, {
        name: 'infra_find', label: ['a procurar infraestrutura', 'looking up infrastructure'],
        description: 'Critical infrastructure on the map from OpenStreetMap: find substations (with voltage, operator, residents served, number of feeds and single points of failure upstream), power plants, hospitals, fire stations, water works/pumping stations/reservoirs, telecom masts/exchanges/data centres, fuel depots/stations near a point or by name. Selecting one shows its dependency links on the map.',
        input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['substation', 'plant', 'hospital', 'fire', 'water', 'telecom', 'datacenter', 'fuel', 'any'] }, name: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer' } }, required: ['kind'] },
        run: async ({ kind, name, lat, lon, radius_m = 3000 }) => {
          api.ensureOn(); await api.load(); const d = api.d;
          const c = isFinite(lat) && isFinite(lon) ? geo.toLocal(lat, lon) : null;
          const K = { hospital: ['urg', 'hosp'], fire: ['fire', 'amb'], water: ['eta', 'pump', 'res', 'tower', 'etar'], telecom: ['mast', 'exch', 'ix', 'cls', 'dc'], datacenter: ['dc', 'ix', 'cls'], fuel: ['depot', 'tanks', 'gas', 'station'] };
          let L = [];
          if (kind === 'substation' || kind === 'any') d.subs.forEach((s, i) => L.push({ type: 'sub', i, name: s.n, x: s.x, y: s.y, info: { kind: SUBKIND[s.k], kv: s.kv, operator: s.op, residents_served: s.p ? s.pop : undefined } }));
          if (kind === 'plant' || kind === 'any') d.plants.forEach((p, i) => L.push({ type: 'plant', i, name: p.name, x: p.x, y: p.y, info: { mw: p.mw, source: p.src, operator: p.op } }));
          if (kind !== 'substation' && kind !== 'plant') d.assets.forEach((a, i) => { if (kind === 'any' || K[kind]?.includes(a.s)) L.push({ type: 'asset', i, name: a.name, x: a.x, y: a.y, info: { kind: LABEL[a.s], operator: a.op, fed_by: a.sub >= 0 ? d.subs[a.sub].n : null, backup_hours: BACKUP[a.s] } }); });
          if (name) { const n = norm(name); L = L.filter((x) => norm(x.name).includes(n)); }
          if (c) L = L.map((x) => ({ ...x, dist: Math.hypot(x.x - c[0], x.y - c[1]) })).filter((x) => x.dist <= radius_m).sort((a, b) => a.dist - b.dist);
          L = L.filter((x) => x.name || c).slice(0, 12);
          if (!L.length) return { error: 'nothing found' };
          api.select({ type: L[0].type, i: L[0].i }, { fly: true });
          return { results: L.map((x) => { const [la, lo] = geo.toLatLon(x.x, x.y); return { name: x.name || null, lat: la, lon: lo, distance_m: x.dist != null ? Math.round(x.dist) : undefined, ...x.info }; }), source: `OpenStreetMap (${d.built}); service areas and residents estimated` };
        },
      }];
    },
  };
}
