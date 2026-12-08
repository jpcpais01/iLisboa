// C · a live street camera becomes 3D: hold on the camera's own view (it reads as the picture), then a dolly-zoom swing
// pulls the picture off the lens and lays it on the LiDAR city (fov 7°→34° keeping the castle the same size).
// Embellished (João's OK): the picture is a sharp daytime frame of the castle preset, served in place of the live one.
const fs = require('fs'), path = require('path');
module.exports = {
  frames: 150, prewarm: [0, 0.5, 1],
  async setup(page, { sleep }) {
    const jpg = fs.readFileSync(path.join(__dirname, '../assets/castle.jpg'));
    await page.route('**/api/cameras?frame=*', (r) => r.fulfill({ status: 200, body: jpg, headers: { 'content-type': 'image/jpeg', 'last-modified': 'Tue, 08 Dec 2026 16:34:04 GMT', 'x-frame-age': '2' } }));
    await page.evaluate(() => { window.__ops.close(); window.__dbg.controls.maxPolarAngle = Math.PI * 0.62; });
    for (let k = 0; k < 60; k++) { if (await page.evaluate(() => window.__cams.open('yt-ilovelx'))) break; await sleep(1000); }
    for (let k = 0; k < 120; k++) { const s = await page.evaluate(() => window.__cams.live3d.status); if (s.state === 'live' && s.dets) break; await sleep(1000); }
    console.log('cam', JSON.stringify(await page.evaluate(() => window.__cams.live3d.status)));
    await page.evaluate(() => {
      const L = window.__cams.live3d, pc = L.proj.camera, T = window.__dbg.THREE, S = window.__S;
      const f = new T.Vector3(0, 0, -1).applyQuaternion(pc.quaternion);
      S.D = 890; S.c0 = pc.position.clone(); S.t = pc.position.clone().addScaledVector(f, S.D); S.f0 = Math.min(60, pc.fov * 1.2);
      S.az0 = Math.atan2(S.c0.x - S.t.x, S.c0.z - S.t.z); S.el0 = Math.asin((S.c0.y - S.t.y) / S.D);
    });
  },
  frame: (i) => {
    const H = window.__H, S = window.__S, D = window.__dbg, cam = D.camera; if (!S.t) return;
    const u = H.ease.io5(H.seg(i, 22, 149));
    const t0 = Math.tan((S.f0 * Math.PI) / 360), t1 = Math.tan((34 * Math.PI) / 360), th = t0 * Math.pow(t1 / t0, u);
    const d = (S.D * t0) / th, az = S.az0 - 0.62 * u, el = S.el0 + 0.42 * u;
    cam.fov = (Math.atan(th) * 360) / Math.PI; cam.updateProjectionMatrix();
    cam.position.set(S.t.x + Math.sin(az) * Math.cos(el) * d, S.t.y + Math.sin(el) * d, S.t.z + Math.cos(az) * Math.cos(el) * d);
    D.controls.target.copy(S.t); cam.lookAt(S.t);
  },
};
