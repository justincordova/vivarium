/**
 * narrate.ts — the plain-language layer (Living World §"Humanized default UI").
 *
 * Pure functions that turn sim data into English: world events into chronicle lines, and
 * a creature into the three sentences the inspector card leads with. Split out of the
 * components for the same reason `render/palette.ts` and `ui/share.ts` are — the
 * interesting logic is decision-making, not markup, and it should be unit-testable in
 * the Node env without React or a store.
 *
 * Two rules bind everything here:
 *
 *  1. **Lineages are named by hue, never by id.** "Lineage #47" is a database key the
 *     player cannot act on. The renderer tints a bloodline's nests by its lineage hue
 *     (creatures wear their own drifting colour gene), and clicking the entry spotlights
 *     its members, so "the amber bloodline" both reads as English *and* can be found.
 *     Hues repeat across dozens of bloodlines, so each also carries a family name grown
 *     from its id ("the amber Vessa bloodline") — a name, not a key. Raw ids remain in
 *     science mode, where they are the right answer.
 *  2. **Never claim a fact the sim does not track.** The design sketch imagined "3
 *     offspring"; nothing counts offspring, so the card does not say it. Everything
 *     below is derived from the genome, the vitals, or the action histogram.
 */

import { CRITICAL_FRAC, HUNGRY_FRAC, THIRSTY_FRAC } from "@sim/constants";
import { TRAIT_RANGE, type TraitGene } from "@sim/genetics";
import type { Creature } from "@sim/types";
import type { DeathCause, Family, VitalCaps, WorldEvent } from "@worker/protocol";

// ── World events ─────────────────────────────────────────────────────────────

/**
 * Name a hue the way a person would. Coarse on purpose — these are labels for finding a
 * creature on screen, not colour science, and too many names would stop being memorable.
 */
export function hueName(hue: number): string {
  if (!Number.isFinite(hue) || hue < 0) return "";
  const h = ((hue % 360) + 360) % 360;
  if (h < 20) return "red";
  if (h < 45) return "amber";
  if (h < 70) return "gold";
  if (h < 100) return "chartreuse";
  if (h < 150) return "green";
  if (h < 190) return "teal";
  if (h < 215) return "cyan";
  if (h < 255) return "blue";
  if (h < 290) return "violet";
  if (h < 330) return "magenta";
  return "crimson";
}

// Syllables for bloodline names. Soft, pronounceable, and free of real words on purpose.
const NAME_ONSETS = "b br c d dr f g h k l m n p r s sh t th v w z".split(" ");
const NAME_VOWELS = "a e i o u ae ia ou".split(" ");
const NAME_CODAS = "n r l s th sk x m ra wen".split(" ");

function pick<T>(list: readonly T[], n: number): T {
  return list[n % list.length] as T;
}

/**
 * A bloodline's family name, grown from its root id so it is the same in every view and
 * every session ("Vessa", "Thorin"). Hue names alone repeat — a mature world has dozens of
 * green bloodlines — so the chronicle pairs the two: "the green Vessa bloodline".
 */
export function bloodlineName(lineage: number): string {
  let h = Math.imul((lineage | 0) ^ 0x5bd1e995, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  let n = h >>> 0;
  const parts: string[] = [];
  for (const list of [NAME_ONSETS, NAME_VOWELS, NAME_ONSETS, NAME_VOWELS, NAME_CODAS]) {
    parts.push(pick(list, n));
    n = Math.floor(n / list.length);
  }
  const name = parts.join("");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** "the amber Vessa bloodline" — or just "the Vessa bloodline" when the hue is unknown. */
export function bloodlinePhrase(lineage: number, hue: number): string {
  const colour = hueName(hue);
  return `the ${colour === "" ? "" : `${colour} `}${bloodlineName(lineage)} bloodline`;
}

/** Turn one resolved world event into a sentence. */
export function narrate(e: WorldEvent): string {
  const who = bloodlinePhrase(e.lineage, e.hue);
  const body = ((): string => {
    switch (e.kind) {
      case "silence":
        return "the world fell silent — nothing is left alive.";
      case "extinction":
        return `${who} died out.`;
      case "boom":
        // The factor is the interesting part: "thriving" alone doesn't convey scale.
        return `${who} is thriving — ${e.factor.toFixed(1)}× in a short while.`;
      case "dominant":
        return `${who} now outnumbers every other.`;
      case "hunters":
        return `hunters wandered in from the edge of the world and founded ${who}.`;
      case "home":
        return e.place ? `${who} built a home in ${e.place}.` : `${who} built a home.`;
    }
  })();
  // Every line begins with "the <colour> bloodline", so capitalize once here rather than
  // hand-casing each branch.
  return body.charAt(0).toUpperCase() + body.slice(1);
}

// ── The creature card ────────────────────────────────────────────────────────
//
// A wall of 16 unlabelled float sliders answers "what are this creature's parameters".
// A newcomer is asking a different question: "what *is* this thing?". The card answers
// that in three sentences — what it is, how it's doing, and what it actually spends its
// time on — and the sliders stay underneath for anyone who wants them.

function expressed(allele: [number, number]): number {
  return (allele[0] + allele[1]) / 2;
}

/** Where a gene sits in its own legal range, 0..1 — so adjectives compare like with like. */
function geneFrac(c: Creature, gene: TraitGene): number {
  const [lo, hi] = TRAIT_RANGE[gene];
  if (hi <= lo) return 0.5;
  const v = (expressed(c.genome[gene] as [number, number]) - lo) / (hi - lo);
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** "A swift, armored hunter." — the headline noun phrase, built from the genome. */
export function describeKind(c: Creature): string {
  const diet = geneFrac(c, "diet");
  const noun = diet > 0.66 ? "hunter" : diet < 0.33 ? "grazer" : "omnivore";

  const adjectives: string[] = [];
  const speed = geneFrac(c, "speed");
  if (speed > 0.7) adjectives.push("swift");
  else if (speed < 0.3) adjectives.push("slow");

  const size = geneFrac(c, "size");
  if (size > 0.7) adjectives.push("massive");
  else if (size < 0.3) adjectives.push("tiny");

  // Defences are the most legible thing on screen, and the legend teaches the player to
  // read them, so the prose must not contradict the picture.
  //
  // Toxicity is drawn as a hard on/off — flank spots appear at exactly half the gene's
  // range (`render/palette.ts` `toxic`) — so the card uses the *same* threshold. At 0.6 a
  // visibly spotted creature was being described as unremarkable.
  //
  // Armor deliberately does NOT match its render threshold: plates start growing at 0.12
  // of range, so nearly every creature has some. "Armored" has to mean *notably* armored
  // or the word carries no information.
  if (geneFrac(c, "armor") > 0.6) adjectives.push("armored");
  if (geneFrac(c, "toxicity") > 0.5) adjectives.push("toxic");

  const head = adjectives[0] ?? noun;
  const article = /^[aeiou]/.test(head) ? "An" : "A";
  return adjectives.length === 0
    ? `${article} ${noun}.`
    : `${article} ${adjectives.join(", ")} ${noun}.`;
}

/**
 * How it's faring right now. Ordered worst-first and returns a single clause, because a
 * creature that is both starving and wounded is, to the player, simply dying.
 *
 * Judged against the creature's own capacities, which scale with size and armor (max
 * hydration spans ~10×), using the thresholds its brain acts on: below THIRSTY_FRAC it
 * seeks water, below CRITICAL_FRAC of energy it is in trouble. Fixed numbers called
 * every small creature parched and no creature under size 13 well fed.
 */
export function describeCondition(c: Creature, caps: VitalCaps): string {
  const frac = (v: number, max: number): number => (max > 0 ? v / max : 0);
  if (frac(c.health, caps.health) < WOUNDED_FRAC) return "Badly wounded.";
  if (frac(c.hydration, caps.hydration) < THIRSTY_FRAC) return "Parched — it needs water.";
  const energy = frac(c.energy, caps.energy);
  if (energy < CRITICAL_FRAC) return "Starving.";
  if (energy >= HUNGRY_FRAC) return "Well fed and thriving.";
  return "Getting by.";
}

/** Below this share of its max health a creature reads as badly wounded. */
const WOUNDED_FRAC = 0.3;

/** Its living family in one line: "2 living children · 1 of 34 in its bloodline". */
export function familyLine(f: Family): string {
  const children =
    f.children === 0
      ? "no living children"
      : `${f.children} living ${f.children === 1 ? "child" : "children"}`;
  const name = bloodlineName(f.lineage);
  const kin =
    f.kin <= 1 ? `last of the ${name} bloodline` : `1 of ${f.kin} in the ${name} bloodline`;
  return `${children} · ${kin}`;
}

/**
 * What it actually *does*, read from `actionWindow` — the trailing histogram of fired
 * actions. This is the one part of the card that is behavioural rather than genetic: it
 * describes the evolved policy, not the body. Turn/Accelerate (slots 0–1) are excluded
 * because they fire almost every tick for everyone and would drown out real choices.
 */
const HABIT: Record<number, string> = {
  2: "feed",
  3: "drink",
  4: "fight",
  5: "mate",
  6: "lay scent trails",
  7: "tend its home",
};

/** The floor below which the histogram is noise, not a habit — see `describeBehavior`. */
const BEHAVIOR_MIN = 0.5;
/** How close to the strongest urge another must come to be named alongside it. */
const BEHAVIOR_TIE = 0.95;

export function describeBehavior(c: Creature): string {
  const w = c.actionWindow;
  let best = 0;
  for (let k = 2; k < w.length; k++) best = Math.max(best, w[k] as number);
  // A near-empty histogram means it has not committed to anything yet; naming a habit
  // off a rounding-error-sized slot would be a fabrication.
  if (best < BEHAVIOR_MIN) return "Still just wandering.";
  // The histogram counts attempts, not successes, and several gates often fire together:
  // say what it tries to do, and name every urge that is as strong as the strongest.
  const habits: string[] = [];
  for (let k = 2; k < w.length; k++) {
    const habit = HABIT[k];
    if (habit !== undefined && (w[k] as number) >= best * BEHAVIOR_TIE) habits.push(habit);
  }
  if (habits.length === 0) return "Still just wandering.";
  if (habits.length > 3) return "Tries a bit of everything at once.";
  const last = habits.pop() as string;
  return `Mostly tries to ${habits.length > 0 ? `${habits.join(", ")} and ${last}` : last}.`;
}

/** How the card's epilogue opens: what became of a creature that has left the world. */
export function describeDeath(cause: DeathCause | null): string {
  switch (cause) {
    case "killed":
      return "Killed by another creature";
    case "old age":
      return "Died of old age";
    case "thirst":
      return "Died of thirst";
    case "hunger":
      return "Starved";
    case "removed":
      return "Removed by you";
    default:
      return "Gone from the world";
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** Rough wall-clock distance, the way a person would say it: "3 days ago". */
export function timeAgo(ms: number): string {
  if (!(ms >= MINUTE)) return "just now";
  if (ms < HOUR) return `${plural(Math.floor(ms / MINUTE), "minute")} ago`;
  if (ms < DAY) return `${plural(Math.floor(ms / HOUR), "hour")} ago`;
  return `${plural(Math.floor(ms / DAY), "day")} ago`;
}

/** The landing's one-line memory of a save: "tick 48,200 · left 3 days ago". */
export function describeSavedWorld(saved: { tick: number; at: number }, now: number): string {
  return `tick ${saved.tick.toLocaleString("en-US")} · left ${timeAgo(now - saved.at)}`;
}
