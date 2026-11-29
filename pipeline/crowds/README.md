# Pessoas — where people are, hour by hour

`people(cell, h) = PPD · Σ_k cap_k(cell) · p_k(daytype, h)` on CML's 156 m lattice, extended over the whole map (408 × 503 cells).

| step | file | what |
|---|---|---|
| capacities | `features.py` → `data/crowds/features.npz` | INE Censos 2021 residents per freguesia spread over residential floor area; floor area by use (402k OSM footprints × DGT 2024 LiDAR height); shops, food, bars, sights, stations; parks, beaches, roads. ~25 min, local. |
| hotels | `data/crowds/hotels.csv` | 497 tourist establishments with fixed beds (Turismo de Portugal ArcGIS `ET_Existentes`, fetched 2026-11-29 through the browser). |
| profiles + export | `build.py` → `public/layers/crowds.{json,bin}` | blur σ = 2 cells (phones are placed by antenna sector), fit hourly profiles, validate, write. Seconds. |
| client | `src/layers/crowds.js` | dock layer **Pessoas** (Ao vivo), per-freguesia labels, tap card (breakdown + typical day), Alfacinha tool `crowd_estimate`. |

Classes: Casa (census residents; profile = share at home, ≥ 0.85 from 22–06 UTC), Trabalho e serviços, Lojas e restaurantes, Vida noturna, Turistas e hotéis (beds), Estações e monumentos.

## Ground truth
Vodafone device counts (C1 = distinct terminals per cell per 15 min) from Lisbon's PGIL, released to World Data League 2023. The raw file (`wdl-data…/lisbon/ficheiros_WDL.zip`) is gone (403), but CML publishes the winners' notebooks (dados.cm-lisboa.pt, `wdl-2023-mobilidade…`), and the 2nd-place notebook embeds two averages, extracted into `data/crowds/vodafone_gt.json`:
- **M**: mean devices per cell, 24 freguesias × 24 h (UTC, Sep 15 – Nov 2022, all days)
- **W**: citywide mean per cell, weekday × hour (used for the weekday/Saturday/Sunday split)
- plus a 40-cell snapshot (Mon 2021-06-14 10:15 UTC) from the LxDataLab challenge 70 sample.

People per device = 545 796 Lisbon residents / devices at 04 UTC = **1.226**. Lisbon by day: 945 000 people (×1.73 the night).

## Win condition (set before fitting)
Leave-one-freguesia-out (the scored freguesia never helps fit): median error ≤ 20 % per freguesia-hour **and** ≥ 25 % better than both baselines (census residents only = today's Densidade; total floor area only).

## Result (2026-11-29)
| | median err | mean err | log-R² | day/night ratio ±25 % |
|---|---|---|---|---|
| residents only | 29.6 % | 32.6 % | 0.31 | 11/24 |
| floor area only | 14.4 % | 16.7 % | 0.88 | 17/24 |
| **model** | **10.9 %** | **14.2 %** | **0.92** | 16/24 |

- vs census: 63 % better. vs floor area: 24 % better on the median, 15 % on the mean → **meets the error bar, just short of the 25 % margin over floor area.**
- 40-cell snapshot (cell level): Spearman 0.87 (floor area 0.87, residents 0.84). At 156 m the model ranks cells as well as floor area does, no better.
- The configuration (classes, σ, relative-error fit) was picked among ~20 variants on this same test: expect the real held-out error a bit worse than 10.9 %.
- Hotel beds were the one addition that clearly helped (13.6 → 10.9 %): old-town tourists sleep where the census counts nobody. Short-term lets (RNAL, ~2× hotel beds in Lisbon) would likely help more; the open RNAL service was gone on 2026-11-29.
- Without the night constraint the fit hands half of Lisbon's night to shops and offices (collinear with dense housing) and undercounts suburbs ~30 % at night. Constrained: map at 04 h ≈ 2.48 M people vs 2.84 M residents.

## What it is not
Not a live count. "Live" = today's clock, day type and Portuguese holidays. Profiles are Sep–Nov 2022 (no seasonality, no events, no weather). Outside Lisbon the Lisbon-learned profiles are extrapolated with no ground truth. A real-time version needs the operators' feed (CML's PGIL already receives Vodafone data every 15 min).
