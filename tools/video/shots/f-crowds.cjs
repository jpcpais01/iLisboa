// F · crowds: where people are right now, cell by cell (156 m), draped on the city; low orbit over Baixa / Rossio
module.exports = {
  frames: 210,
  async setup(page, { sleep }) { await page.evaluate(() => window.__H.layer('pessoas', true)); await sleep(4000); },
  frame: (i) => {
    const H = window.__H, u = H.ease.io(H.seg(i, 0, 209));
    H.pose(H.lerpPose({ lat: 38.7125, lon: -9.1390, range: 2300, head: 330, tilt: 60, fov: 34 }, { lat: 38.7135, lon: -9.1385, range: 1750, head: 2, tilt: 64, fov: 34 }, u));
  },
};
