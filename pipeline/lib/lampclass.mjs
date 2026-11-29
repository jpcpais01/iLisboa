// Street-lamp classes: what each lamp in lamps.bin lights, and with what kind of lamp.
//
// One byte per lamp (lampk.bin, same order as lamps.bin):
//   bits 0-3  road class  0 unknown · 1 motorway/trunk · 2 primary · 3 secondary · 4 tertiary · 5 residential ·
//                         6 lane (living street, pedestrian, steps, service) · 7 bridge deck · 8 dark (OSM lit=no)
//   bits 4-5  lamp        0 high-pressure sodium (~2000 K) · 1 warm LED (3000 K) · 2 neutral LED (4000 K)
//
// The class comes from the nearest mapped road. Lisbon's ~75 000 public luminaires (CML) are a mix: whole roads were
// retrofitted to LED in batches (the 2ª Circular entirely, 16 135 more in the 2023 tender), the historic lanes mostly keep
// warm lanterns. So the lamp type is drawn once per road (hash of its OSM id), with the LED share rising with the road's
// importance: major roads first, as the city did. Individual lamps are rarely mapped (Baixa: 658 nodes, 11 with a lamp_type),
// so this is a model, not a survey; a mapped lamp_type wins where there is one.
export const LAMP_CLASS = { motorway: 1, trunk: 1, primary: 2, secondary: 3, tertiary: 4, residential: 5, unclassified: 5, living_street: 6, pedestrian: 6, steps: 6, service: 6 };
const LED_SHARE = [0.5, 0.85, 0.7, 0.6, 0.5, 0.42, 0.3, 0.9, 0];      // by class
const COOL_SHARE = [0.4, 0.8, 0.65, 0.5, 0.35, 0.2, 0.1, 0.8, 0];     // of the LEDs, the share at 4000 K

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 100000) / 100000; };

// lamps: Float32Array (x, up, -y) triples; roads: [{ pts: [[x, y]…], tags, id }]; lampNodes (optional): [{ x, y, tags }]
export function classifyLamps(lamps, roads, lampNodes = []) {
  const n = lamps.length / 3, out = new Uint8Array(n), C = 40, grid = new Map();
  const segs = [];
  for (const r of roads) {
    const k = (r.tags.highway || '').replace('_link', ''), cls = LAMP_CLASS[k]; if (!cls) continue;
    const dark = r.tags.lit === 'no', bridge = r.tags.bridge && r.tags.bridge !== 'no';
    const c = dark ? 8 : bridge && cls <= 4 ? 7 : cls;
    const u = hash(r.id || ''), led = u < LED_SHARE[c], cool = led && hash((r.id || '') + 'k') < COOL_SHARE[c];
    const type = led ? (cool ? 2 : 1) : 0;
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const [ax, ay] = r.pts[i], [bx, by] = r.pts[i + 1], s = segs.length;
      segs.push([ax, ay, bx, by, c, type]);
      const x0 = Math.floor((Math.min(ax, bx) - 30) / C), x1 = Math.floor((Math.max(ax, bx) + 30) / C);
      const y0 = Math.floor((Math.min(ay, by) - 30) / C), y1 = Math.floor((Math.max(ay, by) + 30) / C);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4000) continue;   // (a broken mega-segment: skip)
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) { const key = gx * 100003 + gy; let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(s); }
    }
  }
  const typeOf = (tags) => { const t = `${tags.lamp_type || ''} ${tags['light:colour'] || ''}`.toLowerCase();
    return /sodium|orange|yellow/.test(t) ? 0 : /led|white/.test(t) ? 1 : -1; };
  const ng = new Map(); for (const q of lampNodes) { const tp = typeOf(q.tags); if (tp < 0) continue; const key = Math.round(q.x / 10) * 100003 + Math.round(q.y / 10); ng.set(key, tp); }
  for (let i = 0; i < n; i++) {
    const x = lamps[i * 3], y = -lamps[i * 3 + 2];
    let best = 30 * 30, bc = 0, bt = 0;
    for (const s of grid.get(Math.floor(x / C) * 100003 + Math.floor(y / C)) || []) {
      const [ax, ay, bx, by, c, t] = segs[s], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
      const f = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), ex = ax + f * dx - x, ey = ay + f * dy - y, d = ex * ex + ey * ey;
      if (d < best) { best = d; bc = c; bt = t; }
    }
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) { const m = ng.get((Math.round(x / 10) + ox) * 100003 + Math.round(y / 10) + oy); if (m != null) bt = m === 1 ? Math.max(1, bt) : 0; }
    out[i] = bc | (bt << 4);
  }
  return out;
}
