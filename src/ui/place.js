// Where a photo-mode shot stands in the real world: camera lat/lon, height, heading and tilt, the freguesia it looks
// at and the named landmarks in frame. Sent with "Lugar real" so the model can draw the actual place from what it knows.
import * as THREE from 'three';

let data = null, loading = null;
export function loadPlaces() {
  return loading || (loading = Promise.all([
    fetch('/landmarks.json').then((r) => (r.ok ? r.json() : null)),
    fetch('/layers/freguesias.json').then((r) => (r.ok ? r.json() : null)),
  ]).then(([lm, fr]) => {
    if (!lm) return null;
    const o = lm.origin, p0 = (o.lat * Math.PI) / 180;
    const mLat = 111132.92 - 559.82 * Math.cos(2 * p0) + 1.175 * Math.cos(4 * p0), mLon = 111412.84 * Math.cos(p0) - 93.5 * Math.cos(3 * p0);
    const seen = new Map();   // one entry per landmark (Wikidata id or name), at its largest part
    for (const it of lm.items) {
      const [id, name, nameEn, wd, , kind, cx, cy] = it;
      if (!name && !nameEn) continue;
      let r2 = 0; for (let k = 8; k < it.length; k += 2) r2 = Math.max(r2, (it[k] / 2) ** 2 + (it[k + 1] / 2) ** 2);
      const key = wd || name || nameEn || id, prev = seen.get(key), r = Math.sqrt(r2);
      if (!prev || r > prev.r) seen.set(key, { name: name || nameEn, kind, x: cx, y: cy, r });
    }
    return (data = { o, mLat, mLon, lm: [...seen.values()], fr: (fr || []).filter((f) => f.rings) });
  }).catch(() => null));
}

const inRing = (p, x, y) => { let c = false; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if ((p[i + 1] > y) !== (p[j + 1] > y) && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c; return c; };
function freguesia(x, y) {   // the parish (lvl 8) holding the point, else its municipality (lvl 7)
  let best = null;
  for (const f of data.fr) {
    let inside = false;
    for (const { p, hole } of f.rings) if (inRing(p, x, y)) inside = !hole;
    if (inside && (!best || f.lvl > best.lvl)) best = f;
  }
  return best;
}

// camera and target in scene metres (x east, y up, z = −north)
export function describe(camera, target) {
  if (!data) return null;
  const { o, mLat, mLon } = data, ll = (x, z) => [o.lat + -z / mLat, o.lon + x / mLon];
  const p = camera.position, d = new THREE.Vector3(); camera.getWorldDirection(d);
  const [lat, lon] = ll(p.x, p.z), [tlat, tlon] = ll(target.x, target.z);
  const heading = ((Math.atan2(d.x, -d.z) * 180) / Math.PI + 360) % 360, tilt = (-Math.asin(THREE.MathUtils.clamp(d.y, -1, 1)) * 180) / Math.PI;
  const dist = Math.hypot(target.x - p.x, target.y - p.y, target.z - p.z);
  const fr = freguesia(target.x, -target.z), muni = fr && fr.lvl === 8 ? null : fr;
  // named landmarks in frame, the biggest and nearest first
  const v = new THREE.Vector3(), seen = [];
  for (const l of data.lm) {
    v.set(l.x, target.y + 10, -l.y); const r = v.distanceTo(p);
    if (r > 6 * dist + 1500) continue;
    v.project(camera); if (v.z > 1 || Math.abs(v.x) > 0.95 || Math.abs(v.y) > 0.95) continue;
    seen.push({ n: l.name, s: (l.r + 20) / r });
  }
  seen.sort((a, b) => b.s - a.s);
  const names = [...new Set(seen.map((s) => s.n))].slice(0, 6);
  const compass = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(heading / 45) % 8];
  return {
    lat: +lat.toFixed(5), lon: +lon.toFixed(5), alt: Math.round(p.y), heading: Math.round(heading), tilt: Math.round(tilt), fov: Math.round(camera.fov),
    target: [+tlat.toFixed(5), +tlon.toFixed(5)], area: fr ? fr.name : null, inLisbon: !!fr && !muni, landmarks: names,
    text: `Camera at ${lat.toFixed(5)}° N, ${Math.abs(lon).toFixed(5)}° W, ${Math.round(p.y)} m above sea level, looking ${compass} (heading ${Math.round(heading)}°), `
      + `${Math.round(tilt)}° below the horizon, vertical field of view ${Math.round(camera.fov)}°, centred on ${tlat.toFixed(5)}° N, ${Math.abs(tlon).toFixed(5)}° W`
      + (fr ? ` in ${fr.name}${fr.lvl === 8 ? ', Lisbon' : ''}, Portugal` : ', Lisbon area, Portugal') + '.'
      + (names.length ? ` In view: ${names.join(', ')}.` : ''),
  };
}
