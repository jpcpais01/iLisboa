// GNSS interference watch: where aircraft lose GPS accuracy, from open ADS-B (adsb.lol, readsb fields).
//
// Every aircraft broadcasts how sure it is of its own position (NACp, navigation accuracy category). Honest GPS gives
// NACp 8–11 (better than 93 m); a jammed or spoofed receiver drops to 0–7. Binned into ~50 km hexagons over 10-minute
// buckets, the share of aircraft reporting low accuracy maps interference (method of gpsjam.org: green < 2 %, yellow
// 2–10 %, red > 10 %, with one bad aircraft forgiven per hex so a single faulty transponder does not paint a hex).
//
// Sources: where aircraft LOSE GPS is close to the jammer's radio horizon (d ≈ 4.12·(√h_aircraft + √h_jammer) km), so
// the loss points of many aircraft ring the jammer. A least-squares fit of that ring gives an estimated source location
// (NLLS method of Liu et al., ION 2022 / NAVIGATION 72(3)). Estimates only: weak jammers lose aircraft inside the horizon.
export const R_KM = 6371.0088, HEX_KM = 28, BUCKET_S = 600, KEEP_S = 86400;
export const BAD_NACP = 8;   // NACp < 8 = position error ≥ 93 m

// sinusoidal (equal-area) km plane, flat-top axial hexes of HEX_KM circumradius
const D2R = Math.PI / 180;
export function toXY(lat, lon) { return [R_KM * lon * D2R * Math.cos(lat * D2R), R_KM * lat * D2R]; }
export function toLL(x, y) { const lat = y / R_KM / D2R; return [lat, x / (R_KM * Math.cos(lat * D2R)) / D2R]; }
export function hexOf(lat, lon) {
  const [x, y] = toXY(lat, lon), s = HEX_KM;
  const qf = ((2 / 3) * x) / s, rf = ((-1 / 3) * x + (Math.sqrt(3) / 3) * y) / s;
  let q = Math.round(qf), r = Math.round(rf); const sf = -qf - rf; let ss = Math.round(sf);
  const dq = Math.abs(q - qf), dr = Math.abs(r - rf), ds = Math.abs(ss - sf);
  if (dq > dr && dq > ds) q = -r - ss; else if (dr > ds) r = -q - ss;
  return `${q},${r}`;
}
export function hexCenter(id) { const [q, r] = id.split(',').map(Number), s = HEX_KM; return toLL(s * 1.5 * q, s * Math.sqrt(3) * (r + q / 2)); }
export function hexCorners(id) {   // lat/lon of the 6 corners (for drawing)
  const [q, r] = id.split(',').map(Number), s = HEX_KM, cx = s * 1.5 * q, cy = s * Math.sqrt(3) * (r + q / 2), out = [];
  for (let k = 0; k < 6; k++) { const a = (Math.PI / 3) * k; out.push(toLL(cx + s * Math.cos(a), cy + s * Math.sin(a))); }
  return out;
}
export const pctOf = (n, bad) => (n > 0 ? Math.max(0, bad - 1) / n : 0);
export const levelOf = (n, bad) => (n < 3 ? -1 : pctOf(n, bad) > 0.1 ? 2 : pctOf(n, bad) >= 0.02 ? 1 : 0);   // -1 too few aircraft

export function isBad(a) {
  if (a.gpsOkBefore != null) return true;   // readsb: GPS lost, position now from MLAT / last good fix
  return a.nac_p != null && a.nac_p < BAD_NACP;
}
const usable = (a) => a.lat != null && a.lon != null && a.alt_baro !== 'ground' && (a.seen_pos ?? 0) < 60 && a.nac_p != null && !/^(tisb|mode_s)/.test(a.type || '');

export class GnssWatch {
  constructor() { this.buckets = new Map(); this.prev = new Map(); this.loss = []; }
  // one poll of /v2/point (any region): folds aircraft into the current bucket, notes where aircraft lost GPS
  ingest(ac, t) {
    const b = Math.floor(t / BUCKET_S) * BUCKET_S;
    let B = this.buckets.get(b); if (!B) this.buckets.set(b, (B = new Map()));
    for (const a of ac || []) {
      if (!usable(a)) continue;
      const bad = isBad(a), id = hexOf(a.lat, a.lon);
      let c = B.get(id); if (!c) B.set(id, (c = new Map()));
      c.set(a.hex, (c.get(a.hex) || 0) | (bad ? 1 : 0) | 2);
      const p = this.prev.get(a.hex), altM = Math.max(0, (+a.alt_geom || +a.alt_baro || 0) * 0.3048);
      // GPS lost: readsb remembers the last good fix; else our previous good sighting of the same aircraft
      if (bad && (!p || !p.bad || t - p.t > 900)) {
        const lat = a.gpsOkLat ?? (p && !p.bad ? p.lat : null), lon = a.gpsOkLon ?? (p && !p.bad ? p.lon : null);
        if (lat != null && lon != null && (!p || t - p.lossT > 1800)) { this.loss.push([+lat.toFixed(3), +lon.toFixed(3), Math.round(p?.alt ?? altM), t]); if (p) p.lossT = t; }
      }
      this.prev.set(a.hex, { bad, lat: a.lat, lon: a.lon, alt: altM, t, lossT: p?.lossT || 0 });
    }
    this.prune(t);
  }
  prune(t) {
    for (const k of this.buckets.keys()) if (k < t - KEEP_S) this.buckets.delete(k);
    this.loss = this.loss.filter((l) => l[3] >= t - KEEP_S).slice(-4000);
    for (const [k, p] of this.prev) if (t - p.t > 3600) this.prev.delete(k);
  }
  // per hex: aircraft·bucket presences and bad ones over the last hour and the last 24 h
  cells(t) {
    const out = new Map();
    for (const [b, B] of this.buckets) {
      const recent = b >= t - 3600;
      for (const [id, c] of B) {
        let o = out.get(id); if (!o) out.set(id, (o = { n24: 0, b24: 0, n1: 0, b1: 0 }));
        for (const f of c.values()) { o.n24++; if (f & 1) o.b24++; if (recent) { o.n1++; if (f & 1) o.b1++; } }
      }
    }
    return out;
  }
  // hourly series of the bad share for the hexes that matter (red or yellow in 24 h)
  series(t, ids) {
    const H = 24, out = {};
    for (const id of ids) out[id] = new Array(H).fill(null).map(() => [0, 0]);
    for (const [b, B] of this.buckets) {
      const h = H - 1 - Math.floor((t - b) / 3600); if (h < 0 || h >= H) continue;
      for (const id of ids) { const c = B.get(id); if (!c) continue; for (const f of c.values()) { out[id][h][0]++; if (f & 1) out[id][h][1]++; } }
    }
    return out;
  }
  toJSON(t) {
    const C = this.cells(t), cells = [];
    for (const [id, o] of C) { const [lat, lon] = hexCenter(id); cells.push([id, +lat.toFixed(3), +lon.toFixed(3), o.n24, o.b24, o.n1, o.b1]); }
    const hot = cells.filter((c) => levelOf(c[3], c[4]) > 0).map((c) => c[0]);
    return {
      t, method: 'NACp<8 share per ~50 km hex (gpsjam method); sources by NLLS on GPS-loss points (Liu et al. 2022)',
      cells, series: this.series(t, hot), loss: this.loss.filter((l) => l[3] >= t - 6 * 3600), sources: estimateSources(this.loss.filter((l) => l[3] >= t - 6 * 3600)),
      buckets: [...this.buckets].map(([b, B]) => [b, [...B].map(([id, c]) => [id, [...c.values()].filter((f) => f & 1).length, c.size])]),
    };
  }
  static fromJSON(j) {   // restart: counts survive (aircraft identities do not need to)
    const w = new GnssWatch();
    for (const [b, list] of j?.buckets || []) {
      const B = new Map();
      for (const [id, bad, n] of list) { const c = new Map(); for (let i = 0; i < n; i++) c.set('r' + i, (i < bad ? 1 : 0) | 2); B.set(id, c); }
      w.buckets.set(b, B);
    }
    w.loss = j?.loss || [];
    return w;
  }
}

// cluster loss points (single link, 250 km), then fit the ring: min Σ (|J − p_i| − d_i)², d_i = radio horizon
export function estimateSources(loss) {
  const P = loss.map(([lat, lon, alt]) => { const [x, y] = toXY(lat, lon); return { x, y, d: 4.12 * (Math.sqrt(Math.max(alt, 300)) + Math.sqrt(10)) }; });
  const seen = new Uint8Array(P.length), out = [];
  for (let i = 0; i < P.length; i++) {
    if (seen[i]) continue;
    const g = [i]; seen[i] = 1;
    for (let k = 0; k < g.length; k++) for (let j = 0; j < P.length; j++) if (!seen[j] && Math.hypot(P[g[k]].x - P[j].x, P[g[k]].y - P[j].y) < 250) { seen[j] = 1; g.push(j); }
    if (g.length < 6) continue;
    const pts = g.map((k) => P[k]);
    let x = pts.reduce((s, p) => s + p.x, 0) / pts.length, y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    for (let it = 0; it < 60; it++) {   // Gauss–Newton
      let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
      for (const p of pts) { const dx = x - p.x, dy = y - p.y, r = Math.hypot(dx, dy) || 1e-6, e = r - p.d, jx = dx / r, jy = dy / r; a11 += jx * jx; a12 += jx * jy; a22 += jy * jy; b1 += jx * e; b2 += jy * e; }
      const det = a11 * a22 - a12 * a12 + 1e-9, sx = (a22 * b1 - a12 * b2) / det, sy = (a11 * b2 - a12 * b1) / det;
      x -= sx; y -= sy; if (Math.hypot(sx, sy) < 0.05) break;
    }
    const rms = Math.sqrt(pts.reduce((s, p) => s + (Math.hypot(x - p.x, y - p.y) - p.d) ** 2, 0) / pts.length);
    // geometry: loss points all on one side of the fit leave it poorly fixed — the angular spread says how well
    const ang = pts.map((p) => Math.atan2(p.y - y, p.x - x)).sort((a, b) => a - b);
    let gap = 0; for (let k = 0; k < ang.length; k++) gap = Math.max(gap, ((ang[(k + 1) % ang.length] - ang[k]) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI);
    const [lat, lon] = toLL(x, y);
    out.push({ lat: +lat.toFixed(3), lon: +lon.toFixed(3), n: pts.length, rmsKm: Math.round(rms), coverDeg: Math.round(360 - (gap * 180) / Math.PI), conf: rms < 40 && gap < Math.PI ? 'alta' : rms < 80 && gap < 1.5 * Math.PI ? 'média' : 'baixa' });
  }
  return out;
}
