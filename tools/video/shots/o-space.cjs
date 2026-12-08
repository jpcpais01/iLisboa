// O · space: the globe's stage VI — every active satellite (≈17k, SGP4 in a worker), Starlink shells, the GEO belt; a slow
// push in from beyond geostationary orbit.
const { goGlobe } = require('./g1-globe.cjs');
module.exports = {
  frames: 150, prewarm: [0, 1],
  async setup(page, h) {
    await goGlobe(page, h);
    await page.evaluate(() => document.querySelector('.gx-stage[data-t="6"]')?.click());
    await h.sleep(20000);
  },
  frame: (i) => {
    const H = window.__H, G = window.__globe, u = H.ease.io(H.seg(i, 0, 149)), D = Math.PI / 180;
    Object.assign(G.pose, { lat: 24 + 8 * u, lon: -38 + 14 * u, range: 7.2e7 * Math.pow(3.4e7 / 7.2e7, u), head: (-6 + 4 * u) * D, tilt: 0, h: 0 });
  },
  post: () => { const G = window.__globe; if (G.mode === 'globe') { G.bench(); G.intel.layout(true); } },
};
