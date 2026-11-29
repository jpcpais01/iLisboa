// Probe the free vegetation sources from a GitHub runner (the build sandbox can't reach them). Writes pipeline/vegetation/probe/*.txt
import fs from 'node:fs';
const out = 'pipeline/vegetation/probe'; fs.mkdirSync(out, { recursive: true });
const urls = {
  'cml-ckan-search': 'https://dados.cm-lisboa.pt/api/3/action/package_search?q=arvoredo&rows=5',
  'cml-ckan-arv': 'https://dados.cm-lisboa.pt/api/3/action/package_show?id=arvoredo',
  'cml-hub': 'https://geodados-cml.hub.arcgis.com/api/search/v1/collections/all/items?q=arvoredo&limit=5',
  'cml-hub2': 'https://geodados-cml.hub.arcgis.com/api/search/v1/collections/dataset/items?q=%C3%A1rvores&limit=5',
  'dgt-ogc': 'https://ogcapi.dgterritorio.gov.pt/collections?f=json',
  'dgt-cos23': 'https://ogcapi.dgterritorio.gov.pt/collections/cos2023v1?f=json',
  'dgt-cos23-items': 'https://ogcapi.dgterritorio.gov.pt/collections/cos2023v1/items?f=json&limit=2&bbox=-9.15,38.75,-9.14,38.76',
  'dgt-wfs-cos': 'https://geo2.dgterritorio.gov.pt/wfs/COS2023?service=WFS&request=GetCapabilities',
  'dgt-cos-dl': 'https://geo2.dgterritorio.gov.pt/cos/S2/COS2023/',
  'stac-s2': 'https://earth-search.aws.element84.com/v1/search?collections=sentinel-2-l2a&bbox=-9.2,38.7,-9.1,38.8&limit=3&sortby=-properties.datetime',
  'gbif': 'https://api.gbif.org/v1/occurrence/search?limit=1&decimalLatitude=38.6,38.9&decimalLongitude=-9.4,-8.9',
  'icnf-arvoredo-interesse-publico': 'https://geocatalogo.icnf.pt/geoserver/wfs?service=WFS&request=GetCapabilities',
};
for (const [k, u] of Object.entries(urls)) {
  let s;
  try { const r = await fetch(u, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'ilisboa-data' } }); const t = await r.text(); s = `${r.status} ${r.headers.get('content-type')}\n${t.slice(0, 6000)}`; }
  catch (e) { s = `ERR ${e.message} ${e.cause?.code || ''}`; }
  fs.writeFileSync(`${out}/${k}.txt`, `${u}\n${s}\n`); console.log(k, s.slice(0, 120));
}
