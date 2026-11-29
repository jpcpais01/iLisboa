# Short-term lets (Alojamento Local, national register RNAL) with their guest capacity: tourists sleep where the census
# counts nobody. Probes dados.gov.pt and CML's copy, keeps what has coordinates + capacity → data/crowds/al.csv (lat,lon,guests).
import json, os, io, csv, urllib.request, zipfile, re
os.makedirs('data/crowds', exist_ok=True)
P = open('data/crowds/al_probe.txt', 'w')
def log(*a): s = ' '.join(str(x) for x in a); print(s); P.write(s + '\n'); P.flush()
UA = {'User-Agent': 'Mozilla/5.0 (ilisboa data fetch)', 'Accept': '*/*'}
def get(u, n=None):
    r = urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=180); return r.read() if n is None else r.read(n)
res = []
for slug in ['alojamento-local', 'alojamento-local-1']:
    try:
        d = json.loads(get(f'https://dados.gov.pt/api/1/datasets/{slug}/'))
        log('dataset', slug, d.get('title'), d.get('last_modified'), (d.get('organization') or {}).get('name'))
        for r in d.get('resources', []): log('  res', r.get('format'), r.get('filesize'), r.get('title'), r.get('url')); res.append(r)
    except Exception as e: log('ERR', slug, e)
for u in ['https://dados.cm-lisboa.pt/api/3/action/package_show?id=alojamento-local-registo-nacional']:
    try:
        d = json.loads(get(u))['result']
        for r in d['resources']: log('  cml res', r.get('format'), r.get('name'), r.get('url')); res.append({'url': r['url'], 'format': r.get('format'), 'title': r.get('name')})
    except Exception as e: log('ERR cml', e)
rows = []
for r in res:
    u = r.get('url') or ''
    if not re.search(r'csv|json|xlsx|zip|geojson', (r.get('format') or '') + u, re.I): continue
    try: b = get(u)
    except Exception as e: log('ERR get', u, e); continue
    log('got', len(b), u, repr(b[:300]))
    txt = None
    if b[:2] == b'PK':
        z = zipfile.ZipFile(io.BytesIO(b)); log('  zip', z.namelist()[:10])
        for n in z.namelist():
            if n.lower().endswith(('.csv', '.geojson', '.json')): b = z.read(n); break
    if b.lstrip()[:1] in (b'{', b'['):
        try:
            j = json.loads(b); feats = j.get('features') if isinstance(j, dict) else j
            if feats:
                log('  json keys', list((feats[0].get('properties') or feats[0]).keys())[:40])
                for f in feats:
                    p = f.get('properties') or f; g = f.get('geometry') or {}
                    c = g.get('coordinates') if g.get('type') == 'Point' else None
                    rows.append((c[1] if c else p.get('lat') or p.get('Latitude'), c[0] if c else p.get('lon') or p.get('Longitude'), p))
        except Exception as e: log('  json err', e)
    else:
        for enc in ('utf-8-sig', 'latin-1'):
            try: txt = b.decode(enc); break
            except Exception: pass
        sep = ';' if txt[:2000].count(';') > txt[:2000].count(',') else ','
        rd = csv.DictReader(io.StringIO(txt), delimiter=sep); hdr = rd.fieldnames; log('  csv cols', hdr)
        for p in rd: rows.append((None, None, p))
    if rows: break
log('rows', len(rows))
if rows: log('sample', json.dumps(rows[0][2], ensure_ascii=False)[:800])
def num(v):
    try: return float(str(v).replace(',', '.'))
    except Exception: return None
out = []
for la, lo, p in rows:
    keys = {k.lower(): k for k in p}
    def pick(*names):
        for n in names:
            for k in keys:
                if n in k: return p[keys[k]]
    la = num(la) if la is not None else num(pick('latitude', 'lat'))
    lo = num(lo) if lo is not None else num(pick('longitude', 'lon', 'lng'))
    g = num(pick('utentes', 'capacidade', 'camas', 'hospedes', 'guests'))
    if la and lo and 38 < la < 39.5 and -10 < lo < -8: out.append((round(la, 6), round(lo, 6), g if g else 2))
log('with coords', len(out))
if out:
    with open('data/crowds/al.csv', 'w') as f:
        f.write('lat,lon,guests\n'); [f.write(f'{a},{b},{c:g}\n') for a, b, c in out]
