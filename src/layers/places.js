// "Nomes": place names over the map, from the whole country down to the street, the way a printed map would set them.
// Data: public/layers/places.json + public/layers/streets/<cell>.json (pipeline/places/build.mjs, OSM + CAOP via OSM).
// Every label carries its own range of camera distances (farthest r, nearest m) and an importance; here they are only
// projected, ranked and set without collisions, ten times a second while the view moves. Names fade in and out (CSS),
// follow the Earth's curve and the city's own ground, street names lie along their street, and names a building hides at
// street level step aside. Costs nothing until switched on.
import * as THREE from 'three';

const STREET_R = [2600, 2100, 1700, 1250, 850, 620, 400];   // camera distance (m) to which each street class keeps its name
const STREET_P = [29, 27.5, 26, 24.5, 23, 21.5, 20];
const R_EARTH = 6371000;
const UI = '.hud, .dock, body > .sun, .alf, .map-card:not([hidden]), .st-card:not([hidden]), #attrib';
// type set per kind: [font, letter-spacing em, uppercase] (sizes in px; keep in step with style.css .pn-*)
const F = {
  cap: ['italic 700 28px', 0, 0], city: ['italic 650 20px', 0, 0], city2: ['italic 650 17px', 0, 0], town: ['italic 600 15px', 0, 0],
  vil: ['600 12.5px', 0, 0], ham: ['500 11px', 0, 0], loc: ['500 11px', 0, 0],
  sub: ['650 11.5px', 0.16, 1], qua: ['600 10.5px', 0.14, 1], nbh: ['600 10px', 0.12, 1], frg: ['600 10px', 0.26, 1], mun: ['650 13px', 0.32, 1], reg: ['600 12px', 0.4, 1],
  sq: ['italic 600 13px', 0, 0], park: ['italic 500 13px', 0.02, 0], water: ['italic 500 14px', 0.08, 0], sea: ['italic 500 22px', 0.35, 0],
  beach: ['italic 500 12px', 0.02, 0], cape: ['italic 600 13px', 0, 0], bay: ['italic 500 14px', 0.08, 0], isl: ['italic 600 13px', 0, 0],
  peak: ['600 11px', 0, 0], ref: ['700 10.5px', 0.02, 0], st0: ['600 12px', 0.01, 0], st: ['500 11px', 0.01, 0],
};
const SERIF = new Set(['cap', 'city', 'city2', 'town', 'sq', 'park', 'water', 'sea', 'beach', 'cape', 'bay', 'isl']);
const fam = (k) => (SERIF.has(k) ? "'Lisboa Display', Georgia, serif" : 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif');

export function createPlaces({ camera, canvas, ground, curve = () => 0, bounds, mobile, invalidate = () => {} }) {
  const root = document.createElement('div'); root.className = 'placenames'; root.hidden = true; document.body.appendChild(root);
  const ctx = document.createElement('canvas').getContext('2d');
  let on = false, loaded = null, all = [], stIndex = null, cellSize = 2000, fontsOk = false;
  const cells = new Map();   // street cell key → { state: 0 loading | 1 ready, labels }
  const live = new Set();    // labels with an element (shown or fading out)
  const v = new THREE.Vector3(), v2 = new THREE.Vector3(), lastM = new THREE.Matrix4();
  let stats = null, lastSel = 0, dirty = true, groundVer = -1, settled = false;
  const CAP = mobile ? 46 : 110, PAD = mobile ? 5 : 7;

  const measure = (l) => {
    const [font, ls, up] = F[l.f];
    ctx.font = `${font} ${fam(l.f)}`;
    const t = up ? l.n.toUpperCase() : l.n, px = parseFloat(/(\d+(\.\d+)?)px/.exec(font)[1]);
    l.w = ctx.measureText(t).width + ls * px * t.length + (l.k === 'ref' ? 12 : l.k === 'peak' ? 14 : 0);
    l.h = px * (l.ele ? 2.1 : 1.25) + (l.k === 'ref' ? 5 : 0);
  };
  const styleOf = (k, p) => (k === 'city' && p < 88 ? 'city2' : k === 'st' ? 'st' : k);
  const mk = (a) => {
    const [n, k, x, y, e, r, m, p, ang, ele] = a;
    const l = { n, k, f: styleOf(k, p), x, y, e, r, m, p, a: ang, ele, el: null, on: false, z: e, gv: -1 };
    measure(l); return l;
  };

  async function load() {
    if (loaded) return loaded;
    loaded = (async () => {
      const [pl, si] = await Promise.all([fetch('/layers/places.json').then((r) => r.json()), fetch('/layers/streets/index.json').then((r) => r.json()).catch(() => null)]);
      all = pl.map(mk);
      if (si) { stIndex = new Set(si.cells); cellSize = si.cell; }
      document.fonts?.ready.then(() => { fontsOk = true; for (const l of all) measure(l); for (const c of cells.values()) for (const l of c.labels || []) measure(l); dirty = true; invalidate(); });
      dirty = true; invalidate();
    })().catch((e) => { console.warn('places', e); loaded = null; });
    return loaded;
  }

  // street cells within reach of the camera's ground point (only from low enough to read a street name)
  function streets(camX, camY, hAbove) {
    if (!stIndex) return;
    const want = new Set();
    if (hAbove < 2600) {
      const R = 2400, i0 = Math.floor((camX - R) / cellSize), i1 = Math.floor((camX + R) / cellSize), j0 = Math.floor((camY - R) / cellSize), j1 = Math.floor((camY + R) / cellSize);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = `${i}_${j}`; if (stIndex.has(k)) want.add(k); }
    }
    for (const k of want) if (!cells.has(k)) {
      const c = { state: 0, labels: [] }; cells.set(k, c);
      fetch(`/layers/streets/${k}.json`).then((r) => r.json()).then(({ n, a }) => {
        c.labels = a.map(([ni, x, y, ang, len, cls]) => {
          const l = { n: n[ni], k: 'st', f: cls <= 1 ? 'st0' : 'st', x, y, e: 0, r: STREET_R[cls], m: 0, p: STREET_P[cls] + Math.min(2, len / 200), a: ang, len, el: null, on: false, z: 0, gv: -1 };
          measure(l); return l;
        });
        c.state = 1; dirty = true; invalidate();
      }).catch(() => cells.delete(k));
    }
    for (const [k, c] of cells) if (!want.has(k) && c.state === 1) {   // keep a ring of cells; drop the rest (and their elements)
      const [i, j] = k.split('_').map(Number), cx = (i + 0.5) * cellSize, cy = (j + 0.5) * cellSize;
      if (Math.hypot(cx - camX, cy - camY) > 5000 || hAbove > 4000) { for (const l of c.labels) drop(l); cells.delete(k); }
    }
  }

  const inCity = (x, y) => bounds && x > bounds.minX && x < bounds.maxX && y > bounds.minY && y < bounds.maxY;
  function heightOf(l) {
    if (l.gv === ground?.version) return l.z;
    l.gv = ground?.version;
    const g = ground && inCity(l.x, l.y) ? ground.at(l.x, l.y) : 0;
    l.z = g !== 0 ? g : l.e;
    return l.z;
  }

  const sx = (p, w) => ((p.x + 1) / 2) * w, sy = (p, h) => ((1 - p.y) / 2) * h;
  // world position of a label: its ground, dropped onto the Earth's curve past the city, lifted a little over the street
  const place = (l, out) => out.set(l.x, heightOf(l) - curve(l.x, l.y) + (l.k === 'st' ? 2.5 : l.k === 'peak' ? 25 : 6), -l.y);

  // a name at street level hidden behind a building steps aside: march the sight line over the roof grid
  // (tested from a point ~12 m over the street: a narrow street's floor is always behind its own façades from above, but its
  // name, like a sign, reads as long as the gap between the roofs is in view)
  function hidden(l, P, cam) {
    if (!ground?.roofAt) return false;
    const py = P.y + 12;
    let n = 0;
    for (let i = 1; i < 12; i++) {
      const t = i / 12, x = P.x + (cam.x - P.x) * t, z = py + (cam.y - py) * t, y = -(P.z + (cam.z - P.z) * t);
      if (ground.roofAt(x, y) > z + 2 && ++n >= 2) return true;
    }
    return false;
  }

  function select(now) {
    lastSel = now; dirty = false;
    const W = canvas.clientWidth, H = canvas.clientHeight, cp = camera.position;
    const camX = cp.x, camY = -cp.z, gz = ground && inCity(camX, camY) ? ground.at(camX, camY) : 0, hAbove = cp.y + curve(camX, camY) - gz;
    streets(camX, camY, hAbove);
    const f = H / (2 * Math.tan((camera.fov * Math.PI) / 360)), K = THREE.MathUtils.clamp(f / 820, 0.62, 1.45);
    const horizon = Math.sqrt(2 * R_EARTH * Math.max(10, cp.y + curve(camX, camY))) * 1.08 + 4000;
    const cand = [];
    const consider = (l) => {
      const dxy = Math.hypot(l.x - camX, l.y - camY);
      if (dxy > horizon || dxy > l.r * K * 1.02) return;
      place(l, v);
      const D = v.distanceTo(cp);
      if (D > l.r * K || D < l.m * K) return;
      v.project(camera);
      if (v.z >= 1 || Math.abs(v.x) > 1.08 || Math.abs(v.y) > 1.08) return;
      const fade = Math.min(1, (l.r * K - D) / (0.22 * l.r * K), l.m ? (D - l.m * K) / (0.35 * l.m * K) : 1);
      cand.push({ l, D, X: sx(v, W), Y: sy(v, H), fade, s: l.p + (l.on ? 2.5 : 0) - 1.5 * Math.log10(Math.max(D, 30) / Math.max(l.r * K, 1)) * (l.k === 'st' ? 1 : 0.4) });
    };
    for (const l of all) consider(l);
    for (const c of cells.values()) for (const l of c.labels) consider(l);
    cand.sort((a, b) => b.s - a.s);

    // the HUD, the dock, the slider and cards are obstacles too: no name hides under them
    const boxes = [], keep = new Set(), low = hAbove < 260;
    const st = (stats = { cand: cand.length, short: 0, edge: 0, hit: 0, hidden: 0, hAbove: Math.round(hAbove), K: +K.toFixed(2) });
    for (const el of document.querySelectorAll(UI)) { const r = el.getBoundingClientRect(); if (r.width && r.height) boxes.push([r.left - 4, r.top - 4, r.right + 4, r.bottom + 4]); }
    const hit = (x0, y0, x1, y1) => { for (const b of boxes) if (x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1]) return true; return false; };
    for (const c of cand) {
      if (keep.size >= CAP) break;
      const l = c.l;
      let w = l.w, h = l.h, ang = 0;
      if (l.k === 'st' || l.a != null) {
        const sp = streetScreen(l, W, H);
        if (!sp) continue;
        if (l.k === 'st' && sp.len < w + 10) { st.short++; continue; }   // the street, as drawn, is shorter than its name
        ang = sp.ang;
      }
      const cs = Math.abs(Math.cos(ang)), sn = Math.abs(Math.sin(ang)), bw = w * cs + h * sn, bh = w * sn + h * cs;
      const x0 = c.X - bw / 2 - PAD, y0 = c.Y - bh / 2 - PAD * 0.6, x1 = c.X + bw / 2 + PAD, y1 = c.Y + bh / 2 + PAD * 0.6;
      if (x0 < 2 || y0 < 2 || x1 > W - 2 || y1 > H - 2) { st.edge++; continue; }
      if (hit(x0, y0, x1, y1)) { st.hit++; continue; }
      if (low && c.D < 1400 && (l.k === 'st' || l.k === 'sq' || l.k === 'nbh' || l.k === 'loc') && hidden(l, place(l, v2), cp)) { st.hidden++; continue; }
      boxes.push([x0, y0, x1, y1]); keep.add(l);
      l.fade = c.fade; l.ang = ang;
    }
    for (const l of live) if (!keep.has(l)) hide(l);
    for (const l of keep) show(l);
  }

  // a street label's direction on screen, folded so text never reads upside down
  function streetScreen(l, W, H) {
    const a = (l.a * Math.PI) / 180, half = l.k === 'st' ? Math.max(8, (l.len || 60) / 2) : 400;
    place(l, v); const z0 = v.y;
    v.set(l.x - Math.cos(a) * half, z0, -(l.y - Math.sin(a) * half)).project(camera);
    v2.set(l.x + Math.cos(a) * half, z0, -(l.y + Math.sin(a) * half)).project(camera);
    if (v.z >= 1 || v2.z >= 1) return null;
    const dx = sx(v2, W) - sx(v, W), dy = sy(v2, H) - sy(v, H);
    let ang = Math.atan2(dy, dx);
    if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
    return { len: Math.hypot(dx, dy), ang };
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function show(l) {
    if (!l.el) {
      const el = document.createElement('div');
      el.className = `pn pn-${l.f}${l.k === 'ref' ? (/^A\d/.test(l.n) ? ' pn-refA' : ' pn-refN') : ''}`;
      el.innerHTML = l.k === 'peak' ? `<b>▲ ${esc(l.n)}</b>${l.ele ? `<i>${l.ele} m</i>` : ''}` : `<b>${esc(l.n)}</b>`;
      root.appendChild(el); l.el = el; live.add(l);
      position(l);
      requestAnimationFrame(() => l.el && l.on && l.el.classList.add('on'));
    } else if (!l.on) l.el.classList.add('on');
    clearTimeout(l.t); l.on = true;
    l.el.style.setProperty('--o', l.fade.toFixed(2));
  }
  function hide(l) {
    if (!l.on) return;
    l.on = false; l.el.classList.remove('on');
    clearTimeout(l.t); l.t = setTimeout(() => drop(l), 450);
  }
  function drop(l) { clearTimeout(l.t); l.el?.remove(); l.el = null; l.on = false; live.delete(l); }

  function position(l) {
    const W = canvas.clientWidth, H = canvas.clientHeight;
    let rot = l.ang || 0;
    if (l.k === 'st' || l.a != null) { const sp = streetScreen(l, W, H); if (sp) rot = l.ang = sp.ang; }
    place(l, v).project(camera);
    if (v.z >= 1) { l.el.style.visibility = 'hidden'; return; }
    l.el.style.visibility = '';
    l.el.style.transform = `translate(${sx(v, W).toFixed(1)}px, ${sy(v, H).toFixed(1)}px) translate(-50%, -50%)${rot ? ` rotate(${((rot * 180) / Math.PI).toFixed(1)}deg)` : ''}`;
  }

  return {
    set(v_) {
      on = !!v_; root.hidden = !on;
      if (on) { load(); dirty = true; } else { for (const l of [...live]) drop(l); }
      invalidate();
    },
    status: () => (on ? (all.length ? '' : 'a carregar…') : ''),
    update(now) {
      if (!on || !all.length) return;
      camera.updateMatrixWorld();
      const moved = !lastM.equals(camera.matrixWorld);
      if (moved) { lastM.copy(camera.matrixWorld); settled = false; for (const l of live) position(l); }
      if (ground && ground.version !== groundVer) { groundVer = ground.version; dirty = true; }
      // re-rank ten times a second while the view moves, and once more as it comes to rest
      if (dirty || (moved && now - lastSel > 90) || (!moved && !settled && now - lastSel > 120)) { select(now); if (!moved) settled = true; }
    },
    get count() { return live.size; },
    get stats() { return stats; },
    get fontsOk() { return fontsOk; },
  };
}
