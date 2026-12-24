# Future Work — deferred features & re-evaluation protocols

The beta definition-of-done is met (Phases 0–7 shipped, plus the Terrarium and Laboratory
modes). This document is the single
home for the work that was **intentionally deferred**, plus the empirical protocols a
future session needs to re-open decisions that were made "for now." It consolidates
material that previously lived scattered across SPEC.md, the phase plans, and
`findings/`, so a future session has one place to pick up.

Nothing here is a bug or a regression — it is planned, out-of-beta-scope work. See
`docs/SPEC.md` §Non-Goals and §Build Order for the authoritative deferral decisions.

---

## 1. Post-beta modes (5D) — Terrarium & Laboratory

Both modes now exist; what remains deferred is the part of Terrarium that needs a
server.

- **Laboratory (forking)** — implemented; see SPEC §Laboratory. It forks the
  live world in its own worker, changes one setting on one branch, and compares the two
  with the WorldHealth metrics. Still out of scope: more than two branches, a live render
  of a branch, god-powers on a branch.
- **Terrarium (stewardship)** — implemented; see SPEC §Terrarium. The
  **leaderboard** is still deferred: it is the only place a serverless function may
  appear, and SPEC §Non-Goals states "No backend, no auth, no server-side persistence."

---

## 2. NEAT re-evaluation protocol

The Phase-4 verdict was **KEEP THE PATCHBAY** (`docs/findings/phase-4-brain-capacity.md`):
the robust instrument (enable density) said capacity is not the binding constraint, and
heritability passed so behavior can accumulate. NEAT remains out of scope. This section
consolidates the exact conditions and instruments to re-open that decision, which
previously lived in three places (the findings doc, SPEC §"Why not NEAT", SPEC §Open
Questions).

**Re-open the NEAT question if EITHER instrument flips:**

1. **Enable density.** `mean(enabled)` over a long patchbay run climbs toward **0.9+ and
   pins** → evolution wants every arrow → the fixed-skeleton ceiling may bind.
   (The Phase-4 measurement was ~0.27 — far from the ceiling.)
2. **Enlargement experiment.** HIDDEN=10 vs HIDDEN=20 fresh worlds: if the larger brain
   *reliably* improves the world-health proxy, the ceiling binds.

**Trust threshold for the enlargement instrument** (it is noisy at short horizons — do
NOT read a NEAT decision off it below this):

- **≥ 50,000 ticks** per run, and
- **≥ 5 seeds** (report the distribution, not one run).

**Instruments to run:** `scripts/experiment-brain-capacity.ts` (both instruments +
combined verdict; now guards against a double-extinction masking a false "KEEP PATCHBAY")
and `scripts/compare.ts` (A/B rule-vs-patchbay + the heritability gate; now reports N/A
rather than a misleading PASS on an extinct world). Record any re-run verdict in a new
`docs/findings/` entry, not here.

---

## 3. Offline catch-up budget — measured baseline

`MAX_OFFLINE_TICKS` (`src/sim/constants.ts`) is the cap on replayed offline ticks, chosen
so catch-up completes within a ~20 s budget. It is a serialized tunable, so re-deriving
is always safe. Baseline recorded here so a future change to per-tick cost has a number
to compare against:

- **Worst realistic tick:** high-population world near `CREATURE_CAP`, dominated by
  per-creature spatial-hash sensing (both brains pay it; it scales with **population**,
  not enable density).

| Era | Grid / world | Worst-case rate | Cap | Bound |
|---|---|---|---|---|
| Phase 4 / 5C.1 | 64×64 · 200×200 | ~5.26–5.5 ms/tick | 3600 | ≈ 19.8 s |
| Phase 6–7 | 128×128 · 1000×1000 | ~18.6 ms/tick | 1000 | ≈ 18.6 s |
| Phase 7 (denser default) | 128×128 · 400×400 | ~34 ms/tick | 550 | ≈ 18.7 s |
| Indexed food lookups, bounded spatial scans | 128×128 · 400×400 | ~6.2 ms/tick | 3000 | ≈ 18.6 s |
| **Current** (soil diffusion, denser plants) | **128×128 · 400×400** | **~12.1 ms/tick** | **1600** | **≈ 19.4 s** |

Saves written under a retired default cap (3600, 1000, 550) are lifted to the current
default on load (`RETIRED_OFFLINE_CAPS` in `serialize.ts`); a deliberately chosen value is
kept.

**Note the trap this fell into once already:** Phase 6 enlarged the default world without
re-deriving the constant, so for several phases the documented inequality described a
world that no longer existed and real catch-up could run ~67 s against a <20 s promise.
The rate is grid-resolution-specific (SPEC §Space & Fields — grid resolution is a
catch-up-speed knob), so **enlarging the world is exactly the trigger to re-measure**.

**Re-derive if** you change grid resolution, add per-tick work that scales with
population, or target slower hardware. Re-measure a steady-state world (a 4000-tick
warmup over several seeds, as the `MAX_OFFLINE_TICKS` comment describes — `pnpm bench`
warms only 600 ticks and under-reports) and update the constant + the derivation comment
in `constants.ts`.

---

## 4. Known non-blocking gaps (on record, not scheduled)

Minor items surfaced during QA that are safe today and out of scope for beta — recorded
so they aren't rediscovered as "new":

- **Cross-engine determinism is verified on V8 only** (Node 22 and 26, macOS and
  Linux). The sim uses only IEEE-exact arithmetic (`src/sim/fmath.ts`), so SpiderMonkey
  and JavaScriptCore should agree too, but nothing runs the golden test there.
- **Long-lived worlds can still dip to the Allee floor (~40 creatures).** Soil diffusion
  (`FERTILITY_SPREAD`) and any-mate breeding below the floor fixed the lasting collapse
  in most runs tested, but not every one; see `docs/findings/late-game-floor.md` for the measurements and remaining levers.
- **Creatures crowd the edges.** About a third live in the outer 10 units; a wall bounce
  did not help (`docs/findings/edge-crowding.md`).
- **A tab that slept is not caught up.** Offline catch-up runs when the page loads, so a
  laptop that sleeps with the tab open resumes at the tick it stopped on. Reloading does
  catch up.
- **Two tabs saving in the same instant can still race.** The later tab keeps the save
  (`Autosaver`), but the check and the write are not one step. A Web Lock would close it.
- **Omnivores can keep hunters away.** Any diet above 0.5 counts as a hunter, so a world
  of omnivores that never hunt gets no new pack (`docs/findings/carnivore-niche.md`).
- **Two genes do nothing.** `circadian` and `nightVision` are inherited and mutate, but
  no rule reads them (SPEC §Space & Fields), so the inspector hides them.
