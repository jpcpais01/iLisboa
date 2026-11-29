// A synthetic Lisbon for testing the collector offline (SIM=days node pipeline/pattern/collector.mjs): the same feed
// shapes as the real APIs, with a weekly rhythm (rush hours on working days, quiet Sundays), day-to-day and
// place-to-place noise, and a few planted events. Known events let the plumbing be checked end to end; the real
// verdict comes from the backtest on archived real days (TEST.md).
import { fwd } from '../../api/_lib/geo.js';
import { lisbon } from './model.mjs';

let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const poisson = (m) => { let n = 0, p = Math.exp(-m), s = p, u = rnd(); while (u > s && n < 500) { n++; p *= m / n; s += p; } return n; };
const bump = (h, c, w) => Math.exp(-(((h - c) / w) ** 2));

const LUZ = fwd(38.7527, -9.1847), LIS = fwd(38.7742, -9.1342), HSM = fwd(38.7486, -9.1606);
// planted events (day index from the first simulated day, local hours)
export const PLANTED = [
  { id: 'match-luz', day: 8, h0: 18, h1: 20.5, kind: 'tr', x: LUZ[0], y: LUZ[1], r: 1500, f: 0.55, note: 'jogo no Estádio da Luz: trânsito lento + helicóptero' },
  { id: 'heli-luz', day: 8, h0: 18.5, h1: 20.5, kind: 'lo', x: LUZ[0], y: LUZ[1] },
  { id: 'strike-carris', day: 9, h0: 6, h1: 12, kind: 'op', op: 'c', f: 0.3, note: 'greve parcial da Carris' },
  { id: 'closure', day: 10, h0: 10, h1: 11.5, kind: 'tr', x: 2500, y: 4500, r: 900, f: 0.5, note: 'acidente / corte de via' },
  { id: 'runway', day: 11, h0: 14, h1: 14.75, kind: 'ap', f: 0, note: 'pista fechada 45 min' },
];

export function createSim(clock, { sched } = {}) {
  const t0 = clock(), dayOf = (t) => Math.floor((t - t0) / 86400);
  const active = (t, kind) => { const L = lisbon(t), d = dayOf(t), h = L.h + L.mi / 60; return PLANTED.filter((p) => p.kind === kind && p.day === d && h >= p.h0 && h < p.h1); };
  const dayNoise = new Map(), cellNoise = new Map();
  const dn = (t) => { const d = dayOf(t); if (!dayNoise.has(d)) dayNoise.set(d, 1 + 0.04 * gauss()); return dayNoise.get(d); };
  const cells = [];
  for (let x = -10000; x < 8000; x += 1000) for (let y = -3000; y < 9000; y += 1000) if (rnd() < 0.7) cells.push({ x: x + 500, y: y + 500, busy: 0.4 + 0.6 * rnd(), k: `${x},${y}` });
  function rush(L) {
    const h = L.h + L.mi / 60;
    if (L.dtype === 0) return 0.38 * bump(h, 8.6, 1.2) + 0.42 * bump(h, 18.6, 1.5) + 0.12 * bump(h, 13, 2);
    if (L.dtype === 1) return 0.18 * bump(h, 13, 3) + 0.1 * bump(h, 20, 2);
    return 0.08 * bump(h, 17, 3);
  }
  // buses: per line, vehicles ≈ 85 % of the timetable inside the box, each moving at a speed that dips in rush hour
  const fleet = new Map();   // id → { line, op, x, y, ang }
  return {
    traffic: async () => {
      const t = clock(), L = lisbon(t), R = rush(L), segs = [];
      for (const c of cells) {
        let ar = cellNoise.get(c.k) || 0; ar = 0.8 * ar + 0.03 * gauss(); cellNoise.set(c.k, ar);
        let lvl = Math.min(1, Math.max(0.05, (1 - R * c.busy) * dn(t) - 0.08 + ar));
        for (const p of active(t, 'tr')) if (Math.hypot(c.x - p.x, c.y - p.y) < p.r) lvl *= p.f;
        segs.push([Math.round(lvl * 100), 1, c.x - 400, c.y, c.x + 400, c.y]);
      }
      return { source: 'sim', t, segs };
    },
    transit: async () => {
      const t = clock(), L = lisbon(t), R = rush(L), v = [];
      const want = new Map();
      if (sched) for (const [key, n] of sched(L.date, L.slot)) {
        let m = 0.85 * n; const op = key.split(':')[1];
        for (const p of active(t, 'op')) if (p.op === op) m *= p.f;
        want.set(key, m);
      }
      // keep a stable fleet per line: add or retire vehicles towards the wanted count
      const per = new Map(); for (const [id, b] of fleet) (per.get(b.key) || per.set(b.key, []).get(b.key)).push(id);
      for (const [key, m] of want) {
        const ids = per.get(key) || [], n = Math.round(m + 0.3 * gauss() * Math.sqrt(m));
        for (let i = ids.length; i < n; i++) fleet.set(`${key}#${t}#${i}`, { key, x: -9000 + 16000 * rnd(), y: -2000 + 10000 * rnd(), ang: rnd() * 6.28 });
        for (let i = n; i < ids.length; i++) fleet.delete(ids[i]);
      }
      for (const [id, b] of fleet) {
        if (!want.has(b.key)) { fleet.delete(id); continue; }
        const sp = Math.max(1, 5.2 * (1 - 0.55 * R) + 0.6 * gauss());
        b.x += Math.cos(b.ang) * sp * 60; b.y += Math.sin(b.ang) * sp * 60;
        if (Math.abs(b.x) > 11000 || b.y < -4000 || b.y > 10000) b.ang += Math.PI;
        const [, op, line] = b.key.split(':');
        v.push([op === 'm' ? 'cm' : 'bus', id, line, b.x, b.y, -1, -1, 10, '', '', '', '', 2, '', -1]);
      }
      const nC = v.filter((a) => a[0] !== 'cm').length, nM = v.length - nC;
      return { t, status: { carris: nC, cm: nM }, v };
    },
    planes: async () => {
      const t = clock(), L = lisbon(t), h = L.h + L.mi / 60, ac = [];
      const rate = h >= 6 && h < 24 ? 9 : 0.6;   // arrivals per 15 min
      let arr = rate * (L.dtype === 2 ? 0.9 : 1) / 30;   // per 30 s poll
      for (const p of active(t, 'ap')) arr *= p.f;
      // each movement shows as an aircraft above 250 m on one poll and below it on the next
      const mk = (hex, alt, vs) => ({ hex, lat: 38.7742 + 0.01, lon: -9.1342, alt_baro: alt / 0.3048, baro_rate: vs / 0.00508, seen_pos: 1, category: 'A3' });
      for (const hx of pending) ac.push(mk(hx, 100, -4));
      pending = [];
      for (let i = 0; i < poisson(arr); i++) { const hx = `a${t}${i}`; pending.push(hx); ac.push(mk(hx, 400, -4)); }
      // a medical helicopter most days around 11:00 at Santa Maria, and the planted one over the Luz
      const hel = [];
      if (Math.abs(h - 11) < 0.25 && dayOf(t) % 3 !== 1) hel.push(HSM);
      for (const p of active(t, 'lo')) hel.push([p.x, p.y]);
      for (const [x, y] of hel) ac.push({ hex: 'h' + Math.round(x), lat: 38.71375 + y / 111000, lon: -9.13975 + x / 86900, alt_baro: 900, seen_pos: 1, category: 'A7', flight: 'HELI' });
      return { ac };
    },
    ships: async () => {
      const t = clock(), L = lisbon(t), h = L.h + L.mi / 60, s = [];
      const base = h > 6 && h < 22 ? 2 : 0.5;
      [-12000, -6000, -2000, 1500, 6000].forEach((x, z) => { for (let i = 0; i < poisson(base * (z === 2 ? 1.5 : 1)); i++) s.push([z * 100 + i, 'SIM', 70, x + 500 * rnd(), -1500, 5, 90, 90, 0, 80, 12, '', 10, '', 0, '', '']); });
      return { t, s };
    },
    weather: async () => ({ current: { temperature_2m: 15, precipitation: 0, weather_code: 1, wind_speed_10m: 12, wind_gusts_10m: 25, visibility: 20000 } }),
  };
}
let pending = [];
