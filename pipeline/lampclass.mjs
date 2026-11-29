// node pipeline/lampclass.mjs [area…]  → public/tiles/<area>/lampk.bin (one byte per street lamp: road class + lamp type)
// Seconds per area, no tile rebuild: reads the area's OSM extract and the lamps.bin the tile build wrote. build.mjs writes
// the same file itself (pipeline/lib/lampclass.mjs), so this is only for tiles built before it did.
import fs from 'node:fs';
import path from 'node:path';
import { loadOverpass, makeProjection, extractLines, extractNodes } from './lib/osm.mjs';
import { classifyLamps } from './lib/lampclass.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const proj = makeProjection(38.71375, -9.13975);   // (build.mjs: every area projects around the same point)
const T = path.join(ROOT, 'public/tiles');
const areas = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(T).filter((a) => fs.existsSync(path.join(T, a, 'lamps.bin')));
const tally = new Uint32Array(64);
for (const a of areas) {
  const f = path.join(T, a, 'lamps.bin'), osm = path.join(ROOT, 'data/raw', `${a}.osm.json.gz`);
  if (!fs.existsSync(f) || !fs.existsSync(osm)) { console.log('skip', a); continue; }
  const b = fs.readFileSync(f), lamps = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const els = loadOverpass(osm);
  const roads = extractLines(els, proj, (t) => !!t.highway);
  const nodes = extractNodes(els, proj, (t) => t.highway === 'street_lamp').map((q) => ({ x: q.p[0], y: q.p[1], tags: q.tags }));
  const k = classifyLamps(lamps, roads, nodes.filter((q) => isFinite(q.x)));
  fs.writeFileSync(path.join(T, a, 'lampk.bin'), k);
  for (const v of k) tally[v]++;
  console.log(a, k.length);
}
const names = ['?', 'motorway', 'primary', 'secondary', 'tertiary', 'residential', 'lane', 'bridge', 'dark'];
const tot = tally.reduce((s, v) => s + v, 0);
for (let c = 0; c < 9; c++) { const r = [0, 1, 2].map((t) => tally[c | (t << 4)]); const s = r[0] + r[1] + r[2]; if (s) console.log(names[c].padEnd(12), String(s).padStart(7), `${((100 * s) / tot).toFixed(1)}%`, 'sodium/LED3000/LED4000', r.join('/')); }
