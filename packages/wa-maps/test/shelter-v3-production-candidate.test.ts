import { describe, expect, it } from "vitest";
import { lowerMapIrToTiled } from "../src/lowering/room-builder-map-ir.ts";
import { shelterV3CandidateCompatibilityProfileV1 } from "./fixtures/shelter/source/shelter-v3-candidate-compatibility.ts";
import {
  cellMaskCellCount,
  cellMaskContains,
  cellMaskIntersection,
} from "../src/spec/cell-mask.ts";
import { createShelterV3ProductionCandidateRoomSpecV1 } from "./fixtures/shelter/source/current-shelter-v3-production-candidate.ts";
import { materializeRoomSpecV1 } from "../src/spec/materialize-room-spec.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "../src/spec/rect-room-shell-prefab.ts";
import { assertFirstSliceMapIRSemantics } from "../src/spec/validate-map-ir.ts";

const PREFABS = new Map([[RECT_ROOM_SHELL_PREFAB_V1.id, RECT_ROOM_SHELL_PREFAB_V1]]);

function materialize() {
  return materializeRoomSpecV1(createShelterV3ProductionCandidateRoomSpecV1(), PREFABS);
}

function lower() {
  const mapIr = materialize();
  return {
    mapIr,
    lowered: lowerMapIrToTiled(mapIr, {
      profile: shelterV3CandidateCompatibilityProfileV1(),
      entityCollections: [],
    }),
  };
}

function bytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}

describe("Shelter-v3 owner-approved validation source", () => {
  it("materializes four avatar-scaled rooms and the exact reviewed furnishing plan", () => {
    const mapIr = materialize();
    const shell = mapIr.placedStructures[0]!;

    expect(assertFirstSliceMapIRSemantics(mapIr)).toBe(mapIr);
    expect(mapIr.frame).toMatchObject({ width: 20, height: 18 });
    expect(shell.componentIds).toEqual(["floor", "shell-partitions", "wall"]);
    expect(
      mapIr.furnishingZones.map(({ id, rect, placements }) => ({
        id,
        rect,
        placements: placements.length,
      })),
    ).toEqual([
      {
        id: "dormitory",
        rect: { x: 1, y: 2, width: 7, height: 6 },
        placements: 8,
      },
      {
        id: "galley",
        rect: { x: 10, y: 2, width: 9, height: 6 },
        placements: 12,
      },
      {
        id: "locker",
        rect: { x: 1, y: 11, width: 7, height: 6 },
        placements: 5,
      },
      {
        id: "commons",
        rect: { x: 10, y: 11, width: 9, height: 6 },
        placements: 11,
      },
    ]);
    expect(mapIr.furnishingZones.every((zone) => zone.skipped.length === 0)).toBe(true);
    expect(mapIr.furnishingZones.map((zone) => zone.wallProjectionMode ?? null)).toEqual([
      "curated-overlap-v1",
      "curated-overlap-v1",
      null,
      "curated-overlap-v1",
    ]);
    expect(cellMaskCellCount(shell.masks.clearance)).toBe(44);
    expect(
      mapIr.furnishingZones.slice(2).map((zone) => zone.supports[0]!.sourceComponentId),
    ).toEqual(["shell-partitions", "shell-partitions"]);

    const dormitory = mapIr.furnishingZones.find((zone) => zone.id === "dormitory")!;
    const dormitoryById = new Map(
      dormitory.placements.map((placement) => [placement.id, placement]),
    );
    expect(
      ["bed-west", "bed-center", "bed-east"].map(
        (id) => dormitoryById.get(`dormitory/placement/authored/${id}`)!.yBase,
      ),
    ).toEqual([3, 3, 3]);
    expect(dormitoryById.get("dormitory/placement/authored/dresser")!.yBase).toBe(2);
    for (const [tableId, bedId] of [
      ["end-table-west", "bed-west"],
      ["end-table-east", "bed-east"],
    ] as const) {
      const table = dormitoryById.get(`dormitory/placement/authored/${tableId}`)!;
      const bed = dormitoryById.get(`dormitory/placement/authored/${bedId}`)!;
      expect(table.x).toBe(bed.x);
      expect(table.yBase).toBe(bed.yBase + 1);
      expect(cellMaskCellCount(table.collisionMask)).toBe(1);
      expect(cellMaskContains(table.collisionMask, { x: bed.x, y: bed.yBase + 1 })).toBe(true);
    }
    expect(cellMaskContains(dormitory.collisionMask, { x: 2, y: 4 })).toBe(false);
    expect(cellMaskContains(dormitory.collisionMask, { x: 6, y: 4 })).toBe(false);

    const commons = mapIr.furnishingZones.find((zone) => zone.id === "commons")!;
    const commonsById = new Map(commons.placements.map((placement) => [placement.id, placement]));
    expect(
      ["bookcase", "sideboard", "cabinet"].map(
        (id) => commonsById.get(`commons/placement/authored/${id}`)!.yBase,
      ),
    ).toEqual([11, 11, 11]);
  });

  it("assembles the stove vertically and binds countertop art to named hosts", () => {
    const galley = materialize().furnishingZones.find((zone) => zone.id === "galley")!;
    const byId = new Map(galley.placements.map((placement) => [placement.id, placement]));
    const pipe = byId.get("galley/placement/authored/stove-pipe")!;
    const range = byId.get("galley/placement/authored/stove-range")!;
    const body = byId.get("galley/placement/authored/stove-body")!;
    const counterPrep = byId.get("galley/placement/authored/counter-prep")!;
    const counterService = byId.get("galley/placement/authored/counter-service")!;
    const counterDry = byId.get("galley/placement/authored/counter-dry")!;

    expect([pipe.x, range.x, body.x]).toEqual([11, 11, 11]);
    expect([pipe.yBase, range.yBase, body.yBase]).toEqual([1, 2, 3]);
    expect([pipe.propKey, range.propKey, body.propKey]).toEqual([
      "STOVE_PIPE_STRAIGHT_CLOSED",
      "IRON_STOVETOP",
      "IRON_STOVE_BURNING_A",
    ]);
    expect([pipe.anchor, range.anchor, body.anchor]).toEqual([
      "wall-mount",
      "against-wall",
      "freestanding",
    ]);
    expect(body.hostPlacementId).toBe(range.id);
    expect([
      cellMaskCellCount(pipe.collisionMask),
      cellMaskCellCount(range.collisionMask),
      cellMaskCellCount(body.collisionMask),
    ]).toEqual([0, 1, 1]);
    expect(cellMaskContains(range.collisionMask, { x: 11, y: 2 })).toBe(true);
    expect(cellMaskContains(body.collisionMask, { x: 11, y: 3 })).toBe(true);

    expect(byId.get("galley/placement/authored/pot")).toMatchObject({
      propKey: "STOVETOP_POT",
      x: counterPrep.x,
      yBase: counterPrep.yBase - 1,
      hostPlacementId: counterPrep.id,
    });
    expect(byId.get("galley/placement/authored/plates")).toMatchObject({
      propKey: "HOUSEHOLD_OBJECT_PLATESTACK",
      x: counterService.x,
      yBase: counterService.yBase - 1,
      hostPlacementId: counterService.id,
    });
    expect(byId.get("galley/placement/authored/bowl")).toMatchObject({
      propKey: "HOUSEHOLD_OBJECT_AZ",
      x: counterDry.x,
      yBase: counterDry.yBase - 1,
      hostPlacementId: counterDry.id,
    });
    expect(byId.get("galley/placement/authored/sink")).toMatchObject({
      propKey: "WOODEN_SINK",
      hostPlacementId: null,
    });
    expect(
      [
        counterPrep,
        byId.get("galley/placement/authored/sink"),
        counterService,
        counterDry,
        byId.get("galley/placement/authored/cabinet"),
        byId.get("galley/placement/authored/shelves"),
      ].map((placement) => placement!.yBase),
    ).toEqual([2, 2, 2, 2, 2, 2]);
    expect(
      galley.placements.some((placement) =>
        [
          "WOOD_OVEN_BURNING",
          "HEARTH_FIXTURE_CHIMNEY_A",
          "COOKING_SUPPLIES",
          "HEARTH_FIXTURE_R",
        ].includes(placement.propKey),
      ),
    ).toBe(false);
  });

  it("keeps internal passages, approaches, circulation, and the south exit clear", () => {
    const mapIr = materialize();
    const furnishingCollision = mapIr.furnishingZones.map((zone) => zone.collisionMask);

    for (const zoneCollision of furnishingCollision) {
      expect(
        cellMaskCellCount(cellMaskIntersection(zoneCollision, mapIr.circulationSpines[0]!.mask)),
      ).toBe(0);
      expect(
        cellMaskCellCount(
          cellMaskIntersection(zoneCollision, mapIr.placedStructures[0]!.masks.clearance),
        ),
      ).toBe(0);
    }

    const internalPassageAndApproachPoints = [
      ...Array.from({ length: 7 }, (_, dy) =>
        Array.from({ length: 2 }, (_, dx) => ({ x: 4 + dx, y: 6 + dy })),
      ).flat(),
      ...Array.from({ length: 7 }, (_, dy) =>
        Array.from({ length: 2 }, (_, dx) => ({ x: 14 + dx, y: 6 + dy })),
      ).flat(),
      ...Array.from({ length: 2 }, (_, dy) =>
        Array.from({ length: 6 }, (_, dx) => ({ x: 6 + dx, y: 14 + dy })),
      ).flat(),
    ];
    for (const point of internalPassageAndApproachPoints) {
      expect(cellMaskContains(mapIr.spatial.collision, point), `${point.x},${point.y}`).toBe(false);
    }
    expect(cellMaskContains(mapIr.spatial.collision, { x: 14, y: 17 })).toBe(false);
    expect(cellMaskContains(mapIr.spatial.collision, { x: 15, y: 17 })).toBe(false);
  });

  it("lowers atomically with one production-compatible exit and no stamp overlap", () => {
    const { lowered } = lower();

    expect(lowered.stampOverlaps).toEqual([]);
    expect(lowered.wam.areas).toHaveLength(1);
    expect(lowered.wam.areas[0]).toMatchObject({
      name: "door-to-lobby",
      x: 14 * 32,
      y: 17 * 32,
      width: 2 * 32,
      height: 32,
      visible: true,
    });
    expect(lowered.wam.areas[0]!.properties).toEqual([
      expect.objectContaining({
        type: "exit",
        url: "../lobby/module-lobby.wam",
        areaName: "",
      }),
    ]);
  });

  it("lowers all reviewed palette alternatives without changing semantics", () => {
    const variants = [
      ["floor.square-brick-brown", "wall.lpc.cabin"],
      ["floor.square-brick-grey", "wall.lpc.cabin"],
      ["floor.square-brick-grey", "wall.lpc.gray"],
    ] as const;
    for (const [floorMaterialFamilyId, wallMaterialFamilyId] of variants) {
      const mapIr = materializeRoomSpecV1(
        createShelterV3ProductionCandidateRoomSpecV1({
          floorMaterialFamilyId,
          wallMaterialFamilyId,
        }),
        PREFABS,
      );
      const lowered = lowerMapIrToTiled(mapIr, {
        profile: shelterV3CandidateCompatibilityProfileV1(),
        entityCollections: [],
      });
      expect(lowered.stampOverlaps).toEqual([]);
      expect(mapIr.furnishingZones.map((zone) => zone.placements.length)).toEqual([8, 12, 5, 11]);
    }
  });

  it("is deterministic and fails closed on an incomplete prop dependency closure", () => {
    const firstSpec = createShelterV3ProductionCandidateRoomSpecV1();
    const secondSpec = createShelterV3ProductionCandidateRoomSpecV1();
    const first = lower();
    const second = lower();

    expect(bytes(secondSpec)).toEqual(bytes(firstSpec));
    expect(bytes(second.mapIr)).toEqual(bytes(first.mapIr));
    expect(bytes(second.lowered.tmj)).toEqual(bytes(first.lowered.tmj));
    expect(bytes(second.lowered.wam)).toEqual(bytes(first.lowered.wam));

    expect(() =>
      materializeRoomSpecV1(
        createShelterV3ProductionCandidateRoomSpecV1({
          propPrefabKeys: firstSpec.dependencies.propPrefabKeys.slice(1),
        }),
        PREFABS,
      ),
    ).toThrow(/dependencies\.propPrefabKeys must exactly equal deterministic furnishing output/);
  });
});
