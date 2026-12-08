// G3 · build: the Gulf: Hormuz traffic collapsed (IMF PortWatch), conflict surge cells, military ISR orbits
const { goGlobe } = require('./g1-globe.cjs');
module.exports = {
  frames: 240,
  async setup(page, h) { await goGlobe(page, h); await page.evaluate(() => document.querySelector('.gx-stage[data-t="4"]')?.click()); await h.sleep(8000); },
  frame: (i) => {
    const H = window.__H, G = window.__globe, u = H.ease.io(H.seg(i, 0, 239)), D = Math.PI / 180;
    Object.assign(G.pose, { lat: 28.5 - 1.5 * u, lon: 49 + 5 * u, range: 4.2e6 * Math.pow(2.6e6 / 4.2e6, u), head: (10 - 12 * u) * D, tilt: (30 + 6 * u) * D, h: 0 });
  },
  post: () => { const G = window.__globe; if (G.mode === 'globe') { G.bench(); G.intel.layout(true); } },
};
