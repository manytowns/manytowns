import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LPC_WALL_MATERIALS } from "../src/interiors/lpc-wall-materials.ts";
import { PROPS } from "../packs/prop-prefabs.ts";
import { REVIEW_EXCLUDED_KEYS } from "../packs/interior-curation.ts";
import { placementCollides, SURFACE_HOST_KEYS } from "../src/furnish/planner.ts";
import { cellKey } from "../src/interiors/lpc-wall-plan.ts";
import {
  buildWallValidationRooms,
  REMAINING_MATERIAL_IDS,
  VERIFIED_MATERIAL_IDS,
} from "../tools/validation/wall-validation-rooms.ts";
import {
  buildReviewShortlistRoom,
  PIXEL_REVIEW_KEYS_2026_07_26,
} from "../tools/validation/review-shortlist-room.ts";
import { interiorCurationFor } from "../packs/interior-curation.ts";
import { planLpcWalls } from "../src/interiors/lpc-wall-plan.ts";
import {
  buildShadowShelterV2,
  planCollisionCells,
  SHELTER_V2,
  shelterV2SpineCells,
} from "../tools/validation/shadow-shelter-v2.ts";
import { GID_MASK, type TmjMap, type TmjTileLayer } from "../src/tmj.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));

function layerByName(tmj: TmjMap, name: string): TmjTileLayer {
  const layer = tmj.layers
    .flatMap((entry) => (entry.type === "group" ? entry.layers : [entry]))
    .find((entry): entry is TmjTileLayer => entry.type === "tilelayer" && entry.name === name);
  if (!layer) throw new Error(`missing layer ${name}`);
  return layer;
}

function collisionKeys(tmj: TmjMap): Set<string> {
  const collisions = layerByName(tmj, "collisions");
  const keys = new Set<string>();
  collisions.data.forEach((gid, index) => {
    if ((gid & GID_MASK) !== 0) keys.add(cellKey(index % tmj.width, Math.floor(index / tmj.width)));
  });
  return keys;
}

describe("wall validation galleries (task 1)", () => {
  it("covers all 32 material ids exactly once across verified + remaining", () => {
    const union = new Set([...VERIFIED_MATERIAL_IDS, ...REMAINING_MATERIAL_IDS]);
    expect(VERIFIED_MATERIAL_IDS).toHaveLength(12);
    expect(REMAINING_MATERIAL_IDS).toHaveLength(20);
    expect(union.size).toBe(32);
    expect(new Set(LPC_WALL_MATERIALS.map((material) => material.id))).toEqual(union);
  });

  it("builds all galleries deterministically", () => {
    const first = buildWallValidationRooms();
    const second = buildWallValidationRooms();
    expect(first.map((room) => room.name)).toEqual([
      "validation/walls-remaining-20",
      "validation/walls-tall-faces",
      "validation/walls-geometry",
    ]);
    for (let index = 0; index < first.length; index += 1) {
      expect(JSON.stringify(second[index]!.tmj)).toBe(JSON.stringify(first[index]!.tmj));
    }
    expect(JSON.stringify(buildReviewShortlistRoom().tmj)).toBe(
      JSON.stringify(buildReviewShortlistRoom().tmj),
    );
  });

  it("freezes the 2026-07-26 pixel-review set: 16 unique keys, 8 promoted + 8 excluded (review B4)", () => {
    expect(new Set(PIXEL_REVIEW_KEYS_2026_07_26).size).toBe(16);
    const excluded = PIXEL_REVIEW_KEYS_2026_07_26.filter((key) =>
      REVIEW_EXCLUDED_KEYS.includes(key),
    );
    const promoted = PIXEL_REVIEW_KEYS_2026_07_26.filter(
      (key) => !REVIEW_EXCLUDED_KEYS.includes(key),
    );
    expect(excluded).toHaveLength(8);
    expect(promoted).toHaveLength(8);
    for (const key of promoted) {
      expect(interiorCurationFor(key).confidence, key).toBe("medium");
    }
    expect(buildReviewShortlistRoom().name).toBe("validation/prop-shortlist-16keys");
  });

  it("resolves the 2-thick T junction: shoulders cap, arms run, tips wrap (review B5)", () => {
    const wallCells = new Set<string>();
    const floorCells = new Set<string>();
    for (let y = 0; y < 12; y += 1) {
      for (let x = 0; x < 14; x += 1) {
        const bar = y === 2 || y === 3;
        const stem = (x === 6 || x === 7) && y >= 4 && y <= 10;
        (bar || stem ? wallCells : floorCells).add(cellKey(x, y));
      }
    }
    const plan = planLpcWalls({ wallCells, floorCells, faceRows: 0, facePlacement: "overhang" });
    const signatureAt = (x: number, y: number) =>
      plan.ceiling.find((pick) => pick.x === x && pick.y === y)!.signature;
    expect(plan.ceiling).toHaveLength(wallCells.size);
    expect(signatureAt(6, 3)).toBe("0001"); // west junction shoulder
    expect(signatureAt(7, 3)).toBe("0010"); // east junction shoulder
    expect(signatureAt(3, 2)).toBe("1100"); // bar top run
    expect(signatureAt(3, 3)).toBe("0011"); // bar bottom run away from the stem
    expect(signatureAt(6, 6)).toBe("1001"); // stem west side
    expect(signatureAt(7, 6)).toBe("0110"); // stem east side
    expect(signatureAt(6, 10)).toBe("1011"); // stem tip west wrap
    expect(signatureAt(7, 10)).toBe("0111"); // stem tip east wrap
  });
});

describe("shadow Shelter-v2 (task 3)", () => {
  const built = buildShadowShelterV2();

  it("has two two-tile doors with one-tile thresholds", () => {
    expect(SHELTER_V2.doors).toHaveLength(2);
    for (const door of SHELTER_V2.doors) expect(door.width).toBe(2);
    expect(built.shell.doors[0]!.threshold).toEqual({ x: 13, y: 18, width: 2, height: 1 });
    expect(built.shell.doors[1]!.threshold).toEqual({ x: 26, y: 9, width: 1, height: 2 });
  });

  it("keeps every three-tile spine cell collision-free", () => {
    const collided = collisionKeys(built.tmj);
    for (const cell of shelterV2SpineCells()) {
      expect(collided.has(cell), `spine cell ${cell} is blocked`).toBe(false);
    }
  });

  it("matches built collision to walls plus the zones' colliding footprints exactly", () => {
    const expected = new Set<string>(built.shell.wallCells);
    for (const { plan } of built.plans) {
      for (const cell of planCollisionCells(plan)) expected.add(cell);
    }
    expect(collisionKeys(built.tmj)).toEqual(expected);
  });

  it("keeps both door thresholds and the start mutually reachable", () => {
    const collided = collisionKeys(built.tmj);
    const targets = [
      cellKey(SHELTER_V2.start.x, SHELTER_V2.start.y),
      cellKey(13, 18),
      cellKey(26, 9),
    ];
    const seen = new Set<string>([targets[0]!]);
    const queue: { x: number; y: number }[] = [SHELTER_V2.start];
    while (queue.length > 0) {
      const current = queue.pop()!;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = current.x + dx;
        const ny = current.y + dy;
        if (nx < 0 || ny < 0 || nx >= built.tmj.width || ny >= built.tmj.height) continue;
        const key = cellKey(nx, ny);
        if (seen.has(key) || collided.has(key)) continue;
        seen.add(key);
        queue.push({ x: nx, y: ny });
      }
    }
    for (const target of targets) expect(seen.has(target), target).toBe(true);
  });

  it("emits zero same-layer stamp overwrites (review B3)", () => {
    expect(built.overlaps).toEqual([]);
  });

  it("keeps every placement's art inside its zone or its declared support band (review B3)", () => {
    for (const { zone, plan } of built.plans) {
      const spec = SHELTER_V2.zones.find((candidate) => candidate.zone === zone)!;
      const zi = spec.interior;
      for (const placement of plan.placements) {
        const prefab = PROPS[placement.key]!;
        const yTop = placement.yBase - prefab.h + 1;
        expect(
          placement.x >= zi.x && placement.x + prefab.w <= zi.x + zi.w,
          `${zone}:${placement.key} columns`,
        ).toBe(true);
        if (placement.anchor === "wall-mount") {
          expect(spec.northAdjacent, `${zone} mounted without a declared wall`).toBe(true);
          for (let dy = 0; dy < prefab.h; dy += 1) {
            for (let col = 0; col < prefab.w; col += 1) {
              expect(
                built.shell.wallCells.has(cellKey(placement.x + col, placement.yBase - dy)),
                `${zone}:${placement.key} off the band`,
              ).toBe(true);
            }
          }
        } else if (placement.anchor === "on-surface") {
          const floorOf = spec.northAdjacent ? zi.y - 1 : zi.y;
          expect(yTop >= floorOf && placement.yBase < zi.y + zi.h, `${zone}:${placement.key}`).toBe(
            true,
          );
        } else {
          expect(yTop >= zi.y && placement.yBase < zi.y + zi.h, `${zone}:${placement.key}`).toBe(
            true,
          );
        }
      }
    }
  });

  it("pins the named zone recipe outcomes (review B3)", () => {
    const keysOf = (zone: string) =>
      built.plans.find((entry) => entry.zone === zone)!.plan.placements.map((p) => p.key);
    const dorm = keysOf("dormitory");
    expect(
      dorm.some((key) => key === "HOME_FURNISHING_BLUE_BED" || key === "HOME_FURNISHING_WHITE_BED"),
      "dormitory bed",
    ).toBe(true);
    expect(
      dorm.some((key) =>
        ["HOME_FURNISHING_WARDROBE", "HOME_FURNISHING_DRESSER", "WOOD_STANDING_WARDROBE"].includes(
          key,
        ),
      ),
      "dormitory wardrobe",
    ).toBe(true);
    const galley = keysOf("galley");
    const hearths = galley.filter((key) => {
      const groups = interiorCurationFor(key).functional_groups;
      return groups.includes("cooking") && groups.includes("heating");
    });
    expect(hearths.length, "galley hearth pair").toBeGreaterThanOrEqual(2);
    expect(galley).toContain("WOODEN_COUNTER");
    expect(galley).toContain("WOODEN_SINK");
    const commons = built.plans.find((entry) => entry.zone === "commons")!.plan.placements;
    expect(
      commons.some((p) => p.anchor === "freestanding"),
      "commons table",
    ).toBe(true);
    expect(
      commons.some((p) => p.anchor === "corner"),
      "commons corner light",
    ).toBe(true);
    expect(
      commons.some((p) => p.anchor === "floor-decal"),
      "commons rug",
    ).toBe(true);
    expect(
      commons.some((p) => p.anchor === "wall-mount"),
      "commons must not mount",
    ).toBe(false);
  });

  it("furnishes each zone per its recipe expectations", () => {
    const byZone = new Map(built.plans.map(({ zone, plan }) => [zone, plan]));
    const dormitory = byZone.get("dormitory")!;
    expect(dormitory.placements.some((placement) => placement.anchor === "wall-mount")).toBe(true);
    expect(dormitory.placements.some((placement) => placement.anchor === "against-wall")).toBe(
      true,
    );
    const galley = byZone.get("galley")!;
    const surface = galley.placements.filter((placement) => placement.anchor === "on-surface");
    expect(surface.length).toBeGreaterThan(0);
    for (const placement of surface) {
      expect(SURFACE_HOST_KEYS.has(placement.hostKey!)).toBe(true);
    }
    const commons = byZone.get("commons")!;
    expect(commons.placements.some((placement) => placement.anchor === "floor-decal")).toBe(true);
    // Zones never place review-excluded keys, and every colliding placement
    // stays inside its zone's interior.
    for (const { plan } of built.plans) {
      for (const placement of plan.placements) {
        expect(REVIEW_EXCLUDED_KEYS.includes(placement.key), placement.key).toBe(false);
      }
    }
    // Occupancy parity is what makes zone threading exact.
    for (const { plan } of built.plans) {
      for (const placement of plan.placements) {
        const prefab = PROPS[placement.key]!;
        if (placementCollides(placement.anchor, prefab)) {
          expect(prefab.footprintRows).toBeGreaterThan(0);
        }
      }
    }
  });

  it("is deterministic", () => {
    expect(JSON.stringify(buildShadowShelterV2().tmj)).toBe(JSON.stringify(built.tmj));
  });
});
