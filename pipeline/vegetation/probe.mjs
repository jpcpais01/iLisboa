// Probe the free vegetation sources from a GitHub runner (the build sandbox can't reach them). Writes pipeline/vegetation/probe/*.txt
import fs from 'node:fs';
const out = 'pipeline/vegetation/probe'; fs.mkdirSync(out, { recursive: true });
const S = 'https://services.arcgis.com/1dSrzEWVQn5kHHyK/arcgis/rest/services/Ambiente_DMEVAE/FeatureServer';
const G = 'https://geo2.dgterritorio.gov.pt/geoserver';
const urls = {
  'cos-s1-caps': `${G}/COS-S1/wms?service=wms&version=1.3.0&request=GetCapabilities`,
  'cos-s2-caps': `${G}/COS-S2/wms?service=wms&version=1.3.0&request=GetCapabilities`,
  'cos2023-caps': `${G}/COS2023/wms?service=wms&version=1.3.0&request=GetCapabilities`,
  'root-wms-caps': `${G}/wms?service=wms&version=1.3.0&request=GetCapabilities`,
  'root-wcs-caps': `${G}/ows?service=WCS&version=2.0.1&request=GetCapabilities`,
  'dadosgov-cos2': 'https://dados.gov.pt/api/1/datasets/?q=COS2023v1&page_size=10',
  'dadosgov-cos3': 'https://dados.gov.pt/api/1/datasets/?q=carta%20uso%20ocupa%C3%A7%C3%A3o%20solo%202023&page_size=10',
  'smos': 'https://smos.dgterritorio.gov.pt/',
};
for (const [k, u] of Object.entries(urls)) {
  let s;
  try { const r = await fetch(u, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'ilisboa-data' } }); const t = await r.text(); s = `${r.status} ${r.headers.get('content-type')}\n${(k.includes('caps') ? t.replace(/<(Style|Dimension|BoundingBox|CRS|SRS|Format)[\\s\\S]*?<\\/\\1>/g,'') : t).slice(0, 60000)}`; }
  catch (e) { s = `ERR ${e.message} ${e.cause?.code || ''}`; }
  fs.writeFileSync(`${out}/${k}.txt`, `${u}\n${s}\n`); console.log(k, s.slice(0, 120));
}
