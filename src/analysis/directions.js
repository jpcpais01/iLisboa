// The light directions each analysis integrates over, in the scene frame (x east, y up, −z north).
import * as THREE from 'three';
import { sunDirection } from '../sun.js';
import { PVGIS } from './pvgis.js';

export const LAT = 38.7167, LON = -9.139;
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MID = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349];   // mid-month day of year (PVGIS averages a month)
export const STEP_MIN = 10;   // sun hours resolution; 96 slots of 10 min (4 channels × 24 bits) hold the longest day

// shuffled so a partial sum already stands for the whole (a long exposure that sharpens rather than wipes in)
function shuffle(a, seed = 7) { let s = seed; for (let i = a.length - 1; i > 0; i--) { s = (s * 16807) % 2147483647; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// one day: the sun every 10 minutes while it is up (clock time, the HUD's day); each lit step sets its bit
export function dayDirections(doy, utcOffset) {
  const out = [], v = new THREE.Vector3();
  let first = -1;
  for (let k = 0; k < 24 * 60 / STEP_MIN; k++) {
    const h = (k + 0.5) * STEP_MIN / 60;
    sunDirection(h, LAT, LON, v, doy, utcOffset);
    if (v.y < Math.sin(0.5 * Math.PI / 180)) continue;   // below the horizon (or the haze of the last half degree)
    if (first < 0) first = k;
    out.push({ d: v.clone(), bit: k - first, h });
  }
  return { dirs: shuffle(out), t0: first * STEP_MIN / 60, n: out.length };
}

// a year of Lisbon's real light: the sun at each PVGIS hour of each month's average day, carrying the beam and the
// circumsolar share of the diffuse (Hay–Davies), plus 32 patches of the sky dome for the isotropic rest. Weights are
// kWh/m² on a surface facing the direction (the pass multiplies by cos). Checked against PVGIS for open planes:
// flat 1757, 33° south 2009 (PVGIS 2005), south wall 1285 (PVGIS 1284 kWh/m²·yr).
export function yearDirections() {
  const sun = [], v = new THREE.Vector3();
  let skyIso = 0, ghi = 0;
  PVGIS.forEach((rows, m) => {
    const I0 = 1361 * (1 + 0.033 * Math.cos((2 * Math.PI * MID[m]) / 365));
    for (const [h, gb, gd] of rows) {
      ghi += (gb + gd) * DAYS[m];
      sunDirection(h + 0.5, LAT, LON, v, MID[m], 0);   // PVGIS hours are UTC, the value is the hour's mean
      const s = v.y;
      if (s <= 0.01) { skyIso += gd * DAYS[m]; continue; }
      const A = Math.min(1, gb / s / I0);   // anisotropy index: how clear the sky is toward the sun
      sun.push({ d: v.clone(), w: ((gb + gd * A) / s) * DAYS[m] / 1000, m, win: m >= 9 || m <= 2 });
      skyIso += gd * (1 - A) * DAYS[m];
    }
  });
  skyIso /= 1000; ghi /= 1000;
  // sky: four bands of elevation, patches of equal azimuth; weights so an open horizontal roof gets exactly skyIso
  const sky = [], bands = [[0, 15, 12], [15, 35, 10], [35, 60, 7], [60, 90, 3]];
  let norm = 0;
  for (const [e0, e1, n] of bands) {
    const r = Math.PI / 180, om = (2 * Math.PI * (Math.sin(e1 * r) - Math.sin(e0 * r))) / n, e = ((e0 + e1) / 2) * r;
    for (let i = 0; i < n; i++) {
      const az = ((i + 0.5 + (n % 2) * 0.25) / n) * 2 * Math.PI;
      const d = new THREE.Vector3(Math.sin(az) * Math.cos(e), Math.sin(e), -Math.cos(az) * Math.cos(e));
      sky.push({ d, w: om }); norm += om * d.y;
    }
  }
  for (const s of sky) s.w *= skyIso / norm;
  return { dirs: shuffle([...sun, ...sky]), ghi, refl: 0.2 * ghi };
}
