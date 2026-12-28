import {
  assertCellMaskV1,
  cellMaskDifference,
  cellMaskIntersection,
  cellMaskUnion,
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
  type CellSpanV1,
} from "./cell-mask.ts";
import { assertStableId, compareUtf8 } from "./validate-inputs.ts";

export type RoomBoundaryGateSideV1 = "north" | "east" | "south" | "west";

export interface RoomBoundaryGateIntentV1 {
  id: string;
  side: RoomBoundaryGateSideV1;
  offsetTiles: number;
  widthTiles: number;
  approachDepthTiles: number;
  requiredConnection: boolean;
}

export interface SealedPerimeterWithGatesInputV1 {
  frame: CellMaskFrameV1;
  materialFamilyId: string;
  gates: readonly RoomBoundaryGateIntentV1[];
}

export interface MaterializedRoomBoundaryGateV1 extends RoomBoundaryGateIntentV1 {
  thresholdMask: CellMaskV1;
  approachMask: CellMaskV1;
}

export interface SealedPerimeterWithGatesPlanV1 {
  kind: "materialized-sealed-perimeter-with-gates-v1";
  frame: CellMaskFrameV1;
  materialFamilyId: string;
  gates: MaterializedRoomBoundaryGateV1[];
  /** Complete perimeter before openings are subtracted. */
  fullPerimeterMask: CellMaskV1;
  /** Union of every gate's exact edge cells. */
  gateThresholdMask: CellMaskV1;
  /** Complete solid perimeter after subtracting gate thresholds. */
  boundaryMask: CellMaskV1;
  /** Physical authority; exactly equal to boundaryMask. */
  collisionMask: CellMaskV1;
  /** Renderer authority; exactly equal to boundaryMask. */
  visualMask: CellMaskV1;
  /** Clear inward reservation behind all gate thresholds. */
  approachClearanceMask: CellMaskV1;
}

export class RoomBoundaryGatePlanError extends TypeError {
  readonly path: string;

  constructor(path: string, detail: string) {
    super(`Invalid sealed perimeter gate plan at ${path}: ${detail}`);
    this.name = "RoomBoundaryGatePlanError";
    this.path = path;
  }
}

const MAX_GATES = 64;

function assertPlainObject(
  value: unknown,
  path: string,
  allowedKeys: readonly string[],
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RoomBoundaryGatePlanError(path, "must be a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new RoomBoundaryGatePlanError(path, "must have Object.prototype or a null prototype");
  }
  const allowed = new Set(allowedKeys);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.has(key)) {
      throw new RoomBoundaryGatePlanError(
        path,
        typeof key === "symbol" ? "symbol members are not allowed" : `unknown member ${key}`,
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      throw new RoomBoundaryGatePlanError(`${path}.${key}`, "must be an enumerable data property");
    }
  }
  for (const key of allowedKeys) {
    if (!Object.hasOwn(value, key)) {
      throw new RoomBoundaryGatePlanError(`${path}.${key}`, "is required");
    }
  }
}

function assertDenseArray(value: unknown, path: string): asserts value is unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new RoomBoundaryGatePlanError(path, "must be a plain array");
  }
  if (value.length > MAX_GATES) {
    throw new RoomBoundaryGatePlanError(path, `cannot contain more than ${MAX_GATES} gates`);
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new RoomBoundaryGatePlanError(`${path}[${index}]`, "sparse entries are not allowed");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      throw new RoomBoundaryGatePlanError(
        `${path}[${index}]`,
        "entries must be enumerable data properties",
      );
    }
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new RoomBoundaryGatePlanError(path, "symbol members are not allowed");
    }
    if (key === "length") continue;
    const index = Number(key);
    if (
      !/^(0|[1-9][0-9]*)$/u.test(key) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= value.length
    ) {
      throw new RoomBoundaryGatePlanError(path, `non-index member ${key} is not allowed`);
    }
  }
}

function assertSafeInteger(value: unknown, path: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new RoomBoundaryGatePlanError(path, "must be a safe integer");
  }
}

function parseFrame(value: unknown): CellMaskFrameV1 {
  let frame: CellMaskFrameV1;
  try {
    frame = emptyCellMask(value as CellMaskFrameV1).frame;
  } catch (error) {
    throw new RoomBoundaryGatePlanError(
      "$.frame",
      error instanceof Error ? error.message : String(error),
    );
  }
  if (frame.coordinateSpace !== "room") {
    throw new RoomBoundaryGatePlanError("$.frame.coordinateSpace", 'must equal "room"');
  }
  if (frame.width < 3 || frame.height < 3) {
    throw new RoomBoundaryGatePlanError(
      "$.frame",
      "must be at least 3x3 so all four corners remain distinct and sealed",
    );
  }
  return { ...frame };
}

function parseGate(
  value: unknown,
  index: number,
  frame: CellMaskFrameV1,
): RoomBoundaryGateIntentV1 {
  const path = `$.gates[${index}]`;
  assertPlainObject(value, path, [
    "id",
    "side",
    "offsetTiles",
    "widthTiles",
    "approachDepthTiles",
    "requiredConnection",
  ]);
  try {
    assertStableId(value.id, `${path}.id`);
  } catch (error) {
    throw new RoomBoundaryGatePlanError(
      `${path}.id`,
      error instanceof Error ? error.message : String(error),
    );
  }
  if (
    value.side !== "north" &&
    value.side !== "east" &&
    value.side !== "south" &&
    value.side !== "west"
  ) {
    throw new RoomBoundaryGatePlanError(
      `${path}.side`,
      'must be one of "north", "east", "south", or "west"',
    );
  }
  assertSafeInteger(value.offsetTiles, `${path}.offsetTiles`);
  assertSafeInteger(value.widthTiles, `${path}.widthTiles`);
  assertSafeInteger(value.approachDepthTiles, `${path}.approachDepthTiles`);
  if (typeof value.requiredConnection !== "boolean") {
    throw new RoomBoundaryGatePlanError(`${path}.requiredConnection`, "must be a boolean");
  }

  const sideLength = value.side === "north" || value.side === "south" ? frame.width : frame.height;
  if (
    value.widthTiles < 1 ||
    value.offsetTiles < 1 ||
    value.offsetTiles + value.widthTiles > sideLength - 1
  ) {
    throw new RoomBoundaryGatePlanError(
      path,
      `threshold must have positive width and remain between the two sealed ${sideLength}-tile side corners`,
    );
  }
  const availableApproachDepth =
    value.side === "north" || value.side === "south" ? frame.height - 2 : frame.width - 2;
  if (value.approachDepthTiles < 1 || value.approachDepthTiles > availableApproachDepth) {
    throw new RoomBoundaryGatePlanError(
      `${path}.approachDepthTiles`,
      `must be in 1..${availableApproachDepth} and remain inside the opposite perimeter`,
    );
  }

  return {
    id: value.id,
    side: value.side,
    offsetTiles: value.offsetTiles,
    widthTiles: value.widthTiles,
    approachDepthTiles: value.approachDepthTiles,
    requiredConnection: value.requiredConnection,
  };
}

function fullPerimeterMask(frame: CellMaskFrameV1): CellMaskV1 {
  const spans: CellSpanV1[] = [{ rowOffset: 0, startOffset: 0, endOffset: frame.width }];
  for (let rowOffset = 1; rowOffset < frame.height - 1; rowOffset += 1) {
    spans.push({ rowOffset, startOffset: 0, endOffset: 1 });
    spans.push({
      rowOffset,
      startOffset: frame.width - 1,
      endOffset: frame.width,
    });
  }
  spans.push({
    rowOffset: frame.height - 1,
    startOffset: 0,
    endOffset: frame.width,
  });
  return createCellMask(frame, spans);
}

function gateThresholdMask(frame: CellMaskFrameV1, gate: RoomBoundaryGateIntentV1): CellMaskV1 {
  switch (gate.side) {
    case "north":
      return createCellMask(frame, [
        {
          rowOffset: 0,
          startOffset: gate.offsetTiles,
          endOffset: gate.offsetTiles + gate.widthTiles,
        },
      ]);
    case "south":
      return createCellMask(frame, [
        {
          rowOffset: frame.height - 1,
          startOffset: gate.offsetTiles,
          endOffset: gate.offsetTiles + gate.widthTiles,
        },
      ]);
    case "west":
      return createCellMask(
        frame,
        Array.from({ length: gate.widthTiles }, (_, offset) => ({
          rowOffset: gate.offsetTiles + offset,
          startOffset: 0,
          endOffset: 1,
        })),
      );
    case "east":
      return createCellMask(
        frame,
        Array.from({ length: gate.widthTiles }, (_, offset) => ({
          rowOffset: gate.offsetTiles + offset,
          startOffset: frame.width - 1,
          endOffset: frame.width,
        })),
      );
  }
}

function gateApproachMask(frame: CellMaskFrameV1, gate: RoomBoundaryGateIntentV1): CellMaskV1 {
  const spans: CellSpanV1[] = [];
  switch (gate.side) {
    case "north":
      for (let depth = 1; depth <= gate.approachDepthTiles; depth += 1) {
        spans.push({
          rowOffset: depth,
          startOffset: gate.offsetTiles,
          endOffset: gate.offsetTiles + gate.widthTiles,
        });
      }
      break;
    case "south":
      for (let depth = gate.approachDepthTiles; depth >= 1; depth -= 1) {
        spans.push({
          rowOffset: frame.height - 1 - depth,
          startOffset: gate.offsetTiles,
          endOffset: gate.offsetTiles + gate.widthTiles,
        });
      }
      break;
    case "west":
      for (let offset = 0; offset < gate.widthTiles; offset += 1) {
        spans.push({
          rowOffset: gate.offsetTiles + offset,
          startOffset: 1,
          endOffset: 1 + gate.approachDepthTiles,
        });
      }
      break;
    case "east":
      for (let offset = 0; offset < gate.widthTiles; offset += 1) {
        spans.push({
          rowOffset: gate.offsetTiles + offset,
          startOffset: frame.width - 1 - gate.approachDepthTiles,
          endOffset: frame.width - 1,
        });
      }
      break;
  }
  return createCellMask(frame, spans);
}

function cloneMask(mask: CellMaskV1): CellMaskV1 {
  return {
    encoding: "row-spans-v1",
    frame: { ...mask.frame },
    spans: mask.spans.map((span) => ({ ...span })),
  };
}

/**
 * Derive a sealed room perimeter with explicit gate openings.
 *
 * One authored gate list owns the exact edge gap, inward clear approach,
 * physical boundary, and renderer boundary. This planner contains no pack,
 * tile, atlas, layer, or GID knowledge; RoomSpec and MapIR consume the exact
 * replayed result without weakening this planner's renderer-neutral boundary.
 */
export function planSealedPerimeterWithGatesV1(input: unknown): SealedPerimeterWithGatesPlanV1 {
  assertPlainObject(input, "$", ["frame", "materialFamilyId", "gates"]);
  const frame = parseFrame(input.frame);
  try {
    assertStableId(input.materialFamilyId, "$.materialFamilyId");
  } catch (error) {
    throw new RoomBoundaryGatePlanError(
      "$.materialFamilyId",
      error instanceof Error ? error.message : String(error),
    );
  }
  assertDenseArray(input.gates, "$.gates");
  const gates = input.gates.map((gate, index) => parseGate(gate, index, frame));

  for (let index = 1; index < gates.length; index += 1) {
    const previous = gates[index - 1]!;
    const current = gates[index]!;
    if (compareUtf8(previous.id, current.id) >= 0) {
      throw new RoomBoundaryGatePlanError(
        "$.gates",
        "gate IDs must be unique and sorted by unsigned UTF-8",
      );
    }
  }

  const materializedGates: MaterializedRoomBoundaryGateV1[] = gates.map((gate) => ({
    ...gate,
    thresholdMask: gateThresholdMask(frame, gate),
    approachMask: gateApproachMask(frame, gate),
  }));
  for (let index = 0; index < materializedGates.length; index += 1) {
    for (let other = index + 1; other < materializedGates.length; other += 1) {
      if (
        cellMaskIntersection(
          materializedGates[index]!.thresholdMask,
          materializedGates[other]!.thresholdMask,
        ).spans.length > 0
      ) {
        throw new RoomBoundaryGatePlanError(
          `$.gates[${other}]`,
          `threshold overlaps gate ${JSON.stringify(materializedGates[index]!.id)}`,
        );
      }
    }
  }

  const perimeter = fullPerimeterMask(frame);
  let thresholds = emptyCellMask(frame);
  let approaches = emptyCellMask(frame);
  for (const gate of materializedGates) {
    thresholds = cellMaskUnion(thresholds, gate.thresholdMask);
    approaches = cellMaskUnion(approaches, gate.approachMask);
  }
  const boundary = cellMaskDifference(perimeter, thresholds);
  if (cellMaskIntersection(boundary, approaches).spans.length > 0) {
    throw new RoomBoundaryGatePlanError(
      "$.gates",
      "derived inward approaches must remain clear of the solid perimeter",
    );
  }

  const plan: SealedPerimeterWithGatesPlanV1 = {
    kind: "materialized-sealed-perimeter-with-gates-v1",
    frame: { ...frame },
    materialFamilyId: input.materialFamilyId,
    gates: materializedGates.map((gate) => ({
      ...gate,
      thresholdMask: cloneMask(gate.thresholdMask),
      approachMask: cloneMask(gate.approachMask),
    })),
    fullPerimeterMask: cloneMask(perimeter),
    gateThresholdMask: cloneMask(thresholds),
    boundaryMask: cloneMask(boundary),
    collisionMask: cloneMask(boundary),
    visualMask: cloneMask(boundary),
    approachClearanceMask: cloneMask(approaches),
  };
  for (const mask of [
    plan.fullPerimeterMask,
    plan.gateThresholdMask,
    plan.boundaryMask,
    plan.collisionMask,
    plan.visualMask,
    plan.approachClearanceMask,
    ...plan.gates.flatMap((gate) => [gate.thresholdMask, gate.approachMask]),
  ]) {
    assertCellMaskV1(mask);
  }
  return plan;
}
