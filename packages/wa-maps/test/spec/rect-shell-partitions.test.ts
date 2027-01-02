import { describe, expect, it } from "vitest";
import { INTERIOR_CURATION } from "../../packs/interior-curation.ts";
import { PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import { resolveLpcWallBank } from "../../src/interiors/lpc-wall-bank.ts";
import { lowerMapIrToTiled } from "../../src/lowering/room-builder-map-ir.ts";
import { shelterV2CandidateCompatibilityProfileV1 } from "../fixtures/shelter/source/shelter-v2-candidate-compatibility.ts";
import {
  cellMaskCellCount,
  cellMaskContains,
  cellMaskDifference,
  cellMaskEquals,
  cellMaskFromPoints,
  cellMaskUnion,
  type CellMaskFrameV1,
  type TilePointV1,
} from "../../src/spec/cell-mask.ts";
import { createShelterV2CandidateRoomSpecV1 } from "../fixtures/shelter/source/current-shelter-v2-candidate.ts";
import { semanticSchemaErrors } from "../../src/spec/json-schema.ts";
import { materializeRoomSpecV1 } from "../../src/spec/materialize-room-spec.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "../../src/spec/rect-room-shell-prefab.ts";
import { materializeRectShell } from "../../src/spec/rect-shell.ts";
import type { RoomSpecV1 } from "../../src/spec/room-spec.ts";
import type {
  PrefabParameterBindingV1,
  RectShellPartitionsV1,
} from "../../src/spec/schema-types.ts";
import { assertFirstSliceMapIRSemantics } from "../../src/spec/validate-map-ir.ts";
import {
  deriveSouthAdjacentSiblingSolidWallMaskV1,
  materializeSouthFacingWallProjectionV1,
} from "../../src/spec/wall-face-projection.ts";
import { GID_MASK, type TmjMap, type TmjTileLayer } from "../../src/tmj.ts";

const LOCAL_FRAME: CellMaskFrameV1 = {
  coordinateSpace: "prefab-local",
  frameId: "prefab/structure.room-shell.rect",
  x: 0,
  y: 0,
  width: 26,
  height: 18,
};

const PREFABS = new Map([[RECT_ROOM_SHELL_PREFAB_V1.id, RECT_ROOM_SHELL_PREFAB_V1]]);

function tileLayerByName(tmj: TmjMap, name: string): TmjTileLayer {
  const layer = tmj.layers
    .flatMap((entry) => (entry.type === "group" ? entry.layers : [entry]))
    .find((entry): entry is TmjTileLayer => entry.type === "tilelayer" && entry.name === name);
  if (!layer) throw new Error(`missing tile layer ${JSON.stringify(name)}`);
  return layer;
}

function rectanglePoints(x: number, y: number, width: number, height: number): TilePointV1[] {
  return Array.from({ length: height }, (_, dy) =>
    Array.from({ length: width }, (_, dx) => ({ x: x + dx, y: y + dy })),
  ).flat();
}

function tPartitionWallPoints(): TilePointV1[] {
  const points = new Map<string, TilePointV1>();
  for (const point of [...rectanglePoints(7, 2, 2, 5), ...rectanglePoints(3, 5, 10, 2)]) {
    points.set(`${point.x},${point.y}`, point);
  }
  return [...points.values()];
}

function tPartitions(): RectShellPartitionsV1 {
  return {
    wallMask: cellMaskFromPoints(LOCAL_FRAME, tPartitionWallPoints()),
    doorways: [
      {
        id: "crossing-door",
        passageMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(9, 5, 2, 2)),
        approachMasks: [
          cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(9, 3, 2, 2)),
          cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(9, 7, 2, 2)),
        ],
      },
    ],
  };
}

function partitionBinding(value: RectShellPartitionsV1 = tPartitions()): PrefabParameterBindingV1 {
  return {
    slotId: "partitions",
    value: { kind: "rect-shell-partitions", value },
  };
}

function shellBindings(
  partitions: PrefabParameterBindingV1 = partitionBinding(),
): PrefabParameterBindingV1[] {
  return [
    {
      slotId: "floor",
      value: { kind: "resource-id", value: "floor.square-brick-grey" },
    },
    { slotId: "height", value: { kind: "integer", value: 18 } },
    { slotId: "north-wall-depth", value: { kind: "integer", value: 2 } },
    {
      slotId: "openings",
      value: {
        kind: "rect-shell-openings",
        value: [
          {
            id: "east-door",
            side: "east",
            offsetTiles: 8,
            widthTiles: 2,
            portType: "door",
            approachDepthTiles: 1,
            requiredConnection: true,
          },
          {
            id: "south-door",
            side: "south",
            offsetTiles: 12,
            widthTiles: 2,
            portType: "door",
            approachDepthTiles: 1,
            requiredConnection: true,
          },
        ],
      },
    },
    partitions,
    { slotId: "wall", value: { kind: "resource-id", value: "wall.lpc.gray" } },
    { slotId: "width", value: { kind: "integer", value: 26 } },
  ];
}

function partitionedCandidate(options: {
  projectPartitions: boolean;
  partitions?: RectShellPartitionsV1;
  partitionProjection?: { placement: "in-band" | "overhang"; rowCount: number };
  furnishings?: RoomSpecV1["furnishingZones"];
  propPrefabKeys?: string[];
}): RoomSpecV1 {
  const spec = createShelterV2CandidateRoomSpecV1({
    propPrefabKeys: options.propPrefabKeys ?? [],
  });
  const placement = spec.structuralPlacements[0]!;
  const wallBindingIndex = placement.bindings.findIndex((binding) => binding.slotId === "wall");
  placement.bindings.splice(wallBindingIndex, 0, partitionBinding(options.partitions));
  if (options.projectPartitions) {
    spec.wallFaceProjections.push({
      id: "shell-partition-faces",
      sourcePlacement: { placementRequestId: "shell", instanceKey: "main" },
      sourceComponentId: "shell-partitions",
      kind: "south-facing-wall-v1",
      placement: options.partitionProjection?.placement ?? "overhang",
      rowCount: options.partitionProjection?.rowCount ?? 1,
    });
    spec.wallFaceProjections.sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
  }
  spec.furnishingZones = options.furnishings ?? [];
  return spec;
}

function oneExplicitFurnishing(x: number, yBase: number): RoomSpecV1["furnishingZones"] {
  return [
    {
      id: "partition-test",
      planningOrder: 0,
      rect: { x: 1, y: 2, width: 24, height: 15 },
      function: "social",
      density: "sparse",
      seed: "partition-test",
      supports: [],
      overrides: {
        include: [],
        exclude: [...INTERIOR_CURATION.keys()].sort(),
        place: [{ propKey: "WOOD_OLD_TABLE", x, yBase }],
      },
    },
  ];
}

function partitionBackedExactFurnishing(): RoomSpecV1["furnishingZones"] {
  return [
    {
      id: "partition-backed",
      planningOrder: 0,
      rect: { x: 3, y: 8, width: 10, height: 9 },
      function: "kitchen",
      density: "sparse",
      seed: "partition-backed",
      supports: [
        {
          id: "north-partition",
          placement: { placementRequestId: "shell", instanceKey: "main" },
          sourceComponentId: "shell-partitions",
          side: "north",
        },
      ],
      overrides: {
        mode: "exact",
        include: [],
        exclude: [],
        place: [
          {
            id: "z-counter",
            propKey: "WOODEN_COUNTER",
            x: 3,
            yBase: 9,
            hostPlacementId: null,
          },
          {
            id: "a-plate",
            propKey: "HOUSEHOLD_OBJECT_PLATE",
            x: 3,
            yBase: 8,
            hostPlacementId: "z-counter",
          },
          {
            id: "m-window",
            propKey: "ARCHED_WINDOW",
            x: 4,
            yBase: 7,
            hostPlacementId: null,
          },
        ],
      },
    },
  ];
}

describe("rect-shell internal partition contract", () => {
  it("keeps the optional binding absent from legacy placement and render bytes", () => {
    const mapIr = materializeRoomSpecV1(createShelterV2CandidateRoomSpecV1(), PREFABS);
    const placement = mapIr.placedStructures[0]!;

    expect(placement.resolvedBindings.some((binding) => binding.slotId === "partitions")).toBe(
      false,
    );
    expect(placement.componentIds).toEqual(["floor", "wall"]);
    expect(mapIr.renderContributions.map((contribution) => contribution.sourceComponentId)).toEqual(
      ["floor", "wall"],
    );
    expect(
      mapIr.furnishingZones.every(
        (zone) =>
          !("mode" in zone.overrides) &&
          zone.overrides.place.every(
            (explicit) => !("id" in explicit) && !("hostPlacementId" in explicit),
          ) &&
          zone.supports.every((support) => !("sourceComponentId" in support)) &&
          zone.placements.every((furnishing) => /^.+\/placement\/p\d{4}$/u.test(furnishing.id)),
      ),
    ).toBe(true);
  });

  it("unions a planner-valid compact T into wall authority and keeps its named door internal", () => {
    const shell = materializeRectShell(RECT_ROOM_SHELL_PREFAB_V1, shellBindings());
    const passage = rectanglePoints(9, 5, 2, 2);
    const approaches = [...rectanglePoints(9, 3, 2, 2), ...rectanglePoints(9, 7, 2, 2)];

    expect(cellMaskCellCount(shell.partitionWallVisualMask)).toBe(22);
    expect(cellMaskCellCount(shell.internalDoorwayClearanceMask)).toBe(12);
    expect(cellMaskCellCount(shell.masks.occupancy)).toBe(126);
    expect(cellMaskCellCount(shell.masks.clearance)).toBe(20);
    expect(passage.map((point) => cellMaskContains(shell.masks.collision, point))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(
      [...passage, ...approaches].every((point) =>
        cellMaskContains(shell.internalDoorwayClearanceMask, point),
      ),
    ).toBe(true);
    expect(shell.ports.map((port) => port.id)).toEqual(["east-door", "south-door"]);
  });

  it("uses the LPC planner to reject invisible one-cell partitions", () => {
    const oneCell = partitionBinding({
      wallMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(3, 5, 10, 1)),
      doorways: [],
    });
    expect(() => materializeRectShell(RECT_ROOM_SHELL_PREFAB_V1, shellBindings(oneCell))).toThrow(
      /1-tile wall between floors/,
    );
  });

  it("accepts a three-row partition only with its exact one-row in-band face", () => {
    const threeRows: RectShellPartitionsV1 = {
      wallMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(3, 5, 10, 3)),
      doorways: [],
    };
    expect(() =>
      materializeRectShell(RECT_ROOM_SHELL_PREFAB_V1, shellBindings(partitionBinding(threeRows))),
    ).not.toThrow();

    const spec = partitionedCandidate({
      projectPartitions: true,
      partitions: threeRows,
      partitionProjection: { placement: "in-band", rowCount: 1 },
    });
    const mapIr = materializeRoomSpecV1(spec, PREFABS);
    const contribution = mapIr.renderContributions.find(
      (candidate) => candidate.sourceComponentId === "shell-partitions",
    )!;
    expect(cellMaskCellCount(contribution.mask)).toBe(20);
    expect(contribution.projectedFace).toMatchObject({
      kind: "south-facing-wall-v1",
      placement: "in-band",
      rowCount: 1,
    });
    expect(cellMaskCellCount(contribution.projectedFace!.mask)).toBe(10);
    expect(assertFirstSliceMapIRSemantics(mapIr)).toBe(mapIr);
    expect(() =>
      lowerMapIrToTiled(mapIr, {
        profile: shelterV2CandidateCompatibilityProfileV1(),
        entityCollections: [],
      }),
    ).not.toThrow();

    const missingProjection = structuredClone(mapIr);
    const tamperedContribution = missingProjection.renderContributions.find(
      (candidate) => candidate.sourceComponentId === "shell-partitions",
    )!;
    tamperedContribution.projectedFace = null;
    expect(() => assertFirstSliceMapIRSemantics(missingProjection)).toThrow(
      /placement\.binding-materialization-failed/,
    );
  });

  it("rejects a three-row partition without its matching projection before lowering", () => {
    const threeRows: RectShellPartitionsV1 = {
      wallMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(3, 5, 10, 3)),
      doorways: [],
    };
    const spec = partitionedCandidate({
      projectPartitions: false,
      partitions: threeRows,
    });
    expect(() => materializeRoomSpecV1(spec, PREFABS)).toThrow(
      /cannot materialize without a matching wall-face projection/,
    );
  });

  it("plans and renders a three-row partition joined to both perimeter walls", () => {
    const perimeterBand: RectShellPartitionsV1 = {
      wallMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(1, 5, 24, 3)),
      doorways: [
        {
          id: "perimeter-band-door",
          passageMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(12, 5, 2, 3)),
          approachMasks: [
            cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(12, 3, 2, 2)),
            cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(12, 8, 2, 2)),
          ],
        },
      ],
    };
    const shell = materializeRectShell(
      RECT_ROOM_SHELL_PREFAB_V1,
      shellBindings(partitionBinding(perimeterBand)),
    );
    const outer = materializeSouthFacingWallProjectionV1({
      frame: shell.frame,
      bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
      wallVisualMask: shell.wallVisualMask,
      projection: {
        kind: "south-facing-wall-v1",
        placement: "in-band",
        rowCount: 1,
      },
    });
    const partition = materializeSouthFacingWallProjectionV1({
      frame: shell.frame,
      bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
      wallVisualMask: shell.partitionWallVisualMask,
      solidWallMask: shell.wallVisualMask,
      projection: {
        kind: "south-facing-wall-v1",
        placement: "in-band",
        rowCount: 1,
      },
    });

    expect(cellMaskContains(outer.primaryMask, { x: 0, y: 6 })).toBe(true);
    expect(cellMaskContains(partition.primaryMask, { x: 1, y: 6 })).toBe(true);
    expect(cellMaskContains(partition.primaryMask, { x: 24, y: 6 })).toBe(true);
    expect(cellMaskContains(partition.projectedFace!.mask, { x: 1, y: 7 })).toBe(true);
    expect(cellMaskContains(partition.projectedFace!.mask, { x: 24, y: 7 })).toBe(true);
    expect(cellMaskCellCount(partition.primaryMask)).toBe(44);
    expect(cellMaskCellCount(partition.projectedFace!.mask)).toBe(22);

    const spec = partitionedCandidate({
      projectPartitions: true,
      partitions: perimeterBand,
      partitionProjection: { placement: "in-band", rowCount: 1 },
    });
    const mapIr = materializeRoomSpecV1(spec, PREFABS);
    expect(assertFirstSliceMapIRSemantics(mapIr)).toBe(mapIr);
    expect(() =>
      lowerMapIrToTiled(mapIr, {
        profile: shelterV2CandidateCompatibilityProfileV1(),
        entityCollections: [],
      }),
    ).not.toThrow();
  });

  it("rejects a doorway that does not cut fully through its owning wall", () => {
    const partial = partitionBinding({
      wallMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(7, 2, 3, 10)),
      doorways: [
        {
          id: "partial-door",
          passageMask: cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(7, 5, 2, 2)),
          approachMasks: [
            cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(5, 5, 2, 2)),
            cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(9, 5, 2, 2)),
          ],
        },
      ],
    });
    expect(() => materializeRectShell(RECT_ROOM_SHELL_PREFAB_V1, shellBindings(partial))).toThrow(
      /cut fully through/,
    );
  });

  it("keeps sibling walls solid while projecting the joined north/vertical/horizontal T", () => {
    const shell = materializeRectShell(RECT_ROOM_SHELL_PREFAB_V1, shellBindings());
    const northJoinMask = deriveSouthAdjacentSiblingSolidWallMaskV1({
      ownerWallMask: shell.wallVisualMask,
      siblingWallMask: shell.partitionWallVisualMask,
    });
    expect(cellMaskCellCount(northJoinMask)).toBe(2);
    expect(cellMaskContains(northJoinMask, { x: 7, y: 2 })).toBe(true);
    expect(cellMaskContains(northJoinMask, { x: 8, y: 2 })).toBe(true);
    expect(cellMaskContains(northJoinMask, { x: 7, y: 5 })).toBe(false);

    const outer = materializeSouthFacingWallProjectionV1({
      frame: shell.frame,
      bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
      wallVisualMask: shell.wallVisualMask,
      solidWallMask: northJoinMask,
      projection: {
        kind: "south-facing-wall-v1",
        placement: "in-band",
        rowCount: 1,
      },
    });
    const partitions = materializeSouthFacingWallProjectionV1({
      frame: shell.frame,
      bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
      wallVisualMask: shell.partitionWallVisualMask,
      solidWallMask: shell.wallVisualMask,
      projection: {
        kind: "south-facing-wall-v1",
        placement: "overhang",
        rowCount: 1,
      },
    });

    expect(cellMaskContains(outer.projectedFace!.mask, { x: 6, y: 1 })).toBe(true);
    expect(cellMaskContains(outer.projectedFace!.mask, { x: 7, y: 1 })).toBe(false);
    expect(cellMaskContains(outer.projectedFace!.mask, { x: 8, y: 1 })).toBe(false);
    expect(cellMaskContains(outer.primaryMask, { x: 7, y: 1 })).toBe(true);
    expect(cellMaskContains(partitions.projectedFace!.mask, { x: 7, y: 5 })).toBe(false);
    expect(cellMaskContains(partitions.projectedFace!.mask, { x: 7, y: 7 })).toBe(true);
    expect(cellMaskContains(partitions.projectedFace!.mask, { x: 9, y: 7 })).toBe(false);
  });

  it("does not feed a side-wall sibling join into shell topology", () => {
    const shell = materializeRectShell(
      RECT_ROOM_SHELL_PREFAB_V1,
      shellBindings().filter((binding) => binding.slotId !== "partitions"),
    );
    const sideJoin = cellMaskFromPoints(LOCAL_FRAME, rectanglePoints(1, 4, 4, 4));
    const directional = deriveSouthAdjacentSiblingSolidWallMaskV1({
      ownerWallMask: shell.wallVisualMask,
      siblingWallMask: sideJoin,
    });
    expect(cellMaskCellCount(directional)).toBe(0);

    const projection = {
      kind: "south-facing-wall-v1" as const,
      placement: "in-band" as const,
      rowCount: 1,
    };
    const baseline = materializeSouthFacingWallProjectionV1({
      frame: shell.frame,
      bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
      wallVisualMask: shell.wallVisualMask,
      projection,
    });
    const sideAware = materializeSouthFacingWallProjectionV1({
      frame: shell.frame,
      bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
      wallVisualMask: shell.wallVisualMask,
      solidWallMask: directional,
      projection,
    });
    expect(cellMaskEquals(sideAware.primaryMask, baseline.primaryMask)).toBe(true);
    expect(cellMaskEquals(sideAware.projectedFace!.mask, baseline.projectedFace!.mask)).toBe(true);

    expect(() =>
      materializeSouthFacingWallProjectionV1({
        frame: shell.frame,
        bounds: { x: 0, y: 0, width: shell.width, height: shell.height },
        wallVisualMask: shell.wallVisualMask,
        solidWallMask: sideJoin,
        projection,
      }),
    ).toThrow(/0000|no floor-facing corner/);
  });

  it("round-trips schema, semantic replay, independent projection, and LPC lowering", () => {
    const spec = partitionedCandidate({ projectPartitions: true });
    expect(semanticSchemaErrors("room-spec", spec)).toEqual([]);

    const mapIr = materializeRoomSpecV1(spec, PREFABS);
    expect(semanticSchemaErrors("map-ir", mapIr)).toEqual([]);
    expect(assertFirstSliceMapIRSemantics(mapIr)).toBe(mapIr);
    expect(mapIr.ports).toHaveLength(2);
    expect(mapIr.renderContributions.map((contribution) => contribution.sourceComponentId)).toEqual(
      ["floor", "wall", "shell-partitions"],
    );

    const partitionContribution = mapIr.renderContributions.find(
      (contribution) => contribution.sourceComponentId === "shell-partitions",
    )!;
    const wallContribution = mapIr.renderContributions.find(
      (contribution) => contribution.sourceComponentId === "wall",
    )!;
    expect(partitionContribution.projectedFace).toMatchObject({
      kind: "south-facing-wall-v1",
      placement: "overhang",
      rowCount: 1,
    });
    expect(cellMaskContains(wallContribution.mask, { x: 7, y: 1 })).toBe(true);
    expect(cellMaskContains(wallContribution.mask, { x: 8, y: 1 })).toBe(true);
    expect(cellMaskContains(wallContribution.projectedFace!.mask, { x: 6, y: 1 })).toBe(true);
    expect(cellMaskContains(wallContribution.projectedFace!.mask, { x: 7, y: 1 })).toBe(false);
    expect(cellMaskContains(wallContribution.projectedFace!.mask, { x: 8, y: 1 })).toBe(false);
    expect(cellMaskContains(wallContribution.projectedFace!.mask, { x: 9, y: 1 })).toBe(true);
    expect(cellMaskContains(mapIr.spatial.collision, { x: 3, y: 6 })).toBe(true);
    expect(cellMaskContains(mapIr.spatial.collision, { x: 3, y: 7 })).toBe(false);
    expect(cellMaskContains(partitionContribution.projectedFace!.mask, { x: 3, y: 7 })).toBe(true);

    const profile = shelterV2CandidateCompatibilityProfileV1();
    const lowered = lowerMapIrToTiled(mapIr, {
      profile,
      entityCollections: [],
    });
    const structures = tileLayerByName(lowered.tmj, "structures");
    const wallsTileset = lowered.tmj.tilesets.find(
      (tileset) => tileset.name === PACK_LPCT_WALLS.pack.name,
    )!;
    const binding = profile.materials.get("wall.lpc.gray");
    if (binding?.kind !== "lpc-composite-wall") {
      throw new Error("wall.lpc.gray did not resolve to the expected LPC composite binding");
    }
    const bank = resolveLpcWallBank(PACK_LPCT_WALLS.pack, binding.composite);
    const gidAt = (x: number, y: number) => structures.data[y * lowered.tmj.width + x]! & GID_MASK;
    expect(gidAt(7, 0)).toBe(wallsTileset.firstgid + bank.ceiling.get("0001")!);
    expect(gidAt(8, 0)).toBe(wallsTileset.firstgid + bank.ceiling.get("0010")!);
    expect(gidAt(7, 1)).toBe(wallsTileset.firstgid + bank.ceiling.get("1001")!);
    expect(gidAt(8, 1)).toBe(wallsTileset.firstgid + bank.ceiling.get("0110")!);
    expect(gidAt(7, 2)).toBe(wallsTileset.firstgid + bank.ceiling.get("1001")!);
    expect(gidAt(8, 2)).toBe(wallsTileset.firstgid + bank.ceiling.get("0110")!);
    expect(gidAt(6, 1)).toBe(wallsTileset.firstgid + bank.face.get("mid")!);
    expect(gidAt(9, 1)).toBe(wallsTileset.firstgid + bank.face.get("mid")!);

    const tampered = structuredClone(mapIr);
    const tamperedPartition = tampered.renderContributions.find(
      (contribution) => contribution.sourceComponentId === "shell-partitions",
    )!;
    tamperedPartition.mask = cellMaskDifference(
      tamperedPartition.mask,
      cellMaskFromPoints(tampered.frame, [{ x: 3, y: 5 }]),
    );
    expect(() => assertFirstSliceMapIRSemantics(tampered)).toThrow(
      /placement\.render-provenance-mismatch/,
    );

    const shellTampered = structuredClone(mapIr);
    const tamperedWall = shellTampered.renderContributions.find(
      (contribution) => contribution.sourceComponentId === "wall",
    )!;
    const forgedFaceCell = cellMaskFromPoints(shellTampered.frame, [{ x: 7, y: 1 }]);
    tamperedWall.mask = cellMaskDifference(tamperedWall.mask, forgedFaceCell);
    tamperedWall.projectedFace!.mask = cellMaskUnion(
      tamperedWall.projectedFace!.mask,
      forgedFaceCell,
    );
    expect(() => assertFirstSliceMapIRSemantics(shellTampered)).toThrow(
      /placement\.render-provenance-mismatch/,
    );
  });

  it("changes only render authority at a north T junction", () => {
    const projected = materializeRoomSpecV1(
      partitionedCandidate({ projectPartitions: true }),
      PREFABS,
    );
    const ceilingOnly = materializeRoomSpecV1(
      partitionedCandidate({ projectPartitions: false }),
      PREFABS,
    );

    expect(projected.placedStructures[0]!.masks).toEqual(ceilingOnly.placedStructures[0]!.masks);
    expect(projected.ports).toEqual(ceilingOnly.ports);
    expect(projected.spatial.collision).toEqual(ceilingOnly.spatial.collision);
    expect(projected.spatial.clearance).toEqual(ceilingOnly.spatial.clearance);
  });

  it("rejects a noncanonical two-sided approach tuple at the JSON boundary", () => {
    const spec = partitionedCandidate({ projectPartitions: false });
    const invalid = structuredClone(spec) as unknown as {
      structuralPlacements: Array<{
        bindings: Array<{
          value: { kind: string; value: { doorways: Array<{ approachMasks: unknown[] }> } };
        }>;
      }>;
    };
    const binding = invalid.structuralPlacements[0]!.bindings.find(
      (candidate) => candidate.value.kind === "rect-shell-partitions",
    )!;
    binding.value.value.doorways[0]!.approachMasks.pop();
    expect(semanticSchemaErrors("room-spec", invalid)).not.toEqual([]);
  });

  it("keeps an overhang face noncolliding and available to furnishing art", () => {
    const projected = partitionedCandidate({
      projectPartitions: true,
      furnishings: oneExplicitFurnishing(3, 7),
      propPrefabKeys: ["WOOD_OLD_TABLE"],
    });
    const mapIr = materializeRoomSpecV1(projected, PREFABS);
    const partitionFace = mapIr.renderContributions.find(
      (contribution) => contribution.sourceComponentId === "shell-partitions",
    )!.projectedFace!.mask;

    expect(mapIr.furnishingZones[0]!.placements).toHaveLength(1);
    expect(cellMaskContains(partitionFace, { x: 3, y: 7 })).toBe(true);
    expect(cellMaskContains(mapIr.placedStructures[0]!.masks.collision, { x: 3, y: 7 })).toBe(
      false,
    );
  });

  it.each([
    ["north approach", 9, 4],
    ["passage", 9, 5],
    ["south approach", 9, 7],
  ])("keeps the internal doorway %s in furnishing hard-clear", (_label, x, yBase) => {
    const spec = partitionedCandidate({
      projectPartitions: false,
      furnishings: oneExplicitFurnishing(x, yBase),
      propPrefabKeys: ["WOOD_OLD_TABLE"],
    });
    expect(() => materializeRoomSpecV1(spec, PREFABS)).toThrow(
      /door, start, or approach cell, or a reserved cell/,
    );
  });

  it("backs exact furniture and mounts with the selected visible partition component", () => {
    const spec = partitionedCandidate({
      projectPartitions: true,
      furnishings: partitionBackedExactFurnishing(),
      propPrefabKeys: ["ARCHED_WINDOW", "HOUSEHOLD_OBJECT_PLATE", "WOODEN_COUNTER"],
    });
    const mapIr = materializeRoomSpecV1(spec, PREFABS);
    const zone = mapIr.furnishingZones[0]!;
    const support = zone.supports[0]!;

    expect("wallProjectionMode" in zone).toBe(false);
    expect(support).toMatchObject({
      id: "north-partition",
      sourcePlacementId: "shell/main",
      sourceComponentId: "shell-partitions",
      side: "north",
      mountRow: 7,
    });
    expect(cellMaskContains(support.wallMask, { x: 3, y: 5 })).toBe(true);
    expect(cellMaskContains(support.wallMask, { x: 3, y: 6 })).toBe(true);
    expect(cellMaskContains(support.wallMask, { x: 3, y: 7 })).toBe(true);
    expect(cellMaskContains(support.wallMask, { x: 9, y: 7 })).toBe(false);
    expect(zone.placements.map((placement) => placement.id)).toEqual([
      "partition-backed/placement/authored/z-counter",
      "partition-backed/placement/authored/a-plate",
      "partition-backed/placement/authored/m-window",
    ]);
    expect(zone.placements[1]!.hostPlacementId).toBe(
      "partition-backed/placement/authored/z-counter",
    );
    expect(zone.placements[2]).toMatchObject({
      propKey: "ARCHED_WINDOW",
      anchor: "wall-mount",
      yBase: 7,
    });
    expect(assertFirstSliceMapIRSemantics(mapIr)).toBe(mapIr);
  });

  it("threads the versioned wall-projection opt-in and rejects mode tampering", () => {
    const furnishings = partitionBackedExactFurnishing();
    furnishings[0]!.wallProjectionMode = "curated-overlap-v1";
    const staleSpec = partitionedCandidate({
      projectPartitions: true,
      furnishings: structuredClone(furnishings),
      propPrefabKeys: ["ARCHED_WINDOW", "HOUSEHOLD_OBJECT_PLATE", "WOODEN_COUNTER"],
    });
    expect(() => materializeRoomSpecV1(staleSpec, PREFABS)).toThrow(
      /WOODEN_COUNTER.*expected 8 from 1 projected wall row/,
    );

    furnishings[0]!.overrides.place[0]!.yBase = 8;
    furnishings[0]!.overrides.place[1]!.yBase = 7;
    const spec = partitionedCandidate({
      projectPartitions: true,
      furnishings,
      propPrefabKeys: ["ARCHED_WINDOW", "HOUSEHOLD_OBJECT_PLATE", "WOODEN_COUNTER"],
    });

    expect(semanticSchemaErrors("room-spec", spec)).toEqual([]);
    const mapIr = materializeRoomSpecV1(spec, PREFABS);
    expect(mapIr.furnishingZones[0]!.wallProjectionMode).toBe("curated-overlap-v1");
    expect(semanticSchemaErrors("map-ir", mapIr)).toEqual([]);
    expect(assertFirstSliceMapIRSemantics(mapIr)).toBe(mapIr);

    const invalidSpec = structuredClone(spec) as unknown as {
      furnishingZones: Array<{ wallProjectionMode: string }>;
    };
    invalidSpec.furnishingZones[0]!.wallProjectionMode = "curated-overlap-v2";
    expect(semanticSchemaErrors("room-spec", invalidSpec)).not.toEqual([]);
    expect(() => materializeRoomSpecV1(invalidSpec, PREFABS)).toThrow(/wallProjectionMode/);

    const invalidIr = structuredClone(mapIr) as unknown as {
      furnishingZones: Array<{ wallProjectionMode: string }>;
    };
    invalidIr.furnishingZones[0]!.wallProjectionMode = "curated-overlap-v2";
    expect(semanticSchemaErrors("map-ir", invalidIr)).not.toEqual([]);
    expect(() => assertFirstSliceMapIRSemantics(invalidIr)).toThrow(/wallProjectionMode/);

    const strippedMode = structuredClone(mapIr);
    delete strippedMode.furnishingZones[0]!.wallProjectionMode;
    expect(() => assertFirstSliceMapIRSemantics(strippedMode)).toThrow(
      /furnishing\.(planning-failed|planner-provenance-mismatch)/,
    );
  });

  it("rejects remote or unsupported furnishing support components", () => {
    const remote = partitionedCandidate({
      projectPartitions: true,
      furnishings: partitionBackedExactFurnishing(),
      propPrefabKeys: ["ARCHED_WINDOW", "HOUSEHOLD_OBJECT_PLATE", "WOODEN_COUNTER"],
    });
    delete remote.furnishingZones[0]!.supports[0]!.sourceComponentId;
    expect(() => materializeRoomSpecV1(remote, PREFABS)).toThrow(
      /north support requires the zone to touch visible "wall" geometry/,
    );

    const wrong = partitionedCandidate({
      projectPartitions: true,
      furnishings: partitionBackedExactFurnishing(),
      propPrefabKeys: ["ARCHED_WINDOW", "HOUSEHOLD_OBJECT_PLATE", "WOODEN_COUNTER"],
    }) as unknown as {
      furnishingZones: Array<{ supports: Array<{ sourceComponentId: string }> }>;
    };
    wrong.furnishingZones[0]!.supports[0]!.sourceComponentId = "floor";
    expect(semanticSchemaErrors("room-spec", wrong)).not.toEqual([]);
    expect(() => materializeRoomSpecV1(wrong, PREFABS)).toThrow(/sourceComponentId/);
  });

  it("rejects partition support and named-host replay tampering", () => {
    const spec = partitionedCandidate({
      projectPartitions: true,
      furnishings: partitionBackedExactFurnishing(),
      propPrefabKeys: ["ARCHED_WINDOW", "HOUSEHOLD_OBJECT_PLATE", "WOODEN_COUNTER"],
    });
    const mapIr = materializeRoomSpecV1(spec, PREFABS);

    const maskTamper = structuredClone(mapIr);
    maskTamper.furnishingZones[0]!.supports[0]!.wallMask = cellMaskDifference(
      maskTamper.furnishingZones[0]!.supports[0]!.wallMask,
      cellMaskFromPoints(maskTamper.frame, [{ x: 3, y: 7 }]),
    );
    expect(() => assertFirstSliceMapIRSemantics(maskTamper)).toThrow(
      /furnishing\.planner-provenance-mismatch/,
    );

    const sourceTamper = structuredClone(mapIr);
    delete sourceTamper.furnishingZones[0]!.supports[0]!.sourceComponentId;
    expect(() => assertFirstSliceMapIRSemantics(sourceTamper)).toThrow(
      /furnishing\.support-not-adjacent/,
    );

    const hostTamper = structuredClone(mapIr);
    hostTamper.furnishingZones[0]!.placements[1]!.hostPlacementId =
      "partition-backed/placement/authored/m-window";
    expect(() => assertFirstSliceMapIRSemantics(hostTamper)).toThrow(
      /hostPlacementId|furnishing\.planner-provenance-mismatch/,
    );
  });
});
