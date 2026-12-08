// O · overhead: every imaging satellite that can see the city now, hung in the 3D sky at its true azimuth/elevation with
// its arc; the theatre panel shows ground tracks and swaths. Camera low, looking up over the rooftops.
module.exports = {
  frames: 150, prewarm: [0, 0.5, 1],
  async setup(page, { sleep }) {
    await page.evaluate(() => { window.__ops.close(); window.__dbg.controls.maxPolarAngle = Math.PI * 0.62; window.__H.layer('orbitas', true); });
    await sleep(15000);
  },
  frame: (i) => {
    const H = window.__H, u = H.ease.io(H.seg(i, 0, 149));
    H.pose(H.lerpPose({ lat: 38.7125, lon: -9.1385, h: 900, range: 2600, head: 160, tilt: 98, fov: 58 }, { lat: 38.7125, lon: -9.1385, h: 900, range: 2600, head: 196, tilt: 101, fov: 58 }, u));
  },
};
