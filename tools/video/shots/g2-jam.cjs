// G2 · build: GNSS interference over the Baltic and western Russia (aircraft reporting degraded GPS, live ADS-B)
const { goGlobe } = require('./g1-globe.cjs');
module.exports = {
  frames: 240,
  async setup(page, h) { await goGlobe(page, h); await page.evaluate(() => document.querySelector('.gx-stage[data-t="2"]')?.click()); await h.sleep(8000); },
  frame: (i) => {
    const H = window.__H, G = window.__globe, u = H.ease.io(H.seg(i, 0, 239)), D = Math.PI / 180;
    Object.assign(G.pose, { lat: 56.5 + 1.0 * u, lon: 20 + 4 * u, range: 3.4e6 * Math.pow(2.3e6 / 3.4e6, u), head: (-12 + 14 * u) * D, tilt: (28 + 8 * u) * D, h: 0 });
  },
  post: () => { const G = window.__globe; if (G.mode === 'globe') { G.bench(); G.intel.layout(true); } },
};
