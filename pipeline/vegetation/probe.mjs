// Probe the free vegetation sources from a GitHub runner (the build sandbox can't reach them). Writes pipeline/vegetation/probe/*.txt
import fs from 'node:fs';
const out = 'pipeline/vegetation/probe'; fs.mkdirSync(out, { recursive: true });
const S = 'https://services.arcgis.com/1dSrzEWVQn5kHHyK/arcgis/rest/services/Ambiente_DMEVAE/FeatureServer';
const urls = {
  'cml-fs': `${S}?f=json`,
  'cml-fs-0': `${S}/0?f=json`,
  'cml-fs-0-count': `${S}/0/query?where=1%3D1&returnCountOnly=true&f=json`,
  'cml-fs-0-sample': `${S}/0/query?where=1%3D1&outFields=*&resultRecordCount=5&outSR=4326&f=json`,
  'cml-hub-trees': 'https://geodados-cml.hub.arcgis.com/api/search/v1/collections/dataset/items?q=arvoredo%20arvores&limit=20',
  'dgt-ogc-retry': 'https://ogcapi.dgterritorio.gov.pt/collections?f=json',
  'dgt-cos-gpkg': 'https://geo2.dgterritorio.gov.pt/cos/S2/COS2023/COS2023v1-S2-gpkg.zip',
  'dgt-cos-shp': 'https://geo2.dgterritorio.gov.pt/cos/S2/COS2023/COS2023v1-S2-shp.zip',
  'dgt-geoserver-cos': 'https://geo2.dgterritorio.gov.pt/geoserver/COS2023/wfs?service=WFS&request=GetCapabilities',
  'dgt-geoserver-cos18': 'https://geo2.dgterritorio.gov.pt/geoserver/COS2018/wfs?service=WFS&request=GetCapabilities',
  'dgt-geoserver-root': 'https://geo2.dgterritorio.gov.pt/geoserver/ows?service=WFS&request=GetCapabilities',
  'dgt-cos-wms': 'https://geo2.dgterritorio.gov.pt/wms/COS2023?service=WMS&request=GetCapabilities',
  'dgt-cos18-wms': 'https://geo2.dgterritorio.gov.pt/wms/COS2018?service=WMS&request=GetCapabilities',
  'dadosgov-cos': 'https://dados.gov.pt/api/1/datasets/?q=COS2023&page_size=5',
  'icnf-aip': 'https://sig.icnf.pt/arcgis/rest/services?f=json',
  'icnf-fs': 'https://services-eu1.arcgis.com/?f=json',
};
for (const [k, u] of Object.entries(urls)) {
  let s;
  try { const r = await fetch(u, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'ilisboa-data' } }); const t = await r.text(); s = `${r.status} ${r.headers.get('content-type')}\n${t.slice(0, 12000)}`; }
  catch (e) { s = `ERR ${e.message} ${e.cause?.code || ''}`; }
  fs.writeFileSync(`${out}/${k}.txt`, `${u}\n${s}\n`); console.log(k, s.slice(0, 120));
}
