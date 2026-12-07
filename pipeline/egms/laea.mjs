// EPSG:3035 (ETRS89 / LAEA Europe) forward and inverse, ellipsoidal (EPSG Guidance Note 7-2, §1.3.4.2).
const a = 6378137, e2 = 0.0066943800229, e = Math.sqrt(e2), r = Math.PI / 180, l0 = 10 * r, p0 = 52 * r, FE = 4321000, FN = 3210000;
const q = (p) => (1 - e2) * (Math.sin(p) / (1 - e2 * Math.sin(p) ** 2) - (1 / (2 * e)) * Math.log((1 - e * Math.sin(p)) / (1 + e * Math.sin(p))));
const qP = q(Math.PI / 2), q0 = q(p0), Rq = a * Math.sqrt(qP / 2), b0 = Math.asin(q0 / qP);
const D = (a * (Math.cos(p0) / Math.sqrt(1 - e2 * Math.sin(p0) ** 2))) / (Rq * Math.cos(b0));
export function toLAEA(lon, lat) {
  const b = Math.asin(q(lat * r) / qP), dl = lon * r - l0;
  const B = Rq * Math.sqrt(2 / (1 + Math.sin(b0) * Math.sin(b) + Math.cos(b0) * Math.cos(b) * Math.cos(dl)));
  return [FE + B * D * Math.cos(b) * Math.sin(dl), FN + (B / D) * (Math.cos(b0) * Math.sin(b) - Math.sin(b0) * Math.cos(b) * Math.cos(dl))];
}
export function fromLAEA(E, N) {
  const x = E - FE, y = N - FN, rho = Math.sqrt((x / D) ** 2 + (D * y) ** 2), C = 2 * Math.asin(rho / (2 * Rq));
  const bp = Math.asin(Math.cos(C) * Math.sin(b0) + (D * y * Math.sin(C) * Math.cos(b0)) / rho);
  const lon = l0 + Math.atan2(x * Math.sin(C), D * rho * Math.cos(b0) * Math.cos(C) - D * D * y * Math.sin(b0) * Math.sin(C));
  const e4 = e2 * e2, e6 = e4 * e2;
  const lat = bp + (e2 / 3 + (31 * e4) / 180 + (517 * e6) / 5040) * Math.sin(2 * bp) + ((23 * e4) / 360 + (251 * e6) / 3780) * Math.sin(4 * bp) + ((761 * e6) / 45360) * Math.sin(6 * bp);
  return [lon / r, lat / r];
}
