# Finding — creatures crowd the world's edges

**Date:** 2026-12-22 · **Verdict:** left as is; a wall bounce was tried and not shipped.

In a mature world about a third of all creatures live within 10 units of an edge, a strip
that is under a tenth of the area. It looks like a bug, so it was measured.

3,000 ticks from a fresh world, share of creature-ticks. "Bounce" mirrors the heading of a
creature that hits a wall (today only its position and velocity are clamped).

| Seed | Near an edge: today → bounce | Of those, exactly on it: today → bounce | Born near an edge (today) |
|---|---|---|---|
| 1 | 34.8% → 34.6% | 25.4% → 4.2% | 33.0% |
| 2 | 25.1% → 35.9% | 9.6% → 6.2% | 28.9% |
| 3 | 31.8% → 30.3% | 22.6% → 6.0% | 47.2% |
| 4 | 9.1% → 10.7% | 16.0% → 18.0% | 9.8% |

- **They are not stuck.** Outside seed 4 (39 mostly motionless creatures) only 1–3% of
  those near an edge are standing still, and only about half are facing it.
- **Food does not draw them.** Plants near the edge match its share of the area (8–12%).
- **Likely cause (not isolated):** brains that turn steadily move in circles, and a circle
  cut by a wall skips along it. Children are then born beside their parents, there.

The bounce frees creatures pinned to the wall itself but does not thin the crowd, and it
would change every existing seed, so it is not worth shipping alone. SPEC §World treats
edge effects as desirable.

**Update, 2026-12-23 (v1.5.0):** creatures now sense the wall (sensor 17, `EdgeAngle`), and
water and kin relative to their heading. The crowd remains: over 60,000 ticks on seeds 1–4
the share near an edge was 28%, 17%, 24% and 26% in the last 10,000 ticks. There was no
same-length baseline, so any improvement is unproven.
