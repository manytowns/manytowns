import { PROPS } from "../../packs/prop-prefabs.ts";
import type { Prefab } from "../builder.ts";
import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  cellMaskCellCount,
  cellMaskFromPoints,
  cellMaskIntersection,
  cellMaskUnion,
  createCellMask,
  emptyCellMask,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "./cell-mask.ts";
import type { PlacementInstanceRefV1, StableIdV1, TilePointV1 } from "./schema-types.ts";

/**
 * Exterior dressing is deliberately local to one independently derived,
 * pre-route authority. Five tiles is large enough for a compact work group,
 * while preventing the cluster contract from becoming a map-wide scatter
 * escape hatch.
 */
export const ANCHORED_SITE_PROP_CLUSTER_MAX_DISTANCE_TILES_V1 = 5 as const;

interface SitePropClusterAnchorBaseV1 {
  point: TilePointV1;
  maximumDistanceTiles: typeof ANCHORED_SITE_PROP_CLUSTER_MAX_DISTANCE_TILES_V1;
}

export interface StructuralPlacementSitePropAnchorV1 extends SitePropClusterAnchorBaseV1 {
  kind: "structural-placement-proximity-v1";
  placement: PlacementInstanceRefV1;
}

export interface StructuralWallSitePropAnchorV1 extends SitePropClusterAnchorBaseV1 {
  kind: "structural-wall-render-v1";
  placement: PlacementInstanceRefV1;
  sourceComponentId: "wall";
}

export interface PlacementPortSitePropAnchorV1 extends SitePropClusterAnchorBaseV1 {
  kind: "placement-port-proximity-v1";
  placement: PlacementInstanceRefV1;
  localPortId: StableIdV1;
  part: "threshold" | "approach";
}

export interface HydrologyEdgeSitePropAnchorV1 extends SitePropClusterAnchorBaseV1 {
  kind: "hydrology-edge-v1";
  hydrologyId: StableIdV1;
}

export interface ElevationEdgeSitePropAnchorV1 extends SitePropClusterAnchorBaseV1 {
  kind: "elevation-edge-v1";
  elevationId: StableIdV1;
}

export type AnchoredSitePropClusterAnchorV1 =
  | StructuralPlacementSitePropAnchorV1
  | StructuralWallSitePropAnchorV1
  | PlacementPortSitePropAnchorV1
  | HydrologyEdgeSitePropAnchorV1
  | ElevationEdgeSitePropAnchorV1;

export interface SitePropPlacementSourceV1 {
  id: StableIdV1;
  propKey: string;
  /** Horizontal offset from the cluster anchor point. */
  dx: number;
  /** Bottom-row (stamp yBase) offset from the cluster anchor point. */
  dy: number;
}

export interface AnchoredSitePropClusterV1 {
  kind: "anchored-site-prop-cluster-v1";
  id: StableIdV1;
  anchor: AnchoredSitePropClusterAnchorV1;
  placements: SitePropPlacementSourceV1[];
}

type MaterializedAnchorV1<T extends AnchoredSitePropClusterAnchorV1> = T & {
  authorityMask: CellMaskV1;
};

export type MaterializedAnchoredSitePropClusterAnchorV1 =
  | MaterializedAnchorV1<StructuralPlacementSitePropAnchorV1>
  | MaterializedAnchorV1<StructuralWallSitePropAnchorV1>
  | MaterializedAnchorV1<PlacementPortSitePropAnchorV1>
  | MaterializedAnchorV1<HydrologyEdgeSitePropAnchorV1>
  | MaterializedAnchorV1<ElevationEdgeSitePropAnchorV1>;

export interface MaterializedSitePropPlacementV1 extends SitePropPlacementSourceV1 {
  kind: "materialized-site-prop-placement-v1";
  clusterId: StableIdV1;
  /** Absolute room coordinate derived from anchor.point.x + dx. */
  x: number;
  /** Absolute stamp baseline derived from anchor.point.y + dy. */
  yBase: number;
  collisionMask: CellMaskV1;
  visualMask: CellMaskV1;
}

export interface MaterializedAnchoredSitePropClusterV1 {
  kind: "materialized-anchored-site-prop-cluster-v1";
  id: StableIdV1;
  anchor: MaterializedAnchoredSitePropClusterAnchorV1;
  placements: MaterializedSitePropPlacementV1[];
  collisionMask: CellMaskV1;
  visualMask: CellMaskV1;
}

export interface SitePropPlacementMasksV1 {
  collisionMask: CellMaskV1;
  visualMask: CellMaskV1;
}

export class SitePropPlacementGeometryError extends TypeError {}

function assertPrefabGeometry(prefab: Prefab, propKey: string): void {
  const values = [
    prefab.x,
    prefab.y,
    prefab.w,
    prefab.h,
    prefab.footprintRows,
    prefab.footprint?.x ?? 0,
    prefab.footprint?.w ?? prefab.w,
  ];
  if (values.some((value) => !Number.isSafeInteger(value))) {
    throw new SitePropPlacementGeometryError(
      `site prop ${JSON.stringify(propKey)} has unsafe prefab geometry`,
    );
  }
  const footprintX = prefab.footprint?.x ?? 0;
  const footprintWidth = prefab.footprint?.w ?? prefab.w;
  if (
    prefab.x < 0 ||
    prefab.y < 0 ||
    prefab.w < 1 ||
    prefab.h < 1 ||
    prefab.footprintRows < 0 ||
    prefab.footprintRows > prefab.h ||
    footprintX < 0 ||
    footprintWidth < 1 ||
    footprintX + footprintWidth > prefab.w
  ) {
    throw new SitePropPlacementGeometryError(
      `site prop ${JSON.stringify(propKey)} has invalid prefab geometry`,
    );
  }
}

function maskPoints(mask: CellMaskV1): TilePointV1[] {
  return mask.spans.flatMap((span) => {
    const y = mask.frame.y + span.rowOffset;
    return Array.from(
      { length: span.endOffset - span.startOffset },
      (_, offset): TilePointV1 => ({
        x: mask.frame.x + span.startOffset + offset,
        y,
      }),
    );
  });
}

function pointKey(point: TilePointV1): string {
  return `${point.x},${point.y}`;
}

function maskContainsPoint(mask: CellMaskV1, point: TilePointV1): boolean {
  const rowOffset = point.y - mask.frame.y;
  const columnOffset = point.x - mask.frame.x;
  return mask.spans.some(
    (span) =>
      span.rowOffset === rowOffset &&
      span.startOffset <= columnOffset &&
      columnOffset < span.endOffset,
  );
}

/**
 * Derive the cardinal inside edge of a materialized environmental authority.
 * The result remains in the same room frame and is independently replayable
 * from the hydrology/elevation source mask.
 */
export function deriveSitePropAuthorityEdgeMaskV1(mask: CellMaskV1): CellMaskV1 {
  assertCellMaskV1(mask);
  const cells = new Set(maskPoints(mask).map(pointKey));
  return cellMaskFromPoints(
    mask.frame,
    maskPoints(mask).filter(
      ({ x, y }) =>
        !cells.has(`${x - 1},${y}`) ||
        !cells.has(`${x + 1},${y}`) ||
        !cells.has(`${x},${y - 1}`) ||
        !cells.has(`${x},${y + 1}`),
    ),
  );
}

/**
 * Derive renderer-neutral room authority from the exact runtime prefab.
 *
 * The full sprite rectangle is visual authority. Collision follows
 * `stampPrefab`'s runtime-effective footprint: wall mounts never collide;
 * every other currently supported exterior class contributes its positive
 * footprint.
 */
export function deriveSitePropPlacementMasksV1(
  frame: CellMaskFrameV1,
  placement: { propKey: string; x: number; yBase: number },
): SitePropPlacementMasksV1 {
  const prefab = PROPS[placement.propKey];
  if (!prefab) {
    throw new SitePropPlacementGeometryError(
      `references unknown prop ${JSON.stringify(placement.propKey)}`,
    );
  }
  assertPrefabGeometry(prefab, placement.propKey);
  if (!Number.isSafeInteger(placement.x) || !Number.isSafeInteger(placement.yBase)) {
    throw new SitePropPlacementGeometryError("x and yBase must be safe integer room coordinates");
  }

  const visualTop = placement.yBase - prefab.h + 1;
  const visualRight = placement.x + prefab.w;
  const frameRight = frame.x + frame.width;
  const frameBottom = frame.y + frame.height;
  if (
    !Number.isSafeInteger(visualTop) ||
    !Number.isSafeInteger(visualRight) ||
    !Number.isSafeInteger(frameRight) ||
    !Number.isSafeInteger(frameBottom)
  ) {
    throw new SitePropPlacementGeometryError("sprite extent must use safe integer coordinates");
  }
  if (
    placement.x < frame.x ||
    visualTop < frame.y ||
    visualRight > frameRight ||
    placement.yBase >= frameBottom
  ) {
    throw new SitePropPlacementGeometryError("full sprite extent must lie inside the room frame");
  }

  const visualMask = createCellMask(
    frame,
    Array.from({ length: prefab.h }, (_, row) => ({
      rowOffset: visualTop + row - frame.y,
      startOffset: placement.x - frame.x,
      endOffset: visualRight - frame.x,
    })),
  );
  if (prefab.class === "wall-mount" || prefab.footprintRows === 0) {
    return { collisionMask: emptyCellMask(frame), visualMask };
  }

  const footprintX = placement.x + (prefab.footprint?.x ?? 0);
  const footprintWidth = prefab.footprint?.w ?? prefab.w;
  const footprintTop = placement.yBase - prefab.footprintRows + 1;
  const footprintRight = footprintX + footprintWidth;
  if (
    !Number.isSafeInteger(footprintX) ||
    !Number.isSafeInteger(footprintTop) ||
    !Number.isSafeInteger(footprintRight)
  ) {
    throw new SitePropPlacementGeometryError("collision footprint must use safe coordinates");
  }
  const collisionMask = createCellMask(
    frame,
    Array.from({ length: prefab.footprintRows }, (_, row) => ({
      rowOffset: footprintTop + row - frame.y,
      startOffset: footprintX - frame.x,
      endOffset: footprintRight - frame.x,
    })),
  );
  return { collisionMask, visualMask };
}

function assertSupportedExteriorClass(
  placement: SitePropPlacementSourceV1,
  anchor: AnchoredSitePropClusterAnchorV1,
  visualMask: CellMaskV1,
  authorityMask: CellMaskV1,
): void {
  const prefab = PROPS[placement.propKey]!;
  const prefabClass = prefab.class ?? "prop";
  if (
    prefabClass !== "prop" &&
    prefabClass !== "vehicle" &&
    prefabClass !== "flora" &&
    prefabClass !== "wall-mount"
  ) {
    throw new SitePropPlacementGeometryError(
      `site prop ${JSON.stringify(placement.propKey)} uses unsupported exterior class ${JSON.stringify(prefabClass)}`,
    );
  }
  if (prefabClass !== "wall-mount") return;
  if (anchor.kind !== "structural-wall-render-v1") {
    throw new SitePropPlacementGeometryError(
      `wall-mount site prop ${JSON.stringify(placement.propKey)} requires a structural-wall-render-v1 anchor`,
    );
  }
  if (cellMaskCellCount(cellMaskIntersection(visualMask, authorityMask)) === 0) {
    throw new SitePropPlacementGeometryError(
      `wall-mount site prop ${JSON.stringify(placement.propKey)} must intersect its named structural wall render authority`,
    );
  }
}

function assertEnvelopeWithinAnchorRadius(
  placement: SitePropPlacementSourceV1,
  anchor: AnchoredSitePropClusterAnchorV1,
  masks: SitePropPlacementMasksV1,
): void {
  for (const point of maskPoints(cellMaskUnion(masks.visualMask, masks.collisionMask))) {
    const distance = Math.max(
      Math.abs(point.x - anchor.point.x),
      Math.abs(point.y - anchor.point.y),
    );
    if (distance > ANCHORED_SITE_PROP_CLUSTER_MAX_DISTANCE_TILES_V1) {
      throw new SitePropPlacementGeometryError(
        `site prop ${JSON.stringify(placement.id)} exceeds the ${ANCHORED_SITE_PROP_CLUSTER_MAX_DISTANCE_TILES_V1}-tile Chebyshev cluster radius`,
      );
    }
  }
}

/**
 * Close one authored exterior cluster over a caller-resolved pre-route
 * authority. Callers own authority lookup; this function owns exact prefab
 * geometry, class support, radius, wall-host, overlap, and provenance.
 */
export function materializeAnchoredSitePropClusterV1(
  frame: CellMaskFrameV1,
  cluster: AnchoredSitePropClusterV1,
  authorityMask: CellMaskV1,
): MaterializedAnchoredSitePropClusterV1 {
  assertCellMaskV1(authorityMask);
  assertCellMaskFrameEqual(authorityMask.frame, frame);
  if (
    cluster.anchor.maximumDistanceTiles !==
    ANCHORED_SITE_PROP_CLUSTER_MAX_DISTANCE_TILES_V1
  ) {
    throw new SitePropPlacementGeometryError(
      `maximumDistanceTiles must equal ${ANCHORED_SITE_PROP_CLUSTER_MAX_DISTANCE_TILES_V1}`,
    );
  }
  if (
    !Number.isSafeInteger(cluster.anchor.point.x) ||
    !Number.isSafeInteger(cluster.anchor.point.y)
  ) {
    throw new SitePropPlacementGeometryError("anchor point must use safe integer room coordinates");
  }
  if (cellMaskCellCount(authorityMask) === 0) {
    throw new SitePropPlacementGeometryError("named anchor authority must not be empty");
  }
  if (!maskContainsPoint(authorityMask, cluster.anchor.point)) {
    throw new SitePropPlacementGeometryError(
      "anchor point must lie on its independently derived named authority mask",
    );
  }
  if (cluster.placements.length === 0) {
    throw new SitePropPlacementGeometryError("anchored site-prop cluster must not be empty");
  }

  const priorVisualMasks: Array<{ id: string; mask: CellMaskV1 }> = [];
  const placements = cluster.placements.map<MaterializedSitePropPlacementV1>((placement) => {
    if (!Number.isSafeInteger(placement.dx) || !Number.isSafeInteger(placement.dy)) {
      throw new SitePropPlacementGeometryError(
        `site prop ${JSON.stringify(placement.id)} dx and dy must be safe integers`,
      );
    }
    const x = cluster.anchor.point.x + placement.dx;
    const yBase = cluster.anchor.point.y + placement.dy;
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(yBase)) {
      throw new SitePropPlacementGeometryError(
        `site prop ${JSON.stringify(placement.id)} anchor-relative coordinates overflow safe integers`,
      );
    }
    const masks = deriveSitePropPlacementMasksV1(frame, {
      propKey: placement.propKey,
      x,
      yBase,
    });
    assertSupportedExteriorClass(placement, cluster.anchor, masks.visualMask, authorityMask);
    assertEnvelopeWithinAnchorRadius(placement, cluster.anchor, masks);
    for (const prior of priorVisualMasks) {
      if (cellMaskCellCount(cellMaskIntersection(masks.visualMask, prior.mask)) !== 0) {
        throw new SitePropPlacementGeometryError(
          `full sprite extent for ${JSON.stringify(placement.id)} must not overlap site prop ${JSON.stringify(prior.id)}`,
        );
      }
    }
    priorVisualMasks.push({ id: placement.id, mask: masks.visualMask });
    return {
      kind: "materialized-site-prop-placement-v1",
      clusterId: cluster.id,
      id: placement.id,
      propKey: placement.propKey,
      dx: placement.dx,
      dy: placement.dy,
      x,
      yBase,
      collisionMask: masks.collisionMask,
      visualMask: masks.visualMask,
    };
  });
  return {
    kind: "materialized-anchored-site-prop-cluster-v1",
    id: cluster.id,
    anchor: {
      ...structuredClone(cluster.anchor),
      authorityMask: structuredClone(authorityMask),
    },
    placements,
    collisionMask: cellMaskUnion(
      placements[0]!.collisionMask,
      ...placements.slice(1).map((placement) => placement.collisionMask),
    ),
    visualMask: cellMaskUnion(
      placements[0]!.visualMask,
      ...placements.slice(1).map((placement) => placement.visualMask),
    ),
  };
}
