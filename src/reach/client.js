// One shared travel-time worker (src/reach/worker.js) for every layer that needs routing: Alcance (src/reach),
// Emergência (src/analysis) and anything else. Tiles and timetables load once.
//   call(msg, onProgress) → Promise of the worker's reply (see the header of worker.js for the messages)
//   run({ sources: [[x, y, t0]…], mode = 'car', reverse, siren, maxT, box, res, sec, day, closed })
//     → { W, H, box, res, t: Float32Array seconds (Infinity = unreached), label: Int16Array winning source index (−1 none) }
let worker = null, seq = 0;
const pending = new Map();
function get() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data, p = pending.get(m.id); if (!p) return;
    if (m.type === 'progress') { p.progress?.(m.stage); return; }
    pending.delete(m.id); m.type === 'error' ? p.reject(new Error(m.error)) : p.resolve(m);
  };
  return worker;
}
export function call(msg, progress) {
  const w = get();
  return new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject, progress }); w.postMessage({ ...msg, id }); });
}
const lisbonDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date()).replaceAll('-', '');
const lisbonSec = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value])); return +p.hour * 3600 + +p.minute * 60 + +p.second; };
export async function run({ sources, mode = 'car', reverse = false, siren = false, maxT = 1800, box, res, sec = lisbonSec(), day = lisbonDay(), closed, live = false, flow } = {}) {
  const g = await call({ type: 'reach', mode, sources, reverse, siren, maxT, box, res, sec, day, closed, live, flow });
  const label = new Int16Array(g.label.length); for (let i = 0; i < label.length; i++) label[i] = g.label[i] - 1;
  return { W: g.W, H: g.H, box: g.box, res: g.cell, t: g.t, label, stats: g.stats };
}
