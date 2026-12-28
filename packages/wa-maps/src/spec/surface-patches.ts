import {
  assertCellMaskV1,
  type CellMaskFrameV1,
} from "./cell-mask.ts";
import type {
  CornerVertexMaskV1,
  MaterializedGroundCornerSurfacePatchV1,
} from "./schema-types.ts";
import {
  ContractValidationError,
  assertStableId,
  compareUtf8,
  validateCornerVertexMask,
} from "./validate-inputs.ts";

const MAX_SURFACE_PATCHES = 10_000;
const MAX_ROOM_CORNER_VERTICES = 100_000;
const MAX_AUTHORED_POINT_VISITS = 250_000;

export interface ComposedGroundSurfaceV1 {
  /** Corner-grid width. This is one greater than the room's cell width. */
  width: number;
  /** Corner-grid height. This is one greater than the room's cell height. */
  height: number;
  /** Material-family IDs in row-major corner-vertex order. */
  materialFamilyIds: string[];
}

/** A closed-contract or composition error in the first ground-surface slice. */
export class SurfacePatchValidationError extends TypeError {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid ground surface patches at ${path}: ${message}`);
    this.name = "SurfacePatchValidationError";
    this.path = path;
  }
}

interface GroundSurfaceAnalysis {
  width: number;
  height: number;
  materialFamilyIds: string[];
}

function assertPlainObject(
  value: unknown,
  path: string,
  allowedKeys: readonly string[],
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SurfacePatchValidationError(path, "must be a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new SurfacePatchValidationError(
      path,
      "must have Object.prototype or a null prototype",
    );
  }

  const allowed = new Set(allowedKeys);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol" || !allowed.has(key)) {
      throw new SurfacePatchValidationError(
        path,
        typeof key === "symbol" ? "symbol members are not allowed" : `unknown member ${key}`,
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new SurfacePatchValidationError(`${path}.${key}`, "must be an enumerable data property");
    }
  }
  for (const key of allowedKeys) {
    if (!Object.hasOwn(value, key)) {
      throw new SurfacePatchValidationError(`${path}.${key}`, "is required");
    }
  }
}

function assertPlainDenseArray(value: unknown, path: string, maximum: number): asserts value is unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new SurfacePatchValidationError(path, "must be a plain array");
  }
  if (value.length > maximum) {
    throw new SurfacePatchValidationError(path, `cannot contain more than ${maximum.toLocaleString("en-US")} entries`);
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new SurfacePatchValidationError(`${path}[${index}]`, "sparse entries are not allowed");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new SurfacePatchValidationError(
        `${path}[${index}]`,
        "entries must be enumerable data properties",
      );
    }
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new SurfacePatchValidationError(path, "symbol members are not allowed");
    }
    if (key !== "length") {
      const index = Number(key);
      if (
        !/^(0|[1-9][0-9]*)$/.test(key) ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= value.length
      ) {
        throw new SurfacePatchValidationError(path, `non-index member ${key} is not allowed`);
      }
    }
  }
}

function validationDetail(error: ContractValidationError): string {
  const prefix = `${error.path}: `;
  return error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
}

function assertStableSurfaceId(value: unknown, path: string): asserts value is string {
  try {
    assertStableId(value, path);
  } catch (error) {
    if (error instanceof ContractValidationError) {
      throw new SurfacePatchValidationError(error.path, validationDetail(error));
    }
    throw error;
  }
}

function assertRoomFrame(frame: CellMaskFrameV1, path: string): void {
  try {
    assertCellMaskV1({ encoding: "row-spans-v1", frame, spans: [] });
  } catch (error) {
    throw new SurfacePatchValidationError(
      `${path}.frame`,
      error instanceof Error ? error.message : String(error),
    );
  }
  if (frame.coordinateSpace !== "room") {
    throw new SurfacePatchValidationError(
      `${path}.frame.coordinateSpace`,
      'must equal "room"',
    );
  }
}

function assertCornerVertices(
  value: unknown,
  frame: CellMaskFrameV1,
  path: string,
  budget: { authoredPointVisits: number },
): asserts value is CornerVertexMaskV1 {
  assertPlainObject(value, path, ["frameId", "roomWidth", "roomHeight", "points"]);
  if (Array.isArray(value.points)) {
    budget.authoredPointVisits += value.points.length;
    if (budget.authoredPointVisits > MAX_AUTHORED_POINT_VISITS) {
      throw new SurfacePatchValidationError(
        `${path}.points`,
        `one surface stack cannot exceed ${MAX_AUTHORED_POINT_VISITS.toLocaleString("en-US")} authored point visits`,
      );
    }
  }
  assertPlainDenseArray(value.points, `${path}.points`, MAX_ROOM_CORNER_VERTICES);
  for (let index = 0; index < value.points.length; index += 1) {
    assertPlainObject(value.points[index], `${path}.points[${index}]`, ["x", "y"]);
  }

  try {
    validateCornerVertexMask(value as unknown as CornerVertexMaskV1);
  } catch (error) {
    if (error instanceof ContractValidationError) {
      const suffix = error.path.startsWith("vertices")
        ? error.path.slice("vertices".length)
        : `.${error.path}`;
      throw new SurfacePatchValidationError(`${path}${suffix}`, validationDetail(error));
    }
    throw new SurfacePatchValidationError(
      path,
      error instanceof Error ? error.message : String(error),
    );
  }

  if (value.frameId !== frame.frameId) {
    throw new SurfacePatchValidationError(
      `${path}.frameId`,
      `must equal room frameId ${JSON.stringify(frame.frameId)}`,
    );
  }
  if (value.roomWidth !== frame.width) {
    throw new SurfacePatchValidationError(
      `${path}.roomWidth`,
      `must equal room width ${frame.width}`,
    );
  }
  if (value.roomHeight !== frame.height) {
    throw new SurfacePatchValidationError(
      `${path}.roomHeight`,
      `must equal room height ${frame.height}`,
    );
  }
}

function analyzeGroundSurfacePatches(
  patches: readonly MaterializedGroundCornerSurfacePatchV1[],
  frame: CellMaskFrameV1,
  path: string,
): GroundSurfaceAnalysis {
  assertRoomFrame(frame, path);
  assertPlainDenseArray(patches, path, MAX_SURFACE_PATCHES);

  const width = frame.width + 1;
  const height = frame.height + 1;
  const cornerVertexCount = width * height;
  if (patches.length === 0) {
    return { width, height, materialFamilyIds: [] };
  }
  if (cornerVertexCount > MAX_ROOM_CORNER_VERTICES) {
    throw new SurfacePatchValidationError(
      `${path}.frame`,
      `room corner grid cannot exceed ${MAX_ROOM_CORNER_VERTICES.toLocaleString("en-US")} vertices`,
    );
  }

  const materialFamilyIds = new Array<string>(cornerVertexCount);
  const priorities = new Array<number | undefined>(cornerVertexCount);
  const seenPriorities = new Array<Map<number, string> | undefined>(cornerVertexCount);
  const pointBudget = { authoredPointVisits: 0 };

  for (let patchIndex = 0; patchIndex < patches.length; patchIndex += 1) {
    const patch = patches[patchIndex]!;
    const patchPath = `${path}[${patchIndex}]`;
    assertPlainObject(patch, patchPath, [
      "id",
      "band",
      "materialFamilyId",
      "geometry",
      "priority",
    ]);
    assertStableSurfaceId(patch.id, `${patchPath}.id`);
    if (patchIndex > 0 && compareUtf8(patches[patchIndex - 1]!.id, patch.id) >= 0) {
      throw new SurfacePatchValidationError(
        path,
        "patch IDs must be unique and sorted by unsigned UTF-8 bytes",
      );
    }
    if (patch.band !== "ground") {
      throw new SurfacePatchValidationError(`${patchPath}.band`, 'must equal "ground"');
    }
    assertStableSurfaceId(patch.materialFamilyId, `${patchPath}.materialFamilyId`);
    if (!Number.isSafeInteger(patch.priority)) {
      throw new SurfacePatchValidationError(
        `${patchPath}.priority`,
        "must be a JavaScript safe integer",
      );
    }
    assertPlainObject(patch.geometry, `${patchPath}.geometry`, ["kind", "vertices"]);
    if (patch.geometry.kind !== "corner-vertex-mask") {
      throw new SurfacePatchValidationError(
        `${patchPath}.geometry.kind`,
        'must equal "corner-vertex-mask" in the first terrain slice',
      );
    }
    assertCornerVertices(
      patch.geometry.vertices,
      frame,
      `${patchPath}.geometry.vertices`,
      pointBudget,
    );

    for (const point of patch.geometry.vertices.points) {
      const vertexIndex = point.y * width + point.x;
      const prioritiesAtVertex =
        seenPriorities[vertexIndex] ?? (seenPriorities[vertexIndex] = new Map<number, string>());
      const equalPriorityOwner = prioritiesAtVertex.get(patch.priority);
      if (equalPriorityOwner !== undefined) {
        throw new SurfacePatchValidationError(
          `${patchPath}.geometry.vertices.points`,
          `overlaps ${JSON.stringify(equalPriorityOwner)} at (${point.x},${point.y}) with equal priority ${patch.priority}`,
        );
      }
      prioritiesAtVertex.set(patch.priority, patch.id);

      const currentPriority = priorities[vertexIndex];
      if (currentPriority === undefined || patch.priority > currentPriority) {
        priorities[vertexIndex] = patch.priority;
        materialFamilyIds[vertexIndex] = patch.materialFamilyId;
      }
    }
  }

  for (let vertexIndex = 0; vertexIndex < cornerVertexCount; vertexIndex += 1) {
    if (priorities[vertexIndex] === undefined) {
      const x = vertexIndex % width;
      const y = Math.floor(vertexIndex / width);
      throw new SurfacePatchValidationError(
        path,
        `nonempty patch sets must cover every room corner vertex; first uncovered vertex is (${x},${y})`,
      );
    }
  }

  return { width, height, materialFamilyIds };
}

/**
 * Validate the closed first terrain slice. Empty input means that no terrain
 * composition is requested; any nonempty input must deterministically cover
 * the complete room corner grid.
 */
export function validateGroundSurfacePatchesV1(
  patches: readonly MaterializedGroundCornerSurfacePatchV1[],
  frame: CellMaskFrameV1,
  path = "$.surfacePatches",
): void {
  analyzeGroundSurfacePatches(patches, frame, path);
}

/** Resolve a valid first-slice patch stack into one row-major corner grid. */
export function composeGroundSurfacePatchesV1(
  patches: readonly MaterializedGroundCornerSurfacePatchV1[],
  frame: CellMaskFrameV1,
): ComposedGroundSurfaceV1 {
  return analyzeGroundSurfacePatches(patches, frame, "$.surfacePatches");
}
