# Ground truth for the crowd estimate: Vodafone mobile-device counts per 200 m cell, every 15 min (Lisbon PGIL,
# released by CML for World Data League 2023, file linked from dados.cm-lisboa.pt/dataset/wdl-2023-...).
# C1 = distinct terminals in the cell, C2 = roaming (foreign) terminals. Builds data/crowds/:
#   cells.json        [{id, fr, lat, lon}]
#   hourly.npz        C1/C2 hourly means per cell per day (float32 [cell, day, 24]) + day list
#   probe.txt         what the archive holds, date range, citywide curve
# The sandbox can't reach the host; this runs in the fetch-crowds Action.
import os, sys, subprocess, zipfile, io, json, glob
import numpy as np, pandas as pd
os.makedirs('data/crowds', exist_ok=True)
P = open('data/crowds/probe.txt', 'w')
def log(*a):
    s = ' '.join(str(x) for x in a); print(s); P.write(s + '\n'); P.flush()
URL = 'https://wdl-data.fra1.digitaloceanspaces.com/lisbon%2Fficheiros_WDL.zip'
Z = '/tmp/wdl.zip'
import urllib.request
for u in [URL, URL.replace('%2F', '/'), 'https://wdl-data.fra1.digitaloceanspaces.com/', 'https://wdl-data.fra1.cdn.digitaloceanspaces.com/lisbon%2Fficheiros_WDL.zip']:
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, method='HEAD', headers={'User-Agent': 'Mozilla/5.0'}), timeout=60)
        log('HEAD', u, r.status, r.headers.get('Content-Length'))
    except Exception as e:
        log('HEAD', u, 'ERR', e, getattr(e, 'read', lambda: b'')()[:300])
if not os.path.exists(Z):
    for u in [URL, URL.replace('%2F', '/')]:
        if subprocess.run(['curl', '-sfL', '--retry', '3', '-A', 'Mozilla/5.0', '-o', Z, u]).returncode == 0: break
    else: log('download failed'); P.close(); sys.exit(1)
log('zip bytes', os.path.getsize(Z))
z = zipfile.ZipFile(Z)
for i in z.infolist(): log('  ', i.file_size, i.filename)
# nested zips?
names = [i.filename for i in z.infolist()]
# cell table
q = [n for n in names if 'QUADRICULAS' in n.upper() and n.lower().endswith('.xlsx')]
cells = pd.read_excel(io.BytesIO(z.read(q[0]))) if q else None
if cells is not None:
    cells.columns = [c.lower() for c in cells.columns]; log('cells', len(cells), list(cells.columns))
    json.dump([{'id': int(r.grelha_id), 'fr': str(r.freguesia), 'lat': float(r.latitude), 'lon': float(r.longitude)} for r in cells.itertuples()],
              open('data/crowds/cells.json', 'w'))
grid = [n for n in names if 'GRELHA' in n.upper() and n.lower().endswith('.csv')]
log('grid csv', len(grid))
acc = {}  # (cell, day) -> [24 sums C1, 24 sums C2, 24 counts]
frames = []
for n in grid:
    with z.open(n) as f:
        head = f.read(600).decode('utf-8', 'replace'); log('HEAD', n, repr(head[:400]))
    sep = ';' if head.count(';') > head.count(',') else ','
    for ch in pd.read_csv(z.open(n), sep=sep, chunksize=2_000_000, low_memory=False):
        ch.columns = [c.strip() for c in ch.columns]
        dt = ch['Datetime']
        if np.issubdtype(dt.dtype, np.number): t = pd.to_datetime(dt, unit='ms', utc=True)
        else: t = pd.to_datetime(dt, utc=True, errors='coerce', format='mixed')
        t = t.dt.tz_convert('Europe/Lisbon')
        c1 = pd.to_numeric(ch['C1'].astype(str).str.replace(',', '.'), errors='coerce')
        c2 = pd.to_numeric(ch['C2'].astype(str).str.replace(',', '.'), errors='coerce')
        d = pd.DataFrame({'g': ch['Grid_ID'].astype(int), 'day': t.dt.strftime('%Y-%m-%d'), 'h': t.dt.hour, 'c1': c1, 'c2': c2})
        frames.append(d.groupby(['g', 'day', 'h'], as_index=False).agg(c1=('c1', 'mean'), c2=('c2', 'mean'), n=('c1', 'size')))
    log('read', n)
D = pd.concat(frames).groupby(['g', 'day', 'h'], as_index=False).agg(c1=('c1', 'mean'), c2=('c2', 'mean'), n=('n', 'sum'))
days = sorted(D.day.unique()); gids = sorted(D.g.unique())
log('days', len(days), days[0], days[-1], 'cells with data', len(gids))
gi = {g: i for i, g in enumerate(gids)}; di = {d: i for i, d in enumerate(days)}
A1 = np.full((len(gids), len(days), 24), np.nan, np.float32); A2 = A1.copy(); N = np.zeros(A1.shape, np.uint8)
ii = D.g.map(gi).values; jj = D.day.map(di).values; hh = D.h.values
A1[ii, jj, hh] = D.c1.values; A2[ii, jj, hh] = D.c2.values; N[ii, jj, hh] = np.minimum(D.n.values, 255)
np.savez_compressed('data/crowds/hourly.npz', c1=A1, c2=A2, n=N, cells=np.array(gids), days=np.array(days))
tot = np.nansum(A1, axis=0)
for j, d in enumerate(days):
    log('day', d, pd.Timestamp(d).day_name()[:3], 'sum by hour (k):', ' '.join(f'{x/1000:.0f}' for x in tot[j]))
log('done', os.path.getsize('data/crowds/hourly.npz'))
