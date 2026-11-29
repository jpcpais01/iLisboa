# Calor: Landsat summer surface-temperature anomaly (raw/lst.npz from lst.py) → public/layers/analise/calor.png + .json.
# Optionally sharpened from Landsat's 30 m (100 m thermal) to the 20 m grid with Sentinel-2 (TsHARP-style): the anomaly is
# regressed on what the surface is made of (greenness, SWIR brightness, water) at a coarse scale, the fit is applied at 20 m,
# and the coarse residual is added back so the 100 m average stays exactly Landsat's. It ships only if it wins the
# cross-check (predict 100 m from 200 m better than plain bilinear): python heat.py [--sharp auto|on|off]
import json, os, sys
import numpy as np
from PIL import Image
from scipy.ndimage import zoom, uniform_filter
sys.path.insert(0, os.path.dirname(__file__))
import grid

HERE = os.path.dirname(__file__)
OUT = os.path.join(HERE, '..', '..', 'public', 'layers', 'analise')
CACHE = os.environ.get('S2_CACHE', '/home/claude/work/s2cache')
LO, HI = -12.0, 16.0   # encoding range of the anomaly (K); 1…255 linear, 0 = no data


def s2_features():
    """median summer Sentinel-2 over the (up to 4) latest years → features per 20 m cell (NaN where missing)."""
    acc = {b: [] for b in ('B04', 'B8A', 'B11', 'B12')}
    have = sorted(int(f[3:7]) for f in os.listdir(CACHE) if f.startswith('s2_') and f.endswith('.npz'))
    for y in have[-4:]:
        p = f'{CACHE}/s2_{y}.npz'
        if not os.path.exists(p): continue
        d = np.load(p)
        for b in acc: a = d[b].astype(np.float32) / 1e4; a[d[b] == 0] = np.nan; acc[b].append(a)
    with np.errstate(all='ignore'):
        R, N, S1, S2 = (np.nanmedian(np.stack(acc[b]), 0) for b in ('B04', 'B8A', 'B11', 'B12'))
        ndvi = (N - R) / (N + R); ndbi = (S1 - N) / (S1 + N); alb = (R + N + S1 + S2) / 4
        water = (ndvi < 0) & (N < 0.1)
    return np.stack([ndvi, ndbi, alb, water.astype(np.float32)]), water


def block(a, f):
    """mean over f×f blocks, NaN-aware (dims cropped to a multiple of f)."""
    H, W = a.shape[-2] // f * f, a.shape[-1] // f * f
    x = a[..., :H, :W].reshape(*a.shape[:-2], H // f, f, W // f, f)
    with np.errstate(all='ignore'): return np.nanmean(np.nanmean(x, -1), -2)


def fit(F, T):
    """least squares T ≈ [1, F…] on cells where everything is finite; returns coefficients."""
    X = np.concatenate([np.ones((1,) + T.shape), F]).reshape(F.shape[0] + 1, -1).T
    y = T.ravel(); ok = np.isfinite(y) & np.isfinite(X).all(1)
    c, *_ = np.linalg.lstsq(X[ok], y[ok], rcond=None)
    return c


def predict(c, F):
    return c[0] + np.tensordot(c[1:], F, axes=1)


def up(a, f, shape):
    """bilinear upsample by f to shape (NaNs filled from neighbours first)."""
    b = a.copy(); m = ~np.isfinite(b)
    if m.any():
        from scipy.ndimage import distance_transform_edt
        idx = distance_transform_edt(m, return_distances=False, return_indices=True); b = b[tuple(idx)]
    z = zoom(b, f, order=1)
    out = np.full(shape, np.nan, np.float32); h, w = min(shape[0], z.shape[0]), min(shape[1], z.shape[1]); out[:h, :w] = z[:h, :w]
    return out


def sharpen(anom, F, fc=5):
    """TsHARP at fine 20 m from the coarse (fc×20 m) anomaly."""
    Tc = block(anom, fc); Fc = block(F, fc)
    c = fit(Fc, Tc)
    res = Tc - predict(c, Fc)
    return predict(c, F) + up(res, fc, anom.shape), c


def crosscheck(anom, F):
    """Win condition, decided upfront: from a 200 m anomaly, rebuild the real 100 m one. Sharpening must beat bilinear by ≥10 % RMSE."""
    T100 = block(anom, 5); F100 = block(F, 5)
    T200 = block(anom, 10); F200 = block(F, 10)
    c = fit(F200, T200)
    sharp = predict(c, F100) + up(T200 - predict(c, F200), 2, T100.shape)
    bil = up(T200, 2, T100.shape)
    ok = np.isfinite(T100) & np.isfinite(sharp) & np.isfinite(bil)
    r = lambda p: float(np.sqrt(np.mean((p[ok] - T100[ok]) ** 2)))
    return r(bil), r(sharp)


def main():
    mode = sys.argv[sys.argv.index('--sharp') + 1] if '--sharp' in sys.argv else 'auto'
    d = np.load(os.path.join(HERE, 'raw', 'lst.npz'))
    meta = json.load(open(os.path.join(HERE, 'raw', 'lst.json')))
    anom = d['anom'].astype(np.float32); absm = d['absm'].astype(np.float32); n = d['n']
    anom[n < 3] = np.nan; absm[n < 3] = np.nan
    F, water = s2_features()
    land = np.isfinite(anom) & ~water & np.isfinite(F[0]) & (anom > -14)   # cells S-2 sees as land (the sea runs ~15 K cooler)
    print('cells with ≥3 looks', int(np.isfinite(anom).sum()), 'land', int(land.sum()))
    sharp = False
    if mode != 'off':
        rb, rs = crosscheck(anom, F)
        print(f'cross-check RMSE 100 m from 200 m: bilinear {rb:.3f} K, sharpened {rs:.3f} K ({(1 - rs / rb) * 100:.1f} % better)')
        if mode == 'on' or rs < rb * 0.9:
            s, c = sharpen(anom, F); print('coefficients [1, ndvi, ndbi, albedo, water]', np.round(c, 2))
            ok = np.isfinite(s); anom = np.where(ok & np.isfinite(anom), s, anom); sharp = True
    med = float(np.nanmedian(absm[land]))
    v = anom[land]; p2, p98 = np.percentile(v, [2, 98])
    S = float(np.ceil(max(-p2, p98)))   # symmetric scale: the city median sits on the ramp's middle colour
    idx = np.zeros(anom.shape, np.uint8)
    f = np.isfinite(anom)
    idx[f] = np.clip(np.round(1 + (anom[f] - LO) / (HI - LO) * 254), 1, 255).astype(np.uint8)
    # share of land (in the built map) cooler than each code: "hotter than X % of the map"
    h = np.bincount(idx[land], minlength=256).astype(np.float64); cdf = np.cumsum(h) / h.sum()
    os.makedirs(OUT, exist_ok=True)
    Image.fromarray(idx).save(os.path.join(OUT, 'calor.png'), optimize=True)
    dates = sorted(s['date'] for s in meta['scenes'])
    yrs = sorted({x[:4] for x in dates})
    out = {'v': f'{len(dates)}-{int(sharp)}', 'box': grid.BOX, 'res': grid.RES, 'lo': LO, 'hi': HI,
           'show': [-S, S], 'median': round(med, 1),
           'scenes': len(dates), 'span': f'verões {yrs[0]}–{yrs[-1]}' if len(yrs) > 1 else f'verão {yrs[0]}', 'sharp': sharp,
           'cdf': [round(float(x), 3) for x in cdf]}
    json.dump(out, open(os.path.join(OUT, 'calor.json'), 'w'), separators=(',', ':'))
    print('median', med, 'show', out['show'], 'png', os.path.getsize(os.path.join(OUT, 'calor.png')) // 1024, 'KB')


if __name__ == '__main__':
    main()
