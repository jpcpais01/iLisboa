// The vegetation layer's raster grid: the whole map extent (all areas in pipeline/areas.txt, Cabo da Roca to Montijo,
// Loures to Sesimbra) in the city's local metres. The local projection is linear in lon/lat, so a lon/lat raster with
// these steps lands texel for texel on the diorama.
export const LAT0 = 38.71375, LON0 = -9.13975;
const p = (LAT0 * Math.PI) / 180;
export const M_LAT = 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p);
export const M_LON = 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p);
export const BOX = [-32200, -32600, 43600, 27000];   // minX, minY, maxX, maxY (m)
export const RES = 20;                                // m per texel
export const W = (BOX[2] - BOX[0]) / RES, H = (BOX[3] - BOX[1]) / RES;   // 3790 × 2980
export const toLL = (x, y) => [LAT0 + y / M_LAT, LON0 + x / M_LON];
export const toXY = (lat, lon) => [(lon - LON0) * M_LON, (lat - LAT0) * M_LAT];
// lon/lat bounds of the grid: west, south, east, north
export const LLBOX = [LON0 + BOX[0] / M_LON, LAT0 + BOX[1] / M_LAT, LON0 + BOX[2] / M_LON, LAT0 + BOX[3] / M_LAT];
