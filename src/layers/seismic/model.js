// The physics of the seismic layers, kept in one small module so every number on screen can be traced to a published
// method (and tested in node: node src/layers/seismic/model.test.mjs).
//
// 1. Shaking: macroseismic intensity (EMS-98 ≈ MMI at these levels) from magnitude and distance by the intensity
//    prediction equation of Atkinson & Wald (2007, SRL 78(3)), central/eastern North America coefficients: a stable
//    region with low attenuation, which is what lets the great Atlantic earthquakes of 1755 and 1969 be felt so far
//    inland. Finite faults use the distance to the rupture, not to its centre. σ ≈ 0.8 units for one site.
// 2. Site: soft ground shakes harder. ΔI = 2.4·log10(400 / Vs30), Vs30 from public/layers/seismic/soil.bin. 2.4 is
//    3.66 (MMI per decade of PGA, Wald et al. 1999) × 0.65 (the Borcherdt 1994 short-period amplification exponent).
// 3. Damage: the macroseismic method of Lagomarsino & Giovinazzi (2006, Bull. Earthq. Eng. 4): mean damage grade
//    μD = 2.5·[1 + tanh((I + 6.25·V − 13.1) / 2.3)] from the building's vulnerability index V (by type and era, with the
//    storey-count modifier), and the beta distribution (t = 8) over the EMS-98 grades D0 none … D5 destruction.
// The same formulas are written in GLSL in materials.js (seismicGLSL) for the per-building colouring: keep them in step.

export const AW07 = { c1: 11.72, c2: 2.36, c3: 0.1155, c4: -0.44, c5: -0.002044, c6: 2.31, c7: -0.479, h: 17, Rt: 80 };
export const SIGMA = 0.8;
export const VREF = 400, SITE_K = 2.4;

// distance (km) from a site to a source: a point (lat, lon) or a line (rupture trace [[lat, lon], [lat, lon]])
const KM = 111.2;
export function epiKm(lat, lon, src) {
  const kx = Math.cos(((lat + src.lat) / 2) * Math.PI / 180) * KM;
  if (!src.line) return Math.hypot((lon - src.lon) * kx, (lat - src.lat) * KM);
  const [[a0, o0], [a1, o1]] = src.line;
  const px = (lon - o0) * kx, py = (lat - a0) * KM, dx = (o1 - o0) * kx, dy = (a1 - a0) * KM;
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - t * dx, py - t * dy);
}

// intensity on an average site (DYFI's own mix of sites), M moment magnitude, D epicentral/rupture distance km, depth km
export function intensityAvg(M, D, depth = 10) {
  const c = AW07, h = Math.max(c.h, depth || 0), R = Math.sqrt(D * D + h * h), lR = Math.log10(R);
  const B = R > c.Rt ? Math.log10(R / c.Rt) : 0;
  return c.c1 + c.c2 * (M - 6) + c.c3 * (M - 6) ** 2 + c.c4 * lR + c.c5 * R + c.c6 * B + c.c7 * M * lR;
}
export const siteTerm = (vs30) => (vs30 > 0 ? SITE_K * Math.log10(VREF / Math.min(1000, Math.max(150, vs30))) : 0);
export const intensityAt = (src, lat, lon, vs30) => Math.max(1, intensityAvg(src.M, epiKm(lat, lon, src), src.depth) + siteTerm(vs30) + (src.bias || 0));

export const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
export const roman = (I) => ROMAN[Math.max(1, Math.min(12, Math.round(I)))];
// EMS-98 short descriptions (European Macroseismic Scale 1998, Grünthal ed.)
export const EMS = ['', 'Não sentido', 'Raramente sentido', 'Fraco', 'Largamente observado', 'Forte', 'Ligeiramente danoso',
  'Danoso', 'Gravemente danoso', 'Destruidor', 'Muito destruidor', 'Devastador', 'Completamente devastador'];
// ShakeMap's intensity colours (Worden et al.), the ones emergency services already read
export const MMI_COL = ['#ffffff', '#ffffff', '#bfccff', '#a0e6ff', '#80ffff', '#7aff93', '#ffff00', '#ffc800', '#ff9100', '#ff0000', '#c80000', '#800000', '#500000'];

// ── building types: era (the façade genome's, src/materials.js) → EMS-98 class and vulnerability index V ──
// V: Lagomarsino & Giovinazzi 2006 typologies, read for Lisbon's stock as LNEC's and the city's risk studies do
// (Pombaline gaiola better than rubble masonry; the 1880–1930 'gaioleiro' the weakest; mixed masonry/RC slabs 1930–60;
// RC frames before and after the 1983 RSA code; post-1995 design). Types are an estimate where the era is.
export const TYPES = [
  null,
  { id: 'vern', name: 'Alvenaria antiga (antes de 1755 / vernácula)', ems: 'A', V: 0.86, mas: true },
  { id: 'pomb', name: 'Pombalino (gaiola, 1755–1880)', ems: 'B', V: 0.76, mas: true },
  { id: 'gaio', name: 'Gaioleiro (alvenaria fraca, 1880–1930)', ems: 'A–B', V: 0.84, mas: true },
  { id: 'placa', name: 'Alvenaria com placa de betão (1930–60)', ems: 'C', V: 0.62, mas: true },
  { id: 'rc1', name: 'Betão armado sem cálculo sísmico (1955–83)', ems: 'C', V: 0.52 },
  { id: 'rc2', name: 'Betão armado, RSA 1983 (1975–95)', ems: 'D', V: 0.44 },
  { id: 'rc3', name: 'Betão armado moderno (depois de 1995)', ems: 'D–E', V: 0.36 },
  { id: 'church', name: 'Igreja / alvenaria monumental', ems: 'A', V: 0.90, mas: true },
  { id: 'palace', name: 'Palácio / edifício nobre de alvenaria', ems: 'B', V: 0.80, mas: true },
];
// storey modifier ΔV (Giovinazzi & Lagomarsino 2004): masonry low −0.04, mid +0.04, high +0.08; RC by era
export function vIndex(type, storeys) {
  const t = TYPES[type]; if (!t) return 0.5;
  let d;
  if (t.mas) d = storeys <= 2 ? -0.04 : storeys <= 5 ? 0.04 : 0.08;
  else if (type === 5) d = storeys <= 3 ? -0.02 : storeys <= 7 ? 0.02 : 0.06;
  else d = storeys <= 3 ? -0.02 : storeys <= 7 ? 0 : 0.04;
  return t.V + d;
}
export const meanDamage = (I, V) => 2.5 * (1 + Math.tanh((I + 6.25 * V - 13.1) / 2.3));

// beta distribution over damage grades (Lagomarsino & Giovinazzi): x on [0, 6], t = 8, grade Dk = x in [k, k + 1],
// so the discrete mean is the beta mean − 0.5 = μD. Returns P(D0)…P(D5).
function lgamma(z) {   // Lanczos
  const g = 7, C = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1; let x = C[0]; for (let i = 1; i < g + 2; i++) x += C[i] / (z + i);
  const t = z + g + 0.5; return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
function betacf(a, b, x) {   // continued fraction (Numerical Recipes 6.4)
  let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - (qab * x) / qap; if (Math.abs(d) < 1e-30) d = 1e-30; d = 1 / d; let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m; let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30; c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30; d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30; c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30; d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 3e-12) break;
  }
  return h;
}
function ibeta(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}
export function damagePmf(muD) {
  const t = 8, m = Math.min(4.9, Math.max(0.05, muD));
  const r = t * (0.007 * m ** 3 - 0.0525 * m ** 2 + 0.2875 * m);
  const F = [0, 1, 2, 3, 4, 5, 6].map((k) => ibeta(k / 6, r, t - r));
  return [0, 1, 2, 3, 4, 5].map((k) => Math.max(0, F[k + 1] - F[k]));
}
export const GRADES = ['D0 sem dano', 'D1 ligeiro', 'D2 moderado', 'D3 grave', 'D4 muito grave', 'D5 colapso'];
export const DMG_COL = ['#3f9b5a', '#a6c94b', '#f2d03b', '#f28c28', '#d7301f', '#7f0000'];

// ── scenarios ──
// calib: sites where the intensity is historically known; bias = their mean residual (stated on the card; none = raw model)
export const SCENARIOS = [
  { id: '1755', name: '1755 · Grande Terramoto', M: 8.5, depth: 20, line: [[36.55, -11.30], [37.35, -9.85]], lat: 36.95, lon: -10.6,
    note: 'Mw 8.5 (estimativas 8.5–8.7). Fonte ainda debatida: Banco de Gorringe / falha Marquês de Pombal, a ~160–230 km de Lisboa. Na Baixa a intensidade histórica foi X; nas colinas VIII–IX.',
    calib: [[38.7105, -9.1380, 10], [38.7175, -9.1310, 9]] },   // Baixa X, Graça hill IX
  { id: '1531', name: '1531 · Vale do Tejo', M: 6.9, depth: 10, lat: 38.98, lon: -8.92,
    note: 'Mw ~6.5–7 no Vale Inferior do Tejo (epicentro incerto, perto de Vila Franca/Azambuja). Lisboa sofreu danos graves (VIII–IX).' },
  { id: '1909', name: '1909 · Benavente', M: 6.0, depth: 10, lat: 38.95, lon: -8.82,
    note: 'Mw ~6.0 a 23 de abril de 1909. Benavente e Samora Correia arrasadas (IX–X); em Lisboa VI–VII.' },
  { id: '1969', name: '1969 · Gorringe', M: 7.8, depth: 22, lat: 36.01, lon: -10.57,
    note: 'Mw 7.8 a 28 de fevereiro de 1969, a ~330 km. Sentido em Lisboa (VI); poucos danos.' },
];
export function scenarioBias(sc, vsAt) {
  if (!sc.calib) return 0;
  return sc.calib.reduce((s, [la, lo, I]) => s + I - (intensityAvg(sc.M, epiKm(la, lo, sc), sc.depth) + siteTerm(vsAt(la, lo))), 0) / sc.calib.length;
}

// the building type the shader picks (keep in step with SEISMIC_GLSL in materials.js): genome era 1–7, else by style variant
export function typeFor({ era = 0, variant = 1, ms = 0, h = 10 }) {
  if (era > 0) return era;
  return variant === 0 ? 2 : variant === 1 ? 1 : variant === 2 ? 3 : variant === 3 ? (h > 40 ? 7 : 6) : variant === 4 ? 9 : variant === 5 ? 8
    : variant >= 8 ? (ms < 0.6 ? 5 : ms < 0.8 ? 4 : 6) : 5;
}
