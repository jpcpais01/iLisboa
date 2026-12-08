// A · air intent: live aircraft over the city with the intent engine's projected paths (+1/+5/+10 min ticks) and the
// deception checks running on every track. Wide look along the runway 03 approach (arrivals cross the river and the city).
module.exports = {
  frames: 150, prewarm: [0, 0.5, 1],
  async setup(page, { sleep }) {
    await page.evaluate(() => { window.__ops.close(); window.__H.layer('planes', true); window.__H.layer('intencao', true); window.__ops.close(); });
    await sleep(15000);
    // fold the intent theatre to its bar: the shot is the 3D city with the projected paths
    await page.evaluate(() => { for (const b of document.querySelectorAll('.smt-panel:not([hidden]):not(.cx-min) .cx-min-b')) b.click(); });
    await sleep(1500);
  },
  frame: (i) => {
    const H = window.__H, u = H.ease.io(H.seg(i, 0, 149));
    H.pose(H.lerpPose({ lat: 38.745, lon: -9.146, range: 9000, head: 200, tilt: 66, fov: 38 }, { lat: 38.750, lon: -9.143, range: 7200, head: 214, tilt: 69, fov: 38 }, u));
  },
};
