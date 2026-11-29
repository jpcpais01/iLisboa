# Mudança: one raster of every lasting change on the ground since 2017, each with the year it appeared, from the yearly
# Sentinel-2 composites made by s2.py (spring = greenness, dry season = burn and soil signal). → public/layers/analise/mudanca.png
#
# Per 20 m cell, a series of 10 years. A change is a single break in that series with a stable "before" and a stable "after"
# (one odd year — a cloud left in a median, a drought spring — can't fake it):
#   build  green before (spring NDVI ≥ .40 every year) → never green again after, and the after looks like the city's
#          own built cells (low SWIR-2 / NIR contrast, not bright bare soil)
#   clear  green before → bare soil after (bright, high SWIR-2), or bare for a few years and then green again
#   burn   dry-season NBR drops ≥ .27 from one summer to the next on land that was vegetated (dNBR, Key & Benson),
#          whatever happens after (scrub regrows)
#   green  never green before (spring NDVI ≤ .25) → green every year after (≥ .42): new parks, lawns, regrowth
# Strength (0…NM−1) from the size of the break. Cells under 4 connected (0.16 ha) are dropped as noise.
# Code: 0 none, else 1 + (yi·NC + c)·NM + m with yi = index of the first AFTER year − 1 (meta.years[yi + 1]).
import json, os, sys
import numpy as np
from PIL import Image
from scipy.ndimage import label, median_filter
sys.path.insert(0, os.path.dirname(__file__))
import grid

HERE = os.path.dirname(__file__)
OUT = os.path.join(HERE, '..', '..', 'public', 'layers', 'analise')
CACHE = os.environ.get('S2_CACHE', '/home/claude/work/s2cache')
NC, NM = 4, 6
BUILD, CLEAR, BURN, GREEN = range(4)


def load(years):
    def bands(tag, y):
        d = np.load(f'{CACHE}/{tag}_{y}.npz')
        out = {}
        for b in ('B04', 'B8A', 'B11', 'B12'):
            a = d[b].astype(np.float32) / 1e4; a[d[b] == 0] = np.nan; out[b] = a
        return out
    G, NBR, SW, BR = [], [], [], []
    for y in years:
        s = bands('s2', y)
        with np.errstate(all='ignore'):
            nd_s = (s['B8A'] - s['B04']) / (s['B8A'] + s['B04'])
            g = nd_s
            if os.path.exists(f'{CACHE}/s2s_{y}.npz'):
                p = bands('s2s', y); nd_p = (p['B8A'] - p['B04']) / (p['B8A'] + p['B04'])
                g = np.fmax(nd_p, nd_s)   # greenest of spring and summer (fmax ignores a missing one)
            NBR.append((s['B8A'] - s['B12']) / (s['B8A'] + s['B12']))
            SW.append(s['B12'])                               # dry-season SWIR-2: bare soil is bright, roofs/asphalt darker
            BR.append((s['B04'] + s['B8A'] + s['B11']) / 3)
        G.append(g)
    st = lambda L: np.stack(L).astype(np.float32)
    return st(G), st(NBR), st(SW), st(BR)


def fill_time(A):
    """NaN years take the nearest valid year (before, else after)."""
    A = A.copy()
    for t in range(1, len(A)): m = ~np.isfinite(A[t]); A[t][m] = A[t - 1][m]
    for t in range(len(A) - 2, -1, -1): m = ~np.isfinite(A[t]); A[t][m] = A[t + 1][m]
    return A


def denoise(A):
    """3×3 median per year: 20 m composites still carry single-pixel speckle."""
    return np.stack([median_filter(np.nan_to_num(a, nan=-1), size=3) for a in A]).astype(np.float32)


def best_break(S, ok_fn, score_fn):
    """for each cell, the break t (first AFTER index, 1…Y−1) that passes ok_fn and maximises score_fn. Returns t (0 = none), score."""
    Y = len(S); bt = np.zeros(S.shape[1:], np.int8); bs = np.zeros(S.shape[1:], np.float32)
    for t in range(1, Y):
        b, a = S[:t], S[t:]
        ok = ok_fn(b, a, t)
        sc = np.where(ok, score_fn(b, a, t), 0)
        better = sc > bs
        bt[better] = t; bs[better] = sc[better]
    return bt, bs


def main():
    years = sorted(int(f[3:7]) for f in os.listdir(CACHE) if f.startswith('s2_') and f.endswith('.npz'))
    print('years', years)
    G, NBR, SW, BR = (denoise(fill_time(A)) for A in load(years))
    Y = len(years)
    water = (np.median(G, 0) < 0.02) & (np.median(BR, 0) < 0.08)

    # the city's own built cells (never green, not water) give the "looks built" reference for SWIR-2
    urban = (G.max(0) < 0.22) & ~water
    sw_urban = np.percentile(SW[-1][urban], [25, 50, 75]); print('built SWIR-2 p25/50/75', np.round(sw_urban, 3))

    cls = np.full(G.shape[1:], -1, np.int8); yr = np.zeros(G.shape[1:], np.int8); mag = np.zeros(G.shape[1:], np.float32)

    # sealing / clearing: green before, not green after — confirmed by at least two after-years (a drought spring or a
    # field left fallow for one year is not a change), so the latest year only shows once the next one agrees
    def ok_loss(b, a, t):
        return (t <= Y - 2) & (b.mean(0) >= 0.40) & (b.min(0) >= 0.30) & (a.max(0) <= 0.26) & (a.mean(0) <= 0.21)
    t_loss, s_loss = best_break(G, ok_loss, lambda b, a, t: (b.mean(0) - a.mean(0)) * np.sqrt(t * (Y - t) / Y))
    m = t_loss > 0
    after_sw = np.zeros_like(mag)
    for t in range(1, Y):
        k = m & (t_loss == t); after_sw[k] = SW[t:, k].mean(0)
    bare = after_sw > sw_urban[2] * 1.15
    cls[m & ~bare] = BUILD; cls[m & bare] = CLEAR
    yr[m] = t_loss[m]; mag[m] = s_loss[m]

    # burns: a sharp dry-season NBR drop on stable, vegetated land, to a burnt-black level, still scarred a year on
    # (a harvested or ploughed field greens straight back; a burnt pinewood or scrub does not)
    for t in range(1, Y):
        pre = NBR[:t]; pm = pre.mean(0); ps = pre.std(0) if t > 1 else np.zeros_like(pm)
        k = (pm - NBR[t] >= 0.30) & (NBR[t - 1] - NBR[t] >= 0.27) & (NBR[t] <= 0.05) & (pm >= 0.20) & (ps <= 0.08) & (G[:t].min(0) >= 0.35)
        if t + 1 < Y: k &= (pm - NBR[t + 1] >= 0.12)
        # and the green itself goes: the spring after a fire is brown (a harvested or fallow field sprouts weeds by April)
        gpre = G[:t].mean(0); gpost = G[t] if t + 1 >= Y else np.minimum(G[t], G[t + 1])
        k &= gpost <= gpre - 0.18
        # a crop field (pivots, rotation) bounces straight back within two summers; burnt scrub/forest takes years
        for u in (t + 1, t + 2):
            if u < Y: k &= NBR[u] < pm - 0.08
        # …but it does start to regrow: a scar that sits flat at bare-soil NBR for years is a cleared or fallow field
        if t + 2 < Y: k &= NBR[t + 2] > NBR[t] + 0.08
        # irrigated summer crops (centre pivots east of the Tagus) run NBR ≥ .6 in August; dry Lisbon scrub and pine don't
        k &= pm <= 0.60
        k &= ~water & (cls != BUILD)
        dnbr = pm - NBR[t]
        better = k & ((cls != BURN) | (dnbr > mag))
        cls[better] = BURN; yr[better] = t; mag[better] = dnbr[better]

    # greening: never green before → green every year after (two after-years at least)
    t_g, s_g = best_break(G, lambda b, a, t: (t <= Y - 2) & (b.max(0) <= 0.25) & (a.min(0) >= 0.38) & (a.mean(0) >= 0.42),
                          lambda b, a, t: (a.mean(0) - b.mean(0)) * np.sqrt(t * (Y - t) / Y))
    k = (t_g > 0) & (cls < 0) & ~water; cls[k] = GREEN; yr[k] = t_g[k]; mag[k] = s_g[k]

    # strength 0…NM−1 per class (quantiles of its own magnitudes)
    code = np.zeros(G.shape[1:], np.uint8)
    stats = {}
    names = ['build', 'clear', 'burn', 'green']
    for c in range(NC):
        k = cls == c
        lab, n = label(k)
        if n:
            sizes = np.bincount(lab.ravel()); small = sizes < 4; small[0] = False
            k &= ~small[lab]
        if not k.any(): stats[names[c]] = 0; continue
        q = np.quantile(mag[k], np.linspace(0, 1, NM + 1)[1:-1])
        mm = np.digitize(mag[k], q)
        code[k] = (1 + ((yr[k].astype(np.int32) - 1) * NC + c) * NM + mm).astype(np.uint8)
        stats[names[c]] = round(float(k.sum() * grid.RES ** 2 / 1e4))
        by = np.bincount(yr[k], minlength=Y)[1:] * grid.RES ** 2 / 1e4
        print(f'{names[c]:6s} {stats[names[c]]:6d} ha  by year', {years[t + 1]: int(v) for t, v in enumerate(by)})
    os.makedirs(OUT, exist_ok=True)
    Image.fromarray(code).save(os.path.join(OUT, 'mudanca.png'), optimize=True)
    json.dump({'v': f'{years[-1]}-{int(code.astype(np.int64).sum() % 100000)}', 'box': grid.BOX, 'res': grid.RES, 'years': years,
               'NC': NC, 'NM': NM, 'ha': stats}, open(os.path.join(OUT, 'mudanca.json'), 'w'), separators=(',', ':'))
    np.savez_compressed(os.path.join(CACHE, 'change_debug.npz'), cls=cls, yr=yr, mag=mag, G=G.astype(np.float16), NBR=NBR.astype(np.float16))
    print('png', os.path.getsize(os.path.join(OUT, 'mudanca.png')) // 1024, 'KB')


if __name__ == '__main__':
    main()
