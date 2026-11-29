# Land surface temperature (Landsat 8/9 Collection 2 Level-2, band ST_B10) over the whole map, from Microsoft Planetary
# Computer (keyless SAS tokens). Runs in the fetch-analysis Action (the build sandbox can't reach PC).
# Every clear summer scene (Jun–Sep, ~11:15 UTC overpass) is resampled to the shared 20 m grid; each scene is expressed as
# an anomaly from its own land median (a 41 °C day and a 31 °C day then agree on WHERE is hot), and the anomalies are averaged.
# Output pipeline/analysis/raw/lst.npz: anom (mean K above the city median), absm (mean °C), n (clear looks), meta.
import json, os, sys, time, urllib.request
import numpy as np, rasterio
from rasterio.windows import from_bounds
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(__file__))
import grid

os.environ.setdefault('GDAL_DISABLE_READDIR_ON_OPEN', 'EMPTY_DIR')
os.environ.setdefault('GDAL_HTTP_MAX_RETRY', '4')
STAC = 'https://planetarycomputer.microsoft.com/api/stac/v1/search'
YEARS = [int(y) for y in os.environ.get('LST_YEARS', '2021,2022,2023,2024,2025,2026').split(',')]
MAXCC = float(os.environ.get('LST_MAXCC', '25'))


def post(url, body):
    req = urllib.request.Request(url, json.dumps(body).encode(), {'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req, timeout=120))


def token():
    return json.load(urllib.request.urlopen('https://planetarycomputer.microsoft.com/api/sas/v1/token/landsat-c2-l2', timeout=60))['token']


def search():
    items = []
    for y in YEARS:
        body = {'collections': ['landsat-c2-l2'], 'bbox': grid.bbox_ll(), 'datetime': f'{y}-06-01T00:00:00Z/{y}-09-30T23:59:59Z',
                'query': {'eo:cloud_cover': {'lt': MAXCC}, 'platform': {'in': ['landsat-8', 'landsat-9']}}, 'limit': 200}
        r = post(STAC, body)
        items += r['features']
        print(y, len(r['features']), 'scenes', flush=True)
    return items


def one(it, tok):
    a = it['assets']
    epsg = it['properties'].get('proj:epsg') or int(str(it['properties'].get('proj:code', 'EPSG:32629')).split(':')[1])
    from pyproj import Transformer
    lon0, lat0, lon1, lat1 = grid.bbox_ll()
    tr = Transformer.from_crs(4326, epsg, always_xy=True)
    xs, ys = tr.transform([lon0, lon1, lon0, lon1], [lat0, lat0, lat1, lat1])
    out = {}
    for k in ('lwir11', 'qa_pixel'):
        with rasterio.open(a[k]['href'] + '?' + tok) as r:
            w = from_bounds(min(xs), min(ys), max(xs), max(ys), r.transform).round_offsets().round_lengths()
            w = w.intersection(rasterio.windows.Window(0, 0, r.width, r.height))
            out[k] = (r.read(1, window=w), r.window_transform(w), r.crs.to_epsg())
    st, t, e = out['lwir11']; qa = out['qa_pixel'][0]
    good = (st > 0) & ((qa & (1 << 6)) | (qa & (1 << 7))).astype(bool) & ~((qa & 0b11010) > 0)
    k = st.astype(np.float32) * 0.00341802 + 149.0 - 273.15
    k[~good] = np.nan
    wet = ((qa & (1 << 7)) > 0).astype(np.float32)
    return grid.sample(k, t, e, order=1), grid.sample(wet, t, e, order=1) > 0.5


def main():
    items = search()
    tok, tokT = token(), time.time()
    land = None
    sumA = np.zeros((grid.H, grid.W), np.float64); sumT = np.zeros_like(sumA); n = np.zeros((grid.H, grid.W), np.uint16)
    meta = []
    for i, it in enumerate(items):
        if time.time() - tokT > 1800: tok, tokT = token(), time.time()
        try:
            g, wet = one(it, tok)
        except Exception as ex:
            print('skip', it['id'], ex, flush=True); continue
        ok = np.isfinite(g)
        frac = ok.mean()
        if frac < 0.15: print('skip', it['id'], 'clear', round(frac, 2), flush=True); continue
        med = float(np.nanmedian(g[ok & ~wet]))   # the land's own median that day
        sumA[ok] += g[ok] - med; sumT[ok] += g[ok]; n[ok] += 1
        meta.append({'id': it['id'], 'date': it['properties']['datetime'][:10], 'clear': round(float(frac), 3), 'median': round(med, 2)})
        print(i, it['id'], meta[-1], flush=True)
    m = n > 0
    anom = np.full(sumA.shape, np.nan, np.float32); absm = np.full(sumA.shape, np.nan, np.float32)
    anom[m] = sumA[m] / n[m]; absm[m] = sumT[m] / n[m]
    os.makedirs(os.path.join(os.path.dirname(__file__), 'raw'), exist_ok=True)
    np.savez_compressed(os.path.join(os.path.dirname(__file__), 'raw', 'lst.npz'), anom=anom.astype(np.float16), absm=absm.astype(np.float16), n=n)
    json.dump({'scenes': meta, 'grid': {'box': grid.BOX, 'res': grid.RES}}, open(os.path.join(os.path.dirname(__file__), 'raw', 'lst.json'), 'w'), indent=1)
    print('done', len(meta), 'scenes; looks per cell p50', int(np.median(n[m])) if m.any() else 0)


if __name__ == '__main__':
    main()
