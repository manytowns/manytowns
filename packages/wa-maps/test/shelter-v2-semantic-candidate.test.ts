import { describe, expect, it } from "vitest";
import { flatTileLayers, lowerMapIrToTiled } from "../src/lowering/room-builder-map-ir.ts";
import { shelterV2CandidateCompatibilityProfileV1 } from "./fixtures/shelter/source/shelter-v2-candidate-compatibility.ts";
import {
  cellMaskCellCount,
  cellMaskContains,
  cellMaskDifference,
  cellMaskFromPoints,
  cellMaskUnion,
} from "../src/spec/cell-mask.ts";
import { createShelterV2CandidateRoomSpecV1 } from "./fixtures/shelter/source/current-shelter-v2-candidate.ts";
import { assertMapIRV1 } from "../src/spec/map-ir.ts";
import { materializeRoomSpecV1 } from "../src/spec/materialize-room-spec.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "../src/spec/rect-room-shell-prefab.ts";
import { assertFirstSliceMapIRSemantics } from "../src/spec/validate-map-ir.ts";
import { GID_MASK, type TmjMap, type TmjTileLayer } from "../src/tmj.ts";
import {
  buildShadowShelterV2,
  materializeShelterV2Candidate,
} from "../tools/validation/shadow-shelter-v2.ts";

const PREFABS = new Map([[RECT_ROOM_SHELL_PREFAB_V1.id, RECT_ROOM_SHELL_PREFAB_V1]]);

function bytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value, null, 1));
}

function normalizedLegacyLayerProjection(tmj: TmjMap) {
  const crop = { x: 1, y: 1, width: 26, height: 18 };
  return flatTileLayers(tmj).map((layer) => {
    const data: number[] = [];
    for (let y = crop.y; y < crop.y + crop.height; y += 1) {
      for (let x = crop.x; x < crop.x + crop.width; x += 1) {
        data.push(layer.data[y * tmj.width + x]!);
      }
    }
    return {
      name: layer.name.replace(/@(\d+)$/u, (_, row: string) => `@${Number(row) - 1}`),
      data,
      visible: layer.visible,
      opacity: layer.opacity,
    };
  });
}

function semanticLayerProjection(tmj: TmjMap) {
  return flatTileLayers(tmj)
    .filter((layer) => layer.name !== "start")
    .map((layer) => ({
      name: layer.name,
      data: layer.data,
      visible: layer.visible,
      opacity: layer.opacity,
    }));
}

function nonzeroCells(layer: TmjTileLayer, width: number) {
  return layer.data.flatMap((gid, index) =>
    (gid & GID_MASK) === 0
      ? []
      : [{ x: index % width, y: Math.floor(index / width), gid: gid & GID_MASK }],
  );
}

function lowerCandidate() {
  const mapIr = materializeShelterV2Candidate();
  const lowered = lowerMapIrToTiled(mapIr, {
    profile: shelterV2CandidateCompatibilityProfileV1(),
    entityCollections: [],
  });
  return { mapIr, lowered };
}

describe("Shelter-v2 semantic candidate", () => {
  it("pins the reviewed semantic metrics and exact port rectangles", () => {
    const mapIr = materializeShelterV2Candidate();
    const shadow = buildShadowShelterV2();
    const placement = mapIr.placedStructures[0]!;
    const wall = mapIr.renderContributions.find(
      (contribution) => contribution.sourceComponentId === "wall",
    )!;

    expect(assertFirstSliceMapIRSemantics(mapIr)).toBe(mapIr);
    expect(mapIr.frame).toMatchObject({ width: 26, height: 18 });
    expect(cellMaskCellCount(placement.masks.collision)).toBe(104);
    expect(cellMaskCellCount(wall.mask)).toBe(79);
    expect(wall.projectedFace).not.toBeNull();
    expect(cellMaskCellCount(wall.projectedFace!.mask)).toBe(25);
    expect(mapIr.circulationSpines).toHaveLength(1);
    expect(cellMaskCellCount(mapIr.circulationSpines[0]!.mask)).toBe(60);
    expect(
      mapIr.furnishingZones.map((zone) => ({
        id: zone.id,
        planningOrder: zone.planningOrder,
        placements: zone.placements.length,
      })),
    ).toEqual([
      { id: "dormitory", planningOrder: 0, placements: 5 },
      { id: "galley", planningOrder: 1, placements: 12 },
      { id: "commons", planningOrder: 2, placements: 5 },
    ]);
    expect(mapIr.furnishingZones.reduce((total, zone) => total + zone.placements.length, 0)).toBe(
      22,
    );
    expect(shadow.shell.doors).toEqual([
      {
        threshold: { x: 13, y: 18, width: 2, height: 1 },
        passage: { x: 13, y: 18, width: 2, height: 1 },
      },
      {
        threshold: { x: 26, y: 9, width: 1, height: 2 },
        passage: { x: 26, y: 9, width: 1, height: 2 },
      },
    ]);
    expect(mapIr.ports.map((port) => port.id)).toEqual([
      "shell/main/port/east-door",
      "shell/main/port/south-door",
    ]);
    expect(mapIr.ports.map((port) => cellMaskCellCount(port.thresholdMask))).toEqual([2, 2]);
    expect(cellMaskContains(mapIr.ports[0]!.thresholdMask, { x: 25, y: 8 })).toBe(true);
    expect(cellMaskContains(mapIr.ports[0]!.thresholdMask, { x: 25, y: 9 })).toBe(true);
    expect(cellMaskContains(mapIr.ports[1]!.thresholdMask, { x: 12, y: 17 })).toBe(true);
    expect(cellMaskContains(mapIr.ports[1]!.thresholdMask, { x: 13, y: 17 })).toBe(true);
  });

  it("lowers two exact WAM exits with collision and overlap parity", () => {
    const { mapIr, lowered } = lowerCandidate();
    const shadow = buildShadowShelterV2();
    const collisionLayer = flatTileLayers(lowered.tmj).find(
      (layer) => layer.name === "collisions",
    )!;
    const loweredCollision = collisionLayer.data.map((gid) => (gid & GID_MASK) !== 0);
    const semanticCollision = loweredCollision.map((_, index) =>
      cellMaskContains(mapIr.spatial.collision, {
        x: index % mapIr.frame.width,
        y: Math.floor(index / mapIr.frame.width),
      }),
    );

    expect(lowered.wam.areas).toEqual([
      expect.objectContaining({
        name: "east-door-to-module-lobby",
        x: 25 * 32,
        y: 8 * 32,
        width: 32,
        height: 2 * 32,
        visible: true,
        properties: [
          expect.objectContaining({
            type: "exit",
            url: "../lobby/module-lobby.wam",
            areaName: "",
          }),
        ],
      }),
      expect.objectContaining({
        name: "south-door-to-module-lobby",
        x: 12 * 32,
        y: 17 * 32,
        width: 2 * 32,
        height: 32,
        visible: true,
        properties: [
          expect.objectContaining({
            type: "exit",
            url: "../lobby/module-lobby.wam",
            areaName: "",
          }),
        ],
      }),
    ]);
    expect(loweredCollision).toEqual(semanticCollision);
    expect(loweredCollision.filter(Boolean)).toHaveLength(
      cellMaskCellCount(mapIr.spatial.collision),
    );
    expect(lowered.stampOverlaps).toEqual([]);
    expect(shadow.overlaps).toEqual(lowered.stampOverlaps);
    expect(mapIr.furnishingZones.every((zone) => !("wallProjectionMode" in zone))).toBe(true);
    const layerNames = flatTileLayers(lowered.tmj).map((layer) => layer.name);
    expect(layerNames.some((name) => name.startsWith("above-props-detail@"))).toBe(false);
    for (const hosted of mapIr.furnishingZones
      .flatMap((zone) => zone.placements)
      .filter((placement) => placement.hostPlacementId !== null)) {
      expect(layerNames).toContain(`above-props@${hosted.yBase}`);
    }
    expect(semanticLayerProjection(lowered.tmj)).toEqual(
      normalizedLegacyLayerProjection(shadow.tmj),
    );
    expect(lowered.tmj.tilesets).toEqual(shadow.tmj.tilesets);
    expect(lowered.tmj.properties).toEqual([
      {
        name: "mapName",
        type: "string",
        value: "Shelter v2 semantic candidate",
      },
      {
        name: "mapDescription",
        type: "string",
        value: "A shadow-only multi-zone interior proof for the semantic map compiler.",
      },
      {
        name: "mapCopyright",
        type: "string",
        value: "Manytowns — generated interior; tiles: LPC (see ATTRIBUTION.md)",
      },
    ]);
    const startLayer = flatTileLayers(lowered.tmj).find((layer) => layer.name === "start");
    expect(startLayer).toBeDefined();
    expect(nonzeroCells(startLayer!, lowered.tmj.width)).toEqual([
      expect.objectContaining({ x: 12, y: 11 }),
    ]);

    const normalizedLegacyPlans = shadow.plans.map(({ zone, plan }) => ({
      zone,
      placements: plan.placements.map((placement) => ({
        ...placement,
        x: placement.x - 1,
        yBase: placement.yBase - 1,
      })),
      skipped: plan.skipped,
    }));
    const semanticPlans = mapIr.furnishingZones.map((zone) => {
      const indexById = new Map(zone.placements.map((placement, index) => [placement.id, index]));
      return {
        zone: zone.id,
        placements: zone.placements.map((placement) => {
          const hostIndex =
            placement.hostPlacementId === null
              ? undefined
              : indexById.get(placement.hostPlacementId);
          return {
            key: placement.propKey,
            x: placement.x,
            yBase: placement.yBase,
            anchor: placement.anchor,
            ...(hostIndex === undefined
              ? {}
              : {
                  hostIndex,
                  hostKey: zone.placements[hostIndex]!.propKey,
                }),
          };
        }),
        skipped: zone.skipped,
      };
    });
    expect(semanticPlans).toEqual(normalizedLegacyPlans);
  });

  it("materializes and lowers deterministic MapIR, TMJ, and WAM bytes", () => {
    const first = lowerCandidate();
    const second = lowerCandidate();

    expect(bytes(second.mapIr)).toEqual(bytes(first.mapIr));
    expect(bytes(second.lowered.tmj)).toEqual(bytes(first.lowered.tmj));
    expect(bytes(second.lowered.wam)).toEqual(bytes(first.lowered.wam));
    expect(second.lowered.stampOverlaps).toEqual(first.lowered.stampOverlaps);
  }, 15_000);

  it("rejects projected-face mask tampering at the public semantic gate", () => {
    const mapIr = materializeShelterV2Candidate();
    const wall = mapIr.renderContributions.find(
      (contribution) => contribution.sourceComponentId === "wall",
    )!;
    if (wall.projectedFace === null) throw new Error("candidate wall has no projected face");
    wall.projectedFace.mask = cellMaskDifference(
      wall.projectedFace.mask,
      cellMaskFromPoints(mapIr.frame, [{ x: 1, y: 1 }]),
    );

    expect(() => assertMapIRV1(mapIr)).not.toThrow();
    expect(() => assertFirstSliceMapIRSemantics(mapIr)).toThrow(
      /placement\.render-provenance-mismatch/,
    );
  });

  it("rejects disconnected and colliding circulation-spine tampering", () => {
    const disconnected = materializeShelterV2Candidate();
    const isolatedCell = cellMaskFromPoints(disconnected.frame, [{ x: 2, y: 15 }]);
    disconnected.circulationSpines[0]!.mask = cellMaskUnion(
      disconnected.circulationSpines[0]!.mask,
      isolatedCell,
    );
    disconnected.spatial.clearance = cellMaskUnion(disconnected.spatial.clearance, isolatedCell);
    expect(() => assertMapIRV1(disconnected)).not.toThrow();
    expect(() => assertFirstSliceMapIRSemantics(disconnected)).toThrow(
      /circulation\.disconnected-spine/,
    );

    const colliding = materializeShelterV2Candidate();
    const wallCell = cellMaskFromPoints(colliding.frame, [{ x: 11, y: 17 }]);
    colliding.circulationSpines[0]!.mask = cellMaskUnion(
      colliding.circulationSpines[0]!.mask,
      wallCell,
    );
    colliding.spatial.clearance = cellMaskUnion(colliding.spatial.clearance, wallCell);
    expect(() => assertMapIRV1(colliding)).not.toThrow();
    expect(() => assertFirstSliceMapIRSemantics(colliding)).toThrow(/spatial\.blocked-clearance/);
  });

  it("rejects furnishing placement and visual-claim tampering", () => {
    const selfHosted = materializeShelterV2Candidate();
    const hosted = selfHosted.furnishingZones
      .flatMap((zone) => zone.placements)
      .find((placement) => placement.hostPlacementId !== null)!;
    hosted.hostPlacementId = hosted.id;
    expect(() => assertMapIRV1(selfHosted)).toThrow(
      /hostPlacementId.*earlier placement in the same zone/,
    );

    const movedPlacement = materializeShelterV2Candidate();
    movedPlacement.furnishingZones[0]!.placements[0]!.x += 1;
    expect(() => assertMapIRV1(movedPlacement)).not.toThrow();
    expect(() => assertFirstSliceMapIRSemantics(movedPlacement)).toThrow(
      /furnishing\.planner-provenance-mismatch/,
    );

    const changedVisual = materializeShelterV2Candidate();
    const zone = changedVisual.furnishingZones[0]!;
    const placement = zone.placements[0]!;
    placement.visualMask = cellMaskDifference(
      placement.visualMask,
      cellMaskFromPoints(changedVisual.frame, [{ x: 1, y: 2 }]),
    );
    zone.visualMask = cellMaskUnion(
      zone.placements[0]!.visualMask,
      ...zone.placements.slice(1).map((candidate) => candidate.visualMask),
    );
    changedVisual.spatial.visualOccupancy = cellMaskUnion(
      changedVisual.furnishingZones[0]!.visualMask,
      ...changedVisual.furnishingZones.slice(1).map((candidate) => candidate.visualMask),
    );
    expect(() => assertMapIRV1(changedVisual)).not.toThrow();
    expect(() => assertFirstSliceMapIRSemantics(changedVisual)).toThrow(
      /furnishing\.planner-provenance-mismatch/,
    );

    const remoteSupport = materializeShelterV2Candidate();
    const commons = remoteSupport.furnishingZones.find((zone) => zone.id === "commons")!;
    const shell = remoteSupport.placedStructures[0]!;
    commons.supports = [
      {
        id: "remote-north-shell",
        sourcePlacementId: shell.id,
        side: "north",
        mountRow: commons.rect.y - 1,
        wallMask: cellMaskFromPoints(
          remoteSupport.frame,
          Array.from({ length: commons.rect.width }, (_, offset) => ({
            x: commons.rect.x + offset,
            y: commons.rect.y - 1,
          })),
        ),
      },
    ];
    expect(() => assertMapIRV1(remoteSupport)).not.toThrow();
    expect(() => assertFirstSliceMapIRSemantics(remoteSupport)).toThrow(
      /furnishing\.support-not-adjacent/,
    );
  });

  it("rejects incomplete prop dependency closure before or after materialization", () => {
    const completeSpec = createShelterV2CandidateRoomSpecV1();
    const incompleteSpec = createShelterV2CandidateRoomSpecV1({
      propPrefabKeys: completeSpec.dependencies.propPrefabKeys.slice(1),
    });
    expect(() => materializeRoomSpecV1(incompleteSpec, PREFABS)).toThrow(
      /dependencies\.propPrefabKeys must exactly equal deterministic furnishing output/,
    );

    const mapIr = materializeShelterV2Candidate();
    mapIr.dependencies.propPrefabKeys = mapIr.dependencies.propPrefabKeys.slice(1);
    expect(() => assertMapIRV1(mapIr)).toThrow(
      /propPrefabKeys.*exactly equal the materialized furnishing prop keys/,
    );
  });
});
