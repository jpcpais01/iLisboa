#!/bin/bash
# DGT COS 2023 (Carta de Uso e Ocupação do Solo, série 2, v1; CC-BY 4.0): polygons with their level-4 class (forest by
# species, shrubland, farmland, urban green…) → clipped to the map extent → rasterised on the vegetation grid
# (grid.mjs) as an Int16 code (5.1.1.1 → 5111) → data/veg/cos2023.tif. Needs gdal-bin. Runs in the fetch-vegetation Action.
set -e
cd "$(dirname "$0")/../.."
read W S E N GW GH < <(node -e "import('./pipeline/vegetation/grid.mjs').then(g=>console.log(...g.LLBOX, g.W, g.H))")
mkdir -p /tmp/cos data/veg
[ -s /tmp/cos/cos.zip ] || curl -sfL --retry 4 --retry-delay 20 --max-time 3000 -o /tmp/cos/cos.zip https://geo2.dgterritorio.gov.pt/cos/S2/COS2023/COS2023v1-S2-gpkg.zip
ls -la /tmp/cos/cos.zip
( cd /tmp/cos && unzip -o -q cos.zip )
G=$(find /tmp/cos -name '*.gpkg' | head -1); echo "gpkg $G"
ogrinfo -so -al "$G" | head -60 | tee pipeline/vegetation/probe/cos-ogrinfo.txt
LAYER=$(ogrinfo -q "$G" | head -1 | sed -E 's/^[0-9]+: ([^ ]+).*/\1/')
FIELD=$(ogrinfo -so "$G" "$LAYER" | grep -ioE '^[A-Za-z0-9_]*n4_c[A-Za-z0-9_]*' | head -1)
[ -n "$FIELD" ] || FIELD=$(ogrinfo -so "$G" "$LAYER" | grep -ioE '^COS[0-9]*_n4[A-Za-z0-9_]*' | head -1)
LABEL=$(ogrinfo -so "$G" "$LAYER" | grep -ioE '^[A-Za-z0-9_]*n4_l[A-Za-z0-9_]*' | head -1)
echo "layer $LAYER field $FIELD label $LABEL"
# clip in the data's own CRS (PT-TM06), then rasterise reprojected onto our lon/lat grid
ogr2ogr -f GPKG -spat $W $S $E $N -spat_srs EPSG:4326 -t_srs EPSG:4326 /tmp/cos/clip.gpkg "$G" "$LAYER"
CL=$(ogrinfo -q /tmp/cos/clip.gpkg | head -1 | sed -E 's/^[0-9]+: ([^ ]+).*/\1/')
ogrinfo -q -dialect SQLite -sql "SELECT \"$FIELD\" AS c, \"$LABEL\" AS l, COUNT(*) AS n, SUM(ST_Area(geom)) AS a FROM \"$CL\" GROUP BY 1,2 ORDER BY 1" /tmp/cos/clip.gpkg | grep -E '^\s+(c|l|n|a) ' > data/veg/cos2023-classes.txt || true
gdal_rasterize -q -a_nodata 0 -ot Int16 -te $W $S $E $N -ts $GW $GH -dialect SQLite \
  -sql "SELECT geom, CAST(REPLACE(\"$FIELD\", '.', '') AS INTEGER) AS v FROM \"$CL\"" -a v /tmp/cos/clip.gpkg data/veg/cos2023.tif -co COMPRESS=DEFLATE
gdalinfo -stats data/veg/cos2023.tif | tail -8
