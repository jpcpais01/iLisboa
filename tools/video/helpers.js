// In-page helpers for shots (injected after the city is ready): camera poses, easing, clicks, scripted timing.
(() => {
  const D = window.__dbg, THREE = D.THREE, cam = D.camera, ctl = D.controls;
  const O = { lat: 38.71375, lon: -9.13975 }, p = (O.lat * Math.PI) / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p), mLon = 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p);
  const H = {
    ll: (lat, lon) => [(lon - O.lon) * mLon, -(lat - O.lat) * mLat],
    // Google-Earth-like pose: target lat/lon (+h m), range m, heading° (0 = looking north), tilt° (0 = straight down), fov
    pose(q) {
      const [tx, tz] = H.ll(q.lat, q.lon), hr = (q.head * Math.PI) / 180, tr = (q.tilt * Math.PI) / 180, ty = q.h || 0;
      ctl.target.set(tx, ty, tz);
      cam.position.set(tx - Math.sin(hr) * Math.sin(tr) * q.range, ty + Math.cos(tr) * q.range, tz + Math.cos(hr) * Math.sin(tr) * q.range);
      if (q.fov && Math.abs(cam.fov - q.fov) > 1e-6) { cam.fov = q.fov; cam.updateProjectionMatrix(); }
      cam.lookAt(ctl.target);
    },
    get(){ const t = ctl.target, c = cam.position, d = c.clone().sub(t), r = d.length(); return { lat: O.lat - t.z / mLat, lon: O.lon + t.x / mLon, h: t.y, range: r, head: Math.atan2(-d.x, d.z) * 180 / Math.PI, tilt: Math.acos(d.y / r) * 180 / Math.PI, fov: cam.fov }; },
    lerpPose(a, b, u) { const o = {}; for (const k of Object.keys(a)) { if (k === 'range') o[k] = a[k] * Math.pow(b[k] / a[k], u); else if (k === 'head') { let d = b.head - a.head; d = ((d + 540) % 360) - 180; o[k] = a.head + d * u; } else o[k] = a[k] + ((b[k] ?? a[k]) - a[k]) * u; } return o; },
    ease: { lin: (u) => u, io: (u) => u * u * (3 - 2 * u), io5: (u) => u * u * u * (u * (u * 6 - 15) + 10), out: (u) => 1 - (1 - u) ** 3, in: (u) => u * u * u, outq: (u) => 1 - (1 - u) ** 2 },
    clamp: (u) => Math.max(0, Math.min(1, u)),
    seg: (i, a, b) => Math.max(0, Math.min(1, (i - a) / (b - a))),
    click(sel) { const e = document.querySelector(sel); if (e) e.click(); return !!e; },
    css(txt) { const s = document.createElement('style'); s.textContent = txt; document.head.appendChild(s); return s; },
    // a layer on/off through the console itself (the chip in Watch, or the instrument in Analysis); the panel closes after
    layer(id, on = true, keep = false) {
      for (const st of ['watch', 'analysis']) {
        window.__ops.open(st);
        const b = document.querySelector(`[data-l="${id}"]`);
        if (b) { const is = b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true'; if (is !== on) b.click(); if (!keep) window.__ops.close(); return true; }
      }
      if (!keep) window.__ops.close(); return false;
    },
    once: new Set(),
    at(i, f, key) { if (!H.once.has(key)) { H.once.add(key); try { f(); } catch (e) { console.error('at', key, e); } } },
  };
  window.__H = H;
})();
