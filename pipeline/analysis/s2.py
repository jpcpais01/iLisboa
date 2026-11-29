# Sentinel-2 L2A dry-season composites for the change layer ("Mudança"), read straight from the public AWS archive
# (s3://sentinel-cogs, Element 84, keyless; the sandbox reaches it). Usage: python s2.py 2017 2018 …  (default 2017–2026)
# For each year: the clearest scenes of 15 Jun – 30 Sep on the four MGRS tiles over the map, cloud/shadow masked by SCL,
# resampled to the shared 20 m grid, per-pixel median of B04 B8A B11 B12 → CACHE/s2_<year>.npz (reflectance ×10⁴, uint16).
# A fixed dry season keeps phenology equal across years: a field that greens in April doesn't read as "change".
import json, os, re, sys, urllib.request
import numpy as np, rasterio
from rasterio.windows import from_bounds, Window
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(__file__))
import grid

os.environ.setdefault('GDAL_DISABLE_READDIR_ON_OPEN', 'EMPTY_DIR')
os.environ.setdefault('GDAL_HTTP_MAX_RETRY', '4')
os.environ['AWS_NO_SIGN_REQUEST'] = 'YES'   # public bucket: never sign, even if AWS keys sit in the environment
BUCKET = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com'
TILES = ['MC', 'MD', 'NC', 'ND']
BANDS = {'red': 'B04', 'nir08': 'B8A', 'swir16': 'B11', 'swir22': 'B12'}
PER_TILE = int(os.environ.get('S2_PER_TILE', '8'))
# dry season (default) or spring, when every field and lawn is green: greenness then separates land that is built from land that isn't
SEASON = os.environ.get('S2_SEASON', 'summer')
MONTHS, START, TAG = ((3, 4, 5), '0301', 's2s') if SEASON == 'spring' else ((6, 7, 8, 9), '0615', 's2')
CACHE = os.environ.get('S2_CACHE', '/home/claude/work/s2cache')
KEEP_SCL = np.array([0, 0, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0], bool)   # dark, veg, bare, water, unclassified; not shadow/cloud/cirrus/snow


def ls(prefix):
    x = urllib.request.urlopen(f'{BUCKET}/?list-type=2&prefix={prefix}&delimiter=/', timeout=60).read().decode()
    return re.findall(r'<Prefix>([^<]+/)</Prefix>', x)[1:]


def scenes(year):
    out = []
    for t in TILES:
        cand = []
        for m in MONTHS:
            for p in ls(f'sentinel-s2-l2a-cogs/29/S/{t}/{year}/{m}/'):
                name = p.rstrip('/').split('/')[-1]
                d = name.split('_')[2]
                if d < f'{year}{START}': continue
                cand.append(p)
        def meta(p):
            name = p.rstrip('/').split('/')[-1]
            try:
                j = json.load(urllib.request.urlopen(f'{BUCKET}/{p}{name}.json', timeout=60))
                alias = {'red': 'B04', 'nir08': 'B8A', 'swir16': 'B11', 'swir22': 'B12', 'scl': 'SCL'}   # some items use band ids
                for k, b in alias.items():
                    if k not in j['assets'] and b in j['assets']: j['assets'][k] = j['assets'][b]
                if not all(k in j['assets'] for k in alias): return None
            except Exception: return None
            return {'p': p, 'name': name, 'cc': j['properties'].get('eo:cloud_cover', 100),
                    'href': {k: j['assets'][k]['href'].replace('s3://sentinel-cogs', BUCKET) for k in list(BANDS) + ['scl']},
                    # baseline ≥ 04.00 scenes carry offset −0.1, but Earth Search already removed it from the pixels
                    # (earthsearch:boa_offset_applied): applying it again would push dark surfaces below zero
                    'off': {k: 0 if j['properties'].get('earthsearch:boa_offset_applied') else (j['assets'][k].get('raster:bands') or [{}])[0].get('offset', 0) for k in BANDS},
                    'scale': {k: (j['assets'][k].get('raster:bands') or [{}])[0].get('scale', 1e-4) for k in BANDS}}
        with ThreadPoolExecutor(8) as ex: ms = [m for m in ex.map(meta, cand) if m]
        # one per date (reprocessed duplicates share a date), clearest first
        seen, best = set(), []
        for m in sorted(ms, key=lambda m: m['cc']):
            d = m['name'].split('_')[2]
            if d in seen or m['cc'] > (50 if SEASON == 'spring' else 30): continue
            seen.add(d); best.append(m)
        out += best[:PER_TILE]
        print(year, t, len(cand), 'candidates →', [(b['name'].split('_')[2], round(b['cc'], 1)) for b in best[:PER_TILE]], flush=True)
    return out


def window_of(r):
    lon0, lat0, lon1, lat1 = grid.bbox_ll(0.005)
    from pyproj import Transformer
    tr = Transformer.from_crs(4326, r.crs.to_epsg(), always_xy=True)
    xs, ys = tr.transform([lon0, lon1, lon0, lon1], [lat0, lat0, lat1, lat1])
    w = from_bounds(min(xs), min(ys), max(xs), max(ys), r.transform).round_offsets().round_lengths()
    return w.intersection(Window(0, 0, r.width, r.height))


def read20(href):
    """the window over the map at 20 m (10 m bands come from their first overview)."""
    with rasterio.open(href) as r:
        w = window_of(r); f = r.res[0] / 20.0
        a = r.read(1, window=w, out_shape=(max(1, int(round(w.height * f))), max(1, int(round(w.width * f)))), resampling=rasterio.enums.Resampling.average)
        t = r.window_transform(w) * rasterio.Affine.scale(1 / f)
        return a, t, r.crs.to_epsg()


def one(s):
    scl, t, e = read20(s['href']['scl'])
    keep = KEEP_SCL[np.clip(scl, 0, 11)]
    mask = grid.sample(keep.astype(np.float32), t, e, order=0) > 0.5
    if mask.mean() < 0.02: return None
    out = {}
    for k, b in BANDS.items():
        a, t, e = read20(s['href'][k])
        v = a.astype(np.float32) * s['scale'][k] + s['off'][k]
        v[a == 0] = np.nan
        g = grid.sample(v, t, e, order=0); g[~mask] = np.nan
        out[b] = np.where(np.isfinite(g), np.clip(g * 10000, 1, 65535), 0).astype(np.uint16)   # 0 = no look (keeps RAM at 1/2)
    return out


def year(y):
    ss = scenes(y)
    res = []
    with ThreadPoolExecutor(8) as ex:
        for s, r in zip(ss, ex.map(one, ss)):
            if r is None: print('  skip', s['name'], flush=True); continue
            print('  ok', s['name'], flush=True); res.append(r)
    os.makedirs(CACHE, exist_ok=True)
    o = {}
    for b in BANDS.values():
        o[b] = np.zeros((grid.H, grid.W), np.uint16)
        for r0 in range(0, grid.H, 256):   # median in strips: a float stack of every look would not fit in RAM
            st = np.stack([r[b][r0:r0 + 256] for r in res]).astype(np.float32); st[st == 0] = np.nan
            with np.errstate(all='ignore'): med = np.nanmedian(st, axis=0)
            o[b][r0:r0 + 256] = np.where(np.isfinite(med), med, 0).astype(np.uint16)
    o['n'] = sum((r['B8A'] > 0).astype(np.uint8) for r in res)
    np.savez_compressed(f'{CACHE}/{TAG}_{y}.npz', **o)
    json.dump([s['name'] for s in ss], open(f'{CACHE}/{TAG}_{y}.json', 'w'))
    print('year', y, 'scenes', len(res), 'looks p50', int(np.median(o['n'])), flush=True)


if __name__ == '__main__':
    for y in (sys.argv[1:] or range(2017, 2027)): year(int(y))
