# Crowd model: how many people are in each 156 m cell of the map, hour by hour.
#   people(cell, h) = PPD · Σ_k cap_k(cell) · p_k(daytype, h)
# cap_k: what the cell can hold, from open data only (features.py: INE census, OSM + LiDAR floor area, places, stations),
#        blurred by 2 cells (σ ≈ 310 m: phones are located by antenna sector, not by GPS).
# p_k:   hourly profiles learned (non-negative least squares, relative error) from Vodafone device counts that CML
#        published for Lisbon (data/crowds/vodafone_gt.json). PPD = people per device, from the census at 04:00.
# Then validates (leave-one-freguesia-out + one 40-cell snapshot) and writes public/layers/crowds.{bin,json}.
#   python pipeline/crowds/features.py && python pipeline/crowds/build.py
import json, csv, math
import numpy as np
from scipy.optimize import nnls, lsq_linear
from scipy.ndimage import gaussian_filter, binary_dilation
from scipy.stats import spearmanr

G = json.load(open('data/crowds/vodafone_gt.json'))
Fz = np.load('data/crowds/features.npz', allow_pickle=True)
IJ, X, names = Fz['ij'], Fz['X'].astype(float), list(Fz['names'])
col = {n: i for i, n in enumerate(names)}
G_LAT0, G_LON0, G_DLAT, G_DLON = 38.6920941, -9.23041715, 0.00140229, 0.00179663
SIG = 2.0
CLASSES = [   # (key, Portuguese label, feature weights)
    ('casa', 'Casa', {'res': 1}),
    ('trabalho', 'Trabalho e serviços', {'g_office': 1, 'g_public': 1, 'g_health': 1, 'g_ind': 0.3, 'g_edu': 1, 'g_retail': 1}),
    ('lojas', 'Lojas e restaurantes', {'shop': 1, 'food': 1}),
    ('noite', 'Vida noturna', {'night': 1}),
    ('turistas', 'Turistas e hotéis', {'beds': 1}),
    ('polos', 'Estações e monumentos', {'sight': 1, 'rail': 1, 'metro': 0.3}),
]
BASE_RES = [{'res': 1}]
BASE_GFA = [{'g_res': 1, 'g_office': 1, 'g_public': 1, 'g_health': 1, 'g_ind': 1, 'g_edu': 1, 'g_retail': 1, 'g_hotel': 1}]

i0, j0 = IJ.min(0) - 4; H, W = IJ.max(0) - IJ.min(0) + 9
raw = np.zeros((X.shape[1] + 1, H, W)); raw[:-1, IJ[:, 0] - i0, IJ[:, 1] - j0] = X.T
# hotel beds (Turismo de Portugal register of tourist establishments): guests sleep where the census counts nobody
names = names + ['beds']; col['beds'] = len(names) - 1
for r in csv.DictReader(l for l in open('data/crowds/hotels.csv') if not l.startswith('#')):
    ii = round((float(r['lat']) - G_LAT0) / G_DLAT) - i0; jj = round((float(r['lon']) - G_LON0) / G_DLON) - j0
    if 0 <= ii < H and 0 <= jj < W: raw[col['beds'], ii, jj] += float(r['beds'])
img = np.stack([gaussian_filter(raw[k], SIG, mode='constant') for k in range(len(names))])
def caps(groups, src=img):   # [len(groups), H, W]
    return np.stack([sum(src[col[n]] * w for n, w in g.items()) for g in groups])

# ground truth cells per freguesia
fr, frAll = G['fr'], G['frAll']; M = np.array(G['M']); order = []; cells = {f: [] for f in fr}
for row in G['rle'].split(';'):
    i, segs = row.split(':')
    for s in segs.split():
        r, f = s.split('/'); a, b = map(int, r.split('-'))
        for j in range(a, b + 1): order.append((int(i), j)); cells[frAll[int(f)]].append((int(i), j))
def per_fr(C):   # mean capacity per CML cell, per freguesia
    return np.array([[C[k][np.array([c[0] - i0 for c in cells[f]]), np.array([c[1] - j0 for c in cells[f]])].mean() for k in range(len(C))] for f in fr])
# Casa is measured in devices per resident (residents / PPD), so its profile is the share of residents at home. People
# sleep at home: from 22 to 06 UTC at least 85 % of residents are in. Left free, the Lisbon fit hands half the night to
# shops and offices (they sit where residents are dense), which then starves the suburbs, where there are few of either.
NIGHT = (22, 23, 0, 1, 2, 3, 4, 5, 6)
def fit(A, Y):   # profiles [k, 24], minimising relative error, p ≥ 0, 0.85 ≤ casa(night) ≤ 1
    w = 1 / Y; out = []
    for h in range(Y.shape[1]):
        lb = np.zeros(A.shape[1]); ub = np.full(A.shape[1], np.inf)
        if CASA_BOUND: lb[0] = 0.85 if h in NIGHT else 0.0; ub[0] = 1.0
        out.append(lsq_linear(A * w[:, h:h + 1], Y[:, h] * w[:, h], bounds=(lb, ub)).x)
    return np.array(out).T
CASA_BOUND = True
def loo(A):
    P = np.zeros_like(M)
    for f in range(len(fr)):
        m = np.arange(len(fr)) != f; P[f] = A[f] @ fit(A[m], M[m])
    return P
def score(P):
    ape = np.abs(P - M) / M; r = (P[:, 14] / P[:, 4]) / (M[:, 14] / M[:, 4])
    lr = np.log(P.clip(1)) - np.log(M); r2 = 1 - (lr ** 2).sum() / ((np.log(M) - np.log(M).mean()) ** 2).sum()
    return dict(median_ape=round(float(np.median(ape)) * 100, 1), mean_ape=round(float(ape.mean()) * 100, 1), log_r2=round(float(r2), 3),
                day_night_ok=int(((r > 0.75) & (r < 1.25)).sum()), worst=fr[int(np.argmax(ape.mean(1)))])

cnt = np.array([G['cnt'][f] for f in fr]); dev = (M * cnt[:, None]).sum(0)
PPD = 545796 / dev[4]   # people per device: Lisbon's census residents against the devices counted at 04 UTC
Cm = caps([c[2] for c in CLASSES]); scale = per_fr(Cm).mean(0); scale[0] = PPD; Cm = Cm / scale[:, None, None]
CASA_BOUND = False
Cr = caps(BASE_RES); Cr = Cr / per_fr(Cr).mean(0)[:, None, None]
Cg = caps(BASE_GFA); Cg = Cg / per_fr(Cg).mean(0)[:, None, None]
val = {'residents_only': score(loo(per_fr(Cr))), 'floor_area_only': score(loo(per_fr(Cg))), 'model_unconstrained': score(loo(per_fr(Cm)))}
CASA_BOUND = True
val['model'] = score(loo(per_fr(Cm)))
print('leave-one-freguesia-out, 24 freguesias × 24 h:'); [print(f'  {k:16s}', v) for k, v in val.items()]
P = fit(per_fr(Cm), M)   # final profiles, all 24 freguesias, all days, UTC

# 40-cell snapshot (CML sample, Mon 2021-06-14 10:15 UTC): rank agreement at cell level, never used for fitting
S = list(csv.DictReader(open('data/crowds/vodafone_sample_cells.csv')))
sij = [order[int(r['Grid_ID']) - 1] for r in S]; y = np.array([float(r['C1']) for r in S])
at = lambda C: np.array([C[:, i - i0, j - j0] for i, j in sij])
sp = {'model': spearmanr(at(Cm) @ P[:, 10], y)[0], 'residents_only': spearmanr(at(Cr)[:, 0], y)[0], 'floor_area_only': spearmanr(at(Cg)[:, 0], y)[0]}
print('40-cell snapshot Spearman:', {k: round(float(v), 2) for k, v in sp.items()})

print(f'people per device {PPD:.3f}; Lisbon devices night {dev[4]:.0f} → day peak {dev.max():.0f} (×{dev.max() / dev[4]:.2f})')

# day types: Vodafone weekday×hour curve (citywide). Work-and-services absorbs the difference first (offices close on
# Sundays; homes do not), whatever it can't absorb scales everyone.
Wd = dict(zip(G['wd'], np.array(G['W']))); Wall = np.mean(list(Wd.values()), 0)
days = {'util': np.mean([Wd[d] for d in ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']], 0), 'sabado': Wd['Saturday'], 'domingo': Wd['Sunday']}
tot = per_fr(Cm) * cnt[:, None]; Ctot = tot.sum(0)   # capacity totals over Lisbon's cells
prof = {}
for dname, curve in days.items():
    Pd = P.copy()
    for h in range(24):
        T = Ctot @ P[:, h]; Td = T * curve[h] / Wall[h]; wk = Ctot[1] * P[1, h]
        a = np.clip((Td - T + wk) / wk, 0.1, 1.6) if wk > 0 else 1.0
        Pd[1, h] *= a; Pd[:, h] *= Td / (Ctot @ Pd[:, h])
    prof[dname] = Pd
# UTC → Lisbon clock: the data run mid-September to November (about 45 days of summer time, 30 of winter), so the
# local clock sat ~0.6 h ahead of UTC on average
OFF = 0.6
def to_local(Pk):
    hs = (np.arange(24) - OFF) % 24
    return np.array([np.interp(hs, np.arange(25), np.r_[row, row[0]]) for row in Pk])
prof = {k: to_local(v) for k, v in prof.items()}

# land mask: cells with anything built, a park or a beach within one cell
land = binary_dilation(raw[[col[n] for n in names if n.startswith('g_') or n in ('park', 'beach', 'res')]].sum(0) > 0, iterations=1)   # one cell of margin keeps the blurred people
Cm *= land[None]
q = (Cm.reshape(len(CLASSES), -1).max(1) / 65000)   # uint16 quantisation per class
Q = np.round(Cm / q[:, None, None]).astype('<u2')
# freguesia of every lattice cell (0 = none), for the per-freguesia totals the labels and the card show
from shapely import Polygon, contains_xy
LAT0, LON0 = 38.71375, -9.13975
pp = math.radians(LAT0); M_LAT = 111132.92 - 559.82 * math.cos(2 * pp) + 1.175 * math.cos(4 * pp); M_LON = 111412.84 * math.cos(pp) - 93.5 * math.cos(3 * pp)
FR = [f for f in json.load(open('public/layers/freguesias.json')) if f['lvl'] == 8]
gi, gj = np.mgrid[0:H, 0:W]
cx = (G_LON0 + (gj + j0) * G_DLON - LON0) * M_LON; cy = (G_LAT0 + (gi + i0) * G_DLAT - LAT0) * M_LAT
fid = np.zeros((H, W), np.uint8)
for k, f in enumerate(FR[:254]):
    inside = np.zeros((H, W), bool)
    for rg in f['rings']:
        pts = np.array(rg['p'], float).reshape(-1, 2)
        if len(pts) >= 3: inside ^= contains_xy(Polygon(pts), cx.ravel(), cy.ravel()).reshape(H, W)
    fid[inside & (fid == 0)] = k + 1
with open('public/layers/crowds.bin', 'wb') as fo: fo.write(Q.tobytes()); fo.write(fid.tobytes())
frs = [{'name': f['name'], 'pop': f.get('pop'), 'cells': int((fid == k + 1).sum())} for k, f in enumerate(FR[:254])]
lat0, lon0 = G_LAT0 + i0 * G_DLAT, G_LON0 + j0 * G_DLON
peopleNow = PPD * np.einsum('khw,k->hw', Cm, prof['util'][:, 11])
meta = {
    'v': 1, 'fr': frs, 'H': int(H), 'W': int(W), 'lat0': lat0, 'lon0': lon0, 'dlat': G_DLAT, 'dlon': G_DLON,
    'classes': [{'id': c[0], 'label': c[1]} for c in CLASSES], 'q': [float(v) for v in q], 'ppd': float(PPD),
    'profiles': {k: np.round(v, 3).tolist() for k, v in prof.items()},
    'validation': {'loo': val, 'cell_snapshot_spearman': {k: round(float(v), 2) for k, v in sp.items()},
                   'ground_truth': 'Vodafone device counts per 156 m cell (CML / PGIL), Sep–Nov 2022, averaged by freguesia × hour; 40-cell snapshot 2021-06-14'},
    'casa_share_at_home_local': np.round(prof['util'][0], 2).tolist(),
    'check': {'map_residents': round(float(raw[col['res']].sum())), 'map_people_weekday_04h': round(float(PPD * np.einsum('khw,k->', Cm, prof['util'][:, 4]))), 'lisbon_day_people': round(float(dev.max() * PPD)), 'map_people_weekday_11h': round(float(peopleNow.sum()))},
}
json.dump(meta, open('public/layers/crowds.json', 'w'), ensure_ascii=False, separators=(',', ':'))
print('wrote', Q.nbytes, 'bytes', H, '×', W, '; people on the whole map at 11h on a weekday', round(float(peopleNow.sum())))
for k, c in enumerate(CLASSES): print(f'  {c[0]:9s}', ' '.join(f'{v:6.1f}' for v in prof['util'][k]))
