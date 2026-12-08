// G4 · build → drop: from orbit over Iberia, the globe's own flight down into the city (seamless globe → city passage)
const { goGlobe } = require('./g1-globe.cjs');
const LAND = { lat: 38.7205, lon: -9.1390, h: 40, range: 3400, head: 172 * Math.PI / 180, tilt: 62 * Math.PI / 180 };
module.exports = {
  frames: 330,
  prewarm: [0],
  async setup(page, h) {
    // the landing view must be streamed in before the flight (the passage snaps the city frame it lands on)
    await page.evaluate((L) => { window.__ops.close(); window.__H.pose({ lat: L.lat, lon: L.lon, h: L.h, range: L.range, head: L.head * 180 / Math.PI, tilt: L.tilt * 180 / Math.PI, fov: 32 }); }, LAND);
    await h.sleep(2000); await h.settle(page, { max: 180000 });
    await goGlobe(page, h);
    await page.evaluate(() => { const p = document.querySelector('.gx-panel'); if (p) p.classList.add('closed'); });
  },
  frame: (i, warm) => {
    const H = window.__H, G = window.__globe, D = Math.PI / 180, S = window.__S;
    const L = { lat: 38.7205, lon: -9.1390, h: 40, range: 3400, head: 172 * D, tilt: 62 * D };
    if (i < 150 || warm) {   // glide in over Iberia, high
      const u = H.ease.io(H.seg(i, 0, 150));
      Object.assign(G.pose, { lat: 44 - 4.5 * u, lon: -2 - 6 * u, range: 6.5e6 * Math.pow(1.6e6 / 6.5e6, u), head: 0, tilt: 0, h: 0 });
      return;
    }
    if (!S.in) { S.in = true; G.toCity({ ...L }); }
  },
  post: (i) => { const G = window.__globe, S = window.__S; if (G.mode === 'globe') { G.bench(); G.intel.layout(true); } if (S.in && i >= 0 && G.mode !== S.m) { S.m = G.mode; console.warn('MODE', i, G.mode); } },
};
