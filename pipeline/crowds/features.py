# What each 156 m cell of the whole map can hold, from open data only: residents (INE Censos 2021 by freguesia, spread over
# residential floor area), floor area by use (OSM footprints × DGT 2024 LiDAR height), places (shops, food, night, sights,
# hotels), transit stops, parks, beaches and major roads. The lattice is the one CML's Vodafone counts use, extended
# over every area, so the model fitted on Lisbon's cells applies everywhere.
#   python pipeline/crowds/features.py  → data/crowds/features.npz  (cells i,j + feature matrix + names)
import gzip, json, math, os, sys
import numpy as np, tifffile
from shapely import Polygon, Point, STRtree, contains_xy
LAT0, LON0 = 38.71375, -9.13975
p = math.radians(LAT0)
M_LAT = 111132.92 - 559.82 * math.cos(2 * p) + 1.175 * math.cos(4 * p)
M_LON = 111412.84 * math.cos(p) - 93.5 * math.cos(3 * p)
fwd = lambda la, lo: ((lo - LON0) * M_LON, (la - LAT0) * M_LAT)
G_LAT0, G_LON0, G_DLAT, G_DLON = 38.6920941, -9.23041715, 0.00140229, 0.00179663   # Vodafone/CML lattice (cell centres)
cell = lambda la, lo: (int(round((la - G_LAT0) / G_DLAT)), int(round((lo - G_LON0) / G_DLON)))

F = ['res', 'g_res', 'g_office', 'g_retail', 'g_ind', 'g_edu', 'g_health', 'g_hotel', 'g_public',
     'shop', 'food', 'night', 'sight', 'rail', 'metro', 'bus', 'park', 'beach', 'road', 'sport', 'terminal', 'uni']
FI = {k: i for i, k in enumerate(F)}
acc = {}
def add(la, lo, k, v):
    c = cell(la, lo); a = acc.get(c)
    if a is None: a = acc[c] = np.zeros(len(F))
    a[FI[k]] += v

RES = {'apartments', 'residential', 'house', 'detached', 'semidetached_house', 'terrace', 'dormitory', 'bungalow', 'farm', 'villa'}
OFFICE = {'office', 'commercial', 'government', 'bank'}
RETAIL = {'retail', 'supermarket', 'kiosk', 'mall', 'shop', 'market'}
IND = {'industrial', 'warehouse', 'hangar', 'factory', 'manufacture', 'storage_tank', 'service'}
EDU = {'school', 'university', 'college', 'kindergarten'}
HEALTH = {'hospital', 'clinic'}
HOTEL = {'hotel', 'hostel'}
PUBLIC = {'civic', 'public', 'church', 'cathedral', 'chapel', 'stadium', 'sports_hall', 'train_station', 'transportation', 'museum', 'theatre'}
SKIP = {'garage', 'garages', 'roof', 'shed', 'carport', 'construction', 'ruins', 'hut', 'parking', 'greenhouse', 'cabin', 'toilets', 'bunker', 'tank', 'container'}
LANDUSE = {'residential': 'res', 'commercial': 'office', 'retail': 'retail', 'industrial': 'ind', 'education': 'edu', 'military': 'ind', 'railway': 'ind', 'port': 'ind'}
AMEN_AREA = {'school': 'edu', 'university': 'edu', 'college': 'edu', 'kindergarten': 'edu', 'hospital': 'health', 'clinic': 'health'}

def ring_of(geom): return [fwd(q['lat'], q['lon']) for q in geom]

def polys(els):
    for e in els:
        t = e.get('tags')
        if not t: continue
        if e['type'] == 'way' and e.get('geometry') and e['nodes'][0] == e['nodes'][-1] and len(e['geometry']) >= 4:
            yield e, [ring_of(e['geometry'])]
        elif e['type'] == 'relation' and t.get('type') == 'multipolygon':
            outs = [m['geometry'] for m in e.get('members', []) if m['type'] == 'way' and m.get('role') != 'inner' and m.get('geometry')]
            rs = [ring_of(g) for g in outs if len(g) >= 4 and g[0] == g[-1]]
            if rs: yield e, rs

seen = set()
areas = [l.split() for l in open('pipeline/areas.txt') if l.strip() and not l.startswith('#')]
only = set(sys.argv[1:])
stats = dict(b=0, lid=0, lv=0, guess=0)
for name, s, w, n, e_ in areas:
    if only and name not in only: continue
    f = f'data/raw/{name}.osm.json.gz'
    if not os.path.exists(f): continue
    els = json.load(gzip.open(f))['elements']
    lid = None
    tf = f'data/lidar/{name}_ndsm.tif'
    if os.path.exists(tf):
        pg = tifffile.TiffFile(tf).pages[0]; tp = pg.tags['ModelTiepointTag'].value; sc = pg.tags['ModelPixelScaleTag'].value
        lid = (pg.asarray(), tp[3], tp[4], sc[0], sc[1])
    # land-use and campus polygons decide what an untagged building is
    zones, ztag = [], []
    for el, rs in polys(els):
        t = el['tags']; k = LANDUSE.get(t.get('landuse')) or AMEN_AREA.get(t.get('amenity'))
        if k:
            for r in rs:
                try: zones.append(Polygon(r)); ztag.append(k)
                except Exception: pass
        # parks, beaches, sports grounds, campus area
        key = 'park' if t.get('leisure') in ('park', 'garden') else 'beach' if t.get('natural') == 'beach' else \
              'sport' if t.get('leisure') in ('stadium', 'sports_centre', 'pitch') else 'uni' if t.get('amenity') == 'university' else None
        if key and el['id'] not in seen:
            for r in rs:
                pl = Polygon(r)
                if not pl.is_valid: pl = pl.buffer(0)
                if pl.area < 50: continue
                # spread area over the lattice cells it covers
                x0, y0, x1, y1 = pl.bounds
                xs = np.arange(x0 + 10, x1, 20); ys = np.arange(y0 + 10, y1, 20)
                if len(xs) == 0 or len(ys) == 0: xs, ys = np.array([(x0 + x1) / 2]), np.array([(y0 + y1) / 2])
                X, Y = np.meshgrid(xs, ys); inside = contains_xy(pl, X.ravel(), Y.ravel())
                for x, y in zip(X.ravel()[inside], Y.ravel()[inside]):
                    add(LAT0 + y / M_LAT, LON0 + x / M_LON, key, 400 if len(xs) > 1 else pl.area)
    tree = STRtree(zones) if zones else None
    for el, rs in polys(els):
        t = el['tags']; b = t.get('building')
        if not b or b in SKIP or ('b', el['id']) in seen: continue
        seen.add(('b', el['id']))
        r = rs[0]
        try: pl = Polygon(r)
        except Exception: continue
        A = abs(pl.area)
        if A < 15: continue
        c = pl.representative_point() if pl.is_valid else pl.centroid
        la, lo = LAT0 + c.y / M_LAT, LON0 + c.x / M_LON
        # height: LiDAR median inside the footprint, else levels, else 2 storeys
        h = None
        if lid is not None:
            arr, ox, oy, rx, ry = lid; x0, y0, x1, y1 = pl.bounds
            xs = np.linspace(x0, x1, 7)[1:-1]; ys = np.linspace(y0, y1, 7)[1:-1]
            X, Y = np.meshgrid(xs, ys); X = X.ravel(); Y = Y.ravel(); ins = contains_xy(pl, X, Y)
            if ins.sum() >= 3:
                lo_ = LON0 + X[ins] / M_LON; la_ = LAT0 + Y[ins] / M_LAT
                cc = ((lo_ - ox) / rx).astype(int); kk = ((oy - la_) / ry).astype(int)
                ok = (cc >= 0) & (kk >= 0) & (cc < arr.shape[1]) & (kk < arr.shape[0])
                if ok.sum() >= 3:
                    v = arr[kk[ok], cc[ok]] / 10.0
                    if np.median(v) > 2: h = float(np.median(v)); stats['lid'] += 1
        lv = t.get('building:levels')
        try: lv = float(str(lv).replace(',', '.')) if lv else None
        except ValueError: lv = None
        if h is not None: floors = max(1, round((h - 1.0) / 3.1))
        elif lv: floors = max(1, lv); stats['lv'] += 1
        else: floors = 2; stats['guess'] += 1
        stats['b'] += 1
        g = A * floors
        if b in RES: k = 'res'
        elif b in OFFICE: k = 'office'
        elif b in RETAIL or t.get('shop') == 'mall': k = 'retail'
        elif b in IND: k = 'ind'
        elif b in EDU or t.get('amenity') in EDU: k = 'edu'
        elif b in HEALTH or t.get('amenity') in HEALTH: k = 'health'
        elif b in HOTEL or t.get('tourism') in ('hotel', 'hostel'): k = 'hotel'
        elif b in PUBLIC: k = 'public'
        elif t.get('aeroway') == 'terminal': k = 'public'; add(la, lo, 'terminal', A)
        else:
            k = 'res'
            if tree is not None:
                hit = tree.query(c, predicate='within')
                if len(hit): k = ztag[int(hit[0])]
            if t.get('office') or t.get('amenity') in ('townhall', 'courthouse', 'police'): k = 'office'
            elif t.get('shop'): k = 'retail'
        add(la, lo, 'g_' + k, g)
    for e in els:
        if e['type'] != 'node' or not e.get('tags') or ('n', e['id']) in seen: continue
        t = e['tags']; seen.add(('n', e['id'])); la, lo = e['lat'], e['lon']
        a = t.get('amenity'); tr = t.get('tourism')
        if t.get('shop'): add(la, lo, 'shop', 1)
        if a in ('restaurant', 'cafe', 'fast_food', 'food_court', 'ice_cream'): add(la, lo, 'food', 1)
        if a in ('bar', 'pub', 'nightclub'): add(la, lo, 'night', 1 if a != 'nightclub' else 3)
        if tr in ('attraction', 'museum', 'viewpoint', 'gallery') or t.get('historic') in ('monument', 'castle'): add(la, lo, 'sight', 1)
        if tr in ('hotel', 'hostel', 'guest_house', 'apartment'): add(la, lo, 'g_hotel', 400)
        if t.get('railway') in ('station', 'halt') and t.get('station') != 'subway' and t.get('subway') != 'yes': add(la, lo, 'rail', 1)
        if t.get('railway') == 'subway_entrance': add(la, lo, 'metro', 1)
        if t.get('highway') == 'bus_stop': add(la, lo, 'bus', 1)
        if t.get('ferry') == 'yes' and t.get('public_transport') == 'station': add(la, lo, 'rail', 1)
    for e in els:   # major roads: length per cell (people in cars and on buses passing through)
        t = e.get('tags') or {}
        if e['type'] != 'way' or t.get('highway') not in ('motorway', 'trunk', 'primary', 'motorway_link', 'trunk_link') or ('w', e['id']) in seen: continue
        seen.add(('w', e['id'])); g = e.get('geometry') or []
        wgt = 2.0 if t['highway'].startswith(('motorway', 'trunk')) else 1.0
        for q0, q1 in zip(g, g[1:]):
            x0, y0 = fwd(q0['lat'], q0['lon']); x1, y1 = fwd(q1['lat'], q1['lon'])
            add((q0['lat'] + q1['lat']) / 2, (q0['lon'] + q1['lon']) / 2, 'road', math.hypot(x1 - x0, y1 - y0) * wgt)
    print(name, len(acc), stats, flush=True)

keys = sorted(acc); IJ = np.array(keys, np.int32); X = np.array([acc[k] for k in keys])
# residents: census per freguesia spread over residential floor area (parishes without census use the median people per m²)
fr = [f for f in json.load(open('public/layers/freguesias.json')) if f['lvl'] == 8]
lat = G_LAT0 + IJ[:, 0] * G_DLAT; lon = G_LON0 + IJ[:, 1] * G_DLON
cx = (lon - LON0) * M_LON; cy = (lat - LAT0) * M_LAT
owner = np.full(len(IJ), -1)
for fi, f in enumerate(fr):
    for rg in f['rings']:
        if rg.get('hole'): continue
        pts = np.array(rg['p'], float).reshape(-1, 2)
        if len(pts) < 3: continue
        ins = contains_xy(Polygon(pts), cx, cy); owner[ins & (owner < 0)] = fi
dens = []
for fi, f in enumerate(fr):
    m = owner == fi; g = X[m, FI['g_res']].sum()
    if f.get('pop') and g > 0: X[m, FI['res']] = f['pop'] * X[m, FI['g_res']] / g; dens.append(f['pop'] / g)
med = float(np.median(dens)) if dens else 0.02
miss = ~np.isin(owner, [fi for fi, f in enumerate(fr) if f.get('pop')])
X[miss, FI['res']] = X[miss, FI['g_res']] * med
print('cells', len(IJ), 'residents', X[:, FI['res']].sum(), 'median people/m² res GFA', med)
np.savez_compressed('data/crowds/features.npz', ij=IJ, X=X.astype(np.float32), names=np.array(F), owner=owner,
                    fr=np.array([f['name'] for f in fr]))
