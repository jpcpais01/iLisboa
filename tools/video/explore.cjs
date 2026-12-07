// Stills of CORVO's features on the live site + frame cost, so the storyboard is cut from what the app really shows.
const { open, settle, shot, sleep, log } = require('./lib.cjs'); const fs = require('fs');
const OUT = process.env.OUT || 'out'; fs.mkdirSync(OUT, { recursive: true });
const res = {};
(async () => {
  const { browser, page, cdp, logs } = await open();
  const S = async (name, wait = 8000) => { await sleep(wait); const s = await settle(page, { max: 60000, quiet: 2 }); await shot(cdp, `${OUT}/${name}.jpg`); log('shot', name, JSON.stringify(s).slice(0, 160)); };
  const ev = (f, a) => page.evaluate(f, a).catch((e) => log('eval', e.message.slice(0, 200)));
  try {
    await S('00-home', 3000);
    // frame cost on the virtual clock
    const t = await page.evaluate(async () => { window.__vc.freeze(); for (let k = 0; k < 50 && !window.__vc.pending(); k++) await new Promise((r) => setTimeout(r, 0)); const o = []; for (let i = 0; i < 6; i++) { const a = performance.now(); window.__vc.step(); o.push(0); } window.__vc.thaw(); return o; });
    const t0 = Date.now(); await page.evaluate(() => { window.__vc.freeze(); }); await sleep(500);
    const ts = []; for (let i = 0; i < 6; i++) { const a = Date.now(); await page.evaluate(() => window.__vc.step()); const b = Date.now(); await shot(cdp, `${OUT}/vf${i}.jpg`); ts.push([b - a, Date.now() - b]); }
    await page.evaluate(() => window.__vc.thaw());
    res.frameMs = ts; log('frame ms [step, shot]', JSON.stringify(ts));
    for (const st of ['watch', 'alerts', 'analysis', 'brief', 'dossier']) { await ev((s) => window.__ops.open(s), st); await S('10-stage-' + st, 2500); }
    await ev(() => window.__ops.open('watch'));
    const L = ['pessoas', 'traffic', 'planes', 'padroes', 'engano', 'intencao', 'atividade', 'cascata', 'apagoes', 'solo', 'horizonte', 'orbitas', 'gnss'];
    for (const id of L) {
      await ev(() => window.__ops.open('watch'));
      const ok = await ev((id) => { const b = document.querySelector(`[data-l="${id}"]`); if (!b) return false; b.click(); return true; }, id);
      if (!ok) { log('no chip', id); continue; }
      await S('20-layer-' + id, 15000);
      await ev((id) => document.querySelector(`[data-l="${id}"]`)?.click(), id);
    }
    await ev(() => window.__ops.open('analysis'));
    for (const id of ['infra', 'resiliencia', 'linha-vista', 'replay', 'alcance', 'cenario', 'emergencia']) {
      await ev(() => window.__ops.open('analysis'));
      const ok = await ev((id) => { const b = document.querySelector(`[data-l="${id}"]`); if (!b) return false; b.click(); return true; }, id);
      if (!ok) { log('no tool', id); continue; }
      await S('30-tool-' + id, 15000);
      if (id === 'infra') { await ev(() => { const s = window.__infra; return s && s.sim && s.sim.askTools && 1; }); }
      await ev((id) => { document.querySelector(`[data-l="${id}"]`)?.click(); }, id);
    }
    // a strike (test alert)
    await ev(() => window.__ops.strike()); await S('40-strike', 1500); await S('41-strike-after', 4000);
    // cameras
    await ev(() => window.__ops.close?.());
    await ev(() => window.__cams.open('yt-ilovelx')); await S('50-cam-open', 40000);
    await ev(() => window.__cams.live3d?.viewFrom()); await S('51-cam-from', 20000);
    res.cam = await ev(() => ({ status: window.__cams.live3d?.status }));
    // analyst
    await ev(() => window.__alf?.ask?.('What is the most important thing happening in the city right now?')); await S('60-analyst', 45000);
    // globe
    await ev(() => window.__globe.toGlobe()); await S('70-globe-out', 20000);
    for (const k of ['1', '2', '3', '4', '5']) { await page.keyboard.press(k); await S('71-globe-stage' + k, 12000); }
    res.globe = await ev(() => window.__globe.stats());
  } catch (e) { log('ERR', e.message); }
  res.logs = logs.slice(0, 80);
  fs.writeFileSync(`${OUT}/explore.json`, JSON.stringify(res, null, 1));
  await browser.close();
})();
