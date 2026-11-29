// OSM natural=tree nodes from every area extract (data/raw, fetched by the fetch-data Action) → data/veg/osm-trees.json.gz
import fs from 'node:fs'; import zlib from 'node:zlib';
const dir = 'data/raw'; let n = 0, tagged = 0; const seen = new Set(), keys = new Map(), out = [];
for (const f of fs.readdirSync(dir)) {
  const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(`${dir}/${f}`)));
  for (const e of j.elements) if (e.type === 'node' && e.tags?.natural === 'tree' && !seen.has(e.id)) {
    seen.add(e.id); n++; const t = e.tags; if (t.species || t.genus || t['species:pt'] || t.taxon) tagged++;
    for (const k of Object.keys(t)) keys.set(k, (keys.get(k) || 0) + 1);
    out.push([e.lat, e.lon, e.id, t.species || '', t.genus || '', t['species:pt'] || t['taxon:pt'] || '', t.taxon || '', t.leaf_type || '', t.height || '', t.circumference || '', t.denotation || '', t.name || '', t['start_date'] || '']);
  }
}
console.log(n, tagged, [...keys].sort((a, b) => b[1] - a[1]).slice(0, 30).map((x) => x.join(':')).join(' '));
fs.mkdirSync('data/veg', { recursive: true });
fs.writeFileSync('data/veg/osm-trees.json.gz', zlib.gzipSync(JSON.stringify({ fields: ['lat', 'lon', 'id', 'species', 'genus', 'species_pt', 'taxon', 'leaf_type', 'height', 'circumference', 'denotation', 'name', 'start_date'], rows: out })));
