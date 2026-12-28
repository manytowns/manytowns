import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
  type CellSpanV1,
  type TilePointV1,
} from "./cell-mask.ts";
import type { CornerVertexMaskV1 } from "./schema-types.ts";

/**
 * Hard ceiling on caller-selected breadth-first-search state visits.
 *
 * The caller must still select an explicit, usually much smaller, budget for
 * each route. This ceiling prevents an accidentally unbounded materialization.
 */
export const MAX_ROUTE_PLANNER_STATE_BUDGET_V1 = 1_048_576;

export interface RoutePlannerBudgetRequestV1 {
  id: string;
  widthTiles: number;
}

/**
 * Preflight the exact containing-footprint state count for every route and the
 * bounded room-wide aggregate before any planner allocates search state.
 */
export function preflightRoutePlannerStateBudgetsV1(
  frame: Pick<CellMaskFrameV1, "width" | "height">,
  routes: readonly RoutePlannerBudgetRequestV1[],
): ReadonlyMap<string, number> {
  const budgets = new Map<string, number>();
  let aggregateBudget = 0;
  for (const route of routes) {
    const stateColumns = frame.width - route.widthTiles + 1;
    const stateRows = frame.height - route.widthTiles + 1;
    const stateBudget = stateColumns * stateRows;
    if (
      route.id.length < 1 ||
      budgets.has(route.id) ||
      !Number.isSafeInteger(stateColumns) ||
      !Number.isSafeInteger(stateRows) ||
      stateColumns < 1 ||
      stateRows < 1 ||
      !Number.isSafeInteger(stateBudget) ||
      stateBudget < 1
    ) {
      throw new TypeError(`route ${JSON.stringify(route.id)} has an invalid planner state space`);
    }
    if (stateBudget > MAX_ROUTE_PLANNER_STATE_BUDGET_V1 - aggregateBudget) {
      throw new TypeError(
        `routes require more than the room-wide ${MAX_ROUTE_PLANNER_STATE_BUDGET_V1.toLocaleString("en-US")} state planner budget`,
      );
    }
    aggregateBudget += stateBudget;
    budgets.set(route.id, stateBudget);
  }
  return budgets;
}

/** The stable tie-break order used while expanding one breadth-first-search state. */
export const ROUTE_PLANNER_NEIGHBOR_ORDER_V1 = ["north", "east", "south", "west"] as const;

const MAX_CELL_MASK_SPANS = 100_000;
const MAX_CORNER_VERTEX_POINTS = 100_000;

type RoutePlannerNeighborDirectionV1 = (typeof ROUTE_PLANNER_NEIGHBOR_ORDER_V1)[number];

const NEIGHBOR_STEP: Record<
  RoutePlannerNeighborDirectionV1,
  Readonly<{ dx: number; dy: number }>
> = {
  north: { dx: 0, dy: -1 },
  east: { dx: 1, dy: 0 },
  south: { dx: 0, dy: 1 },
  west: { dx: -1, dy: 0 },
};

export type RoutePlannerErrorCodeV1 =
  | "invalid-frame"
  | "invalid-mask"
  | "frame-mismatch"
  | "invalid-width"
  | "invalid-state-budget"
  | "empty-terminal"
  | "terminal-too-large"
  | "terminal-blocked"
  | "terminal-footprint-budget-exceeded"
  | "terminal-unplaceable"
  | "state-budget-exceeded"
  | "no-route"
  | "result-too-complex"
  | "unsupported-coordinate-space";

/** A deterministic validation or search failure from the route planner. */
export class RoutePlannerError extends Error {
  readonly code: RoutePlannerErrorCodeV1;
  readonly path: string;

  constructor(code: RoutePlannerErrorCodeV1, path: string, message: string) {
    super(`Ground route planner ${code} at ${path}: ${message}`);
    this.name = "RoutePlannerError";
    this.code = code;
    this.path = path;
  }
}

export interface OrthogonalCorridorPlannerInputV1 {
  frame: CellMaskFrameV1;
  startTerminalMask: CellMaskV1;
  targetTerminalMask: CellMaskV1;
  collisionMask: CellMaskV1;
  widthTiles: number;
  /**
   * Maximum number of distinct walkable footprint states admitted to the BFS.
   *
   * Initial source states count toward the same limit.
   */
  stateBudget: number;
}

export interface OrthogonalCorridorPlanV1 {
  /** Canonical union of every fixed-width footprint along the chosen state path. */
  routeMask: CellMaskV1;
  /** Absolute top-left tile coordinate of each footprint, in traversal order. */
  footprintTopLeftPath: TilePointV1[];
  /** Number of distinct footprint states admitted before the target was found. */
  visitedStateCount: number;
}

interface TerminalBoundsV1 {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface CollisionRowsV1 {
  rows: CellSpanV1[][];
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertPlannerFrame(frame: CellMaskFrameV1): void {
  try {
    emptyCellMask(frame);
  } catch (error) {
    throw new RoutePlannerError("invalid-frame", "input.frame", errorDetail(error));
  }
}

function assertPlannerMask(mask: CellMaskV1, frame: CellMaskFrameV1, path: string): void {
  try {
    assertCellMaskV1(mask);
  } catch (error) {
    throw new RoutePlannerError("invalid-mask", path, errorDetail(error));
  }
  try {
    assertCellMaskFrameEqual(frame, mask.frame);
  } catch (error) {
    throw new RoutePlannerError(
      "frame-mismatch",
      `${path}.frame`,
      "must exactly equal input.frame",
    );
  }
}

function masksIntersect(left: CellMaskV1, right: CellMaskV1): boolean {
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
    if (leftSpan.startOffset < rightSpan.endOffset && rightSpan.startOffset < leftSpan.endOffset) {
      return true;
    }
    if (leftSpan.endOffset <= rightSpan.startOffset) leftIndex += 1;
    else rightIndex += 1;
  }

  return false;
}

function terminalBounds(mask: CellMaskV1, path: string): TerminalBoundsV1 {
  if (mask.spans.length === 0) {
    throw new RoutePlannerError("empty-terminal", path, "must contain at least one cell");
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const span of mask.spans) {
    minX = Math.min(minX, mask.frame.x + span.startOffset);
    maxX = Math.max(maxX, mask.frame.x + span.endOffset - 1);
    const y = mask.frame.y + span.rowOffset;
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }

  return { minX, minY, maxX, maxY };
}

function collisionRows(mask: CellMaskV1): CollisionRowsV1 {
  const rows = Array.from({ length: mask.frame.height }, () => [] as CellSpanV1[]);
  for (const span of mask.spans) rows[span.rowOffset]!.push(span);
  return { rows };
}

function rowIntersectsRange(
  spans: readonly CellSpanV1[],
  startOffset: number,
  endOffset: number,
): boolean {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (spans[middle]!.endOffset <= startOffset) low = middle + 1;
    else high = middle;
  }
  return low < spans.length && spans[low]!.startOffset < endOffset;
}

function footprintIntersectsCollision(
  topX: number,
  topY: number,
  widthTiles: number,
  frame: CellMaskFrameV1,
  collision: CollisionRowsV1,
): boolean {
  const startOffset = topX - frame.x;
  const endOffset = startOffset + widthTiles;
  const topRowOffset = topY - frame.y;

  for (let rowOffset = topRowOffset; rowOffset < topRowOffset + widthTiles; rowOffset += 1) {
    if (rowIntersectsRange(collision.rows[rowOffset]!, startOffset, endOffset)) return true;
  }
  return false;
}

function encodeState(
  topX: number,
  topY: number,
  frame: CellMaskFrameV1,
  stateColumns: number,
): number {
  return (topY - frame.y) * stateColumns + topX - frame.x;
}

function decodeState(state: number, frame: CellMaskFrameV1, stateColumns: number): TilePointV1 {
  return {
    x: frame.x + (state % stateColumns),
    y: frame.y + Math.floor(state / stateColumns),
  };
}

function terminalFootprintStates(
  mask: CellMaskV1,
  maskPath: string,
  widthTiles: number,
  frame: CellMaskFrameV1,
  stateColumns: number,
  collision: CollisionRowsV1,
): number[] {
  const bounds = terminalBounds(mask, maskPath);
  const terminalWidth = bounds.maxX - bounds.minX + 1;
  const terminalHeight = bounds.maxY - bounds.minY + 1;
  if (terminalWidth > widthTiles || terminalHeight > widthTiles) {
    throw new RoutePlannerError(
      "terminal-too-large",
      maskPath,
      `its ${terminalWidth}x${terminalHeight} bounding box does not fit a ${widthTiles}x${widthTiles} footprint`,
    );
  }

  const minimumTopX = Math.max(frame.x, bounds.maxX - widthTiles + 1);
  const maximumTopX = Math.min(bounds.minX, frame.x + frame.width - widthTiles);
  const minimumTopY = Math.max(frame.y, bounds.maxY - widthTiles + 1);
  const maximumTopY = Math.min(bounds.minY, frame.y + frame.height - widthTiles);
  const candidateCount = (maximumTopX - minimumTopX + 1) * (maximumTopY - minimumTopY + 1);
  if (candidateCount > MAX_ROUTE_PLANNER_STATE_BUDGET_V1) {
    throw new RoutePlannerError(
      "terminal-footprint-budget-exceeded",
      maskPath,
      `${candidateCount.toLocaleString("en-US")} containing footprints exceed the ${MAX_ROUTE_PLANNER_STATE_BUDGET_V1.toLocaleString("en-US")} preprocessing ceiling`,
    );
  }

  const states: number[] = [];
  for (let topY = minimumTopY; topY <= maximumTopY; topY += 1) {
    for (let topX = minimumTopX; topX <= maximumTopX; topX += 1) {
      if (footprintIntersectsCollision(topX, topY, widthTiles, frame, collision)) {
        continue;
      }
      states.push(encodeState(topX, topY, frame, stateColumns));
    }
  }
  if (states.length === 0) {
    throw new RoutePlannerError(
      "terminal-unplaceable",
      maskPath,
      `no collision-free ${widthTiles}x${widthTiles} footprint contains the terminal`,
    );
  }
  return states;
}

function reconstructPath(
  targetState: number,
  parents: ReadonlyMap<number, number>,
  frame: CellMaskFrameV1,
  stateColumns: number,
): TilePointV1[] {
  const reversed: TilePointV1[] = [];
  let state = targetState;
  while (state !== -1) {
    reversed.push(decodeState(state, frame, stateColumns));
    const parent = parents.get(state);
    if (parent == null) {
      throw new Error("route planner invariant: every admitted state has a parent marker");
    }
    state = parent;
  }
  reversed.reverse();
  return reversed;
}

function routeMaskFromFootprintPath(
  frame: CellMaskFrameV1,
  path: readonly TilePointV1[],
  widthTiles: number,
): CellMaskV1 {
  const occupied = new Uint8Array(frame.width * frame.height);
  const mark = (x: number, y: number): void => {
    occupied[(y - frame.y) * frame.width + x - frame.x] = 1;
  };

  const first = path[0];
  if (first == null) {
    throw new Error("route planner invariant: a successful route path cannot be empty");
  }
  for (let y = first.y; y < first.y + widthTiles; y += 1) {
    for (let x = first.x; x < first.x + widthTiles; x += 1) mark(x, y);
  }

  for (let index = 1; index < path.length; index += 1) {
    const previous = path[index - 1]!;
    const current = path[index]!;
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    if (Math.abs(dx) + Math.abs(dy) !== 1) {
      throw new Error("route planner invariant: consecutive footprint states must be orthogonal");
    }

    if (dy === -1) {
      for (let x = current.x; x < current.x + widthTiles; x += 1) mark(x, current.y);
    } else if (dy === 1) {
      const y = current.y + widthTiles - 1;
      for (let x = current.x; x < current.x + widthTiles; x += 1) mark(x, y);
    } else if (dx === -1) {
      for (let y = current.y; y < current.y + widthTiles; y += 1) mark(current.x, y);
    } else {
      const x = current.x + widthTiles - 1;
      for (let y = current.y; y < current.y + widthTiles; y += 1) mark(x, y);
    }
  }

  const spans: CellSpanV1[] = [];
  for (let rowOffset = 0; rowOffset < frame.height; rowOffset += 1) {
    let columnOffset = 0;
    while (columnOffset < frame.width) {
      if (occupied[rowOffset * frame.width + columnOffset] === 0) {
        columnOffset += 1;
        continue;
      }
      const startOffset = columnOffset;
      do {
        columnOffset += 1;
      } while (
        columnOffset < frame.width &&
        occupied[rowOffset * frame.width + columnOffset] === 1
      );
      if (spans.length >= MAX_CELL_MASK_SPANS) {
        throw new RoutePlannerError(
          "result-too-complex",
          "result.routeMask.spans",
          `cannot exceed ${MAX_CELL_MASK_SPANS.toLocaleString("en-US")} canonical spans`,
        );
      }
      spans.push({ rowOffset, startOffset, endOffset: columnOffset });
    }
  }
  return createCellMask(frame, spans);
}

/**
 * Plan one deterministic, collision-free orthogonal corridor.
 *
 * A search state is the top-left coordinate of a `widthTiles` square. Start
 * and target state sets contain every collision-free square that fully
 * contains the corresponding terminal mask. The route mask is the union of
 * those squares along the first shortest path selected by canonical source
 * ordering and `ROUTE_PLANNER_NEIGHBOR_ORDER_V1`.
 */
export function planOrthogonalCorridorV1(
  input: OrthogonalCorridorPlannerInputV1,
): OrthogonalCorridorPlanV1 {
  assertPlannerFrame(input.frame);
  assertPlannerMask(input.startTerminalMask, input.frame, "input.startTerminalMask");
  assertPlannerMask(input.targetTerminalMask, input.frame, "input.targetTerminalMask");
  assertPlannerMask(input.collisionMask, input.frame, "input.collisionMask");

  if (
    !Number.isSafeInteger(input.widthTiles) ||
    input.widthTiles < 1 ||
    input.widthTiles > input.frame.width ||
    input.widthTiles > input.frame.height
  ) {
    throw new RoutePlannerError(
      "invalid-width",
      "input.widthTiles",
      `must be a safe integer in 1..${Math.min(input.frame.width, input.frame.height)}`,
    );
  }
  if (
    !Number.isSafeInteger(input.stateBudget) ||
    input.stateBudget < 1 ||
    input.stateBudget > MAX_ROUTE_PLANNER_STATE_BUDGET_V1
  ) {
    throw new RoutePlannerError(
      "invalid-state-budget",
      "input.stateBudget",
      `must be a safe integer in 1..${MAX_ROUTE_PLANNER_STATE_BUDGET_V1.toLocaleString("en-US")}`,
    );
  }

  if (masksIntersect(input.startTerminalMask, input.collisionMask)) {
    throw new RoutePlannerError(
      "terminal-blocked",
      "input.startTerminalMask",
      "must not overlap input.collisionMask",
    );
  }
  if (masksIntersect(input.targetTerminalMask, input.collisionMask)) {
    throw new RoutePlannerError(
      "terminal-blocked",
      "input.targetTerminalMask",
      "must not overlap input.collisionMask",
    );
  }

  const widthTiles = input.widthTiles;
  const stateColumns = input.frame.width - widthTiles + 1;
  const stateRows = input.frame.height - widthTiles + 1;
  const collision = collisionRows(input.collisionMask);
  const sourceStates = terminalFootprintStates(
    input.startTerminalMask,
    "input.startTerminalMask",
    widthTiles,
    input.frame,
    stateColumns,
    collision,
  );
  const targetStates = terminalFootprintStates(
    input.targetTerminalMask,
    "input.targetTerminalMask",
    widthTiles,
    input.frame,
    stateColumns,
    collision,
  );
  if (sourceStates.length > input.stateBudget) {
    throw new RoutePlannerError(
      "state-budget-exceeded",
      "input.stateBudget",
      `${sourceStates.length.toLocaleString("en-US")} initial source states exceed the budget of ${input.stateBudget.toLocaleString("en-US")}`,
    );
  }

  const targetStateSet = new Set(targetStates);
  const parents = new Map<number, number>();
  const queue = new Int32Array(input.stateBudget);
  let queueHead = 0;
  let queueTail = 0;
  for (const sourceState of sourceStates) {
    parents.set(sourceState, -1);
    queue[queueTail] = sourceState;
    queueTail += 1;
  }

  const directTarget = sourceStates.find((state) => targetStateSet.has(state));
  if (directTarget != null) {
    const footprintTopLeftPath = reconstructPath(directTarget, parents, input.frame, stateColumns);
    return {
      routeMask: routeMaskFromFootprintPath(input.frame, footprintTopLeftPath, widthTiles),
      footprintTopLeftPath,
      visitedStateCount: parents.size,
    };
  }

  while (queueHead < queueTail) {
    const currentState = queue[queueHead]!;
    queueHead += 1;
    const current = decodeState(currentState, input.frame, stateColumns);

    for (const direction of ROUTE_PLANNER_NEIGHBOR_ORDER_V1) {
      const step = NEIGHBOR_STEP[direction];
      const nextX = current.x + step.dx;
      const nextY = current.y + step.dy;
      const columnOffset = nextX - input.frame.x;
      const rowOffset = nextY - input.frame.y;
      if (
        columnOffset < 0 ||
        columnOffset >= stateColumns ||
        rowOffset < 0 ||
        rowOffset >= stateRows
      ) {
        continue;
      }

      const nextState = encodeState(nextX, nextY, input.frame, stateColumns);
      if (
        parents.has(nextState) ||
        footprintIntersectsCollision(nextX, nextY, widthTiles, input.frame, collision)
      ) {
        continue;
      }
      if (parents.size >= input.stateBudget) {
        throw new RoutePlannerError(
          "state-budget-exceeded",
          "input.stateBudget",
          `search requires more than ${input.stateBudget.toLocaleString("en-US")} distinct footprint states`,
        );
      }

      parents.set(nextState, currentState);
      queue[queueTail] = nextState;
      queueTail += 1;
      if (targetStateSet.has(nextState)) {
        const footprintTopLeftPath = reconstructPath(nextState, parents, input.frame, stateColumns);
        return {
          routeMask: routeMaskFromFootprintPath(input.frame, footprintTopLeftPath, widthTiles),
          footprintTopLeftPath,
          visitedStateCount: parents.size,
        };
      }
    }
  }

  throw new RoutePlannerError(
    "no-route",
    "input",
    "no collision-free orthogonal footprint path connects the two terminals",
  );
}

/**
 * Derive the sole canonical ground-surface corner geometry from a route mask.
 *
 * Each occupied cell contributes its four vertices. The returned points are
 * de-duplicated and sorted by `(y,x)` by construction.
 */
export function cornerVertexMaskFromCellMaskV1(mask: CellMaskV1): CornerVertexMaskV1 {
  try {
    assertCellMaskV1(mask);
  } catch (error) {
    throw new RoutePlannerError("invalid-mask", "mask", errorDetail(error));
  }
  if (mask.frame.coordinateSpace !== "room") {
    throw new RoutePlannerError(
      "unsupported-coordinate-space",
      "mask.frame.coordinateSpace",
      'must equal "room" for room corner-vertex geometry',
    );
  }

  const cornerWidth = mask.frame.width + 1;
  const cornerHeight = mask.frame.height + 1;
  const included = new Uint8Array(cornerWidth * cornerHeight);
  for (const span of mask.spans) {
    for (let columnOffset = span.startOffset; columnOffset <= span.endOffset; columnOffset += 1) {
      included[span.rowOffset * cornerWidth + columnOffset] = 1;
      included[(span.rowOffset + 1) * cornerWidth + columnOffset] = 1;
    }
  }

  const points: TilePointV1[] = [];
  for (let y = 0; y < cornerHeight; y += 1) {
    for (let x = 0; x < cornerWidth; x += 1) {
      if (included[y * cornerWidth + x] === 0) continue;
      if (points.length >= MAX_CORNER_VERTEX_POINTS) {
        throw new RoutePlannerError(
          "result-too-complex",
          "result.points",
          `cannot exceed ${MAX_CORNER_VERTEX_POINTS.toLocaleString("en-US")} corner vertices`,
        );
      }
      points.push({ x, y });
    }
  }

  return {
    frameId: mask.frame.frameId,
    roomWidth: mask.frame.width,
    roomHeight: mask.frame.height,
    points,
  };
}
