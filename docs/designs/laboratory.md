# Laboratory mode — fork the world and compare

**Status:** designed + implemented. Session-boundary artifact per the root planning
workflow; retire into SPEC.md via sync-docs once it has settled.

## Problem

The sliders change the live world, but a single run cannot answer "what did that change
*do*?" Evolution is chaotic: the population would have wandered anyway, so a player who
doubles the mutation rate and watches for a while learns nothing they can trust.
`docs/plans/future-work.md` §1 and `phase-5-plan.md` Task 5D.1 specify the answer: fork
the world, change one parameter on one branch, run both, compare side by side.

## Decisions

**1. A controlled experiment, not two random worlds.** Both branches start from the same
serialized snapshot of the live world, RNG state included. The control branch is exactly
the live world's own future (live ticks and headless ticks are bit-identical — the
catch-up guarantee), so any divergence is caused by the one changed parameter plus the
chaos it seeds. That is the only comparison worth showing.

**2. Its own worker.** The experiment runs in `lab.worker.ts`, never in the sim worker.
The live world keeps its frame rate and its autosave, and an experiment can never write
to the saved world. The lab worker receives the `SaveBlob` from the existing `snapshot`
command; nothing new crosses the sim worker's protocol.

**3. Headless and as fast as possible.** No frames are rendered for the branches. The
worker ticks both worlds in chunks, yielding between chunks so a cancel is honoured, and
posts a population/species/plant sample every `LAB_SAMPLE_INTERVAL` ticks. Horizons are
presets (2k / 10k / 30k ticks) because a free-form number invites a half-hour run.

**4. Judged on what happened after the fork.** Each branch's verdict is `worldHealth` +
`rankScore` (the terrarium's "interesting" number — one owner, `sim/score.ts`), but the
population window and extinction count come from the branch's own samples since the fork,
not from the world's whole history, which the two branches share. `survivalTicks` is the
ticks survived since the fork, so a branch that collapses scores as a collapse.

**5. One parameter, from the curated slider list.** The variable is one of the sliders the
control panel already exposes, with the same ranges. Changing several at once would defeat
the point of a controlled experiment.

**6. Adopting the variant is explicit and confirmed.** When the run ends the player can
replace the live world with the variant branch as it stands at the horizon. That is a
world swap, so it goes through `loadSave` like an import and the world is marked
hand-edited (its origin no longer reproduces it). Disabled in terrarium mode, where world
settings are locked.

**7. Nothing persisted.** An experiment is a question, not a save. Closing the panel
stops a run still in progress; a finished result stays until the next run or a reload, so
a stray Esc doesn't throw away a minute of compute. Replacing the live world (new world,
load, boot) invalidates the result — it would otherwise offer to swap in a fork of a world
that is gone. No save-format change.

## Out of scope

- More than two branches, or sweeping a parameter across values (`scripts/sweep.ts`
  already does this headlessly).
- Watching a branch render live.
- God-power interventions on a branch.
