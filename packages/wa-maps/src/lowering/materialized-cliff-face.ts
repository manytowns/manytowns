import { cellHash } from "../autotile.ts";
import { RoomBuilder, type MesaKit } from "../builder.ts";
import type { TilesetPack } from "../pack.ts";
import { MAX_CLIFF_FACE_ROWS_V1 } from "../spec/elevation-planner.ts";
import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  cellMaskEquals,
  cellMaskUnion,
  createCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "../spec/cell-mask.ts";
import type { MaterializedCliffFaceProjectionV1 } from "../spec/schema-types.ts";

/**
 * Fully resolved paint-only cliff face. `localIds` is frame-sized so the
 * semantic write mask remains the sole authority for layer mutation.
 */
export interface MaterializedCliffFacePaintPlanV1 {
  band: "paths";
  frame: CellMaskFrameV1;
  packName: string;
  localIds: number[];
  writeMask: CellMaskV1;
}

function assertPackLocalId(pack: TilesetPack, localId: number, role: string): void {
  if (!Number.isSafeInteger(localId) || localId < 0 || localId >= pack.tileCount) {
    throw new RangeError(
      `cliff face ${role} resolves outside pack ${JSON.stringify(pack.name)} at local tile ${localId}`,
    );
  }
  if (pack.collides.includes(localId)) {
    throw new TypeError(
      `cliff face ${role} resolves through colliding art tile ${localId} in pack ${JSON.stringify(pack.name)}`,
    );
  }
}

/**
 * Resolve one rectangular cliff treatment before builder mutation.
 *
 * Legacy v1 maps only its in-band face. The v2 reference model maps the complete
 * rectangular top and disjoint south-hanging face through the reviewed MesaKit
 * rim/top/lip/strata/base roles, exactly matching `stampPlateau` without giving
 * this renderer any collision authority.
 */
export function planMaterializedCliffFaceV1(input: {
  frame: CellMaskFrameV1;
  projection: MaterializedCliffFaceProjectionV1;
  pack: TilesetPack;
  kit: MesaKit;
}): MaterializedCliffFacePaintPlanV1 {
  const { frame, projection, pack, kit } = input;
  if (frame.coordinateSpace !== "room" || frame.x !== 0 || frame.y !== 0) {
    throw new TypeError("materialized cliff faces require a room frame at origin (0,0)");
  }
  if (
    !Number.isSafeInteger(projection.rowCount) ||
    projection.rowCount < 2 ||
    projection.rowCount > MAX_CLIFF_FACE_ROWS_V1
  ) {
    throw new TypeError(
      `materialized cliff face must contain 2..${MAX_CLIFF_FACE_ROWS_V1} rows`,
    );
  }
  switch (projection.kind) {
    case "south-facing-cliff-v1":
      if (projection.placement !== "in-band") {
        throw new TypeError("materialized cliff face kind and placement must agree");
      }
      break;
    case "south-hanging-cliff-v2":
      if (projection.placement !== "below-top") {
        throw new TypeError("materialized cliff face kind and placement must agree");
      }
      break;
    default:
      throw new TypeError(
        `unknown materialized cliff face kind ${JSON.stringify((projection as { kind?: unknown }).kind)}`,
      );
  }
  assertCellMaskV1(projection.mask);
  assertCellMaskFrameEqual(projection.mask.frame, frame);
  if (projection.mask.spans.length !== projection.rowCount) {
    throw new TypeError("materialized cliff face mask must contain exactly rowCount rows");
  }
  const first = projection.mask.spans[0]!;
  if (first.endOffset - first.startOffset < 2) {
    throw new TypeError("materialized cliff face mask must be at least two columns wide");
  }
  for (let row = 0; row < projection.mask.spans.length; row += 1) {
    const span = projection.mask.spans[row]!;
    if (
      span.rowOffset !== first.rowOffset + row ||
      span.startOffset !== first.startOffset ||
      span.endOffset !== first.endOffset
    ) {
      throw new TypeError("materialized cliff face mask must be one solid rectangle");
    }
  }
  if (kit.pack !== pack.name) {
    throw new TypeError(
      `cliff face kit requires pack ${JSON.stringify(kit.pack)}, received ${JSON.stringify(pack.name)}`,
    );
  }
  if (kit.top.cols.length === 0) {
    throw new TypeError("cliff face kit must provide at least one fill column");
  }
  if (projection.rowCount > 2 && kit.face.strata.length === 0) {
    throw new TypeError("cliff faces taller than two rows need at least one strata role");
  }

  const localIds = new Array<number>(frame.width * frame.height).fill(-1);
  const put = (x: number, y: number, sheetColumn: number, sheetRow: number, role: string): void => {
    const localId = sheetRow * pack.columns + sheetColumn;
    assertPackLocalId(pack, localId, role);
    localIds[(y - frame.y) * frame.width + (x - frame.x)] = localId;
  };
  const width = first.endOffset - first.startOffset;

  if (projection.kind === "south-hanging-cliff-v2") {
    for (const mask of [
      projection.topMask,
      projection.northRimMask,
      projection.sideEdgeMask,
    ]) {
      assertCellMaskV1(mask);
      assertCellMaskFrameEqual(mask.frame, frame);
    }
    if (
      kit.rim.fill.length === 0 ||
      kit.top.rows.length === 0 ||
      kit.top.cols.length === 0
    ) {
      throw new TypeError("south-hanging plateau kit must provide rim and top fill variants");
    }
    const topFirst = projection.topMask.spans[0]!;
    const topWidth = topFirst.endOffset - topFirst.startOffset;
    const topHeight = projection.topMask.spans.length;
    if (
      topWidth !== width ||
      topFirst.startOffset !== first.startOffset ||
      topFirst.endOffset !== first.endOffset ||
      topHeight < 2
    ) {
      throw new TypeError(
        "south-hanging plateau top must align with the face and be at least two rows deep",
      );
    }
    for (let row = 0; row < topHeight; row += 1) {
      const span = projection.topMask.spans[row]!;
      if (
        span.rowOffset !== topFirst.rowOffset + row ||
        span.startOffset !== topFirst.startOffset ||
        span.endOffset !== topFirst.endOffset
      ) {
        throw new TypeError("south-hanging plateau top must be one solid rectangle");
      }
    }
    if (first.rowOffset !== topFirst.rowOffset + topHeight) {
      throw new TypeError("south-hanging plateau face must begin immediately below the top");
    }

    const expectedNorthRim = createCellMask(frame, [
      {
        rowOffset: topFirst.rowOffset,
        startOffset: topFirst.startOffset,
        endOffset: topFirst.endOffset,
      },
    ]);
    const expectedSideEdges = createCellMask(
      frame,
      Array.from({ length: topHeight - 1 }, (_, row) => [
        {
          rowOffset: topFirst.rowOffset + row + 1,
          startOffset: topFirst.startOffset,
          endOffset: topFirst.startOffset + 1,
        },
        {
          rowOffset: topFirst.rowOffset + row + 1,
          startOffset: topFirst.endOffset - 1,
          endOffset: topFirst.endOffset,
        },
      ]).flat(),
    );
    if (
      !cellMaskEquals(projection.northRimMask, expectedNorthRim) ||
      !cellMaskEquals(projection.sideEdgeMask, expectedSideEdges)
    ) {
      throw new TypeError("south-hanging plateau collision-role masks must exactly match its top");
    }

    const topX = frame.x + topFirst.startOffset;
    const topY = frame.y + topFirst.rowOffset;
    for (let column = 0; column < topWidth; column += 1) {
      const sheetColumn =
        column === 0
          ? kit.rim.w
          : column === topWidth - 1
            ? kit.rim.e
            : kit.rim.fill[cellHash(topX + column, topY) % kit.rim.fill.length]!;
      put(topX + column, topY, sheetColumn, kit.rim.row, `north rim column ${column}`);
    }
    for (let row = 1; row < topHeight; row += 1) {
      const y = topY + row;
      for (let column = 0; column < topWidth; column += 1) {
        const x = topX + column;
        const sheetRow = kit.top.rows[cellHash(x, y) % kit.top.rows.length]!;
        const sheetColumn =
          column === 0
            ? kit.top.w
            : column === topWidth - 1
              ? kit.top.e
              : kit.top.cols[cellHash(y, x) % kit.top.cols.length]!;
        put(x, y, sheetColumn, sheetRow, `plateau top row ${row}, column ${column}`);
      }
    }
  }

  for (let row = 0; row < projection.rowCount; row += 1) {
    const sheetRow =
      row === 0
        ? kit.face.lip
        : row === projection.rowCount - 1
          ? kit.face.base
          : kit.face.strata[(row - 1) % kit.face.strata.length]!;
    const y = frame.y + first.rowOffset + row;
    for (let column = 0; column < width; column += 1) {
      const x = frame.x + first.startOffset + column;
      const sheetColumn =
        column === 0
          ? kit.top.w
          : column === width - 1
            ? kit.top.e
            : kit.top.cols[cellHash(y, x) % kit.top.cols.length]!;
      put(x, y, sheetColumn, sheetRow, `face row ${row}, column ${column}`);
    }
  }

  return {
    band: "paths",
    frame: structuredClone(frame),
    packName: pack.name,
    localIds,
    writeMask:
      projection.kind === "south-hanging-cliff-v2"
        ? cellMaskUnion(projection.topMask, projection.mask)
        : structuredClone(projection.mask),
  };
}

/** Paint a preflighted cliff face without adding, clearing, or deriving collision. */
export function paintMaterializedCliffFaceV1(
  room: RoomBuilder,
  plan: MaterializedCliffFacePaintPlanV1,
): void {
  const gids = plan.localIds.map((localId) =>
    localId === -1 ? 0 : room.gid(plan.packName, localId),
  );
  const layer = room.layer(plan.band);
  for (const span of plan.writeMask.spans) {
    const y = plan.writeMask.frame.y + span.rowOffset;
    for (
      let x = plan.writeMask.frame.x + span.startOffset;
      x < plan.writeMask.frame.x + span.endOffset;
      x += 1
    ) {
      const index = (y - plan.frame.y) * plan.frame.width + (x - plan.frame.x);
      layer.set(x, y, gids[index]!);
    }
  }
}
