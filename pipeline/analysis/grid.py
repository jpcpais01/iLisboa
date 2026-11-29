# Shared raster grid for the Análise layers: the diorama's local tangent plane (api/_lib/geo.js), x east / y north metres,
# 20 m cells, row 0 = north. Covers every built area (index.json bounds) with ~2 km to spare for new rows/columns.
import numpy as np
from pyproj import Transformer

LAT0, LON0 = 38.71375, -9.13975
P = np.radians(LAT0)
M_LAT = 111132.92 - 559.82 * np.cos(2 * P) + 1.175 * np.cos(4 * P)
M_LON = 111412.84 * np.cos(P) - 93.5 * np.cos(3 * P)
BOX = (-34000.0, -34000.0, 42000.0, 28000.0)   # minX, minY, maxX, maxY
RES = 20.0
W = int((BOX[2] - BOX[0]) / RES)
H = int((BOX[3] - BOX[1]) / RES)


def lonlat(step=1):
    """lon, lat of every cell centre (H×W), optionally every `step` cells."""
    x = BOX[0] + (np.arange(0, W, step) + 0.5) * RES
    y = BOX[3] - (np.arange(0, H, step) + 0.5) * RES
    X, Y = np.meshgrid(x, y)
    return LON0 + X / M_LON, LAT0 + Y / M_LAT


def bbox_ll(pad=0.01):
    lon, lat = lonlat(50)
    return [float(lon.min() - pad), float(lat.min() - pad), float(lon.max() + pad), float(lat.max() + pad)]


_utm = {}
def utm(epsg):
    """UTM x, y of every cell centre for this projected CRS (cached)."""
    if epsg not in _utm:
        lon, lat = lonlat()
        tr = Transformer.from_crs(4326, epsg, always_xy=True)
        _utm[epsg] = tr.transform(lon, lat)
    return _utm[epsg]


def sample(arr, transform, epsg, order=1, nodata=None):
    """Resample a north-up raster window (arr, affine transform, CRS epsg) onto the grid. Returns float32 with NaN outside."""
    from scipy.ndimage import map_coordinates
    ux, uy = utm(epsg)
    c = (ux - transform.c) / transform.a - 0.5
    r = (uy - transform.f) / transform.e - 0.5
    a = arr.astype(np.float32)
    if nodata is not None:
        a[arr == nodata] = np.nan
    out = map_coordinates(a, [r, c], order=order, mode='constant', cval=np.nan, prefilter=False)
    return out.astype(np.float32)
