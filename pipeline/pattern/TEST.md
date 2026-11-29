# Padrões (pattern of life): the fair test, fixed before any result (2026-11-29)

The detector learns what is normal for each place, weekday type and quarter hour from the live feeds, and flags
what deviates. It only means something if it catches real events without crying wolf, and does that better than
the obvious simple rule. So, decided before seeing any output:

## Baseline to beat ("naive")
Same signals, same days. Normal = plain mean of that signal at that hour of day over all past days (no weekday
types, no robust update, no persistence, no corroboration, no timetable prior). Flag when |z| > 3 in a slot.
Both detectors run on the same archived days (`node pipeline/pattern/backtest.mjs`), so the comparison is fair.

## Test A: injected events (as soon as 7 days are archived)
Take real archived days, hold out the last 3. Inject realistic perturbations at random places and times:
- traffic: relative speed × 0.6 over 3 adjacent 1 km cells for 60 min (a closure / crash queue)
- buses: one line's vehicles × 0.3 for 2 h (a line suspended), or a whole operator × 0.4 for 4 h (a strike)
- air: arrivals × 0 for 45 min (runway closed / fog hold)
Win: recall ≥ 80 % within 30 min of onset, and ≤ 3 alarms per day of severity "alto" on the clean held-out days.
Must beat naive on recall at the same false-alarm rate.

## Test B: real events (verdict on 2026-12-13, after 14 days of history)
Ground truth is written down from public sources BEFORE reading the detector log: home matches at Estádio da Luz,
José Alvalade, Restelo and Jamor; MEO Arena / Campo Pequeno concerts; announced strikes (Carris, CM, Metro, CP,
airport); CML-announced closures (races, works). Hit = an alarm within 2 km of the venue (or operator-wide for
strikes) from 3 h before start to 1 h after end.
Win: recall ≥ 60 % for events of ≥ 15 000 people or a whole operator, AND ≤ 3 unexplained "alto" alarms per day,
AND better than naive at a matched false-alarm rate. If it fails, it is reported as failed and we change or drop it.
