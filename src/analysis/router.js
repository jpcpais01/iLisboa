// Router adapter for the Análise layers. Today: a small worker on public/live/net.bin (stub-engine.js). The shared
// whole-map router (src/reach/worker.js) replaces it behind this same call.
let w = null, seq = 0; const wait = new Map();
export function createRouter() {
  const get = () => {
    if (!w) { w = new Worker(new URL('./stub-engine.js', import.meta.url), { type: 'module' }); w.onmessage = ({ data }) => { wait.get(data.id)?.(data); wait.delete(data.id); }; }
    return w;
  };
  return {
    run(opts) { const id = ++seq; return new Promise((r) => { wait.set(id, r); get().postMessage({ cmd: 'run', id, ...opts }); }); },
    status: () => 'trânsito sem dados ao vivo',
    live: () => false,
  };
}
