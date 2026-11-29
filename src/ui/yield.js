// Corner chrome steps aside for anything you're reading. The coords readout and the compass nest float over the map;
// cards, sheets, legends, the layer menu and the chat all open from the same edges, and on a phone they collide.
// Rather than every card knowing about every widget, each widget asks the page what lies under its own footprint
// (document.elementsFromPoint, which only sees things that take taps): if any panel shares that space, the widget
// fades out and lets taps through until the panel is gone. New cards need no wiring at all.
//   yieldToPanels([{ el, mark?, pad?, round? }], { peers })
//     el     the widget whose footprint is tested (it and its subtree are never counted as a panel)
//     mark   the element that gets the .yield class (defaults to el)
//     pad    px the footprint reaches beyond el's box (the compass band round the nest)
//     round  footprint is a circle (sampled on rings) instead of a box (sampled on a grid)
//     peers  selector for other chrome that may touch a widget without counting (wordmark, time slider, …)
// window.__yield() → names of the widgets yielding now (tests).
export function yieldToPanels(items, { peers = '' } = {}) {
  const own = items.map((it) => it.el);
  // map content (labels, pins, measure lines) lives in layers below z 3 that the chrome is meant to float over;
  // a panel is anything at chrome height or above
  const zOf = new Map();
  const layerZ = (e) => {   // the z of the nearest fixed layer holding e (unknown → counts as a panel)
    if (zOf.has(e)) return zOf.get(e);
    const cs = getComputedStyle(e);
    const z = cs.position === 'fixed' ? parseInt(cs.zIndex, 10) || 0 : e.parentElement && e.parentElement !== document.body ? layerZ(e.parentElement) : 3;
    zOf.set(e, z); return z;
  };
  const ignore = (e) => e === document.documentElement || e === document.body || e.tagName === 'CANVAS'
    || own.some((o) => o.contains(e)) || (peers && e.closest(peers)) || layerZ(e) < 3;
  const pts = (it) => {
    const r = it.el.getBoundingClientRect(), p = it.pad || 0;
    if (!r.width) return [];
    const x0 = r.left - p, y0 = r.top - p, w = r.width + 2 * p, h = r.height + 2 * p, out = [];
    if (it.round) {   // centre, then two rings (inner nest, outer band), 8 spokes each
      const cx = x0 + w / 2, cy = y0 + h / 2, R = Math.min(w, h) / 2 - 2;
      out.push([cx, cy]);
      for (const f of [0.55, 0.94]) for (let k = 0; k < 8; k++) out.push([cx + Math.cos(k * Math.PI / 4) * R * f, cy + Math.sin(k * Math.PI / 4) * R * f]);
    } else {          // 5 × 3 grid, 2 px inside the edges so a panel that only touches the box doesn't count
      for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) out.push([x0 + 2 + ((w - 4) * i) / 4, y0 + 2 + ((h - 4) * j) / 2]);
    }
    return out;
  };
  const covered = (it) => pts(it).some(([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
    && document.elementsFromPoint(x, y).some((e) => !ignore(e)));

  const state = items.map(() => false);
  function check() {
    if (document.hidden) return;
    zOf.clear();
    items.forEach((it, i) => {
      const y = covered(it);
      if (y !== state[i]) { state[i] = y; (it.mark || it.el).classList.toggle('yield', y); }
    });
  }
  // ~7 Hz is plenty for cards that animate in over a quarter second, and costs a handful of hit tests
  setInterval(check, 140);
  addEventListener('resize', check);
  check();
  window.__yield = () => { check(); return items.filter((_, i) => state[i]).map((it) => it.el.className.split(' ')[0]); };
}
