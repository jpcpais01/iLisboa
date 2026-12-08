// B · the barrage: one layer per beat (0.625 s at 95.7 BPM) over one slow, wide orbit of the city — every sensor and
// engine, swift. Each layer's data is fetched in setup, so a beat only switches what is drawn.
const L = ['traffic', 'transit', 'planes', 'cams', 'sismos', 'padroes', 'gnss', 'atividade', 'apagoes', 'horizonte', 'events', 'temperatura', 'vento'];
const BEAT = 37.5;   // frames
module.exports = {
  frames: 516, prewarm: [0, 0.5, 1], L,
  async setup(page, { sleep, log }) {
    await page.evaluate(() => {
      window.__ops.close(); const S = window.__S; S.inflight = 0; S.busyTo = -1; S.cur = null;
      const f0 = window.fetch.bind(window);
      window.fetch = (...a) => { S.inflight++; const p = f0(...a); p.finally(() => S.inflight--); return p; };
      window.__busy = () => S.inflight > 0 && S.frame <= S.busyTo;
    });
    // pull every layer's data once (and leave all off)
    for (const id of L) { const ok = await page.evaluate((id) => window.__H.layer(id, true), id); log('warm', id, ok); await sleep(6000); await page.evaluate((id) => window.__H.layer(id, false), id); }
    for (const id of ['planes', 'traffic', 'transit', 'events', 'cams']) await page.evaluate((id) => window.__H.layer(id, false), id);
  },
  frame: new Function('i', 'warm', `
    const H = window.__H, S = window.__S, L = ${JSON.stringify(L)}, BEAT = ${BEAT}; S.frame = i;
    const u = H.ease.lin(H.seg(i, 0, 515));
    H.pose(H.lerpPose({ lat: 38.7240, lon: -9.1450, range: 9800, head: 146, tilt: 56, fov: 36 }, { lat: 38.7225, lon: -9.1420, range: 8600, head: 178, tilt: 58, fov: 36 }, u));
    if (warm) return;
    const k = Math.min(L.length - 1, Math.floor(i / BEAT));
    if (S.cur !== k) { if (S.cur != null) H.layer(L[S.cur], false); H.layer(L[k], true); S.cur = k; S.busyTo = i + 4; }
  `),
};
