// Lisbon's municipal tree inventory (CML, Ambiente_DMEVAE/Arvoredo, CC0): ~82 000 trees with species, common name,
// trunk girth (PAP), site and parish → data/veg/cml-trees.json.gz (compact rows). Runs in the fetch-vegetation Action.
import fs from 'node:fs';
import zlib from 'node:zlib';
const L = 'https://services.arcgis.com/1dSrzEWVQn5kHHyK/arcgis/rest/services/Ambiente_DMEVAE/FeatureServer/0/query';
const F = ['ESPECIE_VA', 'NOME_VULGA', 'PAP', 'LOCAL', 'TIPOLOGIA', 'MORADA', 'FREG_2012', 'OCUPACAO', 'MANUTENCAO', 'COD_SIG'];
const rows = [];
for (let off = 0; ; off += 2000) {
  const q = `${L}?where=1%3D1&outFields=${F.join(',')}&orderByFields=GESP_C_PK&resultOffset=${off}&resultRecordCount=2000&outSR=4326&f=json`;
  let j;
  for (let t = 0; t < 4; t++) { try { j = await (await fetch(q, { signal: AbortSignal.timeout(60000) })).json(); if (j.features) break; } catch (e) { console.log('retry', off, e.message); } await new Promise((r) => setTimeout(r, 3000 * (t + 1))); }
  if (!j?.features?.length) break;
  for (const f of j.features) { const g = f.geometry; if (!g || !isFinite(g.x)) continue; rows.push([+g.y.toFixed(7), +g.x.toFixed(7), ...F.map((k) => f.attributes[k] ?? '')]); }
  console.log(off, rows.length);
  if (!j.exceededTransferLimit && j.features.length < 2000) break;
}
fs.mkdirSync('data/veg', { recursive: true });
fs.writeFileSync('data/veg/cml-trees.json.gz', zlib.gzipSync(JSON.stringify({ fields: ['lat', 'lon', ...F], fetched: new Date().toISOString(), rows })));
console.log('trees', rows.length);
