# Late game — why long-lived worlds sink to ~39 creatures

**Question:** a 200,000-tick seed-1 run settles at ~37–39 creatures from tick 80k
onward, with plants pinned at the 32,768 cap. Is that a bug, and would a small
balance change fix it?

**Short answer:** it is not a bug. ~39 is the **Allee rescue floor**
(`ALLEE_POP_THRESHOLD = 40`). Below 40 creatures, `resolveRemovals` refills a
starving creature from the solar reservoir instead of letting it die. The floor
keeps worlds alive (without it seed 1 dies out around tick 90k), but it also hides
how weak the economy is underneath. None of the three small fixes tried here made
long runs better, so **none shipped**.

## What the diagnostics showed (cold-open world, ticks 20k–100k)

- Plants stay at the cap the whole time, yet creatures starve. Almost every death is
  starvation, mostly newborns (median age at death ≈ 49 ticks). Thirst deaths
  increase over time, and no creature dies of wounds (there is no predation).
- Plant growth requires `light > LIGHT_THRESHOLD && fertility > FERTILITY_THRESHOLD`.
  Fertility pools at corpse hotspots, so ~98% of plants can't grow. Each plant
  holds ~4–15 energy against a maxSize of ~137, and the solar reservoir piles up
  (633k → 1.7M).
- Creature energy has no cap (`tryEat` never checks `maxEnergy`). Mean
  energy/maxEnergy starts at 10–24×, so the energy sensor stays at 1.0.

## What was tried (60,000 ticks, seeds 1–4, `Nk:pop/species`)

| variant | change | outcome vs baseline |
|---|---|---|
| baseline | — | seeds 1 & 3 healthy (~105–118); seed 2 on the floor from 45k; seed 4 at the floor with 4 species by 60k |
| c1 | cap eating at `maxEnergy` (stomach room) | **seed 3 extinct at tick 2,777.** `matingThreshold` ranges up to 500 while `maxEnergy` is ~50–100, so a cap stops mating entirely. Hoarding is built into the design. |
| vB | plants grow on light alone; fertility only tops up; mating can't take a parent's last energy or water; founders start at their own max health | seed 1 healthy; 2 and 3 swing between the floor and ~100; seed 4 at the floor with 12 species |
| vC | vB + hydration decays by at least 1 quantum while water is left | seeds 1 and 3 collapse to the floor with 4–6 species; seed 4 healthy until 55k |

Both variants spend **more** time on the floor than the baseline does. They swap
which seeds stagnate rather than raising the level a world settles at. They would
also have changed every trajectory, forcing a new cold-open asset and a re-pinned
golden fingerprint, so the baseline stays.

## If this is picked up again

The lever is probably structural rather than a threshold tweak:

- Make `PLANT_CAP_PER_CELL` actually per cell (today it is applied as a global cap),
  so space opens up for growth instead of being held by stunted plants.
- Tie `matingThreshold` to `maxEnergy` (for example, a fraction of it), so that an
  energy cap becomes possible and the energy sensor means something again.
- Judge any change with `scripts/sweep.ts`/the Laboratory over at least 60k ticks
  and 4 seeds. 20k-tick runs look fine under every variant tried here.
