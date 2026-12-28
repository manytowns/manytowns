import { describe, expect, it } from "vitest";
import { importedColors, PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../packs/lpc-imported.ts";
import { INTERIOR_CURATION, REVIEW_EXCLUDED_KEYS } from "../packs/interior-curation.ts";
import { PROP_PACKS, PROPS } from "../packs/prop-prefabs.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.promoted.generated.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { cellKey } from "../src/interiors/lpc-wall-plan.ts";
import { lpcWallMaterialById } from "../src/interiors/lpc-wall-materials.ts";
import { stampLpcRoom, type LpcRoomShell } from "../src/interiors/lpc-wall-paint.ts";
import {
  applyFurnishings,
  deriveFurnishPlanCollisionCells,
  deriveFurnishPlanVisualCells,
  effectiveFurnishClass,
  frontAttachmentHostAffords,
  FurnishPlanError,
  furnishContextFromShell,
  placementCollides,
  planFurnishings,
  SURFACE_HOST_KEYS,
  type FurnishContext,
  type FurnishIntent,
} from "../src/furnish/planner.ts";
import { GID_MASK, type TmjGroupLayer, type TmjMap, type TmjTileLayer } from "../src/tmj.ts";

const INTERIOR_PACK_NAMES = new Set(
  Object.values(PROMOTED_PROP_PREFAB_SHEETS).map((sheet) => sheet.packName),
);

function makeShell(): { room: RoomBuilder; shell: LpcRoomShell; context: FurnishContext } {
  const room = new RoomBuilder(18, 15);
  room.registerPack(SYNTHETIC_PACK);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCT_WALLS.pack);
  for (const pack of PROP_PACKS) {
    if (INTERIOR_PACK_NAMES.has(pack.pack.name)) room.registerPack(pack.pack);
  }
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const shell = stampLpcRoom(room, {
    x: 1,
    y: 1,
    w: 16,
    h: 13,
    floor: {
      pack: PACK_LPCT_BRICKS.pack.name,
      wangSet: "Terrains (legacy)",
      color: colors["Square_Brick_Grey"]!,
    },
    material: lpcWallMaterialById("wall.lpc.panel-pine"),
    pack: PACK_LPCT_WALLS.pack,
    doors: [{ side: "s", pos: 7, width: 2 }],
  });
  const context = furnishContextFromShell(shell, { starts: [{ x: 12, y: 9 }] });
  return { room, shell, context };
}

function furnishedRoom(intent: FurnishIntent): {
  room: RoomBuilder;
  shell: LpcRoomShell;
  plan: ReturnType<typeof planFurnishings>;
} {
  const { room, shell, context } = makeShell();
  const plan = planFurnishings(intent, context);
  applyFurnishings(room, plan);
  return { room, shell, plan };
}

function layerByName(tmj: TmjMap, name: string): TmjTileLayer {
  const layer = tmj.layers
    .flatMap((entry) => (entry.type === "group" ? entry.layers : [entry]))
    .find((entry): entry is TmjTileLayer => entry.type === "tilelayer" && entry.name === name);
  if (!layer) throw new Error(`missing layer ${name}`);
  return layer;
}

describe("planFurnishings determinism and exclusions", () => {
  it("produces byte-identical plans for the same intent and context", () => {
    const intent: FurnishIntent = { function: "kitchen", density: "normal", seed: "test:kitchen" };
    const first = furnishedRoom(intent);
    const second = furnishedRoom(intent);
    expect(JSON.stringify(second.plan)).toBe(JSON.stringify(first.plan));
    expect(JSON.stringify(second.room.build())).toBe(JSON.stringify(first.room.build()));
  });

  it("plans different rooms for different functions", () => {
    const kitchen = furnishedRoom({ function: "kitchen", density: "normal", seed: "s" });
    const bedroom = furnishedRoom({ function: "bedroom", density: "normal", seed: "s" });
    expect(JSON.stringify(kitchen.plan)).not.toBe(JSON.stringify(bedroom.plan));
  });

  it("scales placement count with density", () => {
    const sparse = furnishedRoom({ function: "social", density: "sparse", seed: "d" });
    const dense = furnishedRoom({ function: "social", density: "dense", seed: "d" });
    expect(dense.plan.placements.length).toBeGreaterThan(sparse.plan.placements.length);
  });

  it("never auto-selects the 8-key live exclusion set", () => {
    const excluded = new Set(REVIEW_EXCLUDED_KEYS);
    for (const fn of ["kitchen", "parlor", "social", "workshop"] as const) {
      for (const seed of ["a", "b", "c"]) {
        const { plan } = furnishedRoom({ function: fn, density: "dense", seed });
        for (const placement of plan.placements) {
          expect(excluded.has(placement.key), placement.key).toBe(false);
        }
      }
    }
  });

  it("admits a review key only through an explicit include override", () => {
    // Empty the parlor art slot's default pool, leaving only the included
    // horse head — the placement is then forced and deterministic.
    const decorMounts = [...INTERIOR_CURATION.entries()]
      .filter(([, row]) => row.anchor === "wall-mount" && row.functional_groups.includes("decor"))
      .map(([key]) => key);
    const { plan } = furnishedRoom({
      function: "parlor",
      density: "sparse",
      seed: "horse",
      overrides: { include: ["DARK_HORSE_HEAD_LEFT"], exclude: decorMounts },
    });
    expect(plan.placements.some((placement) => placement.key === "DARK_HORSE_HEAD_LEFT")).toBe(
      true,
    );
  });

  it("fails closed on unknown exact-key overrides", () => {
    const { context } = makeShell();
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "unknown-override",
          overrides: { include: ["NOT_A_REVIEWED_PROP"] },
        },
        context,
      ),
    ).toThrow(/unknown reviewed prop/);
  });
});

describe("exact explicit placement mode", () => {
  it("keeps an omitted mode byte-identical to explicit augment mode", () => {
    const { context } = makeShell();
    const intent = {
      function: "kitchen",
      density: "dense",
      seed: "augment-compatibility",
    } as const;
    const omitted = planFurnishings(intent, context);
    const explicit = planFurnishings({ ...intent, overrides: { mode: "augment" } }, context);

    expect(JSON.stringify(explicit)).toBe(JSON.stringify(omitted));

    const legacyPlace = [
      {
        key: "FLAGSTONE_FLOOR",
        x: context.interior.x,
        yBase: context.interior.y + context.interior.h - 1,
      },
    ] as const;
    const omittedWithPlace = planFurnishings(
      { ...intent, overrides: { place: legacyPlace } },
      context,
    );
    const augmentWithPlace = planFurnishings(
      { ...intent, overrides: { mode: "augment", place: legacyPlace } },
      context,
    );
    expect(JSON.stringify(augmentWithPlace)).toBe(JSON.stringify(omittedWithPlace));
  });

  it("skips recipes and preserves an ordered counter run with a named clutter host", () => {
    const { context } = makeShell();
    const x = context.interior.x + 1;
    const counter = PROPS["WOODEN_COUNTER"]!;
    const yBase = context.interior.y + counter.h - 1;
    const surfaceRow = yBase - counter.h + 1;
    const plan = planFurnishings(
      {
        function: "kitchen",
        density: "dense",
        seed: "exact-counter-run",
        overrides: {
          mode: "exact",
          include: [],
          exclude: [],
          place: [
            {
              id: "counter.left",
              key: "WOODEN_COUNTER",
              x,
              yBase,
              hostPlacementId: null,
            },
            {
              id: "counter.sink",
              key: "WOODEN_SINK",
              x: x + 1,
              yBase,
              hostPlacementId: null,
            },
            {
              id: "counter.right",
              key: "WOODEN_COUNTER",
              x: x + 2,
              yBase,
              hostPlacementId: null,
            },
            {
              id: "counter.right.plate",
              key: "HOUSEHOLD_OBJECT_PLATE",
              x: x + 2,
              yBase: surfaceRow,
              hostPlacementId: "counter.right",
            },
          ],
        },
      },
      context,
    );

    expect(plan.skipped).toEqual([]);
    expect(
      plan.placements.map(({ id, key, x: placementX, yBase: placementY, hostPlacementId }) => ({
        id,
        key,
        x: placementX,
        yBase: placementY,
        hostPlacementId,
      })),
    ).toEqual([
      {
        id: "counter.left",
        key: "WOODEN_COUNTER",
        x,
        yBase,
        hostPlacementId: null,
      },
      {
        id: "counter.sink",
        key: "WOODEN_SINK",
        x: x + 1,
        yBase,
        hostPlacementId: null,
      },
      {
        id: "counter.right",
        key: "WOODEN_COUNTER",
        x: x + 2,
        yBase,
        hostPlacementId: null,
      },
      {
        id: "counter.right.plate",
        key: "HOUSEHOLD_OBJECT_PLATE",
        x: x + 2,
        yBase: surfaceRow,
        hostPlacementId: "counter.right",
      },
    ]);
    expect(plan.placements[3]).toMatchObject({
      hostIndex: 2,
      hostKey: "WOODEN_COUNTER",
    });
  });

  it("requires empty include and exclude overrides", () => {
    const { context } = makeShell();
    const exact = (overrides: { include?: string[]; exclude?: string[] }) => () =>
      planFurnishings(
        {
          function: "kitchen",
          density: "sparse",
          seed: "exact-empty-pools",
          overrides: { mode: "exact", place: [], ...overrides },
        },
        context,
      );

    expect(exact({ include: ["WOODEN_COUNTER"] })).toThrow(/requires empty include and exclude/);
    expect(exact({ exclude: ["WOODEN_COUNTER"] })).toThrow(/requires empty include and exclude/);
  });

  it("requires canonical unique authored IDs and explicit null non-surface hosts", () => {
    const { context } = makeShell();
    const x = context.interior.x + 1;
    const yBase = context.interior.y + PROPS["WOODEN_COUNTER"]!.h - 1;
    const place =
      (placements: NonNullable<NonNullable<FurnishIntent["overrides"]>["place"]>) => () =>
        planFurnishings(
          {
            function: "kitchen",
            density: "sparse",
            seed: "exact-placement-ids",
            overrides: { mode: "exact", place: placements },
          },
          context,
        );

    expect(place([{ key: "WOODEN_COUNTER", x, yBase, hostPlacementId: null }])).toThrow(
      /requires a stable id/,
    );
    expect(
      place([
        {
          id: "Counter.Left",
          key: "WOODEN_COUNTER",
          x,
          yBase,
          hostPlacementId: null,
        },
      ]),
    ).toThrow(/canonical .* stable ID/);
    expect(
      place([
        {
          id: "counter",
          key: "WOODEN_COUNTER",
          x,
          yBase,
          hostPlacementId: null,
        },
        {
          id: "counter",
          key: "WOODEN_COUNTER",
          x: x + 1,
          yBase,
          hostPlacementId: null,
        },
      ]),
    ).toThrow(/duplicates authored placement id/);
    expect(place([{ id: "counter", key: "WOODEN_COUNTER", x, yBase }])).toThrow(
      /requires hostPlacementId: null/,
    );
  });

  it("requires an earlier named host for exact on-surface art", () => {
    const { context } = makeShell();
    const x = context.interior.x + 1;
    const counter = PROPS["WOODEN_COUNTER"]!;
    const yBase = context.interior.y + counter.h - 1;
    const surfaceRow = yBase - counter.h + 1;
    const plan = (place: NonNullable<NonNullable<FurnishIntent["overrides"]>["place"]>) => () =>
      planFurnishings(
        {
          function: "kitchen",
          density: "sparse",
          seed: "exact-host-order",
          overrides: { mode: "exact", place },
        },
        context,
      );

    expect(
      plan([
        {
          id: "plate",
          key: "HOUSEHOLD_OBJECT_PLATE",
          x,
          yBase: surfaceRow,
          hostPlacementId: null,
        },
      ]),
    ).toThrow(/requires an earlier named hostPlacementId/);
    expect(
      plan([
        {
          id: "plate",
          key: "HOUSEHOLD_OBJECT_PLATE",
          x,
          yBase: surfaceRow,
          hostPlacementId: "counter",
        },
        {
          id: "counter",
          key: "WOODEN_COUNTER",
          x,
          yBase,
          hostPlacementId: null,
        },
      ]),
    ).toThrow(/must reference an earlier authored placement/);
  });

  it("validates only the named host's affordance, geometry, and capacity", () => {
    const { context } = makeShell();
    const x = context.interior.x + 2;
    const counter = PROPS["WOODEN_COUNTER"]!;
    const counterBase = context.interior.y + counter.h - 1;
    const surfaceRow = counterBase - counter.h + 1;
    const plan = (place: NonNullable<NonNullable<FurnishIntent["overrides"]>["place"]>) => () =>
      planFurnishings(
        {
          function: "kitchen",
          density: "sparse",
          seed: "exact-host-validation",
          overrides: { mode: "exact", place },
        },
        context,
      );

    expect(
      plan([
        {
          id: "fixture",
          key: "HEARTH_FIXTURE_CHIMNEY",
          x,
          yBase: context.interior.y,
          hostPlacementId: null,
        },
        {
          id: "fixture.plate",
          key: "HOUSEHOLD_OBJECT_PLATE",
          x,
          yBase: context.interior.y,
          hostPlacementId: "fixture",
        },
      ]),
    ).toThrow(/named host .* does not afford a surface/);
    expect(
      plan([
        {
          id: "counter",
          key: "WOODEN_COUNTER",
          x,
          yBase: counterBase,
          hostPlacementId: null,
        },
        {
          id: "counter.plate",
          key: "HOUSEHOLD_OBJECT_PLATE",
          x: x + 1,
          yBase: surfaceRow,
          hostPlacementId: "counter",
        },
      ]),
    ).toThrow(/does not fit the named host .* surface geometry/);
    expect(
      plan([
        {
          id: "counter",
          key: "WOODEN_COUNTER",
          x,
          yBase: counterBase,
          hostPlacementId: null,
        },
        {
          id: "counter.bottle",
          key: "BOTTLE_A",
          x,
          yBase: surfaceRow,
          hostPlacementId: "counter",
        },
        {
          id: "counter.plate",
          key: "HOUSEHOLD_OBJECT_PLATE",
          x,
          yBase: surfaceRow,
          hostPlacementId: "counter",
        },
      ]),
    ).toThrow(/named host .* already occupied/);
  });

  it("supports only the reviewed same-column iron-stove front attachment", () => {
    const { context } = makeShell();
    const x = context.interior.x + 2;
    const rangeY = context.interior.y;
    const exact = (place: NonNullable<NonNullable<FurnishIntent["overrides"]>["place"]>) =>
      planFurnishings(
        {
          function: "kitchen",
          density: "sparse",
          seed: "exact-stove-assembly",
          overrides: { mode: "exact", place },
        },
        context,
      );
    const range = {
      id: "stove.range",
      key: "IRON_STOVETOP",
      x,
      yBase: rangeY,
      hostPlacementId: null,
    } as const;
    const body = {
      id: "stove.body",
      key: "IRON_STOVE_BURNING_A",
      x,
      yBase: rangeY + 1,
      hostPlacementId: "stove.range",
    } as const;

    expect(frontAttachmentHostAffords(body.key, range.key)).toBe(true);
    expect(frontAttachmentHostAffords(body.key, "WOODEN_COUNTER")).toBe(false);
    const plan = exact([range, body]);
    expect(plan.placements[1]).toMatchObject({
      anchor: "freestanding",
      hostIndex: 0,
      hostKey: "IRON_STOVETOP",
    });
    expect(plan.collisionCells).toContain(cellKey(x, rangeY));
    expect(plan.collisionCells).toContain(cellKey(x, rangeY + 1));

    expect(() =>
      exact([
        range,
        {
          ...body,
          x: x + 1,
        },
      ]),
    ).toThrow(/front attachment must align immediately south/);
    expect(() =>
      exact([
        {
          id: "counter",
          key: "WOODEN_COUNTER",
          x,
          yBase: context.interior.y + PROPS["WOODEN_COUNTER"]!.h - 1,
          hostPlacementId: null,
        },
        {
          ...body,
          hostPlacementId: "counter",
        },
      ]),
    ).toThrow(/not a reviewed front-attachment host/);
    expect(() =>
      exact([
        range,
        body,
        {
          id: "stove.plate",
          key: "HOUSEHOLD_OBJECT_PLATE",
          x,
          yBase: body.yBase,
          hostPlacementId: "stove.body",
        },
      ]),
    ).toThrow(/does not afford a surface/);
    expect(() =>
      planFurnishings(
        {
          function: "kitchen",
          density: "sparse",
          seed: "augment-stove-assembly",
          overrides: { mode: "augment", place: [range, body] },
        },
        context,
      ),
    ).toThrow(/front attachment requires exact furnishing mode/);
  });
});

describe("support rules", () => {
  const bareContext = (): FurnishContext => ({
    interior: { x: 0, y: 0, w: 5, h: 1 },
    wallCells: new Set<string>(),
    northWallRow: -1,
    doors: [{ x: 0, y: 1, width: 1, height: 1 }],
    starts: [{ x: 4, y: 0 }],
  });

  it("rejects an explicit against-wall prop that does not touch the wall", () => {
    const { shell } = furnishedRoom({ function: "bedroom", density: "sparse", seed: "x" });
    const context = furnishContextFromShell(shell, { starts: [{ x: 12, y: 9 }] });
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "x",
          overrides: { place: [{ key: "WOODEN_COUNTER", x: 5, yBase: 9 }] },
        },
        context,
      ),
    ).toThrow(/back against the north wall/);
  });

  it("preserves legacy art-edge yBase when wall projection is omitted", () => {
    const { context } = makeShell();
    const prefab = PROPS["WOODEN_COUNTER"]!;
    const legacyYBase = context.interior.y + prefab.h - 1;
    const plan = planFurnishings(
      {
        function: "kitchen",
        density: "sparse",
        seed: "legacy-art-edge",
        overrides: {
          mode: "exact",
          place: [
            {
              id: "counter",
              key: "WOODEN_COUNTER",
              x: context.interior.x + 4,
              yBase: legacyYBase,
              hostPlacementId: null,
            },
          ],
        },
      },
      context,
    );

    expect(plan.placements[0]!.yBase).toBe(legacyYBase);
  });

  it("auto-projects reviewed upright art while keeping zero-depth rows unchanged", () => {
    const { context } = makeShell();
    const excludeUnreviewedProjection = [...INTERIOR_CURATION.entries()]
      .filter(([, row]) => row.anchor === "against-wall" && row.wall_projection_rows === undefined)
      .map(([key]) => key);
    const projected = planFurnishings(
      {
        function: "kitchen",
        density: "sparse",
        seed: "curated-auto-projection",
        overrides: { exclude: excludeUnreviewedProjection },
      },
      { ...context, wallProjectionMode: "curated-overlap-v1" },
    );
    const counter = projected.placements.find(
      (placement) =>
        placement.anchor === "against-wall" &&
        INTERIOR_CURATION.get(placement.key)!.wall_projection_rows === 1,
    );
    expect(counter).toBeDefined();
    expect(counter!.yBase).toBe(context.interior.y + PROPS[counter!.key]!.h - 1 - 1);

    const bed = PROPS["HOME_FURNISHING_BLUE_BED"]!;
    const unchangedYBase = context.interior.y + bed.h - 1;
    const zeroDepth = planFurnishings(
      {
        function: "bedroom",
        density: "sparse",
        seed: "curated-zero-projection",
        overrides: {
          mode: "exact",
          place: [
            {
              id: "bed",
              key: "HOME_FURNISHING_BLUE_BED",
              x: context.interior.x + 5,
              yBase: unchangedYBase,
              hostPlacementId: null,
            },
          ],
        },
      },
      { ...context, wallProjectionMode: "curated-overlap-v1" },
    );
    expect(zeroDepth.placements[0]!.yBase).toBe(unchangedYBase);
  });

  it("requires reviewed projection metadata and full wall backing in curated mode", () => {
    const { context } = makeShell();
    const x = context.interior.x + 4;
    expect(() =>
      planFurnishings(
        {
          function: "kitchen",
          density: "sparse",
          seed: "missing-projection-metadata",
          overrides: {
            mode: "exact",
            place: [
              {
                id: "chimney",
                key: "HEARTH_FIXTURE_CHIMNEY",
                x,
                yBase: context.interior.y,
                hostPlacementId: null,
              },
            ],
          },
        },
        { ...context, wallProjectionMode: "curated-overlap-v1" },
      ),
    ).toThrow(/requires .*wall_projection_rows/);

    const wallCells = new Set(context.wallCells);
    wallCells.delete(cellKey(x, context.interior.y - 1));
    expect(() =>
      planFurnishings(
        {
          function: "kitchen",
          density: "sparse",
          seed: "incomplete-projected-support",
          overrides: {
            mode: "exact",
            place: [
              {
                id: "counter",
                key: "WOODEN_COUNTER",
                x,
                yBase: context.interior.y,
                hostPlacementId: null,
              },
            ],
          },
        },
        { ...context, wallCells, wallProjectionMode: "curated-overlap-v1" },
      ),
    ).toThrow(/projected wall art cell .* has no wall backing/);
  });

  it.each(["furniture-first", "mount-first"] as const)(
    "rejects projected furniture and wall-mount overlap in either order: %s",
    (order) => {
      const { context } = makeShell();
      const x = context.interior.x + 4;
      const counter = {
        id: "counter",
        key: "WOODEN_COUNTER",
        x,
        yBase: context.interior.y,
        hostPlacementId: null,
      } as const;
      const mount = {
        id: "window",
        key: "ARCHED_WINDOW",
        x,
        yBase: context.northWallRow,
        hostPlacementId: null,
      } as const;
      expect(() =>
        planFurnishings(
          {
            function: "kitchen",
            density: "sparse",
            seed: `projected-mount-conflict:${order}`,
            overrides: {
              mode: "exact",
              place: order === "furniture-first" ? [counter, mount] : [mount, counter],
            },
          },
          { ...context, wallProjectionMode: "curated-overlap-v1" },
        ),
      ).toThrow(/overlaps (projected furniture art|a wall mount)/);
    },
  );

  it("rejects an explicit wall-mount off the wall band", () => {
    const { shell } = furnishedRoom({ function: "bedroom", density: "sparse", seed: "x" });
    const context = furnishContextFromShell(shell, { starts: [{ x: 12, y: 9 }] });
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "x",
          overrides: { place: [{ key: "ARCHED_WINDOW", x: 5, yBase: 8 }] },
        },
        context,
      ),
    ).toThrow(/wall-face/);
  });

  it("rejects explicit tabletop clutter with no furniture host", () => {
    expect(() =>
      planFurnishings(
        {
          function: "social",
          density: "sparse",
          seed: "x",
          overrides: { place: [{ key: "HOUSEHOLD_OBJECT_PLATE", x: 2, yBase: 0 }] },
        },
        bareContext(),
      ),
    ).toThrow(/host-surface/);
  });

  it("rejects footprints on door, start, or approach cells", () => {
    expect(() =>
      planFurnishings(
        {
          function: "social",
          density: "sparse",
          seed: "x",
          overrides: { place: [{ key: "WOOD_OLD_TABLE", x: 4, yBase: 0 }] },
        },
        bareContext(),
      ),
    ).toThrow(/door, start, or approach/);
  });

  it("rejects an explicit placement that severs circulation", () => {
    expect(() =>
      planFurnishings(
        {
          function: "social",
          density: "sparse",
          seed: "x",
          overrides: { place: [{ key: "WOOD_OLD_TABLE", x: 2, yBase: 0 }] },
        },
        bareContext(),
      ),
    ).toThrow(/severs circulation/);
  });
});

describe("applied furnishings", () => {
  it("gives fp0 clutter a host and adds no collision of its own", () => {
    const withClutter = furnishedRoom({ function: "kitchen", density: "normal", seed: "clutter" });
    const onSurface = withClutter.plan.placements.filter(
      (placement) => placement.anchor === "on-surface",
    );
    expect(onSurface.length).toBeGreaterThan(0);
    for (const placement of onSurface) {
      expect(placement.hostKey).toBeDefined();
      // The reviewed on-surface pool holds the fp0 clutter AND fp1 cookware
      // (pot/platter/bowl) — both sit on hosts and neither may collide.
      expect(PROPS[placement.key]!.footprintRows).toBeLessThanOrEqual(1);
      const host = withClutter.plan.placements.find(
        (candidate) => candidate.key === placement.hostKey,
      )!;
      const hostPrefab = PROPS[host.key]!;
      expect(placement.x).toBeGreaterThanOrEqual(host.x);
      expect(placement.x + PROPS[placement.key]!.w).toBeLessThanOrEqual(host.x + hostPrefab.w);
      expect(placement.yBase).toBe(host.yBase - hostPrefab.h + 1);
    }
    // Zero-footprint clutter adds NO collision: emptying the clutter pool
    // (all other slots' pools untouched, so their picks are identical) must
    // reproduce the exact same collision bytes.
    const allOnSurfaceKeys = [...INTERIOR_CURATION.entries()]
      .filter(([, row]) => row.anchor === "on-surface")
      .map(([key]) => key);
    const withoutClutter = furnishedRoom({
      function: "kitchen",
      density: "normal",
      seed: "clutter",
      overrides: { exclude: allOnSurfaceKeys },
    });
    expect(
      withoutClutter.plan.placements.some((placement) => placement.anchor === "on-surface"),
    ).toBe(false);
    expect(layerByName(withClutter.room.build(), "collisions").data).toEqual(
      layerByName(withoutClutter.room.build(), "collisions").data,
    );
  });

  it("renders tabletop art on the host-depth detail band after its host", () => {
    const { room, context } = makeShell();
    const x = context.interior.x + 4;
    const hostYBase = context.interior.y;
    const childYBase = hostYBase - 1;
    const plan = planFurnishings(
      {
        function: "kitchen",
        density: "sparse",
        seed: "host-depth-detail",
        overrides: {
          mode: "exact",
          place: [
            {
              id: "counter",
              key: "WOODEN_COUNTER",
              x,
              yBase: hostYBase,
              hostPlacementId: null,
            },
            {
              id: "counter.plate",
              key: "HOUSEHOLD_OBJECT_PLATE",
              x,
              yBase: childYBase,
              hostPlacementId: "counter",
            },
          ],
        },
      },
      { ...context, wallProjectionMode: "curated-overlap-v1" },
    );
    expect(plan.placements[1]).toMatchObject({
      yBase: childYBase,
      hostIndex: 0,
      hostKey: "WOODEN_COUNTER",
    });
    expect(plan.wallProjectionMode).toBe("curated-overlap-v1");

    applyFurnishings(room, plan);
    const map = room.build();
    const above = map.layers.find((layer): layer is TmjGroupLayer => layer.type === "group");
    const names = above!.layers.map((layer) => layer.name);
    expect(names).toContain(`above-props@${hostYBase}`);
    expect(names).toContain(`above-props-detail@${hostYBase}`);
    expect(names.indexOf(`above-props-detail@${hostYBase}`)).toBeGreaterThan(
      names.indexOf(`above-props@${hostYBase}`),
    );
    const detail = above!.layers.find(
      (layer): layer is TmjTileLayer =>
        layer.type === "tilelayer" && layer.name === `above-props-detail@${hostYBase}`,
    )!;
    expect(detail.data[childYBase * map.width + x]).not.toBe(0);
    expect(names.some((name) => name === `above-props-detail@${childYBase}`)).toBe(false);
  });

  it("preserves legacy tabletop art on its own depth band when projection is omitted", () => {
    const { room, context } = makeShell();
    const x = context.interior.x + 4;
    const hostYBase = context.interior.y + 1;
    const childYBase = hostYBase - 1;
    const plan = planFurnishings(
      {
        function: "kitchen",
        density: "sparse",
        seed: "legacy-child-depth",
        overrides: {
          mode: "exact",
          place: [
            {
              id: "counter",
              key: "WOODEN_COUNTER",
              x,
              yBase: hostYBase,
              hostPlacementId: null,
            },
            {
              id: "counter.plate",
              key: "HOUSEHOLD_OBJECT_PLATE",
              x,
              yBase: childYBase,
              hostPlacementId: "counter",
            },
          ],
        },
      },
      context,
    );
    expect("wallProjectionMode" in plan).toBe(false);

    applyFurnishings(room, plan);
    const map = room.build();
    const above = map.layers.find((layer): layer is TmjGroupLayer => layer.type === "group");
    const names = above!.layers.map((layer) => layer.name);
    expect(names).toContain(`above-props@${childYBase}`);
    expect(names.some((name) => name.startsWith("above-props-detail@"))).toBe(false);
  });

  it("keeps every door and start mutually reachable after dense furnishing", () => {
    const { room, shell } = furnishedRoom({ function: "social", density: "dense", seed: "walk" });
    const tmj = room.build();
    const collisions = layerByName(tmj, "collisions");
    const blocked = (x: number, y: number) =>
      (collisions.data[y * tmj.width + x]! & GID_MASK) !== 0;
    const start = { x: 12, y: 9 };
    const door = shell.doors[0]!.threshold;
    expect(blocked(start.x, start.y)).toBe(false);
    expect(blocked(door.x, door.y)).toBe(false);
    // Flood from the start; the door threshold must be reached.
    const seen = new Set<string>([cellKey(start.x, start.y)]);
    const queue = [start];
    let doorReached = false;
    while (queue.length > 0 && !doorReached) {
      const current = queue.pop()!;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = current.x + dx;
        const ny = current.y + dy;
        if (nx < 0 || ny < 0 || nx >= tmj.width || ny >= tmj.height) continue;
        const key = cellKey(nx, ny);
        if (seen.has(key) || blocked(nx, ny)) continue;
        seen.add(key);
        queue.push({ x: nx, y: ny });
        if (nx >= door.x && nx < door.x + door.width && ny === door.y) doorReached = true;
      }
    }
    expect(doorReached).toBe(true);
  });

  it("throws FurnishPlanError for unknown keys at apply time", () => {
    const room = new RoomBuilder(4, 4);
    expect(() =>
      applyFurnishings(room, {
        placements: [{ key: "NOT_A_PROP", x: 0, yBase: 0, anchor: "freestanding" }],
        skipped: [],
        collisionCells: [],
        visualCells: [],
      }),
    ).toThrow(FurnishPlanError);
  });
});

describe("anchor-lowered runtime classes (review B3)", () => {
  it("lowers reviewed anchors to their effective classes", () => {
    expect(effectiveFurnishClass("floor-decal", PROPS["BORKEN_FLOORBOARDS_DARK"]!)).toBe(
      "ground-decal",
    );
    expect(effectiveFurnishClass("wall-mount", PROPS["FRAMED_FLOWER_PAINTING"]!)).toBe(
      "wall-mount",
    );
    expect(effectiveFurnishClass("on-surface", PROPS["STOVETOP_POT"]!)).toBe("drape");
    expect(effectiveFurnishClass("against-wall", PROPS["WOODEN_COUNTER"]!)).toBe("prop");
    // …and collision follows the effective class, not the catalog footprint.
    expect(placementCollides("floor-decal", PROPS["BORKEN_FLOORBOARDS_DARK"]!)).toBe(false);
    expect(placementCollides("wall-mount", PROPS["FRAMED_FLOWER_PAINTING"]!)).toBe(false);
    expect(placementCollides("on-surface", PROPS["STOVETOP_POT"]!)).toBe(false);
    expect(placementCollides("against-wall", PROPS["WOODEN_COUNTER"]!)).toBe(true);
  });

  it("stamps a reviewed floor-decal collision-free on the decals layer", () => {
    const bare = makeShell();
    const decorated = makeShell();
    const target = { x: 5, y: 6 };
    const plan = planFurnishings(
      {
        function: "bedroom",
        density: "sparse",
        seed: "decal",
        overrides: { place: [{ key: "BORKEN_FLOORBOARDS_DARK", x: target.x, yBase: target.y }] },
      },
      decorated.context,
    );
    applyFurnishings(decorated.room, plan);
    // Rebuild the bare room with the same recipe minus the decal.
    applyFurnishings(
      bare.room,
      planFurnishings({ function: "bedroom", density: "sparse", seed: "decal" }, bare.context),
    );
    const withDecal = decorated.room.build();
    const withoutDecal = bare.room.build();
    expect(layerByName(withDecal, "collisions").data).toEqual(
      layerByName(withoutDecal, "collisions").data,
    );
    const decals = withDecal.layers
      .flatMap((entry) => (entry.type === "group" ? entry.layers : [entry]))
      .filter(
        (entry): entry is TmjTileLayer =>
          entry.type === "tilelayer" && entry.name.startsWith("decals@"),
      );
    const stamped = decals.reduce(
      (total, layer) => total + layer.data.filter((gid) => (gid & GID_MASK) !== 0).length,
      0,
    );
    expect(stamped).toBeGreaterThan(0);
  });

  it("keeps planner occupancy equal to the built furnishing collision", () => {
    const bare = makeShell();
    const furnished = makeShell();
    const plan = planFurnishings(
      { function: "kitchen", density: "dense", seed: "parity" },
      furnished.context,
    );
    applyFurnishings(furnished.room, plan);
    const before = layerByName(bare.room.build(), "collisions").data;
    const after = layerByName(furnished.room.build(), "collisions").data;
    const width = 18;
    const delta = new Set<string>();
    after.forEach((gid, index) => {
      if ((gid & GID_MASK) !== 0 && (before[index]! & GID_MASK) === 0) {
        delta.add(cellKey(index % width, Math.floor(index / width)));
      }
    });
    expect(delta).toEqual(new Set(plan.collisionCells));
    expect(plan.collisionCells).toEqual(deriveFurnishPlanCollisionCells(plan));
    expect(plan.visualCells).toEqual(deriveFurnishPlanVisualCells(plan));
    expect(plan.collisionCells).toEqual([...plan.collisionCells].sort());
    expect(plan.visualCells).toEqual([...plan.visualCells].sort());
  });
});

describe("host-surface affordances and occupancy (review B4)", () => {
  it("only allowlisted hosts ever carry auto-planned surface art, spans disjoint", () => {
    for (const seed of ["a", "b", "c"]) {
      const { plan } = furnishedRoom({ function: "kitchen", density: "dense", seed });
      const byHost = new Map<number, { x0: number; x1: number }[]>();
      for (const placement of plan.placements) {
        if (placement.anchor !== "on-surface") continue;
        expect(SURFACE_HOST_KEYS.has(placement.hostKey!), placement.hostKey).toBe(true);
        const spans = byHost.get(placement.hostIndex!) ?? [];
        const width = PROPS[placement.key]!.w;
        const host = plan.placements[placement.hostIndex!]!;
        const offset = placement.x - host.x;
        for (const span of spans) {
          expect(offset < span.x1 && span.x0 < offset + width).toBe(false);
        }
        spans.push({ x0: offset, x1: offset + width });
        byHost.set(placement.hostIndex!, spans);
      }
    }
  });

  it("rejects explicit surface art on a non-affording fixture (chimney)", () => {
    const { context } = makeShell();
    const chimney = PROPS["HEARTH_FIXTURE_CHIMNEY"]!;
    const chimneyX = context.interior.x + 10;
    const chimneyBase = context.interior.y + chimney.h - 1;
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "chimney",
          overrides: {
            place: [
              { key: "HEARTH_FIXTURE_CHIMNEY", x: chimneyX, yBase: chimneyBase },
              {
                key: "HOUSEHOLD_OBJECT_PLATE",
                x: chimneyX,
                yBase: chimneyBase - chimney.h + 1,
              },
            ],
          },
        },
        context,
      ),
    ).toThrow(/does not afford a surface/);
  });

  it("enforces host capacity: a full surface rejects further art", () => {
    const { context } = makeShell();
    const table = PROPS["WOOD_OLD_TABLE"]!;
    const tableX = context.interior.x + 3;
    const tableBase = context.interior.y + 4;
    const hostTop = tableBase - table.h + 1;
    const fill = Array.from({ length: table.w }, (_, column) => ({
      key: "BOTTLE_A",
      x: tableX + column,
      yBase: hostTop,
    }));
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "capacity",
          overrides: {
            place: [
              { key: "WOOD_OLD_TABLE", x: tableX, yBase: tableBase },
              ...fill,
              { key: "HOUSEHOLD_OBJECT_PLATE", x: tableX, yBase: hostTop },
            ],
          },
        },
        context,
      ),
    ).toThrow(/already occupied/);
  });
});

describe("explicit placement validation (review B5)", () => {
  it.each([
    { x: 6.5, yBase: 7 },
    { x: 6, yBase: 7.5 },
  ])("rejects fractional map cells before placement: %o", ({ x, yBase }) => {
    const { context } = makeShell();
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "fractional-cells",
          overrides: { place: [{ key: "WOOD_OLD_TABLE", x, yBase }] },
        },
        context,
      ),
    ).toThrow(/safe integer map cells/);
  });

  it("rejects art rects outside the interior", () => {
    const { context } = makeShell();
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "bounds",
          overrides: {
            place: [
              {
                key: "WOOD_OLD_TABLE",
                x: context.interior.x + context.interior.w,
                yBase: context.interior.y + 4,
              },
            ],
          },
        },
        context,
      ),
    ).toThrow(/outside the interior/);
  });

  it("rejects a corner prop away from a true corner and accepts a snug one", () => {
    const { context } = makeShell();
    const intent = (x: number, yBase: number): FurnishIntent => ({
      function: "bedroom",
      density: "sparse",
      seed: "corner",
      overrides: { place: [{ key: "POTTED_TREE_PLANT", x, yBase }] },
    });
    expect(() =>
      planFurnishings(intent(context.interior.x + 4, context.interior.y + 5), context),
    ).toThrow(/true interior corner/);
    expect(() =>
      planFurnishings(
        intent(context.interior.x, context.interior.y + context.interior.h - 1),
        context,
      ),
    ).not.toThrow();
  });

  it("rejects a second mount on occupied wall cells", () => {
    const { context } = makeShell();
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "mounts",
          overrides: {
            place: [
              { key: "ARCHED_WINDOW", x: 6, yBase: context.northWallRow },
              { key: "ARCHED_WINDOW", x: 6, yBase: context.northWallRow },
            ],
          },
        },
        context,
      ),
    ).toThrow(/already carries a mount/);
  });

  it("rejects floor furniture overlapping a placed decal, and vice versa", () => {
    const { context } = makeShell();
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "decal-clash",
          overrides: {
            place: [
              { key: "FLAGSTONE_FLOOR", x: 6, yBase: 7 },
              { key: "WOOD_OLD_TABLE", x: 6, yBase: 7 },
            ],
          },
        },
        context,
      ),
    ).toThrow(/overlaps a placed floor decal/);
  });

  it("rejects two decals claiming the same layer cells", () => {
    const { context } = makeShell();
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "decal-overlap",
          overrides: {
            place: [
              { key: "FLAGSTONE_FLOOR", x: 6, yBase: 7 },
              { key: "FLAGSTONE_FLOOR", x: 6, yBase: 7 },
            ],
          },
        },
        context,
      ),
    ).toThrow(/another floor decal/);
  });

  it("honours pre-existing collision from FurnishContext.blockedCells", () => {
    const { context } = makeShell();
    const blocked: FurnishContext = {
      ...context,
      blockedCells: new Set([cellKey(6, 7)]),
    };
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "pre-blocked",
          overrides: { place: [{ key: "WOOD_OLD_TABLE", x: 6, yBase: 7 }] },
        },
        blocked,
      ),
    ).toThrow(/overlaps existing collision/);
    // Auto planning routes around it: nothing lands on the blocked cell.
    const plan = planFurnishings(
      { function: "social", density: "dense", seed: "pre-blocked" },
      blocked,
    );
    for (const placement of plan.placements) {
      const prefab = PROPS[placement.key]!;
      if (!placementCollides(placement.anchor, prefab)) continue;
      const fx0 = placement.x + (prefab.footprint?.x ?? 0);
      const fw = prefab.footprint?.w ?? prefab.w;
      for (let fy = placement.yBase - prefab.footprintRows + 1; fy <= placement.yBase; fy += 1) {
        for (let fx = fx0; fx < fx0 + fw; fx += 1) {
          expect(cellKey(fx, fy)).not.toBe(cellKey(6, 7));
        }
      }
    }
  });

  it("rejects a pre-blocked door passage before planning", () => {
    const { context } = makeShell();
    const door = context.doors[0]!;
    const blocked: FurnishContext = {
      ...context,
      blockedCells: new Set([cellKey(door.x, door.y)]),
    };
    expect(() =>
      planFurnishings({ function: "bedroom", density: "sparse", seed: "blocked-door" }, blocked),
    ).toThrow(/door passage cell .* pre-blocked/);
  });

  it("rejects a disconnected bare furnish context before placing furniture", () => {
    const { context } = makeShell();
    const barrierY = context.interior.y + 7;
    const blocked: FurnishContext = {
      ...context,
      blockedCells: new Set(
        Array.from({ length: context.interior.w }, (_, dx) =>
          cellKey(context.interior.x + dx, barrierY),
        ),
      ),
    };
    expect(() =>
      planFurnishings(
        { function: "bedroom", density: "sparse", seed: "disconnected-context" },
        blocked,
      ),
    ).toThrow(/not mutually reachable/);
  });
});

describe("multi-zone furnishing claims and navigation", () => {
  it("uses the whole navigation domain while keeping placement inside the zone", () => {
    const context: FurnishContext = {
      interior: { x: 0, y: 0, w: 2, h: 2 },
      navigationDomain: { x: 0, y: 0, w: 6, h: 2 },
      wallCells: new Set(),
      northWallRow: -1,
      doors: [{ x: 0, y: 0, width: 1, height: 1 }],
      starts: [{ x: 5, y: 0 }],
    };
    expect(() =>
      planFurnishings({ function: "bedroom", density: "sparse", seed: "zoned-nav" }, context),
    ).not.toThrow();
    expect(() =>
      planFurnishings(
        { function: "bedroom", density: "sparse", seed: "zoned-nav" },
        { ...context, navigationDomain: undefined },
      ),
    ).toThrow(/not mutually reachable/);
  });

  it("keeps reserved circulation spines walkable but unavailable to footprints", () => {
    const { context } = makeShell();
    const spineY = context.interior.y + Math.floor(context.interior.h / 2);
    const reservedCells = new Set(
      Array.from({ length: context.interior.w }, (_, dx) =>
        cellKey(context.interior.x + dx, spineY),
      ),
    );
    const zoned: FurnishContext = {
      ...context,
      starts: [{ x: context.interior.x + 1, y: context.interior.y + 1 }],
      reservedCells,
    };
    const plan = planFurnishings(
      { function: "bedroom", density: "sparse", seed: "reserved-spine" },
      zoned,
    );
    expect(plan.collisionCells.some((key) => reservedCells.has(key))).toBe(false);
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: "reserved-spine",
          overrides: {
            place: [
              {
                key: "WOOD_OLD_TABLE",
                x: context.interior.x + 4,
                yBase: spineY,
              },
            ],
          },
        },
        zoned,
      ),
    ).toThrow(/reserved cell/);
  });

  it.each([
    { key: "WOODEN_COUNTER", anchor: "against-wall" },
    { key: "ARCHED_WINDOW", anchor: "wall-mount" },
    { key: "HOUSEHOLD_OBJECT_PLATE", anchor: "on-surface" },
    { key: "BORKEN_FLOORBOARDS_DARK", anchor: "floor-decal" },
    { key: "WOOD_OLD_TABLE", anchor: "freestanding" },
    { key: "POTTED_TREE_PLANT", anchor: "corner" },
  ] as const)("rejects prior-zone visual overlap for $anchor art", ({ key, anchor }) => {
    const { context } = makeShell();
    const prefab = PROPS[key]!;
    const x = context.interior.x;
    const yBase =
      anchor === "against-wall"
        ? context.interior.y + prefab.h - 1
        : anchor === "wall-mount"
          ? context.northWallRow
          : anchor === "corner"
            ? context.interior.y + prefab.h - 1
            : context.interior.y + Math.max(prefab.h, 4) - 1;
    const blockedVisualCells = new Set([cellKey(x, yBase - prefab.h + 1)]);
    expect(() =>
      planFurnishings(
        {
          function: "bedroom",
          density: "sparse",
          seed: `prior-visual:${anchor}`,
          overrides: { place: [{ key, x, yBase }] },
        },
        { ...context, blockedVisualCells },
      ),
    ).toThrow(/prior furnishing visual claim/);
  });

  it("allows on-surface art to overlap its host within one plan", () => {
    const { plan } = furnishedRoom({
      function: "kitchen",
      density: "dense",
      seed: "within-plan-host-overlap",
    });
    const surface = plan.placements.find((placement) => placement.anchor === "on-surface");
    expect(surface).toBeDefined();
    const host = plan.placements[surface!.hostIndex!]!;
    const hostVisual = new Set(deriveFurnishPlanVisualCells({ placements: [host] }));
    const surfaceVisual = deriveFurnishPlanVisualCells({ placements: [surface!] });
    expect(surfaceVisual.some((key) => hostVisual.has(key))).toBe(true);
  });
});
