// J · line of sight: an observer on the castle's tower; everything it can see within 2 km lights up as the reveal sweeps out
module.exports = {
  frames: 210,
  async setup(page, { sleep }) { await page.evaluate(() => window.__ops.close()); },
  frame: (i, warm) => {
    const H = window.__H, u = H.ease.io(H.seg(i, 0, 209));
    H.pose(H.lerpPose({ lat: 38.7105, lon: -9.1330, range: 2600, head: 240, tilt: 58, fov: 34 }, { lat: 38.7110, lon: -9.1345, range: 2100, head: 262, tilt: 62, fov: 34 }, u));
    if (warm) return;
    if (i === 20) { const [x, z] = H.ll(38.71390, -9.13340); window.__sight.place(x, -z, 25, { R: 2000, mode: 'pano' }); }
  },
};
