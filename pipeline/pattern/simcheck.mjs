// Scores a SIM run against its planted events: node pipeline/pattern/simcheck.mjs /tmp/pattern
// hit = an event of the right kind within 2.5 km (or city-wide for operators) starting before the planted window ends
// and no later than 45 min after it began; everything else of severity ≥ médio is a false alarm.
import fs from 'node:fs';
import { PLANTED } from './sim.mjs';
const dir = process.argv[2] || '/tmp/pattern';
const t0 = Date.UTC(2026, 10, 30) / 1000;
const log = JSON.parse(fs.readFileSync(`${dir}/events.json`, 'utf8')).events;
const now = JSON.parse(fs.readFileSync(`${dir}/now.json`, 'utf8')).events.map((e) => ({ ...e, end: e.last }));
const all = [...log, ...now];
const win = (p) => [t0 + p.day * 86400 + p.h0 * 3600, t0 + p.day * 86400 + p.h1 * 3600];
const used = new Set();
for (const p of PLANTED) {
  const [a, b] = win(p);
  const hit = all.find((e) => e.kind === p.kind && e.since <= Math.min(b, a + 2700) && (e.end ?? e.last) >= a && (p.x == null || Math.hypot(e.x - p.x, e.y - p.y) < 2500));
  if (hit) used.add(hit);
  console.log(hit ? 'HIT ' : 'MISS', p.id.padEnd(14), hit ? `after ${Math.round((hit.since - a) / 60)} min, peak ${['baixo', 'médio', 'alto'][hit.peak]}: ${hit.title}` : '');
}
// false alarms: from day 7 (a week of history), not overlapping any planted window (± 1 h)
const planted = (e) => PLANTED.some((p) => { const [a, b] = win(p); return e.since < b + 3600 && (e.end ?? e.last) > a - 3600; });
const days = (Math.max(...all.map((e) => e.end ?? e.last), t0 + 14 * 86400) - (t0 + 7 * 86400)) / 86400;
const fa = all.filter((e) => e.since >= t0 + 7 * 86400 && !used.has(e) && !planted(e));
for (const s of [0, 1, 2]) console.log(`false alarms ≥ ${['baixo', 'médio', 'alto'][s]}: ${(fa.filter((e) => e.peak >= s).length / days).toFixed(2)} per day`);
for (const e of fa.filter((e) => e.peak >= 1)) console.log('   FA', new Date(e.since * 1000).toISOString().slice(5, 16), e.kind, e.peak, e.title);
