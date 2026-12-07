// GNSS interference (SAMOTHRACE theatre panel): where aircraft report degraded GPS, from open ADS-B.
// Data: /api/planes?kind=gnss → { hist: 24 h hex map + estimated sources from the pattern collector
// (pipeline/pattern/gnss.mjs), live: aircraft over Portugal now [hex, lat, lon, alt, NACp, lost, callsign] }.
// Jamming is regional (hundreds of km), so it lives on a 2D theatre map, not in the 3D city.
import { registerLayer } from '../layers/registry.js';
import './intel.css';

const HEX_KM = 28, R_KM = 6371.0088, D2R = Math.PI / 180, BAD = 8;
const toXY = (lat, lon) => [R_KM * lon * D2R * Math.cos(lat * D2R), R_KM * lat * D2R];
const toLL = (x, y) => { const lat = y / R_KM / D2R; return [lat, x / (R_KM * Math.cos(lat * D2R)) / D2R]; };
function hexOf(lat, lon) {
  const [x, y] = toXY(lat, lon), s = HEX_KM, qf = ((2 / 3) * x) / s, rf = ((-1 / 3) * x + (Math.sqrt(3) / 3) * y) / s, sf = -qf - rf;
  let q = Math.round(qf), r = Math.round(rf); const ss = Math.round(sf), dq = Math.abs(q - qf), dr = Math.abs(r - rf), ds = Math.abs(ss - sf);
  if (dq > dr && dq > ds) q = -r - ss; else if (dr > ds) r = -q - ss;
  return `${q},${r}`;
}
function corners(id) {
  const [q, r] = id.split(',').map(Number), s = HEX_KM, cx = s * 1.5 * q, cy = s * Math.sqrt(3) * (r + q / 2), out = [];
  for (let k = 0; k < 6; k++) { const a = (Math.PI / 3) * k; out.push(toLL(cx + s * Math.cos(a), cy + s * Math.sin(a))); }
  return out;
}
const pct = (n, b) => (n > 0 ? Math.max(0, b - 1) / n : 0);
const level = (n, b) => (n < 3 ? -1 : pct(n, b) > 0.1 ? 2 : pct(n, b) >= 0.02 ? 1 : 0);
const COL = ['rgba(43,212,122,.16)', 'rgba(255,176,32,.42)', 'rgba(255,59,59,.55)'], EDGE = ['rgba(43,212,122,.35)', 'rgba(255,176,32,.9)', 'rgba(255,80,80,1)'];

export function initGnss() {
  let on = false, panel = null, cv = null, ctx = null, land = null, data = null, timer = 0, raf = 0, win = '24h', sel = null;
  let view = { lon0: 8, cx: 8, cy: 47, k: 1 };   // centre lon/lat, zoom (px per degree of latitude at k = 1 → fit)
  const st = { msg: 'a carregar…' };

  const proj = (lat, lon) => {   // sinusoidal around view.lon0 → canvas px
    const W = cv.width, H = cv.height, s = (Math.min(W / 62, H / 40)) * view.k;
    const x = (lon - view.lon0) * Math.cos(lat * D2R), xc = (view.cx - view.lon0) * Math.cos(view.cy * D2R);
    return [W / 2 + (x - xc) * s, H / 2 - (lat - view.cy) * s];
  };
  const unproj = (px, py) => {
    const W = cv.width, H = cv.height, s = (Math.min(W / 62, H / 40)) * view.k, lat = view.cy - (py - H / 2) / s;
    const xc = (view.cx - view.lon0) * Math.cos(view.cy * D2R), x = xc + (px - W / 2) / s;
    return [lat, view.lon0 + x / Math.max(0.05, Math.cos(lat * D2R))];
  };

  function cellsNow() {   // live: this snapshot binned the same way (Portugal only)
    const m = new Map();
    for (const a of data?.live || []) { const id = hexOf(a[1], a[2]); const c = m.get(id) || [0, 0]; c[0]++; if (a[4] < BAD || a[5]) c[1]++; m.set(id, c); }
    return [...m].map(([id, [n, b]]) => [id, n, b]);
  }
  function cells() {
    if (win === 'live') return cellsNow();
    return (data?.hist?.cells || []).map((c) => (win === '1h' ? [c[0], c[5], c[6]] : [c[0], c[3], c[4]])).filter((c) => c[1] > 0);
  }

  function draw(now) {
    if (!on) return;
    raf = requestAnimationFrame(draw);
    const dpr = Math.min(2, devicePixelRatio), W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#05070A'; ctx.fillRect(0, 0, W, H);
    // graticule
    ctx.strokeStyle = 'rgba(127,231,255,.06)'; ctx.lineWidth = 1;
    for (let lat = 20; lat <= 75; lat += 5) { ctx.beginPath(); for (let lon = -40; lon <= 60; lon += 2) { const [x, y] = proj(lat, lon); lon === -40 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); } ctx.stroke(); }
    for (let lon = -40; lon <= 60; lon += 5) { ctx.beginPath(); for (let lat = 20; lat <= 75; lat += 2) { const [x, y] = proj(lat, lon); lat === 20 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); } ctx.stroke(); }
    // land
    if (land) {
      ctx.fillStyle = '#0c1117'; ctx.strokeStyle = 'rgba(127,231,255,.22)'; ctx.lineWidth = 1 * dpr * 0.6;
      ctx.beginPath();
      for (const r of land) { for (let i = 0; i < r.length; i += 2) { const [x, y] = proj(r[i + 1], r[i]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } ctx.closePath(); }
      ctx.fill(); ctx.stroke();
    }
    // hexes
    const C = cells(); let red = 0, amber = 0;
    for (const [id, n, b] of C) {
      const L = level(n, b); if (L < 0) continue;
      if (L === 2) red++; else if (L === 1) amber++;
      ctx.beginPath(); corners(id).forEach(([la, lo], i) => { const [x, y] = proj(la, lo); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath();
      ctx.fillStyle = COL[L]; ctx.fill();
      if (L > 0 || sel === id) { ctx.strokeStyle = sel === id ? '#7FE7FF' : EDGE[L]; ctx.lineWidth = (sel === id ? 2 : 1) * dpr; ctx.stroke(); }
    }
    // live aircraft
    const pulse = 0.5 + 0.5 * Math.sin((now / 1250) * Math.PI * 2);   // 48 BPM: one breath per 1.25 s
    for (const a of data?.live || []) {
      const [x, y] = proj(a[1], a[2]), bad = a[4] < BAD || a[5];
      ctx.fillStyle = bad ? '#ff4b4b' : 'rgba(127,231,255,.75)'; ctx.fillRect(x - 1.2 * dpr, y - 1.2 * dpr, 2.4 * dpr, 2.4 * dpr);
      if (bad) { ctx.strokeStyle = `rgba(255,75,75,${0.25 + 0.5 * pulse})`; ctx.lineWidth = dpr; ctx.beginPath(); ctx.arc(x, y, (4 + 4 * pulse) * dpr, 0, 7); ctx.stroke(); }
    }
    // estimated sources
    for (const s of data?.hist?.sources || []) {
      const [x, y] = proj(s.lat, s.lon), [, y2] = proj(s.lat + s.rmsKm / 111, s.lon), r = Math.max(6 * dpr, Math.abs(y - y2));
      ctx.strokeStyle = `rgba(255,59,59,${0.5 + 0.4 * pulse})`; ctx.lineWidth = 1.2 * dpr; ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(x - 8 * dpr, y); ctx.lineTo(x + 8 * dpr, y); ctx.moveTo(x, y - 8 * dpr); ctx.lineTo(x, y + 8 * dpr); ctx.stroke();
      ctx.fillStyle = '#ff6b6b'; ctx.font = `${10 * dpr}px ui-monospace, monospace`;
      ctx.fillText(`FONTE PROVÁVEL ±${s.rmsKm} km · ${s.conf}`, x + 10 * dpr, y - 8 * dpr);
    }
    st.red = red; st.amber = amber;
  }

  function renderSide() {
    if (!panel) return;
    const C = cells().filter(([, n, b]) => level(n, b) > 0).sort((a, b) => pct(b[1], b[2]) - pct(a[1], a[2])).slice(0, 8);
    const live = data?.live || [], bad = live.filter((a) => a[4] < BAD || a[5]).length;
    const age = data?.hist?.t ? Math.round((Date.now() / 1000 - data.hist.t) / 60) : null;
    panel.querySelector('.gn-stats').innerHTML =
      `<div><b>${live.length}</b><span>aeronaves sobre PT agora</span></div><div><b class="${bad ? 'red' : ''}">${bad}</b><span>com GPS degradado</span></div>` +
      `<div><b>${(data?.hist?.sources || []).length}</b><span>fontes estimadas</span></div>`;
    panel.querySelector('.gn-list').innerHTML = C.length
      ? C.map(([id, n, b]) => { const c = data.hist?.cells?.find((x) => x[0] === id) || []; return `<button data-id="${id}" data-lat="${c[1] ?? ''}" data-lon="${c[2] ?? ''}"><i class="l${level(n, b)}"></i>${(pct(n, b) * 100).toFixed(0)}%<span>${c[1] != null ? `${(+c[1]).toFixed(1)}°, ${(+c[2]).toFixed(1)}°` : id}</span><em>${n} obs</em></button>`; }).join('')
      : `<p class="muted">${data ? 'Sem interferência acima de 2 % nesta janela.' : st.msg}</p>`;
    panel.querySelector('.gn-foot').textContent = data?.hist ? `mapa 24 h atualizado há ${age} min · ao vivo ${data.liveOk ? 'ok' : 'indisponível'} · fonte: adsb.lol (ADS-B aberto), método gpsjam (NACp < 8)` : 'histórico ainda não publicado: o coletor começa a acumular nas próximas horas · ao vivo: adsb.lol';
  }

  async function load() {
    try { const r = await fetch('/api/planes?kind=gnss'); data = await r.json(); st.msg = ''; } catch (e) { st.msg = 'sem dados (' + e.message + ')'; }
    renderSide(); handle?.refresh();
  }

  function open() {
    panel = document.createElement('div'); panel.className = 'smt-panel gn';
    panel.innerHTML = `<header><span class="smt-tag">SMTH · GNSS</span><b>Interferência GPS</b><div class="smt-seg">${['live', '1h', '24h'].map((w) => `<button data-w="${w}" class="${w === win ? 'on' : ''}">${w === 'live' ? 'AO VIVO' : w.toUpperCase()}</button>`).join('')}</div><button class="smt-x" aria-label="Fechar">✕</button></header>
      <div class="gn-body"><canvas></canvas><aside><div class="gn-stats"></div><h4>Pontos quentes</h4><div class="gn-list"></div>
      <div class="gn-legend"><i class="l0"></i>&lt; 2 % <i class="l1"></i>2–10 % <i class="l2"></i>&gt; 10 % das aeronaves com precisão &lt; 93 m</div></aside></div><footer class="gn-foot"></footer>`;
    document.body.appendChild(panel);
    cv = panel.querySelector('canvas'); ctx = cv.getContext('2d');
    panel.querySelector('.smt-x').onclick = () => handle.setOn(false);
    panel.querySelectorAll('.smt-seg button').forEach((b) => (b.onclick = () => { win = b.dataset.w; panel.querySelectorAll('.smt-seg button').forEach((x) => x.classList.toggle('on', x === b)); if (win === 'live') Object.assign(view, { cx: -8.2, cy: 39.6, k: 4.5 }); renderSide(); }));
    panel.querySelector('.gn-list').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; sel = b.dataset.id; if (b.dataset.lat) Object.assign(view, { cx: +b.dataset.lon, cy: +b.dataset.lat, k: 5 }); };
    // pan / zoom (mouse, wheel, one- and two-finger touch)
    const pts = new Map(); let pinch0 = 0, k0 = 1;
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); k0 = view.k; } });
    cv.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId); if (!p) return;
      const dpr = cv.width / cv.clientWidth;
      if (pts.size === 1) { const [la0, lo0] = unproj(p[0] * dpr, p[1] * dpr), [la1, lo1] = unproj(e.clientX * dpr, e.clientY * dpr); view.cx -= lo1 - lo0; view.cy -= la1 - la0; }
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2) { const [a, b] = [...pts.values()]; view.k = Math.min(40, Math.max(0.6, k0 * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch0)); }
    });
    const up = (e) => pts.delete(e.pointerId); cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', (e) => { e.preventDefault(); view.k = Math.min(40, Math.max(0.6, view.k * Math.exp(-e.deltaY * 0.0015))); }, { passive: false });
    cv.addEventListener('click', (e) => {   // tap a hex: select it
      const r = cv.getBoundingClientRect(), dpr = cv.width / r.width, [la, lo] = unproj((e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr);
      sel = hexOf(la, lo);
      const c = cells().find((x) => x[0] === sel);
      const tip = panel.querySelector('.gn-tip') || panel.querySelector('aside').appendChild(Object.assign(document.createElement('div'), { className: 'gn-tip' }));
      const s = data?.hist?.series?.[sel];
      tip.innerHTML = c ? `<b>${la.toFixed(2)}°, ${lo.toFixed(2)}°</b> · ${(pct(c[1], c[2]) * 100).toFixed(1)}% degradado · ${c[1]} obs` + (s ? spark(s) : '') : `<b>${la.toFixed(2)}°, ${lo.toFixed(2)}°</b> · sem aeronaves nesta janela`;
    });
    fetch('/intel-land.json').then((r) => r.json()).then((j) => { land = j; }).catch(() => {});
    raf = requestAnimationFrame(draw);
  }
  const spark = (s) => {   // 24 h of the bad share, one bar per hour
    const w = 4;
    return `<svg class="spark" viewBox="0 0 ${s.length * w} 24">${s.map(([n, b], i) => { const p = pct(n, b), h = n ? Math.max(1, Math.min(24, p * 120)) : 0; return `<rect x="${i * w}" y="${24 - h}" width="${w - 1}" height="${h}" fill="${p > 0.1 ? '#ff3b3b' : p >= 0.02 ? '#ffb020' : '#2bd47a'}"/>`; }).join('')}</svg><small>últimas 24 h</small>`;
  };

  const handle = registerLayer({
    id: 'gnss', label: 'Interferência GPS', group: 'analysis',
    icon: '<circle cx="12" cy="12" r="3"/><path d="M5 12a7 7 0 0 1 14 0M2 12a10 10 0 0 1 20 0"/><path d="M4 20 20 4" stroke-dasharray="2 2"/>',
    status: () => (data ? `${(data.live || []).filter((a) => a[4] < BAD || a[5]).length} aeronaves com GPS degradado agora` + (data.hist?.sources?.length ? ` · ${data.hist.sources.length} fonte(s) estimada(s)` : '') : ''),
    about: 'GNSS (GPS) jamming/spoofing map: share of aircraft broadcasting degraded navigation accuracy (ADS-B NACp<8) per ~50 km hexagon over Portugal and European reference theatres, live and over 1 h / 24 h, plus estimated jammer locations from where aircraft lost GPS (least-squares on radio-horizon rings). Source: adsb.lol open ADS-B.',
    ask: [{
      name: 'gnss_interference', label: ['Interferência GPS', 'GPS interference'],
      description: 'GPS/GNSS interference now and in the last 24 h: degraded aircraft over Portugal right now, the worst hexagons (lat/lon, % of aircraft degraded, observations) and any estimated jammer locations with their uncertainty.',
      input_schema: { type: 'object', properties: { window: { type: 'string', enum: ['live', '1h', '24h'] } } },
      run: async ({ window: w = '24h' } = {}) => {
        if (!data) await load();
        const prev = win; win = w; const C = cells(); win = prev;
        const hot = C.filter(([, n, b]) => level(n, b) > 0).sort((a, b) => pct(b[1], b[2]) - pct(a[1], a[2])).slice(0, 10).map(([id, n, b]) => { const c = data.hist?.cells?.find((x) => x[0] === id); return { lat: c?.[1], lon: c?.[2], degraded_pct: +(pct(n, b) * 100).toFixed(1), observations: n }; });
        return { window: w, live_aircraft_pt: (data.live || []).length, live_degraded_pt: (data.live || []).filter((a) => a[4] < BAD || a[5]).map((a) => ({ callsign: a[6], lat: a[1], lon: a[2], alt_m: a[3], nacp: a[4] })).slice(0, 10), hotspots: hot, sources: data.hist?.sources || [], method: 'ADS-B NACp<8 share per hexagon (gpsjam method); sources = NLLS on GPS-loss points', data: 'adsb.lol', history_available: !!data.hist };
      },
    }],
    set(v) {
      on = v;
      if (v) { open(); load(); timer = setInterval(load, 30000); }
      else { clearInterval(timer); cancelAnimationFrame(raf); panel?.remove(); panel = null; }
    },
  });
  window.__gnss = { load, get data() { return data; }, view };
  return handle;
}
