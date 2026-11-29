// The cascade model: what stops working, and when, after something fails. Pure JS (no three.js): the browser runs it
// on public/infra/infra.json, and node runs it in tests.
//
// Power: the grid is a graph of substations and circuit groups (pipeline/infra/build.mjs). A substation is live when a
// path of live groups and substations reaches a grid entry (the REN backbone off the edge of the map). Fail a
// substation or a line and the ones that lose every path go dark; a substation with a second feed rides through (N-1).
// Their service areas lose power. After that, time does two things:
//   · the distribution company switches the medium-voltage feeders of a dark area over to live neighbouring
//     substations: we restore every dark cell within RESTORE(t) of a live service area (≈ 0 at once, 0.8 km after
//     1 h, 2 km after 4 h: E-Redes' automatic and remote switching, then field crews). An estimate, not their plan.
//   · the things that depend on power run on their backup until it runs out (BACKUP, hours, typical values).
// Everything here is a model on open data, labelled as such in the UI.

// hours of backup by asset type (typical for Portugal; DL 101-D/2020 for hospital generators)
export const BACKUP = {
  urg: 72, hosp: 48,                     // hospital generators (fuel for 2–3 days on site)
  fire: 48, amb: 24,                     // fire/ambulance stations with generators
  mast: 3,                               // mobile base stations: 2–4 h of batteries
  exch: 8, dc: 48, ix: 48, cls: 48,      // exchanges (batteries + gen), data centres (UPS + diesel)
  eta: 0, pump: 0, epump: 0, etar: 0,    // water treatment and pumping: usually no backup for the pumps
  res: 12, tower: 12,                    // service reservoirs and water towers keep the taps running for hours
  station: 0, depot: 0, tanks: 0, gas: 0, // fuel pumps stop at once
  airport: 24,                           // airports: generators for the essentials
  signal: 0,                             // traffic lights: nearly all go dark at once
};
export const LABEL = {
  urg: 'Urgência hospitalar', hosp: 'Hospital', fire: 'Bombeiros', amb: 'Base de ambulâncias', mast: 'Antena de telecomunicações', exch: 'Central telefónica',
  dc: 'Centro de dados', ix: 'Ponto de troca de tráfego (IXP)', cls: 'Amarração de cabo submarino', eta: 'Tratamento / adução de água', pump: 'Estação elevatória de água',
  epump: 'Estação elevatória de esgotos', etar: 'ETAR (águas residuais)', res: 'Reservatório de água', tower: 'Depósito de água elevado', station: 'Posto de combustível',
  depot: 'Depósito de combustível', tanks: 'Parque de tanques de combustível', gas: 'Armazenagem de gás', airport: 'Aeroporto',
};
export const CAT = { p: 'Energia', w: 'Água', t: 'Telecomunicações', f: 'Combustível', h: 'Saúde', e: 'Socorro', a: 'Transportes', m: 'Transportes' };
export const SUBKIND = { T: 'Subestação da rede de transporte (REN)', D: 'Subestação AT/MT', S: 'Posto de corte / seccionamento', R: 'Subestação de tração', I: 'Subestação industrial / privada', G: 'Subestação de central', X: 'Transição aéreo-subterrâneo' };
export const restoreKm = (t) => (t <= 0 ? 0 : t < 1 ? 0.8 * t : t < 4 ? 0.8 + ((t - 1) / 3) * 1.2 : 2);

export function prepare(d) {
  const nS = d.subs.length;
  const adj = Array.from({ length: nS }, () => []);
  d.groups.forEach((g, gi) => { for (const s of g.s) adj[s].push(gi); });
  const inf = Array.from({ length: nS }, () => []);
  d.inferred.forEach(([a, b], k) => { inf[a].push([b, k]); inf[b].push([a, k]); });
  const primIx = new Map(d.prim.map((s, i) => [s, i]));
  const M = { ...d, adj, inf, primIx };
  const b = energise(M); M.baseOn = b.on; M.baseDist = b.dist;
  return M;
}

// which substations are live with these out of service: { subs: Set<subIdx>, groups: Set<groupIdx>, inferred: Set<k> }
// This is connectivity, not a load flow: a surviving path is assumed able to carry the load (the optimistic case).
// To say where that is doubtful, every live substation also gets dist: metres of 60/30 kV it hangs from the nearest
// transmission node (≥ 150 kV travels free). A substation whose dist grows a lot after a failure is on a long back-feed
// that may not carry the peak load; the simulator flags it rather than guess ratings OSM doesn't have.
export const REACH60 = Infinity;
export function energise(M, out = {}) {
  const S = out.subs || new Set(), G = out.groups || new Set(), I = out.inferred || new Set();
  const nS = M.subs.length, dist = new Float64Array(nS).fill(Infinity), via = new Int32Array(nS).fill(-1), gOn = new Uint8Array(M.groups.length);
  const q = [];   // small binary heap of [d, s]
  const push = (dd, s) => { q.push([dd, s]); let i = q.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (q[p][0] <= q[i][0]) break; [q[p], q[i]] = [q[i], q[p]]; i = p; } };
  const pop = () => { const top = q[0], last = q.pop(); if (q.length) { q[0] = last; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= q.length) break; if (c + 1 < q.length && q[c + 1][0] < q[c][0]) c++; if (q[c][0] >= q[i][0]) break; [q[c], q[i]] = [q[i], q[c]]; i = c; } } return top; };
  const D = (a, b) => Math.hypot(M.subs[a].x - M.subs[b].x, M.subs[a].y - M.subs[b].y);
  const relax = (t, dd, v) => { if (S.has(t) || dd > REACH60 || dd >= dist[t]) return; dist[t] = dd; via[t] = v; push(dd, t); };
  M.groups.forEach((g, gi) => { if (g.e && !G.has(gi)) { gOn[gi] = 1; for (const s of g.s) relax(s, 0, gi); } });
  while (q.length) {
    const [dd, s] = pop(); if (dd > dist[s]) continue;
    const top = M.subs[s].kv[0] || 0, base = top >= 150 ? 0 : dd;   // a transmission node resets the 60 kV reach
    for (const gi of M.adj[s]) { if (G.has(gi)) continue; const g = M.groups[gi]; gOn[gi] = 1; for (const t of g.s) if (t !== s) relax(t, g.kv >= 150 ? base : base + D(s, t), gi); }
    for (const [t, k] of M.inf[s]) if (!I.has(k)) relax(t, base + D(s, t), -2 - k);
  }
  const on = new Uint8Array(nS); for (let i = 0; i < nS; i++) on[i] = dist[i] < Infinity ? 1 : 0;
  return { on, gOn, via, dist };
}

// how many independent feeds a substation has (1 = a single point of failure upstream): count the distinct live
// neighbours it can reach the grid through
export function feeds(M, s) {
  const base = energise(M);
  if (!base.on[s]) return 0;
  let n = 0;
  for (const gi of M.adj[s]) if (M.groups[gi].e || M.groups[gi].s.some((t) => t !== s && base.on[t])) n++;
  n += M.inf[s].filter(([t]) => base.on[t]).length;
  return n;
}

// the service raster (svc.bin): primary index per 100 m cell
export function parseSvc(buf) {
  const dv = new DataView(buf), x0 = dv.getInt32(4, true), y0 = dv.getInt32(8, true), W = dv.getUint16(12, true), H = dv.getUint16(14, true);
  const a = new Uint16Array(W * H); let o = 16, i = 0;
  while (o + 3 < buf.byteLength && i < a.length) { const v = dv.getUint16(o, true), n = dv.getUint16(o + 2, true); a.fill(v, i, i + n); i += n; o += 4; }
  return { x0, y0, W, H, cell: 100, a };
}

// the dark cells at time t (hours): 1 dark, 0 live or unserved; feeder switching shrinks the dark area from its edges
export function darkCells(M, svc, on, t) {
  const { W, H, a } = svc, dark = new Uint8Array(W * H);
  const pd = new Uint8Array(M.prim.length); M.prim.forEach((s, i) => { pd[i] = on[s] || !M.baseOn[s] ? 0 : 1; });
  let any = false;
  for (let c = 0; c < a.length; c++) if (a[c] !== 0xffff && pd[a[c]]) { dark[c] = 1; any = true; }
  const R = Math.round((restoreKm(t) * 1000) / svc.cell);
  if (!any || R <= 0) return dark;
  // distance (in cells, chamfer) from the nearest live served cell; dark cells closer than R come back
  const D = new Float32Array(W * H).fill(1e9);
  for (let c = 0; c < a.length; c++) if (a[c] !== 0xffff && !dark[c]) D[c] = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const c = j * W + i; let v = D[c]; if (i) v = Math.min(v, D[c - 1] + 1); if (j) { v = Math.min(v, D[c - W] + 1); if (i) v = Math.min(v, D[c - W - 1] + 1.414); if (i < W - 1) v = Math.min(v, D[c - W + 1] + 1.414); } D[c] = v; }
  for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) { const c = j * W + i; let v = D[c]; if (i < W - 1) v = Math.min(v, D[c + 1] + 1); if (j < H - 1) { v = Math.min(v, D[c + W] + 1); if (i < W - 1) v = Math.min(v, D[c + W + 1] + 1.414); if (i) v = Math.min(v, D[c + W - 1] + 1.414); } D[c] = v; }
  for (let c = 0; c < a.length; c++) if (dark[c] && D[c] <= R) dark[c] = 0;
  return dark;
}
export const cellOf = (svc, x, y) => { const i = Math.floor((x - svc.x0) / svc.cell), j = Math.floor((y - svc.y0) / svc.cell); return i < 0 || j < 0 || i >= svc.W || j >= svc.H ? -1 : j * svc.W + i; };

// the power part of a cascade at time t: dark substations, dark cells, residents without power, and every asset's state
//   states: 'ok' | 'backup' (running on its own supply, with hours left) | 'down'
export function powerCascade(M, svc, out, t) {
  const { on, via, dist } = energise(M, out);
  const darkSubs = [];
  M.subs.forEach((s, i) => { if (M.baseOn[i] && !on[i]) darkSubs.push(i); });
  const dark = darkCells(M, svc, on, t);
  // residents: each dark primary's share of its area still dark × its residents (assumes they're spread evenly in it)
  const nP = M.prim.length, tot = svc.count || (svc.count = (() => { const n = new Uint32Array(nP); for (const v of svc.a) if (v !== 0xffff) n[v]++; return n; })()), dk = new Uint32Array(nP);
  for (let c = 0; c < dark.length; c++) if (dark[c]) dk[svc.a[c]]++;
  let people = 0, peopleT0 = 0;
  for (let p = 0; p < nP; p++) { const s = M.subs[M.prim[p]]; if (!M.baseOn[M.prim[p]]) continue; if (!on[M.prim[p]]) peopleT0 += s.pop; if (tot[p]) people += (s.pop * dk[p]) / tot[p]; }
  const assets = [];
  for (const [ai, a] of M.assets.entries()) {
    const c = cellOf(svc, a.x, a.y);
    const own = a.sub >= 0 && 'IR'.includes(M.subs[a.sub].k);
    const lost = own ? !on[a.sub] : c >= 0 && svc.a[c] !== 0xffff ? !!dark[c] : a.sub >= 0 && !on[a.sub];
    if (!lost) continue;
    const b = BACKUP[a.s] ?? 0;
    assets.push({ i: ai, state: t < b ? 'backup' : 'down', left: Math.max(0, b - t) });
  }
  let signals = 0;
  for (let k = 0; k < M.signals.length; k += 2) { const c = cellOf(svc, M.signals[k], M.signals[k + 1]); if (c >= 0 && dark[c]) signals++; }
  // long back-feeds: live primaries now hanging ≥ 5 km further (over 60 kV) from a transmission node than before
  const strained = [];
  for (const i of M.prim) if (on[i] && M.baseOn[i] && dist[i] - M.baseDist[i] > 5000) strained.push(i);
  let strainedPeople = 0; for (const i of strained) strainedPeople += M.subs[i].pop;
  return { on, via, darkSubs, dark, people, peopleT0, assets, signals, strained, strainedPeople };
}
