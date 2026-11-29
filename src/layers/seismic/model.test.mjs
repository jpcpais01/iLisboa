// node src/layers/seismic/model.test.mjs — the model against what was observed in Lisbon (intensities as commonly cited)
import { intensityAvg, epiKm, siteTerm, SCENARIOS, meanDamage, damagePmf, vIndex, TYPES } from './model.js';
const L = [38.7105, -9.1380];
for (const sc of SCENARIOS) {
  const D = epiKm(L[0], L[1], sc), I = intensityAvg(sc.M, D, sc.depth);
  console.log(sc.id.padEnd(5), `D ${D.toFixed(0).padStart(4)} km  avg site ${I.toFixed(2)}  Baixa(232) ${(I + siteTerm(232)).toFixed(2)}  hill(380) ${(I + siteTerm(380)).toFixed(2)}  rock(760) ${(I + siteTerm(760)).toFixed(2)}`);
}
for (const I of [6, 7, 8, 9, 10]) console.log('I', I, TYPES.slice(1).map((t, k) => `${t.id}:${meanDamage(I, vIndex(k + 1, 4)).toFixed(1)}`).join(' '));
const p = damagePmf(2.5); console.log('pmf μ2.5', p.map((x) => x.toFixed(3)).join(' '), 'sum', p.reduce((a, b) => a + b).toFixed(3), 'mean', p.reduce((a, x, k) => a + x * k, 0).toFixed(2));
for (const m of [0.3, 1, 4, 4.8]) { const q = damagePmf(m); console.log('μ', m, 'mean', q.reduce((a, x, k) => a + x * k, 0).toFixed(2), q.map((x) => x.toFixed(2)).join(' ')); }
