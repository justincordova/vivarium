# Late game — why long-lived worlds sink to ~39 creatures

**Question:** a 200,000-tick seed-1 run settles at ~37–39 creatures from tick 80k
onward, with plants pinned at the 32,768 cap. Is that a bug, and would a small
balance change fix it?

**Update — much improved by two changes.** `FERTILITY_SPREAD = 0.05` stops the soil
locking energy away, and creatures below `ALLEE_POP_THRESHOLD` accept any mate. See
"What fixed it" below. The rest of this document records the earlier diagnosis and
the attempts that failed.

**Short answer (before the fix):** it is not a bug. ~39 is the **Allee rescue floor**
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

## What fixed it: letting the soil spread

Following the energy ledger over a full run showed where it goes: by tick 25k about
80% of all energy sat in the **fertility field**, in hotspots where creatures die.
Plants elsewhere fail the fertility gate and stay stunted while still holding a slot
under the global plant cap. In seed 4 that also selected for weeds: mean
`seedInvestment` fell from 47 to 2.3 and plant energy to ~4.

Each cell now shares 5% of its fertility with its four neighbours every tick
(`spreadFertility` in `tick.ts`, conserved exactly). Same method, 60,000 ticks:

| seed | baseline pop at 40k / 50k / 60k | with diffusion |
|---|---|---|
| 1 | 116 / 116 / 77 | 116 / 116 / 111 |
| 2 | 108 / 39 / 39 | 106 / 97 / 40 |
| 3 | 118 / 110 / 105 | 119 / 112 / 113 |
| 4 | 62 / 37 / 39 (4 species) | 111 / 115 / 119 (71 species) |

Run on to 150,000 ticks, seed 4 held at 111–120 throughout, but **seed 2 went extinct
at tick 139,134**. The baseline did not lose seed 2 by 150k (it swung between ~32 and
~113), so diffusion alone was not enough.

### Why seed 2 died, and the second change

The last creatures were fed and hydrated; the final 18 all died of old age, childless.
At 130k, 46 of 47 creatures had the energy to mate but only 1% of pairs were within
`SPECIES_COMPAT_THRESHOLD` (median distance 21, cutoff 8). A small population drifts
apart until nobody is compatible. Two variants were run from seed 2 snapshots to 170k:

| start | cutoff loosens gradually below 40 | any mate below 40 (shipped) |
|---|---|---|
| 50k | floor (~35–47), 3 species at the end | recovers by 85k, then ~115–120 |
| 100k | floor (~39–63) | hovers at ~39–41, never below 35 |
| 130k | floor (~24–41) | recovers by 140k, then ~112–119 |

No run went extinct. One of the three shipped-rule runs still sits near 40, so the
floor remains possible; what changed is that a world on it can climb back out. These
are three starts from one seed, not a proof that extinction cannot happen.

Other variants from the same round, all rejected:

| variant | outcome |
|---|---|
| plants grow on light alone | seed 3 extinct at 17.6k; seed 4 on the floor from 25k |
| light alone, drawing fertility before light | seeds 1, 2 and 3 extinct by 28k |
| plant cap per cell | seed 1 fine to 50k; seed 4 stunted (plant energy 4) by 30k (stopped early) |
| plant cap per cell + plant upkeep | seed 1 extinct at 22k; seed 4 on the floor 10k–25k |

## If this is picked up again

- Tie `matingThreshold` to `maxEnergy` (for example, a fraction of it), so that an
  energy cap becomes possible and the energy sensor means something again.
- Judge any change over at least 60k ticks and 4 seeds. 20k-tick runs look fine under
  most variants tried here.
