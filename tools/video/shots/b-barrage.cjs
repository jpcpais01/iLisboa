// B · the barrage: one layer per beat (0.625 s at 95.7 BPM) over one slow, wide orbit of the city — every sensor and
// engine, swift. Layers switch through CORVO's own registry (window.__layer); each one's data is fetched once in setup.
const L = ['traffic', 'transit', 'planes', 'cams', 'atividade', 'padroes', 'sismos', 'gnss', 'engano', 'apagoes', 'orbitas', 'temperatura', 'vento'];
const BEAT = 37.5;   // frames
module.exports = {
  frames: 516, prewarm: [0, 0.5, 1], L,
  async setup(page, { sleep, log }) {
    await page.waitForFunction(() => !!window.__layer, null, { timeout: 60000 });
    await page.evaluate((L) => {
      window.__ops.close(); const S = window.__S; S.inflight = 0; S.busyTo = -1; S.cur = null;
      const f0 = window.fetch.bind(window);
      window.fetch = (...a) => { S.inflight++; const p = f0(...a); p.finally(() => S.inflight--); return p; };
      window.__busy = () => S.inflight > 0 && S.frame <= S.busyTo;
      for (const id of [...L, 'events', 'pessoas']) window.__layer.set(id, false);
    }, L);
    for (const id of L) { await page.evaluate((id) => window.__layer.set(id, true), id); await sleep(5000); const on = await page.evaluate((id) => window.__layer.on(id), id); await page.evaluate((id) => window.__layer.set(id, false), id); log('warm', id, on); await sleep(800); }
    log('left on', JSON.stringify(await page.evaluate(() => window.__layer.ids().filter((i) => window.__layer.on(i)))));
  },
  frame: new Function('i', 'warm', `
    const H = window.__H, S = window.__S, L = ${JSON.stringify(L)}, BEAT = ${BEAT}; S.frame = i;
    const u = H.ease.lin(H.seg(i, 0, 515));
    H.pose(H.lerpPose({ lat: 38.7240, lon: -9.1450, range: 9800, head: 146, tilt: 56, fov: 36 }, { lat: 38.7225, lon: -9.1420, range: 8600, head: 178, tilt: 58, fov: 36 }, u));
    if (warm) return;
    const k = Math.min(L.length - 1, Math.floor(i / BEAT));
    if (S.cur !== k) { if (S.cur != null) window.__layer.set(L[S.cur], false); window.__layer.set(L[k], true); S.cur = k; S.busyTo = i + 2; }
  `),
};
