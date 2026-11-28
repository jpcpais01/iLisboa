// Download an area's per-building detail sources (DGT photos + 50 cm LiDAR, fetched by the fetch-detail-city workflow) from
// the detail-city release into data/detail/city/. Files already there are kept. Usage: node pipeline/get_detail.mjs <area>…
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'data/detail/city');
// detail-city filled up (GitHub caps a release at 1000 assets): later areas live in detail-city-2, -3, -4, -5
const BASES = ['detail-city', 'detail-city-2', 'detail-city-3', 'detail-city-4', 'detail-city-5'].map(t => `https://github.com/jpcpais01/iLisboa/releases/download/${t}/`);
fs.mkdirSync(DIR, { recursive: true });
for (const area of process.argv.slice(2)) {
  for (const f of ['ndsm50.tif', 'ortho2025.tif', 'ortho2025.json', 'ortho2018.tif', 'ortho2018.json', 'orthosat2023.tif', 'orthosat2023.json']) {
    const dst = path.join(DIR, `${area}_${f}`);
    if (fs.existsSync(dst)) continue;
    let r;
    for (const b of BASES) { r = await fetch(b + `${area}_${f}`); if (r.ok) break; }
    if (!r.ok) { console.log(`${area}_${f}: HTTP ${r.status}`); continue; }
    fs.writeFileSync(dst + '.part', Buffer.from(await r.arrayBuffer())); fs.renameSync(dst + '.part', dst);
    console.log(`${area}_${f}: ${(fs.statSync(dst).size / 1048576).toFixed(1)} MB`);
  }
}
