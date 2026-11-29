// Router adapter for the Análise layers: the shared whole-map travel-time worker (src/reach), fed the live TomTom
// flow when /api/traffic has it, so emergency runs feel today's congestion (half of it, under siren).
import { run as reach } from '../reach/client.js';
import { getFlow } from '../live/flow.js';

export function createRouter() {
  let live = false;
  return {
    async run({ sources, reverse, siren, box, res }) {
      let flow = null;
      try { const d = await getFlow(); if (d.source === 'tomtom' && d.segs?.length) flow = d.segs; } catch { /* no traffic: free flow */ }
      live = !!flow;
      return reach({ sources, mode: 'car', reverse, siren, maxT: 2400, box, res, live, flow: flow || undefined });
    },
    status: () => (live ? 'trânsito ao vivo (TomTom)' : 'sem trânsito ao vivo'),
    live: () => live,
  };
}
