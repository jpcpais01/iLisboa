// G1 · calm: the Earth from deep space at night, slow drift and push (CORVO's world view, TÁT look, night lights)
const goGlobe = async (page, { sleep, settle, log }) => {
  await page.evaluate(() => { window.__ops.close(); window.__globe.toGlobe(); });
  await page.waitForFunction(() => window.__globe.mode === 'globe', null, { timeout: 300000, polling: 500 });
  await sleep(1500); log('globe up');
};
module.exports = {
  frames: 480,
  goGlobe,
  async setup(page, h) { await goGlobe(page, h); await page.evaluate(() => { const p = document.querySelector('.gx-panel'); if (p) p.classList.add('closed'); }); },
  frame: (i, warm) => {
    const H = window.__H, G = window.__globe, u = H.ease.io(H.seg(i, 0, 479)), D = Math.PI / 180;
    Object.assign(G.pose, { lat: 31 + 6 * u, lon: -14 + 10 * u, range: 2.3e7 * Math.pow(0.9e7 / 2.3e7, u), head: (-8 + 6 * u) * D, tilt: 0, h: 0 });
  },
  post: () => { const G = window.__globe; if (G.mode === 'globe') { G.bench(); G.intel.layout(true); } },
};
