import { makeConfig } from "@sim/config";
import { expressTrait } from "@sim/genetics";
import { arriveHunters } from "@sim/place";
import { totalEnergy, totalWater } from "@sim/stats";
import { tick } from "@sim/tick";
import type { Creature, LineageEvent, World } from "@sim/types";
import { createWorld } from "@sim/world";
import { runCatchup } from "@worker/catchup";
import { describe, expect, it } from "vitest";

const isHunter = (c: Creature): boolean => expressTrait(c.genome.diet) > 0.5;

/** A world of grazers only, on a tick when hunters may arrive. */
function grazingWorld(founderCount = 90): World {
  const world = createWorld(3, makeConfig({ founderCount }));
  world.creatures = world.creatures.filter((c) => !isHunter(c));
  world.creatureIds = world.creatures.map((c) => c.id);
  world.tick = world.config.tunables.HUNTER_ARRIVAL_INTERVAL;
  return world;
}

describe("hunters wander into a world that has none", () => {
  it("as one bloodline, endowed from the closed ledgers and noted in the chronicle", () => {
    const world = grazingWorld();
    const before = world.creatures.length;
    const energy = totalEnergy(world);
    const water = totalWater(world);
    arriveHunters(world);
    const pack = world.creatures.slice(before);
    expect(pack).toHaveLength(world.config.tunables.HUNTER_PACK);
    expect(pack.every(isHunter)).toBe(true);
    expect(pack.every((c) => c.energy > 0 && c.hydration > 0 && c.health > 0)).toBe(true);
    expect(new Set(pack.map((c) => world.lineageRoots[c.id])).size).toBe(1);
    expect(world.lineageEvents.at(-1)).toMatchObject({ kind: "hunters", lineage: pack[0]?.id });
    expect(pack.every((c) => c.parentId === null)).toBe(true); // nobody's children
    expect(totalEnergy(world)).toBe(energy);
    expect(totalWater(world)).toBe(water);
  });

  it("even when the world is full", () => {
    const world = grazingWorld();
    const before = world.creatures.length;
    world.config.tunables.CREATURE_CAP = before;
    arriveHunters(world);
    expect(world.creatures.length).toBeGreaterThan(before);
  });

  it("and the news reaches the report of an offline catch-up", () => {
    const world = grazingWorld();
    const news: LineageEvent[] = [];
    runCatchup(world, 1, () => {}, 500, news);
    expect(news.map((e) => e.kind)).toContain("hunters");
  });

  it.each<[string, (w: World) => void]>([
    [
      "a hunter is still alive",
      (w) => {
        (w.creatures[0] as Creature).genome.diet = [0.9, 0.9];
      },
    ],
    [
      "there is too little prey",
      (w) => {
        w.config.tunables.HUNTER_MIN_PREY = w.creatures.length + 1;
      },
    ],
    [
      "the reservoir cannot pay for them",
      (w) => {
        w.solarReservoir = 100;
      },
    ],
    [
      "it is not an arrival tick",
      (w) => {
        w.tick++;
      },
    ],
    [
      "arrivals are turned off",
      (w) => {
        w.config.tunables.HUNTER_ARRIVAL_INTERVAL = 0;
      },
    ],
  ])("but not when %s", (_, change) => {
    const world = grazingWorld();
    change(world);
    const before = world.creatures.length;
    arriveHunters(world);
    expect(world.creatures).toHaveLength(before);
  });
});

/** A hunter with creatures pinned around it and nothing else to eat. */
function hunt(others: { dx: number; armor: number }[]): {
  world: World;
  hunter: Creature;
  prey: Creature[];
} {
  const world = createWorld(5, makeConfig({ brainKind: "patchbay" }));
  const hunter = world.creatures.find(isHunter) as Creature;
  const prey = world.creatures.filter((c) => !isHunter(c)).slice(0, others.length);
  world.creatures = [hunter, ...prey];
  world.creatureIds = world.creatures.map((c) => c.id);
  world.plants = [];
  world.config.tunables.ALLEE_POP_THRESHOLD = 0;
  world.config.tunables.HUNTER_ARRIVAL_INTERVAL = 0;
  hunter.genome.matingThreshold = [500, 500]; // hunt, don't court
  hunter.energy = 450;
  hunter.x = 500;
  hunter.y = 500;
  prey.forEach((p, i) => {
    p.genome.armor = [others[i]?.armor as number, others[i]?.armor as number];
    p.genome.speed = [0, 0];
    p.genome.matingThreshold = [500, 500];
    p.energy = 400;
  });
  return { world, hunter, prey };
}

function pin(hunter: Creature, prey: Creature[], others: { dx: number }[]): void {
  prey.forEach((p, i) => {
    p.x = hunter.x + (others[i]?.dx as number);
    p.y = hunter.y;
  });
}

describe("a bite", () => {
  it("feeds the hunter before the kill, minting nothing", () => {
    const others = [{ dx: 0.5, armor: 1 }];
    const { world, hunter, prey } = hunt(others);
    const victim = prey[0] as Creature;
    const full = victim.health;
    for (let i = 0; i < 100 && victim.health >= full; i++) {
      pin(hunter, prey, others);
      hunter.energy = 450;
      victim.energy = 490;
      const energy = totalEnergy(world);
      tick(world);
      expect(totalEnergy(world)).toBe(energy);
    }
    expect(victim.health).toBeLessThan(full);
    expect(victim.health).toBeGreaterThan(0);
    expect(hunter.energy).toBeGreaterThan(450);
  });

  it("lands on weaker prey even with a stronger creature closer", () => {
    const others = [
      { dx: 0.5, armor: 10 },
      { dx: 1.5, armor: 1 },
    ];
    const { world, hunter, prey } = hunt(others);
    const [strong, weak] = prey as [Creature, Creature];
    strong.genome.size = [8, 8];
    weak.health = 1000;
    let struckStrong = false;
    for (let i = 0; i < 100 && weak.health >= 1000; i++) {
      pin(hunter, prey, others);
      strong.health = 300;
      hunter.energy = 450;
      weak.energy = 400;
      strong.energy = 400;
      hunter.health = 200;
      tick(world);
      if (strong.health < 300) struckStrong = true;
    }
    expect(weak.health).toBeLessThan(1000);
    expect(struckStrong).toBe(false);
  });

  it("never lands on another hunter", () => {
    const others = [{ dx: 0.5, armor: 0 }];
    const { world, hunter, prey } = hunt(others);
    const packmate = prey[0] as Creature;
    packmate.genome.diet = [0.9, 0.9];
    packmate.genome.aggression = [0, 0];
    const before = packmate.health;
    for (let i = 0; i < 30; i++) {
      pin(hunter, prey, others);
      hunter.energy = 450;
      packmate.energy = 400;
      hunter.hydration = 100;
      packmate.hydration = 100;
      tick(world);
    }
    expect(packmate.health).toBe(before);
  });
});
