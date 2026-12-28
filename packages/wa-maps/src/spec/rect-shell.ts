import {
  cellMaskCellCount,
  cellMaskDifference,
  cellMaskFromPoints,
  cellMaskIntersection,
  cellMaskUnion,
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import type {
  CardinalDirectionV1,
  RectRoomShellOpeningV1,
  RectRoomShellStructuralPrefabV1,
  RectShellPartitionsV1,
  ResolvedPrefabBindingV1,
  StructuralPortV1,
  StructuralPrefabMasksV1,
  TilePointV1,
} from "./schema-types.ts";
import {
  ContractValidationError,
  assertSortedUniqueStrings,
  resolvePrefabBindings,
  validateStructuralPrefab,
} from "./validate-inputs.ts";
import { structuralVariantSemanticSignature } from "./planning-identity.ts";
import { assertLpcWallGeometryProjectableV1 } from "./wall-face-projection.ts";
export { prefabProgramSemanticSha256 } from "./planning-identity.ts";

export interface MaterializedRectShellV1 {
  width: number;
  height: number;
  northWallDepth: number;
  frame: CellMaskFrameV1;
  resolvedBindings: ResolvedPrefabBindingV1[];
  masks: StructuralPrefabMasksV1;
  floorVisualMask: CellMaskV1;
  /** Perimeter/north-band wall authority, excluding optional internal partitions. */
  wallVisualMask: CellMaskV1;
  /** Final internal wall footprint after every named doorway passage is cut. */
  partitionWallVisualMask: CellMaskV1;
  /** Internal doorway passages plus both authored approach reservations. */
  internalDoorwayClearanceMask: CellMaskV1;
  ports: StructuralPortV1[];
}

function bindingBySlot(
  bindings: readonly ResolvedPrefabBindingV1[],
): Map<string, ResolvedPrefabBindingV1> {
  return new Map(bindings.map((binding) => [binding.slotId, binding]));
}

function integerBinding(bindings: Map<string, ResolvedPrefabBindingV1>, slotId: string): number {
  const binding = bindings.get(slotId);
  if (!binding || binding.value.kind !== "integer") {
    throw new ContractValidationError(`bindings.${slotId}`, "must resolve to an integer");
  }
  return binding.value.value;
}

function openingsBinding(
  bindings: Map<string, ResolvedPrefabBindingV1>,
  slotId: string,
): RectRoomShellOpeningV1[] {
  const binding = bindings.get(slotId);
  if (!binding || binding.value.kind !== "rect-shell-openings") {
    throw new ContractValidationError(`bindings.${slotId}`, "must resolve to an opening list");
  }
  return binding.value.value;
}

function partitionsBinding(
  bindings: Map<string, ResolvedPrefabBindingV1>,
  slotId: string,
): RectShellPartitionsV1 | null {
  const binding = bindings.get(slotId);
  if (!binding) return null;
  if (binding.value.kind !== "rect-shell-partitions") {
    throw new ContractValidationError(
      `bindings.${slotId}`,
      "must resolve to a rect-shell partition program",
    );
  }
  return binding.value.value;
}

function pointKey(point: TilePointV1): string {
  return `${point.x},${point.y}`;
}

function assertPartitionMaskFrame(
  mask: CellMaskV1,
  frame: CellMaskFrameV1,
  path: string,
): void {
  if (
    mask.frame.coordinateSpace !== frame.coordinateSpace ||
    mask.frame.frameId !== frame.frameId ||
    mask.frame.x !== frame.x ||
    mask.frame.y !== frame.y ||
    mask.frame.width !== frame.width ||
    mask.frame.height !== frame.height
  ) {
    throw new ContractValidationError(path, "must use the complete canonical prefab-local frame");
  }
}

function solidRectangleBounds(
  mask: CellMaskV1,
  path: string,
): { x: number; y: number; width: number; height: number } {
  if (mask.spans.length === 0) {
    throw new ContractValidationError(path, "must not be empty");
  }
  const first = mask.spans[0]!;
  if (
    !mask.spans.every(
      (span, index) =>
        span.rowOffset === first.rowOffset + index &&
        span.startOffset === first.startOffset &&
        span.endOffset === first.endOffset,
    )
  ) {
    throw new ContractValidationError(path, "must be one solid rectangle");
  }
  return {
    x: mask.frame.x + first.startOffset,
    y: mask.frame.y + first.rowOffset,
    width: first.endOffset - first.startOffset,
    height: mask.spans.length,
  };
}

function approachesCrossPassage(
  passage: { x: number; y: number; width: number; height: number },
  first: { x: number; y: number; width: number; height: number },
  second: { x: number; y: number; width: number; height: number },
): boolean {
  const northThenSouth =
    first.x === passage.x &&
    first.width === passage.width &&
    first.y + first.height === passage.y &&
    second.x === passage.x &&
    second.width === passage.width &&
    second.y === passage.y + passage.height;
  const westThenEast =
    first.y === passage.y &&
    first.height === passage.height &&
    first.x + first.width === passage.x &&
    second.y === passage.y &&
    second.height === passage.height &&
    second.x === passage.x + passage.width;
  return northThenSouth || westThenEast;
}

function materializePartitions(
  partitions: RectShellPartitionsV1 | null,
  frame: CellMaskFrameV1,
  interiorMask: CellMaskV1,
  shellWallMask: CellMaskV1,
  externalClearanceMask: CellMaskV1,
): {
  wallVisualMask: CellMaskV1;
  clearanceMask: CellMaskV1;
} {
  if (partitions === null) {
    return {
      wallVisualMask: emptyCellMask(frame),
      clearanceMask: emptyCellMask(frame),
    };
  }
  assertPartitionMaskFrame(partitions.wallMask, frame, "bindings.partitions.wallMask.frame");
  if (cellMaskCellCount(partitions.wallMask) === 0) {
    throw new ContractValidationError(
      "bindings.partitions.wallMask",
      "must contain at least one wall cell",
    );
  }
  if (cellMaskCellCount(cellMaskDifference(partitions.wallMask, interiorMask)) !== 0) {
    throw new ContractValidationError(
      "bindings.partitions.wallMask",
      "must stay wholly inside the shell's walkable interior",
    );
  }

  const passageMasks: CellMaskV1[] = [];
  const clearanceMasks: CellMaskV1[] = [];
  let priorPassages = emptyCellMask(frame);
  for (const [index, doorway] of partitions.doorways.entries()) {
    const path = `bindings.partitions.doorways[${index}]`;
    assertPartitionMaskFrame(doorway.passageMask, frame, `${path}.passageMask.frame`);
    assertPartitionMaskFrame(
      doorway.approachMasks[0],
      frame,
      `${path}.approachMasks[0].frame`,
    );
    assertPartitionMaskFrame(
      doorway.approachMasks[1],
      frame,
      `${path}.approachMasks[1].frame`,
    );
    for (const [maskName, mask] of [
      ["passageMask", doorway.passageMask],
      ["approachMasks[0]", doorway.approachMasks[0]],
      ["approachMasks[1]", doorway.approachMasks[1]],
    ] as const) {
      if (cellMaskCellCount(cellMaskDifference(mask, interiorMask)) !== 0) {
        throw new ContractValidationError(
          `${path}.${maskName}`,
          "must stay wholly inside the shell's walkable interior",
        );
      }
    }
    const passageBounds = solidRectangleBounds(doorway.passageMask, `${path}.passageMask`);
    const firstApproachBounds = solidRectangleBounds(
      doorway.approachMasks[0],
      `${path}.approachMasks[0]`,
    );
    const secondApproachBounds = solidRectangleBounds(
      doorway.approachMasks[1],
      `${path}.approachMasks[1]`,
    );
    if (!approachesCrossPassage(passageBounds, firstApproachBounds, secondApproachBounds)) {
      throw new ContractValidationError(
        `${path}.approachMasks`,
        "must be matching rectangles immediately north/south or west/east of the passage in canonical order",
      );
    }
    if (cellMaskCellCount(cellMaskDifference(doorway.passageMask, partitions.wallMask)) !== 0) {
      throw new ContractValidationError(
        `${path}.passageMask`,
        "must be wholly contained by the uncut partition wall mask",
      );
    }
    if (cellMaskCellCount(cellMaskIntersection(priorPassages, doorway.passageMask)) !== 0) {
      throw new ContractValidationError(`${path}.passageMask`, "must not overlap another doorway");
    }
    passageMasks.push(doorway.passageMask);
    clearanceMasks.push(doorway.passageMask, ...doorway.approachMasks);
    priorPassages = cellMaskUnion(priorPassages, doorway.passageMask);
  }

  const passageMask =
    passageMasks.length === 0
      ? emptyCellMask(frame)
      : cellMaskUnion(passageMasks[0]!, ...passageMasks.slice(1));
  const wallVisualMask = cellMaskDifference(partitions.wallMask, passageMask);
  if (cellMaskCellCount(wallVisualMask) === 0) {
    throw new ContractValidationError(
      "bindings.partitions.wallMask",
      "doorway passages must leave at least one rendered partition wall cell",
    );
  }
  const clearanceMask =
    clearanceMasks.length === 0
      ? emptyCellMask(frame)
      : cellMaskUnion(clearanceMasks[0]!, ...clearanceMasks.slice(1));
  if (
    cellMaskCellCount(
      cellMaskIntersection(
        wallVisualMask,
        cellMaskUnion(externalClearanceMask, clearanceMask),
      ),
    ) !== 0
  ) {
    throw new ContractValidationError(
      "bindings.partitions.doorways",
      "each passage must cut fully through the partition and both approaches must remain walkable",
    );
  }

  try {
    assertLpcWallGeometryProjectableV1({
      frame,
      bounds: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
      wallVisualMask,
      solidWallMask: shellWallMask,
    });
  } catch (error) {
    throw new ContractValidationError(
      "bindings.partitions.wallMask",
      `cannot materialize under any supported canonical LPC projection mode: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return { wallVisualMask, clearanceMask };
}

function thresholdPoints(
  opening: RectRoomShellOpeningV1,
  width: number,
  height: number,
): TilePointV1[] {
  const points: TilePointV1[] = [];
  for (let offset = 0; offset < opening.widthTiles; offset++) {
    switch (opening.side) {
      case "north":
        points.push({ x: opening.offsetTiles + offset, y: 0 });
        break;
      case "south":
        points.push({ x: opening.offsetTiles + offset, y: height - 1 });
        break;
      case "west":
        points.push({ x: 0, y: opening.offsetTiles + offset });
        break;
      case "east":
        points.push({ x: width - 1, y: opening.offsetTiles + offset });
        break;
    }
  }
  return points;
}

function passagePoints(
  opening: RectRoomShellOpeningV1,
  width: number,
  height: number,
  northWallDepth: number,
): TilePointV1[] {
  const points: TilePointV1[] = [];
  const passageDepth = opening.side === "north" ? northWallDepth : 1;
  for (let depth = 0; depth < passageDepth; depth += 1) {
    for (let offset = 0; offset < opening.widthTiles; offset += 1) {
      switch (opening.side) {
        case "north":
          points.push({ x: opening.offsetTiles + offset, y: depth });
          break;
        case "south":
          points.push({ x: opening.offsetTiles + offset, y: height - 1 - depth });
          break;
        case "west":
          points.push({ x: depth, y: opening.offsetTiles + offset });
          break;
        case "east":
          points.push({ x: width - 1 - depth, y: opening.offsetTiles + offset });
          break;
      }
    }
  }
  return points;
}

function approachPoints(
  opening: RectRoomShellOpeningV1,
  width: number,
  height: number,
  northWallDepth: number,
): TilePointV1[] {
  const points: TilePointV1[] = [];
  for (let depth = 1; depth <= opening.approachDepthTiles; depth++) {
    for (let offset = 0; offset < opening.widthTiles; offset++) {
      switch (opening.side) {
        case "north":
          points.push({ x: opening.offsetTiles + offset, y: northWallDepth - 1 + depth });
          break;
        case "south":
          points.push({ x: opening.offsetTiles + offset, y: height - 1 - depth });
          break;
        case "west":
          points.push({ x: depth, y: opening.offsetTiles + offset });
          break;
        case "east":
          points.push({ x: width - 1 - depth, y: opening.offsetTiles + offset });
          break;
      }
    }
  }
  return points;
}

function outwardDirection(side: CardinalDirectionV1): CardinalDirectionV1 {
  return side;
}

function validateOpenings(
  openings: readonly RectRoomShellOpeningV1[],
  width: number,
  height: number,
  northWallDepth: number,
): void {
  assertSortedUniqueStrings(
    openings.map((opening) => opening.id),
    "bindings.openings",
  );
  const thresholds = new Set<string>();
  const passages = new Set<string>();
  for (const [index, opening] of openings.entries()) {
    const sideLength = opening.side === "north" || opening.side === "south" ? width : height;
    const interiorDepth =
      opening.side === "north" || opening.side === "south"
        ? height - northWallDepth - 1
        : width - 2;
    const minimumOffset =
      opening.side === "east" || opening.side === "west" ? northWallDepth : 1;
    if (
      opening.offsetTiles < minimumOffset ||
      opening.offsetTiles + opening.widthTiles > sideLength - 1
    ) {
      throw new ContractValidationError(
        `bindings.openings[${index}]`,
        "passage must remain between the shell corners and outside the north wall band",
      );
    }
    if (opening.approachDepthTiles > interiorDepth) {
      throw new ContractValidationError(
        `bindings.openings[${index}].approachDepthTiles`,
        `must not exceed the ${interiorDepth}-tile interior depth`,
      );
    }
    for (const point of thresholdPoints(opening, width, height)) {
      const key = pointKey(point);
      if (thresholds.has(key)) {
        throw new ContractValidationError(
          `bindings.openings[${index}]`,
          `threshold overlaps another opening at (${point.x},${point.y})`,
        );
      }
      thresholds.add(key);
    }
    for (const point of passagePoints(opening, width, height, northWallDepth)) {
      const key = pointKey(point);
      if (passages.has(key)) {
        throw new ContractValidationError(
          `bindings.openings[${index}]`,
          `passage overlaps another opening at (${point.x},${point.y})`,
        );
      }
      passages.add(key);
    }
  }
}

/**
 * Execute the sole normative rectangular-shell parameterization program.
 * Nothing downstream is permitted to recalculate these masks or ports.
 */
export function materializeRectShell(
  prefab: RectRoomShellStructuralPrefabV1,
  authoredBindings: Parameters<typeof resolvePrefabBindings>[1],
): MaterializedRectShellV1 {
  validateStructuralPrefab(prefab);
  const resolvedBindings = resolvePrefabBindings(prefab, authoredBindings);
  const bindings = bindingBySlot(resolvedBindings);
  const parameterization = prefab.parameterization;
  const width = integerBinding(bindings, parameterization.widthSlotId);
  const height = integerBinding(bindings, parameterization.heightSlotId);
  const northWallDepth = integerBinding(bindings, parameterization.northWallDepthSlotId);
  const openings = openingsBinding(bindings, parameterization.openingsSlotId);
  const partitions = partitionsBinding(bindings, parameterization.partitionsSlotId);
  if (northWallDepth >= height - 1) {
    throw new ContractValidationError(
      `bindings.${parameterization.northWallDepthSlotId}`,
      "must leave at least one interior row and the south wall",
    );
  }
  validateOpenings(openings, width, height, northWallDepth);

  const frame: CellMaskFrameV1 = {
    coordinateSpace: "prefab-local",
    frameId: `prefab/${prefab.id}`,
    x: 0,
    y: 0,
    width,
    height,
  };
  const passageKeys = new Set(
    openings
      .flatMap((opening) => passagePoints(opening, width, height, northWallDepth))
      .map(pointKey),
  );
  const shellWallPoints: TilePointV1[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inWall =
        y < northWallDepth ||
        y === height - 1 ||
        (y >= northWallDepth && (x === 0 || x === width - 1));
      if (!inWall) continue;
      if (!passageKeys.has(`${x},${y}`)) shellWallPoints.push({ x, y });
    }
  }
  const externalClearancePoints = openings.flatMap((opening) => [
    ...passagePoints(opening, width, height, northWallDepth),
    ...approachPoints(opening, width, height, northWallDepth),
  ]);
  const wallVisualMask = cellMaskFromPoints(frame, shellWallPoints);
  const externalClearanceMask = cellMaskFromPoints(frame, externalClearancePoints);
  const interiorMask = createCellMask(
    frame,
    Array.from({ length: height - northWallDepth - 1 }, (_, rowOffset) => ({
      rowOffset: northWallDepth + rowOffset,
      startOffset: 1,
      endOffset: width - 1,
    })),
  );
  const materializedPartitions = materializePartitions(
    partitions,
    frame,
    interiorMask,
    wallVisualMask,
    externalClearanceMask,
  );
  const occupancy = cellMaskUnion(wallVisualMask, materializedPartitions.wallVisualMask);
  const clearance = cellMaskUnion(
    externalClearanceMask,
    materializedPartitions.clearanceMask,
  );
  const floorVisualMask = createCellMask(
    frame,
    Array.from({ length: height }, (_, rowOffset) => ({
      rowOffset,
      startOffset: 0,
      endOffset: width,
    })),
  );

  const ports: StructuralPortV1[] = openings.map((opening) => ({
    id: opening.id,
    type: opening.portType,
    direction: outwardDirection(opening.side),
    widthTiles: opening.widthTiles,
    thresholdMask: cellMaskFromPoints(frame, thresholdPoints(opening, width, height)),
    passageMask: cellMaskFromPoints(
      frame,
      passagePoints(opening, width, height, northWallDepth),
    ),
    approachMask: cellMaskFromPoints(
      frame,
      approachPoints(opening, width, height, northWallDepth),
    ),
    required: opening.requiredConnection,
    connectionCapacity: 1,
    providesTags: [],
    requiresTags: [],
  }));

  return {
    width,
    height,
    northWallDepth,
    frame,
    resolvedBindings,
    masks: {
      occupancy,
      collision: occupancy,
      clearance,
      collisionOnly: emptyCellMask(frame),
    },
    floorVisualMask,
    wallVisualMask,
    partitionWallVisualMask: materializedPartitions.wallVisualMask,
    internalDoorwayClearanceMask: materializedPartitions.clearanceMask,
    ports,
  };
}

/** Signature of one resolved semantic placement, after parameterization. */
export function resolvedRectShellSemanticSha256(
  prefab: RectRoomShellStructuralPrefabV1,
  shell: MaterializedRectShellV1,
): string {
  return structuralVariantSemanticSignature({
    prefabId: prefab.id,
    parameterSlots: prefab.parameterSlots,
    resolvedSemanticBindings: shell.resolvedBindings.filter(
      (binding) => prefab.parameterSlots.find((slot) => slot.id === binding.slotId)!.semantic,
    ),
    semanticFrame: shell.frame,
    masks: shell.masks,
    ports: shell.ports,
    interactionAnchors: prefab.interactionAnchors,
    placementRules: prefab.placementRules,
    allowedTransforms: prefab.allowedTransforms,
    visualComponents: prefab.visualComponents,
  });
}
