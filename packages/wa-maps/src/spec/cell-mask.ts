import { canonicalJsonBytes, framedSha256 } from "./canonical-json.ts";

export type CellMaskCoordinateSpaceV1 = "room" | "prefab-local" | "transformed-prefab-local";

/**
 * The complete semantic coordinate frame of a mask.
 *
 * The frame is deliberately not the minimal bounding rectangle of occupied
 * cells. Empty masks, in particular, retain the full room or prefab identity.
 */
export interface CellMaskFrameV1 {
  coordinateSpace: CellMaskCoordinateSpaceV1;
  frameId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One half-open horizontal run, expressed relative to the complete frame. */
export interface CellSpanV1 {
  rowOffset: number;
  startOffset: number;
  endOffset: number;
}

export interface CellMaskV1 {
  encoding: "row-spans-v1";
  frame: CellMaskFrameV1;
  spans: CellSpanV1[];
}

export interface TilePointV1 {
  x: number;
  y: number;
}

/** A schema or canonical-form error in a `CellMaskV1`. */
export class CellMaskValidationError extends TypeError {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid CellMaskV1 at ${path}: ${message}`);
    this.name = "CellMaskValidationError";
    this.path = path;
  }
}

const MAX_FRAME_DIMENSION = 4_096;
const MAX_FRAME_CELLS = 16_777_216;
const MAX_MASK_SPANS = 100_000;
const MAX_STABLE_ID_BYTES = 160;
const STABLE_ID = /^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/;
const TRANSFORM_IDS = new Set([
  "identity",
  "rotate-90",
  "rotate-180",
  "rotate-270",
  "flip-x",
  "flip-y",
  "flip-diagonal",
  "flip-antidiagonal",
]);

function assertPlainDataObject(
  value: unknown,
  path: string,
  allowedKeys: readonly string[],
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new CellMaskValidationError(path, "must be a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new CellMaskValidationError(path, "must have Object.prototype or a null prototype");
  }

  const allowed = new Set(allowedKeys);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol" || !allowed.has(key)) {
      throw new CellMaskValidationError(
        path,
        typeof key === "symbol" ? "symbol members are not allowed" : `unknown member ${key}`,
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new CellMaskValidationError(`${path}.${key}`, "must be an enumerable data property");
    }
  }

  for (const key of allowedKeys) {
    if (!Object.hasOwn(value, key)) {
      throw new CellMaskValidationError(`${path}.${key}`, "is required");
    }
  }
}

function assertSafeInteger(value: unknown, path: string): asserts value is number {
  if (!Number.isSafeInteger(value)) {
    throw new CellMaskValidationError(path, "must be a safe integer");
  }
}

function assertStableId(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string") {
    throw new CellMaskValidationError(path, "must be a string");
  }
  if (value !== value.normalize("NFC")) {
    throw new CellMaskValidationError(path, "must be NFC-normalized");
  }
  const byteLength = Buffer.byteLength(value, "utf8");
  if (byteLength < 1 || byteLength > MAX_STABLE_ID_BYTES || !STABLE_ID.test(value)) {
    throw new CellMaskValidationError(path, "must be a valid 1..160 byte stable ID");
  }
  if (value.includes("//") || value.split("/").includes("..")) {
    throw new CellMaskValidationError(path, "cannot contain // or a .. path segment");
  }
}

function parseFrame(value: unknown, path: string): CellMaskFrameV1 {
  assertPlainDataObject(value, path, ["coordinateSpace", "frameId", "x", "y", "width", "height"]);

  const coordinateSpace = value.coordinateSpace;
  if (
    coordinateSpace !== "room" &&
    coordinateSpace !== "prefab-local" &&
    coordinateSpace !== "transformed-prefab-local"
  ) {
    throw new CellMaskValidationError(`${path}.coordinateSpace`, "has an unsupported value");
  }
  assertStableId(value.frameId, `${path}.frameId`);
  assertSafeInteger(value.x, `${path}.x`);
  assertSafeInteger(value.y, `${path}.y`);
  assertSafeInteger(value.width, `${path}.width`);
  assertSafeInteger(value.height, `${path}.height`);

  if (value.width < 1 || value.width > MAX_FRAME_DIMENSION) {
    throw new CellMaskValidationError(`${path}.width`, "must be in 1..4096");
  }
  if (value.height < 1 || value.height > MAX_FRAME_DIMENSION) {
    throw new CellMaskValidationError(`${path}.height`, "must be in 1..4096");
  }
  if (value.width * value.height > MAX_FRAME_CELLS) {
    throw new CellMaskValidationError(path, "frame exceeds the 16,777,216-cell limit");
  }
  if (!Number.isSafeInteger(value.x + value.width - 1)) {
    throw new CellMaskValidationError(
      `${path}.x`,
      "frame extends outside safe integer coordinates",
    );
  }
  if (!Number.isSafeInteger(value.y + value.height - 1)) {
    throw new CellMaskValidationError(
      `${path}.y`,
      "frame extends outside safe integer coordinates",
    );
  }

  if (coordinateSpace === "room") {
    if (value.x !== 0 || value.y !== 0) {
      throw new CellMaskValidationError(path, "room frames must begin at (0,0)");
    }
    if (!value.frameId.startsWith("room/") || value.frameId.length === "room/".length) {
      throw new CellMaskValidationError(`${path}.frameId`, "room frame IDs use room/<roomId>");
    }
  } else if (coordinateSpace === "prefab-local") {
    if (!value.frameId.startsWith("prefab/") || value.frameId.length === "prefab/".length) {
      throw new CellMaskValidationError(
        `${path}.frameId`,
        "prefab frame IDs use prefab/<prefabId>",
      );
    }
  } else {
    const marker = "/transform/";
    const markerIndex = value.frameId.lastIndexOf(marker);
    const prefabId = value.frameId.slice("prefab/".length, markerIndex);
    const transform = value.frameId.slice(markerIndex + marker.length);
    if (
      !value.frameId.startsWith("prefab/") ||
      markerIndex <= "prefab/".length ||
      prefabId.includes(marker) ||
      !TRANSFORM_IDS.has(transform)
    ) {
      throw new CellMaskValidationError(
        `${path}.frameId`,
        "transformed frame IDs use prefab/<prefabId>/transform/<supported-transform>",
      );
    }
  }

  return {
    coordinateSpace,
    frameId: value.frameId,
    x: value.x,
    y: value.y,
    width: value.width,
    height: value.height,
  };
}

function parseSpan(value: unknown, index: number, frame: CellMaskFrameV1): CellSpanV1 {
  const path = `$.spans[${index}]`;
  assertPlainDataObject(value, path, ["rowOffset", "startOffset", "endOffset"]);
  assertSafeInteger(value.rowOffset, `${path}.rowOffset`);
  assertSafeInteger(value.startOffset, `${path}.startOffset`);
  assertSafeInteger(value.endOffset, `${path}.endOffset`);

  if (value.rowOffset < 0 || value.rowOffset >= frame.height) {
    throw new CellMaskValidationError(`${path}.rowOffset`, "lies outside the complete frame");
  }
  if (
    value.startOffset < 0 ||
    value.startOffset >= value.endOffset ||
    value.endOffset > frame.width
  ) {
    throw new CellMaskValidationError(
      path,
      "must satisfy 0 <= startOffset < endOffset <= frame.width",
    );
  }

  return {
    rowOffset: value.rowOffset,
    startOffset: value.startOffset,
    endOffset: value.endOffset,
  };
}

function parseDenseArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new CellMaskValidationError(path, "must be a plain array");
  }
  if (value.length > MAX_MASK_SPANS) {
    throw new CellMaskValidationError(path, "cannot contain more than 100,000 entries");
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new CellMaskValidationError(`${path}[${index}]`, "sparse entries are not allowed");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new CellMaskValidationError(
        `${path}[${index}]`,
        "entries must be enumerable data properties",
      );
    }
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new CellMaskValidationError(path, "symbol members are not allowed");
    }
    if (key !== "length") {
      const index = Number(key);
      if (
        !/^(0|[1-9][0-9]*)$/.test(key) ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= value.length
      ) {
        throw new CellMaskValidationError(path, `non-index member ${key} is not allowed`);
      }
    }
  }
  return value;
}

function assertCanonicalSpans(spans: readonly CellSpanV1[]): void {
  for (let index = 1; index < spans.length; index += 1) {
    const previous = spans[index - 1]!;
    const current = spans[index]!;
    const path = `$.spans[${index}]`;

    if (
      current.rowOffset < previous.rowOffset ||
      (current.rowOffset === previous.rowOffset && current.startOffset < previous.startOffset)
    ) {
      throw new CellMaskValidationError(path, "spans must be sorted by (rowOffset,startOffset)");
    }
    if (current.rowOffset === previous.rowOffset) {
      if (current.startOffset < previous.endOffset) {
        throw new CellMaskValidationError(path, "spans on one row cannot overlap");
      }
      if (current.startOffset === previous.endOffset) {
        throw new CellMaskValidationError(path, "adjacent spans must be maximally merged");
      }
    }
  }
}

function parseMask(value: unknown, requireCanonicalSpans: boolean): CellMaskV1 {
  assertPlainDataObject(value, "$", ["encoding", "frame", "spans"]);
  if (value.encoding !== "row-spans-v1") {
    throw new CellMaskValidationError("$.encoding", 'must equal "row-spans-v1"');
  }
  const frame = parseFrame(value.frame, "$.frame");
  const rawSpans = parseDenseArray(value.spans, "$.spans");
  const spans = rawSpans.map((span, index) => parseSpan(span, index, frame));
  if (requireCanonicalSpans) assertCanonicalSpans(spans);
  return { encoding: "row-spans-v1", frame, spans };
}

/** Assert the strict, unique wire representation. */
export function assertCellMaskV1(value: unknown): asserts value is CellMaskV1 {
  parseMask(value, true);
}

export function isCellMaskV1(value: unknown): value is CellMaskV1 {
  try {
    assertCellMaskV1(value);
    return true;
  } catch (error) {
    if (error instanceof CellMaskValidationError) return false;
    throw error;
  }
}

function cellMaskFramesEqualUnchecked(left: CellMaskFrameV1, right: CellMaskFrameV1): boolean {
  return (
    left.coordinateSpace === right.coordinateSpace &&
    left.frameId === right.frameId &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

/**
 * Assert exact semantic-frame equality, including coordinate space, identity,
 * origin, and extent.
 */
export function assertCellMaskFrameEqual(left: CellMaskFrameV1, right: CellMaskFrameV1): void {
  const checkedLeft = parseFrame(left, "$.leftFrame");
  const checkedRight = parseFrame(right, "$.rightFrame");
  if (!cellMaskFramesEqualUnchecked(checkedLeft, checkedRight)) {
    throw new CellMaskValidationError(
      "$.rightFrame",
      "must exactly equal $.leftFrame in coordinate space, identity, origin, and extent",
    );
  }
}

/**
 * Sort and maximally merge otherwise valid spans without shrinking the frame.
 * This is the sole normalization step needed for row-spans-v1 identity.
 */
export function normalizeCellMask(mask: CellMaskV1): CellMaskV1 {
  const parsed = parseMask(mask, false);
  const sorted = parsed.spans
    .map((span) => ({ ...span }))
    .sort(
      (left, right) =>
        left.rowOffset - right.rowOffset ||
        left.startOffset - right.startOffset ||
        left.endOffset - right.endOffset,
    );
  const spans: CellSpanV1[] = [];

  for (const span of sorted) {
    const previous = spans.at(-1);
    if (
      previous != null &&
      previous.rowOffset === span.rowOffset &&
      span.startOffset <= previous.endOffset
    ) {
      previous.endOffset = Math.max(previous.endOffset, span.endOffset);
    } else {
      spans.push({ ...span });
    }
  }

  const normalized: CellMaskV1 = {
    encoding: "row-spans-v1",
    frame: { ...parsed.frame },
    spans,
  };
  assertCellMaskV1(normalized);
  return normalized;
}

/** Build a canonical mask from a complete frame and arbitrary valid spans. */
export function createCellMask(frame: CellMaskFrameV1, spans: readonly CellSpanV1[]): CellMaskV1 {
  return normalizeCellMask({
    encoding: "row-spans-v1",
    frame,
    spans: [...spans],
  });
}

/** Build an empty mask while retaining the complete frame. */
export function emptyCellMask(frame: CellMaskFrameV1): CellMaskV1 {
  return createCellMask(frame, []);
}

/**
 * Build a canonical mask from absolute coordinates in the supplied frame.
 * Duplicate and horizontally adjacent points collapse into maximal spans.
 */
export function cellMaskFromPoints(
  frame: CellMaskFrameV1,
  points: Iterable<TilePointV1>,
): CellMaskV1 {
  const checkedFrame = parseFrame(frame, "$.frame");
  const spans: CellSpanV1[] = [];
  let index = 0;

  for (const point of points) {
    const path = `$.points[${index}]`;
    assertPlainDataObject(point, path, ["x", "y"]);
    assertSafeInteger(point.x, `${path}.x`);
    assertSafeInteger(point.y, `${path}.y`);
    const maxX = checkedFrame.x + checkedFrame.width - 1;
    const maxY = checkedFrame.y + checkedFrame.height - 1;
    if (point.x < checkedFrame.x || point.x > maxX || point.y < checkedFrame.y || point.y > maxY) {
      throw new CellMaskValidationError(path, "point lies outside the complete frame");
    }
    spans.push({
      rowOffset: point.y - checkedFrame.y,
      startOffset: point.x - checkedFrame.x,
      endOffset: point.x - checkedFrame.x + 1,
    });
    index += 1;
  }

  return createCellMask(checkedFrame, spans);
}

/** Compare two validated canonical masks without hashing or expanding cells. */
export function cellMaskEquals(left: CellMaskV1, right: CellMaskV1): boolean {
  const checkedLeft = parseMask(left, true);
  const checkedRight = parseMask(right, true);
  if (!cellMaskFramesEqualUnchecked(checkedLeft.frame, checkedRight.frame)) return false;
  if (checkedLeft.spans.length !== checkedRight.spans.length) return false;

  return checkedLeft.spans.every((leftSpan, index) => {
    const rightSpan = checkedRight.spans[index]!;
    return (
      leftSpan.rowOffset === rightSpan.rowOffset &&
      leftSpan.startOffset === rightSpan.startOffset &&
      leftSpan.endOffset === rightSpan.endOffset
    );
  });
}

function appendCanonicalSpan(spans: CellSpanV1[], span: CellSpanV1, resultPath: string): void {
  const previous = spans.at(-1);
  if (
    previous != null &&
    previous.rowOffset === span.rowOffset &&
    span.startOffset <= previous.endOffset
  ) {
    previous.endOffset = Math.max(previous.endOffset, span.endOffset);
    return;
  }
  if (spans.length >= MAX_MASK_SPANS) {
    throw new CellMaskValidationError(resultPath, "result cannot contain more than 100,000 spans");
  }
  spans.push({ ...span });
}

/**
 * Finalize spans produced by the internal algebra without re-sorting them.
 *
 * Algebra helpers only append validated, frame-bounded spans in canonical
 * order. Re-running the public normalizer here would needlessly turn every
 * intermediate result into an O(n log n) operation. The strict assertion keeps
 * this trust boundary checked while the copies prevent output/input aliasing.
 */
function finalizeCanonicalResult(frame: CellMaskFrameV1, spans: readonly CellSpanV1[]): CellMaskV1 {
  const result: CellMaskV1 = {
    encoding: "row-spans-v1",
    frame: { ...frame },
    spans: spans.map((span) => ({ ...span })),
  };
  assertCellMaskV1(result);
  return result;
}

function compareSpanOrder(left: CellSpanV1, right: CellSpanV1): number {
  return (
    left.rowOffset - right.rowOffset ||
    left.startOffset - right.startOffset ||
    left.endOffset - right.endOffset
  );
}

interface CellMaskSpanCursor {
  maskIndex: number;
  spanIndex: number;
  span: CellSpanV1;
}

function compareSpanCursors(left: CellMaskSpanCursor, right: CellMaskSpanCursor): number {
  return (
    compareSpanOrder(left.span, right.span) ||
    left.maskIndex - right.maskIndex ||
    left.spanIndex - right.spanIndex
  );
}

function pushSpanCursor(heap: CellMaskSpanCursor[], cursor: CellMaskSpanCursor): void {
  heap.push(cursor);
  let index = heap.length - 1;
  while (index > 0) {
    const parentIndex = Math.floor((index - 1) / 2);
    const parent = heap[parentIndex]!;
    if (compareSpanCursors(parent, cursor) <= 0) break;
    heap[index] = parent;
    index = parentIndex;
  }
  heap[index] = cursor;
}

function popSpanCursor(heap: CellMaskSpanCursor[]): CellMaskSpanCursor {
  const first = heap[0]!;
  const last = heap.pop()!;
  if (heap.length === 0) return first;

  let index = 0;
  while (true) {
    const leftIndex = index * 2 + 1;
    if (leftIndex >= heap.length) break;
    const rightIndex = leftIndex + 1;
    let childIndex = leftIndex;
    if (rightIndex < heap.length && compareSpanCursors(heap[rightIndex]!, heap[leftIndex]!) < 0) {
      childIndex = rightIndex;
    }
    if (compareSpanCursors(last, heap[childIndex]!) <= 0) break;
    heap[index] = heap[childIndex]!;
    index = childIndex;
  }
  heap[index] = last;

  return first;
}

/**
 * Return the union of one or more masks in exactly the same semantic frame.
 * Inputs and the result use canonical row spans throughout.
 */
export function cellMaskUnion(first: CellMaskV1, ...masks: readonly CellMaskV1[]): CellMaskV1 {
  const checkedMasks = [parseMask(first, true)];
  for (const mask of masks) {
    const checkedMask = parseMask(mask, true);
    assertCellMaskFrameEqual(checkedMasks[0]!.frame, checkedMask.frame);
    checkedMasks.push(checkedMask);
  }

  const heap: CellMaskSpanCursor[] = [];
  for (let maskIndex = 0; maskIndex < checkedMasks.length; maskIndex += 1) {
    const span = checkedMasks[maskIndex]!.spans[0];
    if (span != null) pushSpanCursor(heap, { maskIndex, spanIndex: 0, span });
  }

  const spans: CellSpanV1[] = [];
  while (heap.length > 0) {
    const cursor = popSpanCursor(heap);
    appendCanonicalSpan(spans, cursor.span, "$.union");
    const spanIndex = cursor.spanIndex + 1;
    const span = checkedMasks[cursor.maskIndex]!.spans[spanIndex];
    if (span != null) {
      pushSpanCursor(heap, { maskIndex: cursor.maskIndex, spanIndex, span });
    }
  }

  return finalizeCanonicalResult(checkedMasks[0]!.frame, spans);
}

function intersectTwoCellMasks(left: CellMaskV1, right: CellMaskV1): CellMaskV1 {
  const spans: CellSpanV1[] = [];
  let leftIndex = 0;
  let rightIndex = 0;

  while (leftIndex < left.spans.length && rightIndex < right.spans.length) {
    const leftSpan = left.spans[leftIndex]!;
    const rightSpan = right.spans[rightIndex]!;

    if (leftSpan.rowOffset < rightSpan.rowOffset) {
      leftIndex += 1;
      continue;
    }
    if (rightSpan.rowOffset < leftSpan.rowOffset) {
      rightIndex += 1;
      continue;
    }

    const startOffset = Math.max(leftSpan.startOffset, rightSpan.startOffset);
    const endOffset = Math.min(leftSpan.endOffset, rightSpan.endOffset);
    if (startOffset < endOffset) {
      appendCanonicalSpan(
        spans,
        { rowOffset: leftSpan.rowOffset, startOffset, endOffset },
        "$.intersection",
      );
    }

    if (leftSpan.endOffset <= rightSpan.endOffset) leftIndex += 1;
    if (rightSpan.endOffset <= leftSpan.endOffset) rightIndex += 1;
  }

  return finalizeCanonicalResult(left.frame, spans);
}

/**
 * Return the intersection of one or more masks in exactly the same semantic
 * frame.
 */
export function cellMaskIntersection(
  first: CellMaskV1,
  ...masks: readonly CellMaskV1[]
): CellMaskV1 {
  let result = parseMask(first, true);
  for (const mask of masks) {
    const checkedMask = parseMask(mask, true);
    assertCellMaskFrameEqual(result.frame, checkedMask.frame);
    result = intersectTwoCellMasks(result, checkedMask);
  }
  return result;
}

function subtractCellMask(left: CellMaskV1, right: CellMaskV1): CellMaskV1 {
  const spans: CellSpanV1[] = [];
  let rightIndex = 0;

  for (const leftSpan of left.spans) {
    while (rightIndex < right.spans.length) {
      const rightSpan = right.spans[rightIndex]!;
      if (
        rightSpan.rowOffset < leftSpan.rowOffset ||
        (rightSpan.rowOffset === leftSpan.rowOffset && rightSpan.endOffset <= leftSpan.startOffset)
      ) {
        rightIndex += 1;
      } else {
        break;
      }
    }

    let cursor = leftSpan.startOffset;
    let scanIndex = rightIndex;
    while (scanIndex < right.spans.length) {
      const rightSpan = right.spans[scanIndex]!;
      if (rightSpan.rowOffset > leftSpan.rowOffset || rightSpan.startOffset >= leftSpan.endOffset) {
        break;
      }
      if (rightSpan.rowOffset < leftSpan.rowOffset) {
        scanIndex += 1;
        continue;
      }

      if (cursor < rightSpan.startOffset) {
        appendCanonicalSpan(
          spans,
          {
            rowOffset: leftSpan.rowOffset,
            startOffset: cursor,
            endOffset: Math.min(rightSpan.startOffset, leftSpan.endOffset),
          },
          "$.difference",
        );
      }
      cursor = Math.max(cursor, rightSpan.endOffset);
      if (cursor >= leftSpan.endOffset) break;
      scanIndex += 1;
    }

    if (cursor < leftSpan.endOffset) {
      appendCanonicalSpan(
        spans,
        {
          rowOffset: leftSpan.rowOffset,
          startOffset: cursor,
          endOffset: leftSpan.endOffset,
        },
        "$.difference",
      );
    }
  }

  return finalizeCanonicalResult(left.frame, spans);
}

/**
 * Subtract one or more masks from a minuend in exactly the same semantic frame.
 */
export function cellMaskDifference(
  minuend: CellMaskV1,
  ...subtrahends: readonly CellMaskV1[]
): CellMaskV1 {
  let result = parseMask(minuend, true);
  for (const subtrahend of subtrahends) {
    const checkedSubtrahend = parseMask(subtrahend, true);
    assertCellMaskFrameEqual(result.frame, checkedSubtrahend.frame);
    result = subtractCellMask(result, checkedSubtrahend);
  }
  return result;
}

function translatedCoordinate(origin: number, local: number, path: string): number {
  const translated = origin + local;
  if (!Number.isSafeInteger(translated)) {
    throw new CellMaskValidationError(path, "projection exceeds safe integer coordinates");
  }
  return translated;
}

/**
 * Project occupied cells from prefab-local semantic coordinates into a room.
 *
 * The placement origin is the room coordinate corresponding to prefab-local
 * `(0,0)`: `room coordinate = placement origin + local coordinate`. The local
 * frame's x/y are therefore preserved rather than subtracted. Every occupied
 * source cell must project inside the supplied complete room frame.
 */
export function projectCellMaskToRoomFrame(
  localMask: CellMaskV1,
  roomFrame: CellMaskFrameV1,
  origin: TilePointV1,
): CellMaskV1 {
  const checkedLocalMask = parseMask(localMask, true);
  const checkedRoomFrame = parseFrame(roomFrame, "$.roomFrame");
  if (
    checkedLocalMask.frame.coordinateSpace !== "prefab-local" &&
    checkedLocalMask.frame.coordinateSpace !== "transformed-prefab-local"
  ) {
    throw new CellMaskValidationError(
      "$.localMask.frame.coordinateSpace",
      "must be prefab-local or transformed-prefab-local",
    );
  }
  if (checkedRoomFrame.coordinateSpace !== "room") {
    throw new CellMaskValidationError("$.roomFrame.coordinateSpace", "must be room");
  }

  assertPlainDataObject(origin, "$.origin", ["x", "y"]);
  assertSafeInteger(origin.x, "$.origin.x");
  assertSafeInteger(origin.y, "$.origin.y");

  const roomMaxX = checkedRoomFrame.x + checkedRoomFrame.width - 1;
  const roomMaxY = checkedRoomFrame.y + checkedRoomFrame.height - 1;
  const spans: CellSpanV1[] = [];
  for (let index = 0; index < checkedLocalMask.spans.length; index += 1) {
    const span = checkedLocalMask.spans[index]!;
    const localY = checkedLocalMask.frame.y + span.rowOffset;
    const localStartX = checkedLocalMask.frame.x + span.startOffset;
    const localEndX = checkedLocalMask.frame.x + span.endOffset - 1;
    const projectedY = translatedCoordinate(origin.y, localY, `$.localMask.spans[${index}]`);
    const projectedStartX = translatedCoordinate(
      origin.x,
      localStartX,
      `$.localMask.spans[${index}]`,
    );
    const projectedEndX = translatedCoordinate(origin.x, localEndX, `$.localMask.spans[${index}]`);

    if (
      projectedY < checkedRoomFrame.y ||
      projectedY > roomMaxY ||
      projectedStartX < checkedRoomFrame.x ||
      projectedEndX > roomMaxX
    ) {
      throw new CellMaskValidationError(
        `$.localMask.spans[${index}]`,
        "projected cells lie outside the supplied room frame",
      );
    }

    appendCanonicalSpan(
      spans,
      {
        rowOffset: projectedY - checkedRoomFrame.y,
        startOffset: projectedStartX - checkedRoomFrame.x,
        endOffset: projectedEndX - checkedRoomFrame.x + 1,
      },
      "$.projection",
    );
  }

  return finalizeCanonicalResult(checkedRoomFrame, spans);
}

/** Return the represented cell count without expanding spans. */
export function cellMaskCellCount(mask: CellMaskV1): number {
  assertCellMaskV1(mask);
  return mask.spans.reduce((total, span) => total + span.endOffset - span.startOffset, 0);
}

/** Test an absolute tile coordinate against a canonical mask. */
export function cellMaskContains(mask: CellMaskV1, point: TilePointV1): boolean {
  assertCellMaskV1(mask);
  assertPlainDataObject(point, "$.point", ["x", "y"]);
  assertSafeInteger(point.x, "$.point.x");
  assertSafeInteger(point.y, "$.point.y");
  const rowOffset = point.y - mask.frame.y;
  const columnOffset = point.x - mask.frame.x;
  if (
    rowOffset < 0 ||
    rowOffset >= mask.frame.height ||
    columnOffset < 0 ||
    columnOffset >= mask.frame.width
  ) {
    return false;
  }
  return mask.spans.some(
    (span) =>
      span.rowOffset === rowOffset &&
      span.startOffset <= columnOffset &&
      columnOffset < span.endOffset,
  );
}

/** Framed digest of the strict canonical mask representation. */
export function cellMaskSha256(mask: CellMaskV1): string {
  assertCellMaskV1(mask);
  return framedSha256("dystopia/cell-mask/row-spans/v1", canonicalJsonBytes(mask));
}
