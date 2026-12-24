# Versioning — Vivarium

Three independent version tracks. Do not conflate them. (General convention lives
in the global `AGENTS.md`; this file records the Vivarium-specific mapping.)

## 1. Commits — fine grain

Conventional Commits (`type(scope): description`), one per logical change. Scopes
follow the layer names: `sim`, `worker`, `render`, `ui`, `scripts`, `docs`. This is
the detailed history; no version numbers here.

## 2. Milestone tags — coarse grain (`0.x` pre-release SemVer)

Each completed **phase** (per `docs/plans/` and SPEC.md §Build Order) is one minor
bump. Patch bumps are fixes within a phase. `v1.0.0` is the beta definition-of-done.

**Tag only when the phase's exit gate is actually green** (annotated tag,
`git tag -a vX.Y.Z -m "..."`).

| Tag | Phase | Gate that must be green before tagging |
|---|---|---|
| `v0.1.0` | Phase 0 — invisible `sim/` core | All Phase 0 exit criteria, incl. the **0.11 viability smoke gate** (world sustains a living, interacting population). |
| `v0.2.0` | Phase 1 — the instrument | A config **oscillates and diversifies for 100k ticks** (the make-or-break gate). |
| `v0.3.0` | Phase 2 — the window | Worker + canvas renderer show a live world without stutter. |
| `v0.4.0` | Phase 3 — the sandbox | Inspector, mutation slider, god-powers, follow-cam, charts; **static deploy works** ("Ship it"). |
| `v0.5.0` | Phase 4 — brains | `PatchbayBrain` swapped in; same-seed A/B done; the two swap-decision instruments + heritability gate recorded. |
| `v0.6.0` | Phase 6 — terrain foundation | Terrain generated, serialized (save v4) and modulating growth/movement; `SENSORS` raised with the golden vector re-baselined; cold-open re-evolved under the new geometry. |
| `v0.7.0` | Phase 7 — society | Nest action, kin senses and the `sociality` gene live; nests render; **the event feed narrates pack/home formation**; cold-open re-evolved. *Gate green* — the feed landed as the plain-language chronicle (`buildEventFeed` + `src/ui/narrate.ts`), and the cold-open was re-evolved after the drink/attack seed circuits were fixed. |
| `v1.0.0` | Beta definition-of-done | A stranger opens a URL, sees oscillation, reads a genome, adjusts mutation, closes the tab, finds the world waiting (advanced, with a "while you were away" report). Requires everything above **plus** Phases 5A–5C, which shipped first chronologically: persistence + offline catch-up + report, shareable URL/file, cold open, timeline + lineage speciation view, seasonal temperature pressure. Also carries Terrarium (the first post-beta mode) and the whole-codebase hardening pass that made predation actually pay. |
| `v1.1.0` | Laboratory + long-lived worlds | Laboratory forks the world and compares a one-setting change side by side; worlds record their origin (honest seed and share links); ~4× faster ticks with the offline cap re-derived to 3000; tunables clamped to legal ranges, corrupt saves rejected, a throwing tick retires the world; live inspector, chronicle locate + bloodline spotlight, keyboard shortcuts, frame blending, CI. *Gate green* — build, full test suite, lint and `build:web` pass. |
| `v1.2.0` | Same world everywhere + a friendlier front door | Transcendentals pinned in `@sim/fmath`, so a seed grows a bit-identical world on every OS and V8 version (golden fingerprint checked on macOS and Linux); bloodline family names, a creature's living family and kin highlight, notables shortcuts, HUD calendar, keyboard zoom, landing resume line; a UI audit's phone-layout, focus and error-state fixes; store tests through a fake worker. *Gate green* — build, full test suite, lint and `build:web` pass, CI on Linux. |
| `v1.3.0` | Longer-lived worlds | Soil fertility spreads between cells (`FERTILITY_SPREAD`) and creatures below the Allee threshold accept any mate, so most long runs hold a healthy population instead of sinking to ~40 (`docs/findings/late-game-floor.md`, including what is still not guaranteed); offline cap re-derived to 1,600 ticks; regenerated cold-open; dependency updates and a docs/code drift pass. Existing seeds grow different worlds from this version on. *Gate green* — build, full test suite, lint and `build:web` pass, CI on Linux. |
| `v1.4.0` | Played in a browser | The speed buttons work: every speed used to run at about 16 ticks/s, now 1×/2×/4×/8× measured 20/40/80/149, less on a busy machine; faster ticks from a flat spatial index (bit-identical); homes no longer fill the chronicle; panel fixes; edge crowding measured (`docs/findings/edge-crowding.md`). Seeds grow the same worlds as v1.3.0. *Gate green* — build, full test suite, lint and `build:web` pass, CI on Linux. |
| `v1.5.0` | Senses a brain can use | Water and kin are sensed relative to the way a creature faces, plus a new sense of the world's edge; the nearest water is now truly the nearest; a closer plant no longer hides prey from an attack; founders start at full health. All four 60,000-tick test worlds survived, but predators still die out (`docs/findings/carnivore-niche.md`). Also a hands-free tour, cloning, death causes, saves on pause and after edits, and cheaper drawing. Seeds grow different worlds from this version on, and creatures in older saves feel five of their senses differently. *Gate green* — build, full test suite, lint and `build:web` pass, CI on Linux. |
| `v1.5.1` | Audit fixes | A clone or spawn gathers water from nearby cells instead of dying of thirst in a dry one; right-click no longer uses the selected tool; stepping 100 ticks reports the right cause of death; the tour ends with its world or a crash; stale warnings and "none left alive" notes clear on a world swap. Seeds grow the same worlds as v1.5.0. *Gate green* — build, full test suite, lint and `build:web` pass, CI on Linux. |
| `v1.6.0` | Hunting pays | Hunters fight prey they have a fair chance against, every landed bite feeds them, bites do twice the damage, and a stronger creature no longer hides weaker prey. When a world's last hunter dies, a pack of four may wander in from the edge; the chronicle reports it and the notables list the best-fed hunter. Four 60,000-tick test worlds all survived, with about 2,080 kills against 1 before (`docs/findings/carnivore-niche.md`). Also: two tabs, or an older build, no longer overwrite a newer save, and a share link pasted into an open tab loads. Seeds grow different worlds from this version on. *Gate green* — build, full test suite, lint and `build:web` pass, CI on Linux. |

> **Note on ordering.** Phases were not built in numeric order: 5A–5C landed *before*
> Phase 6 and Phase 7. Tags must increase monotonically along history, so Phase 5A–5C
> has no standalone tag of its own — it is subsumed by `v1.0.0`, which is cut only once
> the beta promise is true end-to-end. An earlier revision of this table assigned
> `v1.0.0` to Phase 5A–5C directly, which would have placed it *behind* `v0.6.0` and
> `v0.7.0` in history.

Patch examples: `v0.1.1` = a Phase-0 bugfix after `v0.1.0` was tagged;
`v0.4.2` = a second fix to the shipped sandbox.

Further post-beta work (the LLM naturalist, etc. — SPEC.md §Non-Goals)
continues as `v1.x` as it lands.

## 3. Save-format version — the serialized integer

A monotonic integer inside every serialized world (started at `version: 1`; **now
`6`** after Terrarium mode, per SPEC.md §Persistence — the authoritative value is
`SAVE_VERSION` in `src/sim/serialize.ts`). **Independent of git tags and the
SemVer above.**

- Bump **only** on a breaking schema change, and ship a `migrate_vN_to_vN+1()`
  forward migration in `serialize.ts`. Old saves are never silently discarded.
- **`1 → 2` (Phase 4 brain swap):** `migrateV1toV2` defaults a missing
  `config.brainKind` to `'rule'`.
- **`2 → 3` (Phase 5A.3 lineage events):** `migrateV2toV3` defaults `lineageRoots`,
  `lineageEvents`, `dominant`, `rootPopSnapshots` so an older save loads and starts
  lineage tracking from reload.
- **`3 → 4` (Phase 6 terrain):** `migrateV3toV4` bumps the version and lets `deTerrain`
  default an older blob to flat grassland.
- **`4 → 5` (Phase 7A society):** `migrateV4toV5` bumps the version; `deserialize` fills
  the defaults — absent `nests` → `[]`, absent `sociality` → neutral. This release also
  reshaped brain geometry (SENSORS 21→24, ACTIONS 7→8, ARROWS 380→420), so a 380-length
  brain re-seeds inert at 420 rather than migrating weight-for-weight.
- **`5 → 6` (Terrarium stewardship budget):** `migrateV5toV6` bumps the version;
  `deserialize` defaults an absent `influence` to a full budget, so a pre-Terrarium world
  loads with its stewardship allowance intact rather than empty.
- The save integer moves for its own reasons — never tie it to a git tag.
- Seed reproducibility is guaranteed *within* a save version, not necessarily
  across (SPEC.md §Determinism / RNG Discipline).

## Rule of thumb

- Wrote a feature? → a **commit**.
- A phase's exit gate went green? → a **milestone tag**.
- Changed what's inside a saved world? → bump the **save-format integer** + migration.
