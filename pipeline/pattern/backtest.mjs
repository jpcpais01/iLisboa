// Test A of TEST.md: replay archived days with both detectors, plant events in held-out days, score.
//   node pipeline/pattern/backtest.mjs <dir with day-*.json.gz> [heldOutDays=3] [seed=1]
// (gh release download pattern-live -p 'day-*' -D /tmp/days   fetches the real archive)
// Ours: the collector's model (day-type baseline + timetable priors + city factor + CUSUM + grouping), learning only
// from days before the one it judges. Naive: mean/σ of the same hour over all past days, alarm when |z| > θ in a slot.
// Each held-out day is scored twice: clean (every alarm is a false alarm) and with
// planted events (hit = an alarm on a planted signal within 30 min of its onset). Naive's θ is then lowered until its
// false-alarm rate matches ours, and its recall at that rate is reported: same false alarms, who catches more.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Baseline, Detector, alarmsOf, cluster, KINDS, SLOTS } from './model.mjs';

const dir = process.argv[2] || '/tmp/days', HOLD = +(process.argv[3] || 3), MINLV = +(process.env.MINLV || 0);   // count alarms from this severity (0 baixo) for hits AND false alarms
let seed = +(process.argv[4] || 1);
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const days = fs.readdirSync(dir).filter((f) => /^day-.*\.json\.gz$/.test(f)).sort().map((f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(`${dir}/${f}`))));
if (days.length < HOLD + 4) { console.log(`need at least ${HOLD + 4} days, have ${days.length}`); process.exit(1); }
const train = days.slice(0, -HOLD), test = days.slice(-HOLD);
console.log(`${days.length} days: learning ${train[0].date}…${train.at(-1).date}, testing ${test.map((d) => d.date).join(', ')}`);

const prior = (d, key, s) => (d.pri?.[key]?.[s] ? { m: d.pri[key][s][0], sd: d.pri[key][s][1], k: 1.5, strong: true } : null);   // the timetable, as the collector stored it
function learn(base, naive, d) {
  for (const [key, v] of Object.entries(d.sig)) v.forEach((x, s) => {
    if (x == null) return;
    base.update(key, d.dtype, s, x, prior(d, key, s));
    const h = Math.floor(s / 4), a = (naive.get(key) || naive.set(key, Array.from({ length: 24 }, () => [0, 0, 0])).get(key))[h];
    a[0]++; a[1] += x; a[2] += x * x;
  });
}
// ─── plant events into a copy of a day ───
function plant(d) {
  const c = structuredClone(d), out = [];
  const cells = Object.keys(c.sig).filter((k) => /^tr:-?\d+,-?\d+$/.test(k)), lines = Object.keys(c.sig).filter((k) => k.startsWith('ln:') && Math.max(...c.sig[k].filter((x) => x != null)) >= 3);
  const at = () => 28 + Math.floor(rnd() * 56);   // 07:00–21:00
  const scale = (key, s0, n, f) => { for (let s = s0; s < Math.min(SLOTS, s0 + n); s++) if (c.sig[key]?.[s] != null) c.sig[key][s] = Math.round(c.sig[key][s] * f * 1000) / 1000; };
  for (let i = 0; i < 4 && cells.length; i++) {   // a queue: 3 neighbouring cells × 0.6 for an hour
    const k = cells[Math.floor(rnd() * cells.length)], [cx, cy] = k.slice(3).split(',').map(Number), s0 = at();
    const keys = [k, `tr:${cx + 1},${cy}`, `tr:${cx},${cy + 1}`].filter((q) => c.sig[q]);
    for (const q of keys) scale(q, s0, 4, 0.6);
    out.push({ what: 'traffic ×0.6, 1 h', keys, s0 });
  }
  for (let i = 0; i < 2 && lines.length; i++) { const k = lines[Math.floor(rnd() * lines.length)], s0 = at(); scale(k, s0, 8, 0.3); out.push({ what: 'line ×0.3, 2 h', keys: [k], s0 }); }
  if (c.sig['op:c']) { const s0 = at(); for (const k of Object.keys(c.sig)) if (k === 'op:c' || k.startsWith('ln:c:')) scale(k, s0, 16, 0.4); out.push({ what: 'Carris strike ×0.4, 4 h', keys: ['op:c'], s0 }); }
  if (c.sig['ap:arr']) { const s0 = at(); scale('ap:arr', s0, 3, 0); out.push({ what: 'no landings 45 min', keys: ['ap:arr'], s0 }); }
  return { day: c, planted: out };
}
// ─── run one day through ours and naive: alarms per slot ───
function runDay(base, naive, d) {
  const det = new Detector(), ours = [], nv = [];
  for (let s = 0; s < SLOTS; s++) {
    const obs = new Map(), pri = new Map();
    for (const [key, v] of Object.entries(d.sig)) if (v[s] != null) { obs.set(key, { x: v[s], meta: d.meta?.[key] || {} }); const p = prior(d, key, s); if (p) pri.set(key, p); }
    for (const k of ['tr', 'bs']) {
      const c = obs.get(`${k}:all`); if (!c) continue;
      const e = base.expect(`${k}:all`, d.dtype, s, null), f = e.n >= 1 && e.m > 0 ? Math.max(0.6, Math.min(1.4, c.x / e.m)) : 1;
      for (const [key, o] of obs) if (key.startsWith(k + ':') && key !== `${k}:all`) obs.set(key, { ...o, x: o.x / f });
    }
    const al = alarmsOf(det.step(base, d.dtype, s, obs, pri));
    const opDown = new Set(al.filter((a) => a.key.startsWith('op:') && a.dir < 0).map((a) => a.key.slice(3)));
    for (const g of cluster(al.filter((a) => !(a.key.startsWith('ln:') && a.dir < 0 && opDown.has(a.key.split(':')[1]))))) ours.push({ s, keys: g.map((a) => a.key), lv: Math.max(...g.map((a) => a.lv)) });
    for (const [key, o] of obs) {
      const a = naive.get(key)?.[Math.floor(s / 4)]; if (!a || a[0] < 2) continue;
      const m = a[1] / a[0], sd = Math.max(KINDS[key.slice(0, 2)].sdMin, Math.sqrt(Math.max(0, a[2] / a[0] - m * m)));
      nv.push({ s, keys: [key], z: Math.abs(d.sig[key][s] - m) / sd });
    }
  }
  return { ours, nv };
}
// events = runs of alarms on the same keys; count starts (a 3-hour alarm is one false alarm, not 12)
const starts = (al) => { const seen = new Map(), n = []; for (const a of al) { const k = a.keys[0]; if (!(seen.get(k) >= a.s - 1)) n.push(a); seen.set(k, a.s); } return n; };

const base = new Baseline(), naive = new Map();
for (const d of train) learn(base, naive, d);
let faO = 0, faN = { 3: 0 }, hits = { ours: 0 }, total = 0;
const thetas = [3, 3.5, 4, 4.5, 5, 6, 8], faNt = Object.fromEntries(thetas.map((t) => [t, 0])), hitNt = Object.fromEntries(thetas.map((t) => [t, 0]));
const rows = [];
for (const d of test) {
  const clean = runDay(base, naive, d);
  faO += starts(clean.ours.filter((a) => a.lv >= MINLV)).length;
  for (const t of thetas) faNt[t] += starts(clean.nv.filter((a) => a.z > t)).length;
  const { day: pd, planted } = plant(d), run = runDay(base, naive, pd);
  for (const p of planted) {
    total++;
    const inWin = (a) => a.s >= p.s0 && a.s <= p.s0 + 2 && a.keys.some((k) => p.keys.includes(k) || (p.keys[0] === 'op:c' && k.startsWith('ln:c:')));
    const o = run.ours.find((a) => inWin(a) && a.lv >= MINLV);
    if (o) hits.ours++;
    for (const t of thetas) if (run.nv.find((a) => inWin(a) && a.z > t)) hitNt[t]++;
    rows.push(`${d.date} ${String(Math.floor(p.s0 / 4)).padStart(2, '0')}:${String((p.s0 % 4) * 15).padStart(2, '0')} ${p.what.padEnd(26)} ours ${o ? `HIT +${(o.s - p.s0) * 15} min (${['baixo', 'médio', 'alto'][o.lv]})` : 'miss'}`);
  }
  learn(base, naive, d);
}
console.log(rows.join('\n'));
const perDay = (n) => (n / test.length).toFixed(1);
console.log(`\nOURS   recall ${hits.ours}/${total} (${Math.round((hits.ours / total) * 100)} %), false alarms (≥ ${['baixo', 'médio', 'alto'][MINLV]}) ${perDay(faO)}/day`);
for (const t of thetas) console.log(`NAIVE  |z|>${String(t).padEnd(3)} recall ${hitNt[t]}/${total} (${Math.round((hitNt[t] / total) * 100)} %), false alarms ${perDay(faNt[t])}/day`);
const match = thetas.find((t) => faNt[t] <= faO) ?? thetas.at(-1);
console.log(`\nAt ours' false-alarm rate (${perDay(faO)}/day) naive needs |z|>${match} and catches ${hitNt[match]}/${total}. Ours ${hits.ours > hitNt[match] ? 'WINS' : hits.ours === hitNt[match] ? 'TIES' : 'LOSES'}.`);
