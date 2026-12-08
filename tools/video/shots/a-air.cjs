// A · air intent: live aircraft over the city with the intent engine's projected paths (+1/+5/+10 min ticks) and the
// deception checks running on every track. Wide look along the runway 03 approach (arrivals cross the river and the city).
module.exports = {
  frames: 150, prewarm: [0, 0.5, 1],
  async setup(page, { sleep }) {
    await page.evaluate(() => { window.__ops.close(); window.__H.layer('planes', true); window.__H.layer('intencao', true); window.__H.layer('engano', true); window.__ops.close(); });
    await sleep(15000);
  },
  frame: (i) => {
    const H = window.__H, u = H.ease.io(H.seg(i, 0, 149));
    H.pose(H.lerpPose({ lat: 38.735, lon: -9.150, range: 15000, head: 205, tilt: 64, fov: 36 }, { lat: 38.742, lon: -9.146, range: 11500, head: 222, tilt: 67, fov: 36 }, u));
  },
};
