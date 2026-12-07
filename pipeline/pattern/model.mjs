// Pattern of life: the model shared by the collector (pipeline/pattern/collector.mjs) and the backtest.
//
// A "signal" is one number per quarter hour for one place: the relative speed of traffic in a 1 km cell, the buses'
// speed there, how many vehicles a bus line has on the road, landings at the airport, ships moving in a reach of the
// river… The model learns, for every signal, what is normal for each weekday type (working day, Saturday, Sunday or
// holiday) and quarter hour, and says how far today is from it:
//
//  · Baseline: an exponentially-forgetting mean and variance per (signal, day type, slot), read with its two
//    neighbouring slots, and shrunk towards the same slot on every day type, then towards a prior (a bus line's
//    timetable, say) while there is little history. So it works from day one where a prior exists, and becomes the
//    place's own rhythm as days accumulate. Updates are winsorised at ±3σ, so an event doesn't teach it that the event
//    is normal, while a lasting change (roadworks for a month) is still absorbed, a few σ a day.
//  · Detector: a two-sided CUSUM on z per signal (one big deviation, or a modest one that persists), then alarms are
//    grouped into events: neighbouring cells of one kind merge, and an event seen by two kinds of sensor at once (cars
//    slow AND buses slow) is corroborated and ranked higher.
export const SLOTS = 96, DT = 3, STRIDE = 3;   // 15-min slots; day types; floats per cell: weight, mean, variance
export const SLOT_S = 900;

// ─── Lisbon time ───
const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
export function lisbon(tSec) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(tSec * 1000)).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`, h = +p.hour, mi = +p.minute;
  const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 }[p.weekday];
  return { date, h, mi, wd, slot: Math.floor((h * 60 + mi) / 15), dtype: holiday(date) || wd === 0 ? 2 : wd === 6 ? 1 : 0, holiday: holiday(date) };
}
// Portuguese national holidays + Lisbon's (Santo António, 13 June)
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(y, mo - 1, da);
}
const HOL = new Map();
export function holiday(date) {
  const y = +date.slice(0, 4);
  if (!HOL.has(y)) {
    const e = easter(y), d = (ms) => new Date(ms).toISOString().slice(0, 10), D = 86400000;
    const fixed = { '01-01': 'Ano Novo', '04-25': '25 de Abril', '05-01': 'Dia do Trabalhador', '06-10': 'Dia de Portugal', '06-13': 'Santo António (Lisboa)',
      '08-15': 'Assunção', '10-05': 'Implantação da República', '11-01': 'Todos os Santos', '12-01': 'Restauração da Independência', '12-08': 'Imaculada Conceição', '12-25': 'Natal' };
    const m = new Map(Object.entries(fixed).map(([k, v]) => [`${y}-${k}`, v]));
    m.set(d(e - 2 * D), 'Sexta-feira Santa'); m.set(d(e), 'Páscoa'); m.set(d(e + 60 * D), 'Corpo de Deus');
    HOL.set(y, m);
  }
  return HOL.get(y).get(date) || '';
}
export const DTYPE = ['dia útil', 'sábado', 'domingo/feriado'];

// ─── kinds of signal ───
// level: a ratio or speed (σ from data, with a floor); count: events per slot (Poisson: z on the Anscombe scale);
// fleet: vehicles in service (a stable number set by a timetable, σ from data).
// lowBad: a drop is the interesting direction (slower traffic). prior: used until the place has its own history.
export const KINDS = {
  tr: { name: 'trânsito', what: 'velocidade relativa', unit: '% do livre', type: 'level', sdMin: 0.04, minEff: 0.08, prior: { m: 0.8, sd: 0.15, k: 1 }, lowBad: true },
  bs: { name: 'autocarros', what: 'velocidade comercial', unit: 'm/s', type: 'level', sdMin: 0.35, minEff: 0.45, prior: { m: 4, sd: 1.5, k: 1 }, lowBad: true, scale: 3.6 },
  ln: { name: 'carreira', minEff: 1.5, what: 'veículos em serviço', unit: 'veículos', type: 'fleet', sdMin: 0.6, prior: { m: 0, sd: 2, k: 0.5 } },
  op: { name: 'operador', minEff: 8, what: 'veículos em serviço', unit: 'veículos', type: 'fleet', sdMin: 3, prior: { m: 0, sd: 30, k: 0.5 } },
  ap: { name: 'aeroporto', minEff: 1.5, what: 'movimentos', unit: 'por 15 min', type: 'count', sdMin: 0.8, prior: { m: 6, sd: 5, k: 0.5 } },
  lo: { name: 'espaço aéreo', minEff: 1.5, what: 'minutos de voo baixo', unit: 'min', type: 'count', sdMin: 0.8, prior: { m: 0.3, sd: 0.6, k: 1 } },
  sh: { name: 'rio', minEff: 1.5, what: 'navios a navegar', unit: 'navios', type: 'count', sdMin: 0.7, prior: { m: 1, sd: 1, k: 1 } },
};
export const kindOf = (key) => KINDS[key.slice(0, 2)];

// ─── baseline ───
const LAMBDA = 0.94;   // forgetting per update of one (day type, slot): ~16 matching days of memory
const K_ALL = 2;       // how many days' worth the all-day-types pool counts for, against this day type's own history
export class Baseline {
  constructor() { this.m = new Map(); this.v = 2; }
  arr(key) { let a = this.m.get(key); if (!a) this.m.set(key, (a = new Float32Array(DT * SLOTS * STRIDE))); return a; }
  // weighted stats of slot s (± neighbours) for day type d (or all day types when d < 0)
  pool(a, d, s) {
    let W = 0, M = 0, V = 0;
    const ds = d < 0 ? [0, 1, 2] : [d];
    const acc = [];
    for (const dd of ds) for (const [o, w] of [[-1, 0.5], [0, 1], [1, 0.5]]) {
      const ss = (s + o + SLOTS) % SLOTS, i = (dd * SLOTS + ss) * STRIDE, wi = a[i] * w;
      if (wi > 0) { acc.push([wi, a[i + 1], a[i + 2]]); W += wi; M += wi * a[i + 1]; }
    }
    if (!W) return { W: 0, M: 0, V: 0 };
    M /= W;
    for (const [wi, mi, vi] of acc) V += wi * (vi + (mi - M) ** 2);
    return { W, M, V: V / W };
  }
  // expected value and spread for a signal at (day type, slot); prior {m, sd, k} fills in where history is thin
  expect(key, d, s, prior) {
    const kind = kindOf(key), p = prior || kind.prior, a = this.m.get(key);
    const all = a ? this.pool(a, -1, s) : { W: 0, M: 0, V: 0 }, own = a ? this.pool(a, d, s) : { W: 0, M: 0, V: 0 };
    const k0 = p.k, v0 = p.sd * p.sd;
    // a timetable knows this exact date and time better than other day types do: it replaces the all-days pool
    const strong = prior?.strong;
    const mA = strong ? p.m : (all.W * all.M + k0 * p.m) / (all.W + k0 || 1), vA = strong ? v0 : (all.W * all.V + k0 * v0) / (all.W + k0 || 1);
    const kA = strong ? p.k : Math.min(K_ALL, all.W + k0);
    const m = (own.W * own.M + kA * mA) / (own.W + kA || 1);
    let v = (own.W * (own.V + (own.M - m) ** 2) + kA * (vA + (mA - m) ** 2)) / (own.W + kA || 1);
    // thin history: the variance estimate itself is uncertain; lean on the prior's spread
    const n = own.W + (strong ? p.k : 0.3 * all.W);
    v = (n * v + 2 * v0) / (n + 2);
    if (kind.type === 'count') v += Math.max(m, 0.25);
    return { m, sd: Math.max(kind.sdMin, Math.sqrt(v)), n, own: own.W, all: all.W };
  }
  update(key, d, s, x, prior) {
    if (!Number.isFinite(x)) return;
    const a = this.arr(key), i = (d * SLOTS + s) * STRIDE;
    if (a[i] > 3) { const e = this.expect(key, d, s, prior); x = Math.max(e.m - 3 * e.sd, Math.min(e.m + 3 * e.sd, x)); }   // winsorise
    if (!a[i]) { a[i] = 1; a[i + 1] = x; a[i + 2] = 0; return; }
    const W = LAMBDA * a[i] + 1, dl = x - a[i + 1], al = 1 / W;
    a[i] = W; a[i + 1] += dl * al; a[i + 2] = (1 - al) * (a[i + 2] + al * dl * dl);
  }
  // binary: u32 header length, JSON header {keys}, then the floats
  toBuffer() {
    const keys = [...this.m.keys()], head = Buffer.from(JSON.stringify({ v: this.v || 2, slots: SLOTS, dt: DT, stride: STRIDE, keys }));
    const n = DT * SLOTS * STRIDE, body = new Float32Array(keys.length * n);
    keys.forEach((k, j) => body.set(this.m.get(k), j * n));
    const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
    return Buffer.concat([len, head, Buffer.from(body.buffer)]);
  }
  static fromBuffer(buf) {
    const b = new Baseline(), hl = buf.readUInt32LE(0), head = JSON.parse(buf.subarray(4, 4 + hl).toString());
    const n = DT * SLOTS * STRIDE, off = 4 + hl, ab = buf.buffer.slice(buf.byteOffset + off, buf.byteOffset + buf.length);
    const f = new Float32Array(ab);
    head.keys.forEach((k, j) => b.m.set(k, f.slice(j * n, (j + 1) * n)));
    b.v = head.v || 1;
    return b;
  }
  // days of history behind the busiest signal of a kind (what the UI calls "a aprender")
  days(prefix = 'tr') {
    let best = 0;
    for (const [k, a] of this.m) if (k.startsWith(prefix)) { let s = 0; for (let i = 0; i < a.length; i += STRIDE) s += a[i]; best = Math.max(best, s / SLOTS); }
    return best;
  }
}

// ─── detector ───
export const CUSUM = { k: 1, h: [6, 9, 13] };   // per-slot allowance; thresholds for baixo / médio / alto
export const SEV = ['baixo', 'médio', 'alto'];
export class Detector {
  constructor() { this.S = new Map(); }   // key → [S+, S−]
  // obs: Map key → { x, meta: { x, y, cx?, cy?, label?, … } }; returns per-signal results with z and CUSUM
  step(base, d, s, obs, priors = new Map()) {
    const out = [];
    for (const [key, o] of obs) {
      if (!Number.isFinite(o.x)) continue;
      const e = base.expect(key, d, s, priors.get(key));
      const k = kindOf(key);
      const z = k.type === 'count'
        ? (2 * (Math.sqrt(Math.max(0, o.x) + 0.375) - Math.sqrt(Math.max(0, e.m) + 0.375))) / Math.sqrt(Math.max(1, (e.sd * e.sd) / Math.max(e.m, 0.25)))
        : (o.x - e.m) / e.sd;
      const st = this.S.get(key) || [0, 0];
      const zc = Math.max(-8, Math.min(8, z));   // one wild sample can't build a day-long alarm
      // capped just above the top threshold, so an alarm ends within a few slots of the deviation ending
      st[0] = Math.min(CUSUM.h[2] + 3, Math.max(0, st[0] + zc - CUSUM.k));
      st[1] = Math.min(CUSUM.h[2] + 3, Math.max(0, st[1] - zc - CUSUM.k));
      this.S.set(key, st);
      out.push({ key, x: o.x, m: e.m, sd: e.sd, z, n: e.n, own: e.own, up: st[0], dn: st[1], meta: o.meta, strong: !!priors.get(key)?.strong });
    }
    // signals that went silent decay towards zero
    for (const [key, st] of this.S) if (!obs.has(key)) { st[0] *= 0.7; st[1] *= 0.7; if (st[0] + st[1] < 0.1) this.S.delete(key); }
    return out;
  }
}

// ─── events: alarms grouped in space and across sensors ───
// An alarm is a signal whose CUSUM (either side) passes the lowest threshold. Same kind + touching cells + same
// direction → one event. Events last across slots (matched by shared signals) until two quiet slots.
const level = (S) => (S >= CUSUM.h[2] ? 2 : S >= CUSUM.h[1] ? 1 : S >= CUSUM.h[0] ? 0 : -1);
export function alarmsOf(results) {
  const al = [];
  for (const r of results) {
    const S = Math.max(r.up, r.dn), lv = level(S);
    if (lv < 0) continue;
    // a direction the kind doesn't care about only counts when it is big (empty streets at rush hour)
    const dir = r.up >= r.dn ? 1 : -1, k = kindOf(r.key);
    if (k.lowBad && dir > 0 && S < CUSUM.h[1]) continue;
    // still deviating now, and by an amount that matters (not 3 % slower on a very regular road)
    if (dir * r.z < 0.5 || Math.abs(r.x - r.m) < (k.minEff || 0)) continue;
    // little history and no strong prior: at most "baixo" (still shown, labelled as learning)
    // severity also needs size: "alto" only for a deviation at least twice the smallest one that matters
    // a timetable prior alone is not experience: a line must have been watched on ~2 days of this day type (own weight ≥ 4:
    // one day counts 2 over the slot and its neighbours) before it can raise more than a learning note. The timetable
    // can be wrong (event shuttles left in the calendar, short-turn variants) and the feed has its own habits.
    const learning = r.strong ? (r.own ?? 0) < 4 : r.n < 3;
    const eff = Math.abs(r.x - r.m) / (k.minEff || 1), cap = eff >= 2 ? 2 : eff >= 1.5 ? 1 : 0;
    al.push({ ...r, S, dir, lv: Math.min(cap, learning ? 0 : lv), learning });
  }
  return al;
}
const near = (a, b) => (a.meta.cx != null && b.meta.cx != null ? Math.abs(a.meta.cx - b.meta.cx) <= 1 && Math.abs(a.meta.cy - b.meta.cy) <= 1 : false);
export function cluster(alarms) {
  const groups = [], used = new Set();
  for (const a of alarms) {
    if (used.has(a)) continue;
    const g = [a]; used.add(a);
    for (let i = 0; i < g.length; i++) for (const b of alarms) {
      if (used.has(b) || b.key.slice(0, 2) !== g[i].key.slice(0, 2) || b.dir !== g[i].dir) continue;
      if (near(g[i], b)) { g.push(b); used.add(b); }
    }
    groups.push(g);
  }
  return groups;
}
