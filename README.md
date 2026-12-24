# Vivarium

A persistent evolutionary ecosystem that runs entirely in your browser. Creatures with
evolved neural brains live, eat, drink, fight, build nests, breed and speciate on a
generated landscape of rivers, grassland, forest and rock. Nothing about their behavior
is scripted: hunting, herding, nesting and niche-splitting emerge from selection or not
at all. The world gets one nudge from outside: when its last hunter dies, a small new pack
may wander in from the edge.

Close the tab and the world waits for you. When you come back it has run on for a while,
and a short report tells you which bloodlines rose and fell while you were gone. The
landing page says how long ago you left and how far the world had got.

## What you can do

- **Watch.** Pan, zoom and pinch the world. Click a creature to open its card, which stays
  live until the creature dies and shows its living family; one tap highlights its whole
  bloodline. Follow it with the camera, or jump straight to the world's notables: its
  eldest creature, biggest family, biggest bloodline and best-fed hunter. Or start the **tour** (`t`) and let
  the camera visit them for you.
- **Read the chronicle.** The event feed narrates booms, collapses, new homes and
  extinctions in plain language, and every bloodline has its own family name. Click an
  entry to find and follow a living member of that bloodline; the rest of the world dims
  so the whole line stands out. The HUD keeps the calendar: day, season and night.
- **Intervene.** Spawn, clone, delete, edit genes, move water (drought and flood), and
  change world settings such as mutation rate or plant growth. In **terrarium mode** those powers cost
  influence, which refills slowly.
- **Experiment.** The **laboratory** forks the live world, changes one setting on one
  branch, runs both from the same snapshot and compares population, diversity and
  survival. If you like the result you can keep the changed world.
- **Share.** A fresh world is fully described by its seed and settings, so a link
  reproduces it exactly. Any world, evolved or hand-edited, can be exported to a file and
  imported elsewhere. The **photo** button (`p`) saves the current view as a PNG.

Press `?` in the app for the legend and every keyboard shortcut: space to pause, `→` to
step (`shift` for 100), `1`–`4` for speed, `+`/`-`/`0` to zoom and fit, `i` `s` `x` `[`
`]` for the tools, `esc` to close or deselect, `g` for science mode, `l` for the
laboratory, `h` to hide panels, `t` for the tour and `p` for a photo.

## Running it

Requires a current Node (22 or newer) and pnpm 11.

```sh
pnpm install
pnpm dev          # local dev server
pnpm build:web    # typecheck + production build into dist/
```

Development checks (the pre-commit gate, in order):

```sh
pnpm build        # tsc --noEmit
pnpm test         # Vitest, Node environment
pnpm lint         # Biome
```

Headless tools live in `scripts/`, for example
`pnpm headless --seed 42 --ticks 10000 --csv /tmp/run.csv` runs the simulation in Node and
writes a population CSV.

## How it is built

TypeScript, Vite, React for the chrome, Zustand for UI state, and a Web Worker running
the simulation.

```
src/sim/      pure, deterministic simulation (no DOM, no Math.random, no imports outside sim/)
src/worker/   owns the World: runs ticks, autosaves to IndexedDB, offline catch-up, lab runs
src/render/   canvas renderer, a pure function of a frame snapshot
src/ui/       React chrome
src/store/    Zustand stores and the worker handles
```

Two invariants hold everything together:

- **Determinism.** The same seed and settings produce a bit-identical world on any
  machine: every transcendental the simulation uses is pinned in `src/sim/fmath.ts`, and
  RNG is passed into the simulation as named sub-streams. This is what makes share links,
  offline catch-up and laboratory forks trustworthy.
- **Closed ledgers.** Energy and water are integer quanta that only move between named
  compartments. Totals are checked before and after every tick in tests.

## Documentation

- [`docs/SPEC.md`](docs/SPEC.md) is the full simulation specification, including the
  reasoning behind each rule.
- [`docs/designs/`](docs/designs) keeps the rationale behind shipped designs (terrain
  and society, the UI).
- [`docs/findings/`](docs/findings) records experimental results that drove decisions.
- [`docs/VERSIONING.md`](docs/VERSIONING.md) explains the milestone tags and the save
  format version.
- [`AGENTS.md`](AGENTS.md) is the short orientation for anyone, human or agent, about to
  change the code.
