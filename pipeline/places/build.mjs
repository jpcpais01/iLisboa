// Place names for the "Nomes" layer (src/layers/places.js), run by the fetch-places GitHub Action.
//   node pipeline/places/build.mjs <features.geojsonseq>…   (osmium export, see .github/workflows/fetch-places.yml)
// → public/layers/places.json          every label but streets: settlements, neighbourhoods, freguesias, concelhos,
//                                      peaks, capes, beaches, water, parks, motorway shields. One small file, Portugal-wide.
// → public/layers/streets/<i>_<j>.json street and square names, in 2 km cells, loaded only near the camera
// Each label carries its own visible range in metres of camera distance (r: farthest, m: nearest) and an importance (p),
// so the client only projects, sorts and drops collisions: the cartography is decided here, once.
import { createReadStream, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fwd } from '../../api/_lib/geo.js';

const OUT = 'public/layers', SDIR = `${OUT}/streets`, CELL = 2000;
// the detailed city (402 areas) with a margin: small places only matter where the camera can get close to them
const LOCAL = { W: -9.70, S: 38.28, E: -8.45, N: 39.10 };
const STREETS = { W: -9.53, S: 38.40, E: -8.62, N: 38.98 };
const inB = (B, lon, lat) => lon > B.W && lon < B.E && lat > B.S && lat < B.N;
const R = (v) => Math.round(v);
// street classes (0 widest): the client sizes and ranges each; service roads, tracks and paths stay unnamed
const HW = { motorway: 0, trunk: 0, primary: 1, secondary: 2, tertiary: 3, unclassified: 4, residential: 4, living_street: 5, pedestrian: 5, footway: 6, steps: 6 };

const places = [], admins = [], streetWays = [], refWays = [], areasNamed = [];
for (const file of process.argv.slice(2)) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (let line of rl) {
    line = line.replace(/^\x1e/, '').trim(); if (!line) continue;
    let f; try { f = JSON.parse(line); } catch { continue; }
    const t = f.properties || {}, g = f.geometry; if (!g) continue;
    const name = t['name:pt'] || t.name;
    if (t.boundary === 'administrative' && (g.type === 'Polygon' || g.type === 'MultiPolygon')) { if (name && (t.admin_level === '7' || t.admin_level === '8')) admins.push({ name, lvl: +t.admin_level, g }); continue; }
    if (t.highway && g.type === 'LineString') {
      if (t.footway === 'sidewalk' || t.footway === 'crossing') continue;
      const [lon, lat] = g.coordinates[0];
      if ((t.highway === 'motorway' || t.highway === 'trunk') && t.ref && inB(LOCAL, lon, lat)) refWays.push({ ref: t.ref, hw: t.highway, c: g.coordinates });
      if (name && inB(STREETS, lon, lat) && HW[t.highway] != null && !t.tunnel) streetWays.push({ name, cls: HW[t.highway], c: g.coordinates });
      continue;
    }
    if (!name) continue;
    if (g.type === 'Point') places.push({ name, t, lon: g.coordinates[0], lat: g.coordinates[1] });
    else if (g.type === 'Polygon' || g.type === 'MultiPolygon') areasNamed.push({ name, t, g });
  }
}
console.log('read', { places: places.length, admins: admins.length, streetWays: streetWays.length, refWays: refWays.length, areas: areasNamed.length });

// ─── geometry helpers (local metres) ───
const ringXY = (ring) => ring.map(([lon, lat]) => fwd(lat, lon));
const polysOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map((p) => p.map(ringXY));
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };
const polyArea = (p) => Math.abs(ringArea(p[0])) - p.slice(1).reduce((s, h) => s + Math.abs(ringArea(h)), 0);
function inside(p, x, y) { let c = false; for (const r of p) for (let i = 0, j = r.length - 1; i < r.length; j = i++) { if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; } return c; }
function segDist2(x, y, a, b) { let dx = b[0] - a[0], dy = b[1] - a[1], t = dx || dy ? ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy) : 0; t = Math.max(0, Math.min(1, t)); dx = a[0] + t * dx - x; dy = a[1] + t * dy - y; return dx * dx + dy * dy; }
function edgeDist(p, x, y) { let d = Infinity; for (const r of p) for (let i = 0, j = r.length - 1; i < r.length; j = i++) d = Math.min(d, segDist2(x, y, r[i], r[j])); return (inside(p, x, y) ? 1 : -1) * Math.sqrt(d); }
// pole of inaccessibility (the polylabel method): the point inside farthest from every edge, where a name sits best
function polylabel(p, precision) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of p[0]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const size = Math.min(x1 - x0, y1 - y0); if (!size) return [x0, y0];
  precision ??= Math.max(5, size / 200);
  const cell = (x, y, h) => { const d = edgeDist(p, x, y); return { x, y, h, d, max: d + h * Math.SQRT2 }; };
  const q = [];
  for (let x = x0; x < x1; x += size) for (let y = y0; y < y1; y += size) q.push(cell(x + size / 2, y + size / 2, size / 2));
  let best = cell((x0 + x1) / 2, (y0 + y1) / 2, 0);
  for (let n = 0; q.length && n < 20000; n++) {
    let k = 0; for (let i = 1; i < q.length; i++) if (q[i].max > q[k].max) k = i;
    const c = q.splice(k, 1)[0];
    if (c.d > best.d) best = c;
    if (c.max - best.d <= precision) continue;
    const h = c.h / 2;
    q.push(cell(c.x - h, c.y - h, h), cell(c.x + h, c.y - h, h), cell(c.x - h, c.y + h, h), cell(c.x + h, c.y + h, h));
  }
  return [best.x, best.y, best.d];
}
const biggest = (g) => polysOf(g).sort((a, b) => polyArea(b) - polyArea(a))[0];

// ─── labels ───
// kinds (the client styles each): cap city town vil ham sub qua nbh loc sq frg mun peak cape beach bay isl water park ref
const out = [];
const add = (name, kind, x, y, r, m, p, extra = {}) => out.push({ n: name, k: kind, x: R(x), y: R(y), r: R(r), m: R(m), p: +p.toFixed(1), ...extra });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const popOf = (t) => { const v = parseInt(String(t.population || '').replace(/[^\d]/g, ''), 10); return Number.isFinite(v) ? v : 0; };

for (const { name, t, lon, lat } of places) {
  const [x, y] = fwd(lat, lon), local = inB(LOCAL, lon, lat), pop = popOf(t);
  if (/^cabo\s/i.test(name) && local && (t.place === 'locality' || t.natural === 'cape')) { if (!out.some((o) => o.n === name)) add(name, 'cape', x, y, 70000, 0, 55); continue; }
  switch (t.place) {
    case 'city': {
      if (t.capital === 'yes' || t.capital === '2') add(name, 'cap', x, y, 700000, 9000, 100);
      else add(name, 'city', x, y, clamp(45000 * Math.sqrt(Math.max(pop, 20000) / 20000), 60000, 320000), 2600, 80 + Math.log10(Math.max(pop, 1e4)) * 2);
      break;
    }
    case 'town': add(name, 'town', x, y, clamp(16000 * Math.pow(Math.max(pop, 3000) / 3000, 0.45), 16000, 90000), 1100, 60 + Math.log10(Math.max(pop, 1e3)) * 2); break;
    case 'village': if (local) add(name, 'vil', x, y, 9000, 280, 40 + Math.log10(Math.max(pop, 100))); break;
    case 'hamlet': case 'isolated_dwelling': if (local) add(name, 'ham', x, y, t.place === 'hamlet' ? 3600 : 1800, 120, t.place === 'hamlet' ? 24 : 18); break;
    case 'suburb': if (local) add(name, 'sub', x, y, 15000, 650, 50); break;
    case 'quarter': if (local) add(name, 'qua', x, y, 6500, 260, 38); break;
    case 'neighbourhood': if (local) add(name, 'nbh', x, y, 3800, 110, 33); break;
    case 'locality': if (local) add(name, 'loc', x, y, 2600, 90, 22); break;
    case 'square': if (local) add(name, 'sq', x, y, 2200, 0, 30); break;
    case 'island': case 'islet': if (local) add(name, 'isl', x, y, t.place === 'island' ? 30000 : 4000, 0, 36); break;
  }
  if (!t.place && local) {
    if (t.natural === 'peak' || t.natural === 'volcano') { const e = parseFloat(t.ele) || 0; if (e > 60 || t.wikidata) add(name, 'peak', x, y, clamp(14000 * Math.sqrt(Math.max(e, 100) / 300), 6000, 45000), 0, 30 + e / 60, e ? { ele: R(e) } : {}); }
    else if (t.natural === 'cape') add(name, 'cape', x, y, t.wikidata ? 70000 : 12000, 0, t.wikidata ? 55 : 30);
    else if (t.natural === 'beach') add(name, 'beach', x, y, 7000, 0, 26);
    else if (t.natural === 'bay') add(name, 'bay', x, y, 25000, 0, 40);
  }
}

const STREETY = /^(rua|avenida|av\.|travessa|cal[çc]ada|beco|escadinhas|estrada|alameda|caminho|cais)\b/i;
// squares mapped as areas, beaches, parks, lagoons
for (const { name, t, g } of areasNamed) {
  const p = biggest(g), [lon, lat] = (g.type === 'Polygon' ? g.coordinates : g.coordinates[0])[0][0];
  if (!p || !inB(LOCAL, lon, lat)) continue;
  const A = polyArea(p);
  if (name.length > 38 || / - |\\/.test(name)) continue;   // management zones and stop names, not places
  const at = () => polylabel(p);
  if (t.place === 'square' || (t.highway === 'pedestrian' && A > 600 && !STREETY.test(name))) { const [x, y] = at(); add(name, 'sq', x, y, clamp(Math.sqrt(A) * 26, 1900, 4200), 0, 28 + Math.log10(A) * 1.2); }
  else if (t.natural === 'beach' && A > 3000) { const [x, y] = at(); add(name, 'beach', x, y, 7000, 0, 26); }
  else if ((t.natural === 'water' || t.water) && A > 150000 && !/^(rio|ribeira)\b/i.test(name)) { const [x, y] = at(); add(name, 'water', x, y, clamp(Math.sqrt(A) * 18, 4000, 60000), 0, 34 + Math.log10(A)); }
  else if ((t.leisure === 'park' || t.leisure === 'nature_reserve' || ((t.boundary === 'protected_area' || t.boundary === 'national_park') && /^(parque|reserva|mata|tapada)/i.test(name)) || t.landuse === 'forest' && t.wikidata) && A > 40000) {
    const [x, y] = at(); add(name, 'park', x, y, clamp(Math.sqrt(A) * 12, 2500, 70000), clamp(Math.sqrt(A) * 0.15, 0, 3000), 28 + Math.log10(A) * 1.5);
  }
}

// concelhos (Portugal-wide) and freguesias (near the city), CAOP via OSM, at their poles of inaccessibility
const settled = out.filter((l) => l.k === 'city' || l.k === 'town' || l.k === 'cap');
for (const { name, lvl, g } of admins) {
  const p = biggest(g); if (!p) continue;
  const [x, y, d] = polylabel(p), A = polyArea(p);
  if (lvl === 7) {
    // a concelho named after its seat: the town's own label speaks for it (and reaches as far)
    const seat = settled.find((s) => s.n.toLowerCase() === name.toLowerCase() && inside(p, s.x, s.y));
    if (seat) { seat.r = Math.max(seat.r, 120000); seat.p = Math.max(seat.p, 70); continue; }
    add(name, 'mun', x, y, clamp(Math.sqrt(A) * 9, 60000, 200000), 11000, 66);
  } else {
    const [lon, lat] = (g.type === 'Polygon' ? g.coordinates : g.coordinates[0])[0][0];
    if (!inB(LOCAL, lon, lat)) continue;
    add(name.replace(/^União das [Ff]reguesias d[eoa]s? /, ''), 'frg', x, y, clamp(Math.sqrt(A) * 5, 9000, 26000), clamp(d * 0.9, 900, 2400), 44);
  }
}

// one name per place: a neighbourhood node, a freguesia and a suburb often share a name a few hundred metres apart
const RANK = { cap: 9, city: 8, town: 7, sub: 6, vil: 5, qua: 4, nbh: 3, frg: 2, loc: 1 };
out.sort((a, b) => b.p - a.p);
const kept = [];
for (const l of out) {
  const key = l.n.toLowerCase();
  const twin = kept.find((o) => o.n.toLowerCase() === key && Math.hypot(o.x - l.x, o.y - l.y) < (l.k === 'frg' || o.k === 'frg' ? 3500 : 800));
  if (twin) { twin.r = Math.max(twin.r, l.r); if ((RANK[l.k] ?? 0) > (RANK[twin.k] ?? 0)) twin.k = l.k; continue; }
  kept.push(l);
}

// motorway / trunk shields: one every ~4 km of each ref's carriageway
{
  const byRef = new Map();
  for (const w of refWays) { const ref = w.ref.split(';')[0].trim(); if (!byRef.has(ref)) byRef.set(ref, []); byRef.get(ref).push(w.c.map(([lon, lat]) => fwd(lat, lon))); }
  for (const [ref, lines] of byRef) {
    const pts = [];
    for (const l of lines) {
      let acc = 1500;
      for (let i = 1; i < l.length; i++) {
        const s = Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]); acc += s;
        if (acc > 4000) { acc = 0; const [x, y] = l[i]; if (!pts.some((q) => Math.hypot(q[0] - x, q[1] - y) < 2500)) pts.push([x, y]); }
      }
    }
    const motor = /^A\d/.test(ref);
    for (const [x, y] of pts) kept.push({ n: ref, k: 'ref', x: R(x), y: R(y), r: motor ? 32000 : 22000, m: 1400, p: motor ? 29 : 26 });
  }
}

// curated: the big water and land forms a map of Lisbon names, which OSM keeps as huge polygons or lines
const CUR = [
  ['Oceano Atlântico', 'sea', 38.62, -9.62, 600000, 8000, 90], ['Oceano Atlântico', 'sea', 39.30, -9.75, 600000, 30000, 88], ['Oceano Atlântico', 'sea', 38.25, -9.30, 600000, 30000, 88],
  ['Rio Tejo', 'water', 38.6935, -9.2050, 60000, 1800, 62, -12], ['Rio Tejo', 'water', 38.7790, -9.0700, 60000, 2500, 60, 62], ['Rio Tejo', 'water', 38.6930, -9.1500, 40000, 900, 58, 8],
  ['Mar da Palha', 'water', 38.700, -9.040, 90000, 2500, 64], ['Estuário do Tejo', 'water', 38.80, -8.98, 140000, 9000, 58],
  ['Estuário do Sado', 'water', 38.47, -8.80, 140000, 6000, 56], ['Lagoa de Albufeira', 'water', 38.508, -9.170, 30000, 600, 40],
  ['Serra de Sintra', 'reg', 38.775, -9.430, 90000, 3500, 54], ['Serra da Arrábida', 'reg', 38.485, -8.990, 90000, 3500, 54],
  ['Península de Setúbal', 'reg', 38.57, -9.00, 220000, 22000, 60], ['Monsanto', 'park', 38.727, -9.188, 30000, 1200, 46],
];
for (const [n, k, lat, lon, r, m, p, ang] of CUR) { const [x, y] = fwd(lat, lon); kept.push({ n, k, x: R(x), y: R(y), r, m, p, ...(ang != null ? { a: ang } : {}) }); }

// heights off the same open DEM the country placeholder streams (Terrarium, z10 ≈ 150 m): the client prefers the city's own
// ground where it has it, so this only has to be right to a few metres for places out in the country
{
  const sharp = (await import('sharp')).default, Z = 10, cache = new Map();
  const tileOf = (lat, lon) => { const n = 2 ** Z, r = (lat * Math.PI) / 180; return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n]; };
  const inv = (x, y) => { const LAT0 = 38.71375, LON0 = -9.13975, P = (LAT0 * Math.PI) / 180; return [LAT0 + y / (111132.92 - 559.82 * Math.cos(2 * P) + 1.175 * Math.cos(4 * P)), LON0 + x / (111412.84 * Math.cos(P) - 93.5 * Math.cos(3 * P))]; };
  async function dem(tx, ty) {
    const k = `${tx}/${ty}`;
    if (!cache.has(k)) cache.set(k, (async () => {
      const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${tx}/${ty}.png`);
      if (!r.ok) return null;
      const { data, info } = await sharp(Buffer.from(await r.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
      return { data, ch: info.channels };
    })().catch(() => null));
    return cache.get(k);
  }
  let n = 0;
  for (const l of kept) {
    if (l.k === 'sea' || l.k === 'water' || l.k === 'bay') { l.e = 0; continue; }
    const [lat, lon] = inv(l.x, l.y), [fx, fy] = tileOf(lat, lon), tx = Math.floor(fx), ty = Math.floor(fy);
    const D = await dem(tx, ty); if (!D) continue;
    const i = Math.min(255, Math.floor((fx - tx) * 256)), j = Math.min(255, Math.floor((fy - ty) * 256)), o = (j * 256 + i) * D.ch;
    const h = D.data[o] * 256 + D.data[o + 1] + D.data[o + 2] / 256 - 32768;
    l.e = Math.max(0, R(h)); n++;
  }
  console.log('heights', n, 'from', cache.size, 'DEM tiles');
}
writeFileSync(`${OUT}/places.json`, JSON.stringify(kept.map((l) => [l.n, l.k, l.x, l.y, l.e ?? 0, l.r, l.m, l.p, l.a ?? null, l.ele ?? null])));
console.log('places', kept.length, Object.entries(kept.reduce((s, l) => ((s[l.k] = (s[l.k] || 0) + 1), s), {})).map((e) => e.join(' ')).join(', '));

// ─── streets: each name's ways chained end to end, cut into nearly straight runs; a label sits mid-run, along it ───
// a run carries its length (l): the client shows a name only where the run, as drawn on screen, is longer than the name
{
  const byName = new Map();
  for (const w of streetWays) { const k = `${w.name}|${w.cls}`; if (!byName.has(k)) byName.set(k, []); byName.get(k).push(w.c.map(([lon, lat]) => fwd(lat, lon))); }
  const cells = new Map(), squares = kept.filter((l) => l.k === 'sq');
  const put = (name, cls, x, y, ang, l) => {
    const k = `${Math.floor(x / CELL)}_${Math.floor(y / CELL)}`;
    if (!cells.has(k)) cells.set(k, { names: [], idx: new Map(), a: [] });
    const c = cells.get(k); let ni = c.idx.get(name); if (ni == null) { ni = c.names.length; c.names.push(name); c.idx.set(name, ni); }
    if (squares.some((q) => q.n === name && Math.abs(q.x - x) < 300 && Math.abs(q.y - y) < 300)) return;   // the square's own label says it
    c.a.push([ni, R(x), R(y), R((ang * 180) / Math.PI), R(l), cls]);
  };
  let runs = 0;
  for (const [key, lines] of byName) {
    const [name, clsS] = key.split('|'), cls = +clsS;
    for (const line of chain(lines)) {
      // straight runs: a new run starts where the heading has turned more than ~28° from the run's first segment
      const runs_ = [];
      let s = 0, h0 = null;
      for (let i = 1; i < line.length; i++) {
        const h = Math.atan2(line[i][1] - line[i - 1][1], line[i][0] - line[i - 1][0]);
        if (h0 == null) { h0 = h; continue; }
        let dh = Math.abs(h - h0); if (dh > Math.PI) dh = 2 * Math.PI - dh;
        if (dh > 0.5) { runs_.push(line.slice(s, i)); s = i - 1; h0 = h; }
      }
      runs_.push(line.slice(s));
      for (const run of runs_) {
        const L = len(run); if (run.length < 2 || L < 35) continue;
        const n = Math.max(1, Math.floor(L / 320));
        for (let q = 0; q < n; q++) { const [x, y] = along(run, ((q + 0.5) / n) * L), a = Math.atan2(run.at(-1)[1] - run[0][1], run.at(-1)[0] - run[0][0]); put(name, cls, x, y, a, Math.min(L / n, 320)); runs++; }
      }
    }
  }
  if (existsSync(SDIR)) rmSync(SDIR, { recursive: true });
  mkdirSync(SDIR, { recursive: true });
  for (const [k, c] of cells) writeFileSync(`${SDIR}/${k}.json`, JSON.stringify({ n: c.names, a: c.a }));
  writeFileSync(`${SDIR}/index.json`, JSON.stringify({ cell: CELL, cells: [...cells.keys()] }));
  console.log('streets', byName.size, 'names', runs, 'labels', cells.size, 'cells');
}

// joins a name's ways into long lines wherever two share an end point
function chain(lines) {
  const key = (p) => `${Math.round(p[0])},${Math.round(p[1])}`, ends = new Map(), used = new Set(), outL = [];
  lines.forEach((l, i) => { for (const p of [l[0], l.at(-1)]) { const k = key(p); if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); } });
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i)) continue; used.add(i);
    let line = lines[i].slice();
    for (const dir of [1, 0]) for (;;) {
      const tip = dir ? line.at(-1) : line[0], nx = (ends.get(key(tip)) || []).find((j) => !used.has(j)); if (nx == null) break;
      used.add(nx); let o = lines[nx].slice();
      if (dir) { if (key(o[0]) !== key(tip)) o.reverse(); line = line.concat(o.slice(1)); } else { if (key(o.at(-1)) !== key(tip)) o.reverse(); line = o.slice(0, -1).concat(line); }
    }
    outL.push(line);
  }
  return outL;
}
function len(l) { let s = 0; for (let i = 1; i < l.length; i++) s += Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]); return s; }
function along(l, d) {
  for (let i = 1; i < l.length; i++) {
    const s = Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]);
    if (d <= s || i === l.length - 1) { const t = s ? Math.min(1, d / s) : 0; return [l[i - 1][0] + (l[i][0] - l[i - 1][0]) * t, l[i - 1][1] + (l[i][1] - l[i - 1][1]) * t, Math.atan2(l[i][1] - l[i - 1][1], l[i][0] - l[i - 1][0])]; }
    d -= s;
  }
  return [l[0][0], l[0][1], 0];
}
