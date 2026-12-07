// Benchmark: fixed views, same settings every run, so engine changes are judged against a fair baseline.
// Open the site with ?bench (it adds ?stats&lod=1 itself). Records per view: frame time (median / p95 / worst gap),
// GPU time per frame and per kind of mesh (EXT_disjoint_timer_query_webgl2, where the GPU has it), draws, triangles,
// GPU memory counts, and a screenshot that later engines are diffed against. Results: on screen + one JSON download.
import * as THREE from 'three';

// lat, lon, range (m from the ground point), heading (deg), tilt (deg from straight down) — Google Earth convention, as ?cam
const VIEWS = [
  { id: 'alfama-street', cam: [38.7110, -9.1310, 160, 230, 78] },
  { id: 'baixa-300m', cam: [38.7100, -9.1375, 650, 200, 55], floor: true },
  { id: 'ref-8km', pos: [-2700, 8000, 5300], tgt: [300, 35, 280], floor: true },   // the Nov 2026 laptop reference view
  { id: 'high-30km', cam: [38.7200, -9.1400, 30000, 0, 35] },
  { id: 'orbit-8km', pos: [-2700, 8000, 5300], tgt: [300, 35, 280], orbit: true },
];
const KINDS = [['buildings', /^(buildings|b_|bld)/], ['detail', /^(detail|d_)/], ['trees', /tree/i], ['terrain', /^terrain/], ['far-ground', /^ft_/],
  ['far-blocks', /^fb_/], ['water', /water|river/i], ['cars', /car/i], ['country', /country|cty/i]];
const kindOf = (o) => { const n = o.name || o.parent?.name || ''; for (const [k, re] of KINDS) if (re.test(n)) return k; return 'other:' + (n || o.material?.type || o.type).slice(0, 24); };
const FLAT = new THREE.MeshBasicMaterial({ color: 0x8899aa });
const frame = () => new Promise((r) => requestAnimationFrame(r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

export async function runBench({ renderer, scene, camera, controls, ll, t0 }) {
  const gl = renderer.getContext(), ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const ui = document.createElement('div');
  ui.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:9999;max-width:min(640px,96vw);max-height:70vh;overflow:auto;background:#05070Aee;color:#cfe;font:12px/1.4 ui-monospace,monospace;padding:10px 12px;border:1px solid #7FE7FF55;border-radius:6px;white-space:pre';
  document.body.appendChild(ui);
  const log = (s) => { ui.textContent += s + '\n'; ui.scrollTop = 1e9; };
  const res = { site: location.origin, when: new Date().toISOString(), ua: navigator.userAgent, screen: [innerWidth, innerHeight, devicePixelRatio],
    dpr: renderer.getPixelRatio(), gpu: gpuName(gl), gpuTimer: !!ext, startup: {}, views: [] };
  res.startup.readyMs = Math.round(performance.now() - t0);
  await sleep(3500);   // (the opening fly-in must finish before the first view is set)
  log(`iLisboa bench · ${res.gpu} · dpr ${res.dpr} · ${innerWidth}×${innerHeight}\nready after ${(res.startup.readyMs / 1000).toFixed(1)} s`);

  // GPU timing: one query per frame round renderer.render, or (sampled frames) one per draw, binned by kind of mesh
  let perDraw = null, frameQ = [], cpuR = [], loaf = [];
  // where the main thread goes: Long Animation Frame entries (Chrome 123+) attribute each slow frame's scripts by function
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) loaf.push(e); }).observe({ type: 'long-animation-frame', buffered: false }); } catch { /* not supported */ }
  const R0 = renderer.render;
  renderer.render = function (s, c) { const t = performance.now(); R0.call(this, s, c); cpuR.push(performance.now() - t); };
  const origRender = renderer.render.bind(renderer), origRBD = renderer.renderBufferDirect.bind(renderer);
  if (ext) {
    renderer.render = (s, c) => {
      if (perDraw) return origRender(s, c);
      const qq = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, qq); origRender(s, c); gl.endQuery(ext.TIME_ELAPSED_EXT); frameQ.push(qq);
    };
    renderer.renderBufferDirect = (cam, sc, geo, mat, obj, group) => {
      if (!perDraw) return origRBD(cam, sc, geo, mat, obj, group);
      const qq = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, qq); origRBD(cam, sc, geo, mat, obj, group); gl.endQuery(ext.TIME_ELAPSED_EXT);
      perDraw.push([kindOf(obj), qq]);
    };
  }
  const drain = (list, take) => {   // collect finished queries (ns → ms); keeps the ones not ready yet
    const keep = [];
    for (const it of list) {
      const qq = Array.isArray(it) ? it[1] : it;
      if (!gl.getQueryParameter(qq, gl.QUERY_RESULT_AVAILABLE)) { keep.push(it); continue; }
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) take(it, gl.getQueryParameter(qq, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(qq);
    }
    return keep;
  };

  const setView = (v) => {
    if (v.cam) {
      const [lat, lon, d, h, t] = v.cam, hr = (h * Math.PI) / 180, tr = (t * Math.PI) / 180, tgt = ll(lat, lon).setY(0);
      const terrain = []; scene.traverse((o) => { if (o.isMesh && /^terrain|^ft_/.test(o.name)) terrain.push(o); });
      const hit = new THREE.Raycaster(tgt.clone().setY(3000), new THREE.Vector3(0, -1, 0)).intersectObjects(terrain, false)[0];
      if (hit) tgt.y = hit.point.y;
      controls.target.copy(tgt);
      camera.position.copy(tgt).add(new THREE.Vector3(-Math.sin(hr) * Math.sin(tr) * d, Math.cos(tr) * d, Math.cos(hr) * Math.sin(tr) * d));
    } else { camera.position.fromArray(v.pos); controls.target.fromArray(v.tgt); }
    controls.update?.(0);
  };
  const settle = async () => {   // tiles for this view streamed in: no tile loading for 3 s (max 45 s)
    const tS = performance.now(); let calm = 0;
    while (performance.now() - tS < 45000) {
      await sleep(250);
      const st = window.__tileStats?.() || {};
      calm = st.loading ? 0 : calm + 250;
      if (calm >= 3000) break;
    }
    return Math.round(performance.now() - tS);
  };

  for (const v of VIEWS) {
    log(`\n▸ ${v.id}`);
    setView(v);
    if (v.orbit) for (let i = 0; i < 30; i++) await frame();
    const settleMs = await settle();
    for (let i = 0; i < 60; i++) await frame();   // warm: shaders compiled, uploads done
    // frame times (+ GPU per frame)
    const gaps = [], gpu = []; let last = performance.now(); frameQ = []; cpuR = []; loaf = [];
    const c0 = new THREE.Vector3().copy(camera.position).sub(controls.target);
    const N = 240;
    for (let i = 0; i < N; i++) {
      if (v.orbit) { const a = (i / N) * Math.PI * 2, p = c0.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), a); camera.position.copy(controls.target).add(p); }
      await frame(); const now = performance.now(); gaps.push(now - last); last = now;
      if (ext) frameQ = drain(frameQ, (_, ms) => gpu.push(ms));
    }
    if (v.orbit) camera.position.copy(controls.target).add(c0);
    const info = renderer.info;
    const cpu = cpuR.slice(), lf = loaf.slice(), by = new Map();
    for (const e of lf) for (const sc of e.scripts || []) { const k = `${sc.sourceFunctionName || sc.invoker || '?'} @ ${(sc.sourceURL || '').split('/').pop()}:${sc.sourceCharPosition ?? ''}`; by.set(k, (by.get(k) || 0) + sc.duration); }
    const loafTop = [...by].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, ms]) => [k, +(ms / N).toFixed(2)]);
    const loafStats = lf.length ? { frames: lf.length, blockingMs: +(lf.reduce((a, e) => a + (e.blockingDuration || 0), 0) / N).toFixed(2), scriptMs: +(lf.reduce((a, e) => a + (e.scripts || []).reduce((b, sc) => b + sc.duration, 0), 0) / N).toFixed(2), renderMs: +(lf.reduce((a, e) => a + (e.renderStart ? e.startTime + e.duration - e.renderStart : 0), 0) / N).toFixed(2) } : null;
    const shot = renderer.domElement.toDataURL('image/png');   // (right after a frame: the drawing buffer still holds it)
    // GPU by kind of mesh: 20 sampled frames, one query per draw
    const kinds = {};
    if (ext && !v.orbit) {
      let pend = [];
      for (let i = 0; i < 20; i++) {
        perDraw = []; await frame(); pend = pend.concat(perDraw); perDraw = null;
        await frame(); pend = drain(pend, ([k], ms) => { kinds[k] = (kinds[k] || 0) + ms; });
      }
      for (let i = 0; i < 30 && pend.length; i++) { await frame(); pend = drain(pend, ([k], ms) => { kinds[k] = (kinds[k] || 0) + ms; }); }
      for (const k in kinds) kinds[k] = +(kinds[k] / 20).toFixed(2);
      let oth = 0; for (const k of Object.keys(kinds)) if (k.startsWith('other:')) { oth += kinds[k]; if (kinds[k] < 0.15) delete kinds[k]; }
      kinds.other = +oth.toFixed(2);
    }
    for (let i = 0; i < 10 && frameQ.length; i++) { await frame(); frameQ = drain(frameQ, (_, ms) => gpu.push(ms)); }
    // raster floor: the same building triangles with a one-line shader. The gap to the full cost is what a visibility
    // buffer (shade each pixel once, after rasterising ids) can win back, so this decides the engine plan.
    let floor = null;
    if (ext && v.floor) {
      const swapped = [];
      scene.traverse((o) => { if (o.isMesh && ['buildings', 'detail'].includes(kindOf(o))) { swapped.push([o, o.material]); o.material = FLAT; } });
      const k2 = {}; let pend = [];
      for (let i = 0; i < 20; i++) { perDraw = []; await frame(); pend = pend.concat(perDraw); perDraw = null; await frame(); pend = drain(pend, ([k], ms) => { k2[k] = (k2[k] || 0) + ms; }); }
      for (let i = 0; i < 30 && pend.length; i++) { await frame(); pend = drain(pend, ([k], ms) => { k2[k] = (k2[k] || 0) + ms; }); }
      for (const [o, m] of swapped) o.material = m;
      floor = { buildings: +((k2.buildings || 0) / 20).toFixed(2), detail: +((k2.detail || 0) / 20).toFixed(2) };
    }
    const r = {
      id: v.id, settleMs, frames: N,
      fps: +(1000 / q(gaps, 0.5)).toFixed(1), frameMs: { p50: +q(gaps, 0.5).toFixed(2), p95: +q(gaps, 0.95).toFixed(2), worst: +Math.max(...gaps).toFixed(1) },
      gpuMs: gpu.length ? { p50: +q(gpu, 0.5).toFixed(2), p95: +q(gpu, 0.95).toFixed(2), n: gpu.length } : null,
      gpuByKind: Object.keys(kinds).length ? kinds : null, rasterFloor: floor,
      cpuRenderMs: cpu.length ? { p50: +q(cpu, 0.5).toFixed(2), p95: +q(cpu, 0.95).toFixed(2) } : null, longFrames: loafStats, loafTop,
      draws: info.render.calls, tris: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures,
      jsHeapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
      camera: [...camera.position.toArray(), ...controls.target.toArray()].map((x) => +x.toFixed(1)),
      shot,
    };
    res.views.push(r);
    log(`  ${r.fps} fps · frame p50 ${r.frameMs.p50} ms p95 ${r.frameMs.p95} worst ${r.frameMs.worst}` +
      (r.gpuMs ? `\n  GPU p50 ${r.gpuMs.p50} ms p95 ${r.gpuMs.p95}` : '\n  GPU timer not available on this device') +
      (r.gpuByKind ? '\n  ' + Object.entries(r.gpuByKind).sort((a, b) => b[1] - a[1]).map(([k, ms]) => `${k} ${ms}`).join(' · ') : '') +
      (r.cpuRenderMs ? `\n  CPU in renderer.render p50 ${r.cpuRenderMs.p50} ms p95 ${r.cpuRenderMs.p95}` : '') +
      (loafTop.length ? '\n  main thread (ms/frame): ' + loafTop.slice(0, 5).map(([k, ms]) => `${k} ${ms}`).join(' · ') : '') +
      (floor ? `\n  raster floor: buildings ${floor.buildings} · detail ${floor.detail} ms` : '') +
      `\n  ${r.draws} draws · ${(r.tris / 1e6).toFixed(2)} M tris · settle ${(settleMs / 1000).toFixed(1)} s`);
  }
  if (ext) { renderer.render = origRender; renderer.renderBufferDirect = origRBD; }
  renderer.render = R0;
  window.__benchResult = res;
  log('\ndone.');
  const bar = document.createElement('div'); bar.style.cssText = 'display:flex;gap:8px;margin-top:8px;white-space:normal';
  const btn = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'background:#7FE7FF;color:#05070A;border:0;border-radius:4px;padding:6px 10px;font:inherit;cursor:pointer'; b.onclick = fn; bar.appendChild(b); };
  btn('Download results', () => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(res)], { type: 'application/json' }));
    a.download = `ilisboa-bench-${res.when.slice(0, 16).replace(/[:T]/g, '-')}.json`; a.click();
  });
  btn('Copy summary', () => navigator.clipboard?.writeText(JSON.stringify({ ...res, views: res.views.map(({ shot, ...x }) => x) }, null, 1)));
  ui.appendChild(bar);
  return res;
}

function gpuName(gl) {
  const d = gl.getExtension('WEBGL_debug_renderer_info');
  return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}
