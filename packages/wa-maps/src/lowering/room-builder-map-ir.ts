import { posix } from "node:path";
import { RoomBuilder, type MesaKit, type Prefab } from "../builder.ts";
import type { TilesetPack } from "../pack.ts";
import { paintMaterializedRectShell, type WangMaterial } from "../rooms/interior.ts";
import type { WallKit } from "../rooms/wall-kits.ts";
import type { MapIRRenderContributionV1, MapIRV1 } from "../spec/map-ir.ts";
import {
  cellMaskEquals,
  cellMaskFromPoints,
  cellMaskUnion,
  createCellMask,
  type CellMaskV1,
} from "../spec/cell-mask.ts";
import type { TmjMap, TmjTileLayer } from "../tmj.ts";
import {
  areaProps,
  buildWam,
  type AreaSpec,
  type WamEntityCollection,
  type WamFile,
} from "../wam.ts";
import { compareUtf8 } from "../spec/validate-inputs.ts";
import { assertFirstSliceMapIRSemantics } from "../spec/validate-map-ir.ts";
import { deriveSouthAdjacentSiblingSolidWallMaskV1 } from "../spec/wall-face-projection.ts";
import { composeGroundSurfacePatchesV1 } from "../spec/surface-patches.ts";
import { resolveLpcWallBank, type LpcCompositeWallBinding } from "../interiors/lpc-wall-bank.ts";
import {
  paintLpcCompositeWalls,
  paintMaterializedLpcRectShell,
} from "../interiors/lpc-wall-paint.ts";
import { cellKey, planLpcWalls, type LpcWallPlan } from "../interiors/lpc-wall-plan.ts";
import { PROPS } from "../../packs/prop-prefabs.ts";
import { applyFurnishings, type FurnishPlan } from "../furnish/planner.ts";
import {
  paintMaterializedCornerSurfaceV1,
  planMaterializedCornerSurfaceV1,
  type MaterializedCornerSurfacePaintPlanV1,
} from "./materialized-corner-surface.ts";
import {
  paintMaterializedCliffFaceV1,
  planMaterializedCliffFaceV1,
  type MaterializedCliffFacePaintPlanV1,
} from "./materialized-cliff-face.ts";
import {
  paintMaterializedEdgeBoundaryV1,
  planMaterializedEdgeBoundaryV1,
  type MaterializedEdgeBoundaryBindingV1,
  type MaterializedEdgeBoundaryPaintPlanV1,
} from "./materialized-edge-boundary.ts";
import {
  paintMaterializedStaticExteriorV1,
  paintMaterializedStaticExteriorSetV1,
  planMaterializedStaticExteriorV1,
  planMaterializedStaticExteriorSetV1,
  type MaterializedStaticExteriorBindingV1,
  type MaterializedStaticExteriorPaintPlanV1,
  type MaterializedStaticExteriorSetPaintPlanV1,
} from "../exteriors/materialized-static-exterior.ts";

export interface CliffCompositeBindingV1 {
  surface: WangMaterial;
  face: MesaKit;
}

export type BackendMaterialBindingV1 =
  | { kind: "corner-wang"; material: WangMaterial }
  | { kind: "wall-kit"; wall: WallKit }
  | { kind: "lpc-composite-wall"; composite: LpcCompositeWallBinding }
  | { kind: "cliff-composite"; composite: CliffCompositeBindingV1 }
  | { kind: "edge-wang-boundary"; boundary: MaterializedEdgeBoundaryBindingV1 }
  | { kind: "static-exterior"; exterior: MaterializedStaticExteriorBindingV1 };

/** Wall-capable bindings a structural shell contribution may resolve to. */
type WallBackendBindingV1 = Extract<
  BackendMaterialBindingV1,
  { kind: "wall-kit" | "lpc-composite-wall" }
>;

export interface RoomBuilderCompatibilityProfileV1 {
  orderedPacks: readonly TilesetPack[];
  collider: { packName: string; localId: number };
  startMarker: { packName: string; localId: number };
  materials: ReadonlyMap<string, BackendMaterialBindingV1>;
}

interface ShellPaintPlan {
  kind: "rect-shell";
  placement: MapIRV1["placedStructures"][number];
  floor: Extract<BackendMaterialBindingV1, { kind: "corner-wang" }>;
  floorContribution: MapIRRenderContributionV1;
  wall: WallBackendBindingV1;
  wallContribution: MapIRRenderContributionV1;
  wallSolidMask: CellMaskV1 | null;
  partitionWall: {
    contribution: MapIRRenderContributionV1;
    composite: LpcCompositeWallBinding;
    pack: TilesetPack;
    plan: LpcWallPlan;
  } | null;
}

interface StaticExteriorPaintPlan {
  kind: "static-exterior";
  placementId: string;
  plan: MaterializedStaticExteriorPaintPlanV1;
}

interface MapIRPaintPlan {
  ground: MaterializedCornerSurfacePaintPlanV1 | null;
  water: MaterializedCornerSurfacePaintPlanV1[];
  elevation: Array<{
    surface: MaterializedCornerSurfacePaintPlanV1 | null;
    face: MaterializedCliffFacePaintPlanV1 | null;
  }>;
  boundary: MaterializedEdgeBoundaryPaintPlanV1 | null;
  structures: Array<ShellPaintPlan | StaticExteriorPaintPlan>;
  staticExteriorSet: MaterializedStaticExteriorSetPaintPlanV1 | null;
  props: ReadonlyMap<string, Prefab>;
}

function assertPackLocalId(
  packs: ReadonlyMap<string, TilesetPack>,
  reference: { packName: string; localId: number },
  path: string,
): void {
  const pack = packs.get(reference.packName);
  if (!pack) throw new TypeError(`${path}.packName references an unregistered pack`);
  if (
    !Number.isSafeInteger(reference.localId) ||
    reference.localId < 0 ||
    reference.localId >= pack.tileCount
  ) {
    throw new RangeError(`${path}.localId lies outside pack ${JSON.stringify(pack.name)}`);
  }
}

function assertCornerWangBinding(
  packs: ReadonlyMap<string, TilesetPack>,
  id: string,
  material: WangMaterial,
): void {
  const pack = packs.get(material.pack);
  if (!pack) {
    throw new TypeError(
      `material ${JSON.stringify(id)} references unregistered pack ${JSON.stringify(material.pack)}`,
    );
  }
  const wangSet = pack.wangSets.find((candidate) => candidate.name === material.wangSet);
  if (!wangSet) {
    throw new TypeError(
      `material ${JSON.stringify(id)} references missing Wang set ${JSON.stringify(material.wangSet)}`,
    );
  }
  if (wangSet.type !== "corner") {
    throw new TypeError(`material ${JSON.stringify(id)} must resolve to a corner Wang set`);
  }
  if (
    !Number.isSafeInteger(material.color) ||
    material.color < 1 ||
    material.color > wangSet.colors.length
  ) {
    throw new RangeError(`material ${JSON.stringify(id)} has a color outside its Wang set`);
  }
  const collidingIds = new Set(pack.collides);
  if (wangSet.tiles.some((tile) => collidingIds.has(tile.tileId))) {
    throw new TypeError(`material ${JSON.stringify(id)} resolves through colliding art tiles`);
  }
}

function assertCliffFaceKit(
  packs: ReadonlyMap<string, TilesetPack>,
  id: string,
  kit: MesaKit,
): void {
  const pack = packs.get(kit.pack);
  if (!pack) {
    throw new TypeError(
      `material ${JSON.stringify(id)} references unregistered pack ${JSON.stringify(kit.pack)}`,
    );
  }
  if (kit.top.cols.length === 0 || kit.face.strata.length === 0) {
    throw new TypeError(
      `material ${JSON.stringify(id)} cliff face requires fill-column and strata roles`,
    );
  }
  const columns = [...new Set([kit.top.w, ...kit.top.cols, kit.top.e])];
  const rows = [...new Set([kit.face.lip, ...kit.face.strata, kit.face.base])];
  for (const row of rows) {
    for (const column of columns) {
      const localId = row * pack.columns + column;
      assertPackLocalId(packs, { packName: pack.name, localId }, `materials.${id}.face`);
      if (pack.collides.includes(localId)) {
        throw new TypeError(
          `material ${JSON.stringify(id)} cliff face references colliding art tile ${localId}`,
        );
      }
    }
  }
}

function assertMaterialPackRegistered(
  packs: ReadonlyMap<string, TilesetPack>,
  id: string,
  binding: BackendMaterialBindingV1,
): void {
  if (binding.kind === "corner-wang") {
    assertCornerWangBinding(packs, id, binding.material);
    return;
  }
  if (binding.kind === "cliff-composite") {
    if (binding.composite.surface.pack !== binding.composite.face.pack) {
      throw new TypeError(
        `material ${JSON.stringify(id)} cliff surface and face must use one reviewed pack`,
      );
    }
    assertCornerWangBinding(packs, id, binding.composite.surface);
    assertCliffFaceKit(packs, id, binding.composite.face);
    return;
  }
  if (binding.kind === "static-exterior") {
    const pack = packs.get(binding.exterior.packName);
    if (!pack) {
      throw new TypeError(
        `material ${JSON.stringify(id)} references unregistered pack ${JSON.stringify(binding.exterior.packName)}`,
      );
    }
    if (pack.collides.length !== 0) {
      throw new TypeError(
        `material ${JSON.stringify(id)} static exterior art pack must not carry collision`,
      );
    }
    if (
      !Number.isSafeInteger(binding.exterior.sourceColumn) ||
      !Number.isSafeInteger(binding.exterior.sourceRow) ||
      !Number.isSafeInteger(binding.exterior.widthTiles) ||
      !Number.isSafeInteger(binding.exterior.heightTiles) ||
      binding.exterior.sourceColumn < 0 ||
      binding.exterior.sourceRow < 0 ||
      binding.exterior.widthTiles < 1 ||
      binding.exterior.heightTiles < 1 ||
      binding.exterior.sourceColumn + binding.exterior.widthTiles > pack.columns ||
      (binding.exterior.sourceRow + binding.exterior.heightTiles) * pack.columns >
        pack.tileCount
    ) {
      throw new RangeError(
        `material ${JSON.stringify(id)} static exterior binding lies outside its pack`,
      );
    }
    return;
  }
  if (binding.kind === "edge-wang-boundary") {
    const pack = packs.get(binding.boundary.pack);
    if (!pack) {
      throw new TypeError(
        `material ${JSON.stringify(id)} references unregistered pack ${JSON.stringify(binding.boundary.pack)}`,
      );
    }
    const wangSet = pack.wangSets.find(
      (candidate) => candidate.name === binding.boundary.wangSet,
    );
    if (!wangSet || wangSet.type !== "edge") {
      throw new TypeError(
        `material ${JSON.stringify(id)} must resolve to a registered edge Wang set`,
      );
    }
    if (
      !Number.isSafeInteger(binding.boundary.color) ||
      binding.boundary.color < 1 ||
      binding.boundary.color > wangSet.colors.length
    ) {
      throw new RangeError(`material ${JSON.stringify(id)} has a color outside its Wang set`);
    }
    return;
  }

  const packName =
    binding.kind === "wall-kit" ? binding.wall.pack : binding.composite.pack;
  if (!packs.has(packName)) {
    throw new TypeError(
      `material ${JSON.stringify(id)} references unregistered pack ${JSON.stringify(packName)}`,
    );
  }
  if (binding.kind === "lpc-composite-wall") {
    // The bank resolver IS the fail-closed gate: missing wangsets, colors,
    // signatures, roles, and colliding tiles all throw before anything paints.
    try {
      resolveLpcWallBank(packs.get(packName)!, binding.composite);
    } catch (error) {
      throw new TypeError(`material ${JSON.stringify(id)}: ${(error as Error).message}`);
    }
    return;
  }
  for (const localId of [
    binding.wall.nw,
    binding.wall.n,
    binding.wall.ne,
    binding.wall.w,
    binding.wall.e,
    binding.wall.sw,
    binding.wall.s,
    binding.wall.se,
  ]) {
    assertPackLocalId(packs, { packName, localId }, `materials.${id}`);
    if (packs.get(packName)!.collides.includes(localId)) {
      throw new TypeError(`material ${JSON.stringify(id)} references a colliding art tile`);
    }
  }
}

function maskCellKeys(mask: CellMaskV1): Set<string> {
  const keys = new Set<string>();
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (
      let x = mask.frame.x + span.startOffset;
      x < mask.frame.x + span.endOffset;
      x += 1
    ) {
      keys.add(cellKey(x, y));
    }
  }
  return keys;
}

function physicalWallMask(contribution: MapIRRenderContributionV1): CellMaskV1 {
  return contribution.projectedFace?.placement === "in-band"
    ? cellMaskUnion(contribution.mask, contribution.projectedFace.mask)
    : contribution.mask;
}

function planLpcWallContribution(
  placement: MapIRV1["placedStructures"][number],
  contribution: MapIRRenderContributionV1,
  solidWallMask: CellMaskV1,
  composite: LpcCompositeWallBinding,
  pack: TilesetPack,
  label: "shell wall" | "partition",
): {
  contribution: MapIRRenderContributionV1;
  composite: LpcCompositeWallBinding;
  pack: TilesetPack;
  plan: LpcWallPlan;
} {
  const projectedFace = contribution.projectedFace;
  const derivedComposite: LpcCompositeWallBinding = {
    ...composite,
    faceRows: projectedFace?.rowCount ?? 0,
    facePlacement: projectedFace?.placement ?? composite.facePlacement,
  };
  const wallCells = maskCellKeys(contribution.mask);
  if (projectedFace?.placement === "in-band") {
    for (const key of maskCellKeys(projectedFace.mask)) wallCells.add(key);
  }
  const solidWallCells = maskCellKeys(solidWallMask);
  for (const key of solidWallCells) {
    if (wallCells.has(key)) {
      throw new TypeError(
        `${label} contribution ${JSON.stringify(contribution.id)} overlaps its sibling solid wall at ${key}`,
      );
    }
  }
  const floorCells = new Set<string>();
  for (let y = placement.bounds.y; y < placement.bounds.y + placement.bounds.height; y += 1) {
    for (let x = placement.bounds.x; x < placement.bounds.x + placement.bounds.width; x += 1) {
      const key = cellKey(x, y);
      if (!wallCells.has(key) && !solidWallCells.has(key)) floorCells.add(key);
    }
  }
  const plan = planLpcWalls({
    wallCells,
    floorCells,
    faceRows: derivedComposite.faceRows,
    facePlacement: derivedComposite.facePlacement,
  });
  const plannedCeilingMask = cellMaskFromPoints(
    contribution.mask.frame,
    plan.ceiling.map(({ x, y }) => ({ x, y })),
  );
  const plannedFaceMask = cellMaskFromPoints(
    contribution.mask.frame,
    plan.faces.map(({ x, y }) => ({ x, y })),
  );
  const declaredFaceMask =
    projectedFace?.mask ?? cellMaskFromPoints(contribution.mask.frame, []);
  if (
    !cellMaskEquals(plannedCeilingMask, contribution.mask) ||
    !cellMaskEquals(plannedFaceMask, declaredFaceMask)
  ) {
    throw new TypeError(
      `${label} contribution ${JSON.stringify(contribution.id)} does not exactly match its contribution-specific LPC wall plan`,
    );
  }

  // Resolve the contribution-specific geometry before RoomBuilder mutation.
  // The low-level painter repeats this check, but no late partition failure
  // can then strand an already-painted floor or perimeter wall.
  const bank = resolveLpcWallBank(pack, derivedComposite);
  for (const pick of plan.ceiling) {
    if (!bank.ceiling.has(pick.signature)) {
      throw new TypeError(
        `${label} contribution ${JSON.stringify(contribution.id)} has an unsupported ceiling signature`,
      );
    }
  }
  for (const pick of plan.faces) {
    if (!bank.face.has(pick.role)) {
      throw new TypeError(
        `${label} contribution ${JSON.stringify(contribution.id)} has an unsupported face role`,
      );
    }
  }
  return { contribution, composite: derivedComposite, pack, plan };
}

function planPartitionWallContribution(
  placement: MapIRV1["placedStructures"][number],
  contribution: MapIRRenderContributionV1,
  solidWallMask: CellMaskV1,
  composite: LpcCompositeWallBinding,
  pack: TilesetPack,
): {
  contribution: MapIRRenderContributionV1;
  composite: LpcCompositeWallBinding;
  pack: TilesetPack;
  plan: LpcWallPlan;
} {
  return planLpcWallContribution(
    placement,
    contribution,
    solidWallMask,
    composite,
    pack,
    "partition",
  );
}

function structuralPaintPlans(
  ir: MapIRV1,
  profile: RoomBuilderCompatibilityProfileV1,
  packs: ReadonlyMap<string, TilesetPack>,
): Array<ShellPaintPlan | StaticExteriorPaintPlan> {
  const contributionsByPlacement = new Map<string, MapIRRenderContributionV1[]>();
  for (const contribution of ir.renderContributions) {
    const list = contributionsByPlacement.get(contribution.sourcePlacementId) ?? [];
    list.push(contribution);
    contributionsByPlacement.set(contribution.sourcePlacementId, list);
  }

  return ir.placedStructures.map((placement) => {
    const contributions = contributionsByPlacement.get(placement.id) ?? [];
    const staticCandidates = contributions.filter(
      (contribution) =>
        profile.materials.get(contribution.materialFamilyId)?.kind ===
        "static-exterior",
    );
    if (staticCandidates.length > 0) {
      if (
        contributions.length !== 2 ||
        staticCandidates.length !== 2 ||
        new Set(contributions.map((contribution) => contribution.materialFamilyId)).size !== 1 ||
        contributions.some(
          (contribution) =>
            contribution.projectedFace !== null ||
            contribution.depth.kind !== "room-row" ||
            (contribution.band !== "structures" &&
              contribution.band !== "above-props"),
        )
      ) {
        throw new TypeError(
          `static exterior placement ${JSON.stringify(placement.id)} requires exactly two same-material, row-anchored visual slices`,
        );
      }
      const materialId = contributions[0]!.materialFamilyId;
      const binding = profile.materials.get(materialId);
      if (binding?.kind !== "static-exterior") {
        throw new TypeError(
          `static exterior material ${JSON.stringify(materialId)} vanished during preflight`,
        );
      }
      const pack = packs.get(binding.exterior.packName);
      if (!pack) {
        throw new TypeError(
          `static exterior pack ${JSON.stringify(binding.exterior.packName)} vanished during preflight`,
        );
      }
      return {
        kind: "static-exterior",
        placementId: placement.id,
        plan: planMaterializedStaticExteriorV1({
          frame: ir.frame,
          pack,
          binding: binding.exterior,
          origin: placement.origin,
          renderSlices: contributions.map((contribution) => ({
            band: contribution.band as "structures" | "above-props",
            anchorRow: (contribution.depth as { kind: "room-row"; row: number }).row,
            mask: contribution.mask,
          })),
          collisionAuthority: placement.masks.collision,
        }),
      };
    }
    const floorCandidates = contributions.filter(
      (contribution) =>
        profile.materials.get(contribution.materialFamilyId)?.kind === "corner-wang",
    );
    const wallCandidates = contributions.filter((contribution) => {
      const kind = profile.materials.get(contribution.materialFamilyId)?.kind;
      return kind === "wall-kit" || kind === "lpc-composite-wall";
    });
    const partitionContribution = contributions.find(
      (contribution) => contribution.sourceComponentId === "shell-partitions",
    );
    const expectedContributionCount = partitionContribution === undefined ? 2 : 3;
    if (
      contributions.length !== expectedContributionCount ||
      floorCandidates.length !== 1 ||
      wallCandidates.length !== expectedContributionCount - 1
    ) {
      throw new TypeError(
        `first-slice placement ${JSON.stringify(placement.id)} requires one corner-Wang floor, one shell wall, and at most one optional partition-wall contribution`,
      );
    }
    const floorContribution = floorCandidates[0]!;
    const wallContribution = wallCandidates.find(
      (contribution) => contribution.sourceComponentId === "wall",
    );
    if (!wallContribution) {
      throw new TypeError(
        `first-slice placement ${JSON.stringify(placement.id)} has no canonical shell wall contribution`,
      );
    }
    if (
      floorContribution.band !== "ground" ||
      wallContribution.band !== "structures" ||
      floorContribution.projectedFace !== null ||
      floorContribution.depth.kind !== "static" ||
      wallContribution.depth.kind !== "static" ||
      floorContribution.order >= wallContribution.order
    ) {
      throw new TypeError(
        `first-slice placement ${JSON.stringify(placement.id)} requires static ground-before-structures contributions`,
      );
    }
    const wallBinding = profile.materials.get(
      wallContribution.materialFamilyId,
    ) as WallBackendBindingV1;
    if (wallBinding.kind === "wall-kit" && wallContribution.projectedFace !== null) {
      throw new TypeError(
        `wall-kit material ${JSON.stringify(wallContribution.materialFamilyId)} cannot lower projected wall faces`,
      );
    }
    let wallSolidMask: CellMaskV1 | null = null;
    let partitionWall: ShellPaintPlan["partitionWall"] = null;
    if (partitionContribution !== undefined) {
      if (
        partitionContribution.materialFamilyId !== wallContribution.materialFamilyId ||
        partitionContribution.band !== "structures" ||
        partitionContribution.depth.kind !== "static" ||
        partitionContribution.order <= wallContribution.order
      ) {
        throw new TypeError(
          `partition contribution ${JSON.stringify(partitionContribution.id)} must follow the shell wall as a same-material static structures contribution`,
        );
      }
      if (wallBinding.kind !== "lpc-composite-wall") {
        throw new TypeError(
          `partition contribution ${JSON.stringify(partitionContribution.id)} requires an LPC composite-wall material`,
        );
      }
      const pack = packs.get(wallBinding.composite.pack);
      if (!pack) {
        throw new TypeError(
          `partition contribution pack ${JSON.stringify(wallBinding.composite.pack)} vanished during preflight`,
        );
      }
      wallSolidMask = deriveSouthAdjacentSiblingSolidWallMaskV1({
        ownerWallMask: physicalWallMask(wallContribution),
        siblingWallMask: physicalWallMask(partitionContribution),
      });
      planLpcWallContribution(
        placement,
        wallContribution,
        wallSolidMask,
        wallBinding.composite,
        pack,
        "shell wall",
      );
      partitionWall = planPartitionWallContribution(
        placement,
        partitionContribution,
        physicalWallMask(wallContribution),
        wallBinding.composite,
        pack,
      );
    }
    return {
      kind: "rect-shell",
      placement,
      floor: profile.materials.get(floorContribution.materialFamilyId) as Extract<
        BackendMaterialBindingV1,
        { kind: "corner-wang" }
      >,
      floorContribution,
      wall: wallBinding,
      wallContribution,
      wallSolidMask,
      partitionWall,
    };
  });
}

function surfacePaintPlans(
  ir: MapIRV1,
  profile: RoomBuilderCompatibilityProfileV1,
  packs: ReadonlyMap<string, TilesetPack>,
): Pick<MapIRPaintPlan, "ground" | "water"> {
  const effectiveGround = [
    ...ir.terrain,
    ...ir.routes.map((route) => route.surfacePatch),
    ...ir.foundations.map((foundation) => foundation.surfacePatch),
  ].sort((left, right) => compareUtf8(left.id, right.id));
  if (effectiveGround.length === 0) return { ground: null, water: [] };

  const composed = composeGroundSurfacePatchesV1(effectiveGround, ir.frame);
  const colors = new Map<string, number>();
  let packName: string | undefined;
  let wangSetName: string | undefined;
  for (const materialFamilyId of new Set(composed.materialFamilyIds)) {
    const binding = profile.materials.get(materialFamilyId);
    if (binding?.kind !== "corner-wang") {
      throw new TypeError(
        `ground surface material ${JSON.stringify(materialFamilyId)} must resolve to a corner-Wang material`,
      );
    }
    if (packName === undefined) {
      packName = binding.material.pack;
      wangSetName = binding.material.wangSet;
    } else if (binding.material.pack !== packName || binding.material.wangSet !== wangSetName) {
      throw new TypeError(
        "all first-slice ground surface materials must resolve through one corner-Wang set",
      );
    }
    colors.set(materialFamilyId, binding.material.color);
  }
  if (packName === undefined || wangSetName === undefined) {
    throw new TypeError("a non-empty ground surface plan must resolve at least one material");
  }

  const pack = packs.get(packName);
  if (!pack) {
    throw new TypeError(
      `ground surface pack ${JSON.stringify(packName)} vanished from the compatibility profile`,
    );
  }
  const groundCornerGrid = Array.from({ length: composed.height }, (_, y) =>
    Array.from({ length: composed.width }, (_, x) => {
      const materialFamilyId = composed.materialFamilyIds[y * composed.width + x]!;
      return colors.get(materialFamilyId)!;
    }),
  );
  const fullFrameMask = createCellMask(
    ir.frame,
    Array.from({ length: ir.frame.height }, (_, rowOffset) => ({
      rowOffset,
      startOffset: 0,
      endOffset: ir.frame.width,
    })),
  );
  const ground = planMaterializedCornerSurfaceV1({
    band: "ground",
    frame: ir.frame,
    pack,
    wangSetName,
    cornerGrid: groundCornerGrid,
    writeMask: fullFrameMask,
  });

  const water = ir.hydrology.map((body) => {
    const binding = profile.materials.get(body.materialFamilyId);
    if (binding?.kind !== "corner-wang") {
      throw new TypeError(
        `water surface material ${JSON.stringify(body.materialFamilyId)} must resolve to a corner-Wang material`,
      );
    }
    if (binding.material.pack !== packName || binding.material.wangSet !== wangSetName) {
      throw new TypeError(
        "water and effective-ground materials must resolve through one corner-Wang set",
      );
    }
    const waterCornerGrid = groundCornerGrid.map((row) => [...row]);
    for (const point of body.surfacePatch.geometry.vertices.points) {
      waterCornerGrid[point.y - ir.frame.y]![point.x - ir.frame.x] = binding.material.color;
    }
    return planMaterializedCornerSurfaceV1({
      band: "water",
      frame: ir.frame,
      pack,
      wangSetName,
      cornerGrid: waterCornerGrid,
      writeMask: body.surfacePatch.renderMask,
    });
  });

  return { ground, water };
}

function elevationPaintPlans(
  ir: MapIRV1,
  profile: RoomBuilderCompatibilityProfileV1,
  packs: ReadonlyMap<string, TilesetPack>,
): MapIRPaintPlan["elevation"] {
  return ir.elevation.map((mass) => {
    const patch = mass.surfacePatch;
    const binding = profile.materials.get(patch.materialFamilyId);
    const hasFace = mass.faceProjection !== undefined;
    let material: WangMaterial;
    let faceKit: MesaKit | null;
    if (hasFace) {
      if (binding?.kind !== "cliff-composite") {
        throw new TypeError(
          `projected elevation material ${JSON.stringify(patch.materialFamilyId)} must resolve to a cliff-composite material`,
        );
      }
      material = binding.composite.surface;
      faceKit = binding.composite.face;
    } else {
      if (binding?.kind !== "corner-wang") {
        throw new TypeError(
          `flat elevation surface material ${JSON.stringify(patch.materialFamilyId)} must resolve to a corner-Wang material`,
        );
      }
      material = binding.material;
      faceKit = null;
    }
    const pack = packs.get(material.pack);
    if (!pack) {
      throw new TypeError(
        `elevation surface pack ${JSON.stringify(material.pack)} vanished from the compatibility profile`,
      );
    }

    // Elevation is an independent transparent overlay on `paths`, not a
    // composition with the ground material. Its semantic corner vertices are
    // the only colored vertices; zero remains the Wang "none" background.
    const cornerGrid = Array.from({ length: ir.frame.height + 1 }, () =>
      new Array<number>(ir.frame.width + 1).fill(0),
    );
    for (const point of patch.geometry.vertices.points) {
      cornerGrid[point.y - ir.frame.y]![point.x - ir.frame.x] = material.color;
    }
    const surface =
      mass.faceProjection?.kind === "south-hanging-cliff-v2"
        ? null
        : planMaterializedCornerSurfaceV1({
            band: patch.band,
            frame: ir.frame,
            pack,
            wangSetName: material.wangSet,
            cornerGrid,
            writeMask: patch.renderMask,
          });
    const face =
      mass.faceProjection === undefined
        ? null
        : planMaterializedCliffFaceV1({
            frame: ir.frame,
            projection: mass.faceProjection,
            pack,
            kit: faceKit!,
          });
    return { surface, face };
  });
}

function boundaryPaintPlan(
  ir: MapIRV1,
  profile: RoomBuilderCompatibilityProfileV1,
  packs: ReadonlyMap<string, TilesetPack>,
): MaterializedEdgeBoundaryPaintPlanV1 | null {
  if (ir.boundary.kind !== "materialized-sealed-perimeter-with-gates-v1") return null;
  const binding = profile.materials.get(ir.boundary.materialFamilyId);
  if (binding?.kind !== "edge-wang-boundary") {
    throw new TypeError(
      `gated boundary material ${JSON.stringify(ir.boundary.materialFamilyId)} must resolve to an edge-Wang boundary`,
    );
  }
  const pack = packs.get(binding.boundary.pack);
  if (!pack) {
    throw new TypeError(
      `gated boundary pack ${JSON.stringify(binding.boundary.pack)} vanished during preflight`,
    );
  }
  return planMaterializedEdgeBoundaryV1({
    pack,
    binding: binding.boundary,
    visualMask: ir.boundary.visualMask,
  });
}

function preflightLowering(
  ir: MapIRV1,
  profile: RoomBuilderCompatibilityProfileV1,
): MapIRPaintPlan {
  if (ir.starts.length !== 1 || ir.starts[0]?.isDefault !== true) {
    throw new TypeError("the first RoomBuilder MapIR lowerer requires exactly one default start");
  }
  const packs = new Map<string, TilesetPack>();
  for (const [index, pack] of profile.orderedPacks.entries()) {
    if (packs.has(pack.name)) {
      throw new TypeError(
        `compatibility profile orderedPacks contains duplicate ${JSON.stringify(pack.name)} at index ${index}`,
      );
    }
    packs.set(pack.name, pack);
  }
  assertPackLocalId(packs, profile.collider, "compatibilityProfile.collider");
  assertPackLocalId(packs, profile.startMarker, "compatibilityProfile.startMarker");
  if (!packs.get(profile.collider.packName)!.collides.includes(profile.collider.localId)) {
    throw new TypeError("compatibilityProfile.collider must reference a colliding tile");
  }
  if (packs.get(profile.startMarker.packName)!.collides.includes(profile.startMarker.localId)) {
    throw new TypeError("compatibilityProfile.startMarker must reference a non-colliding tile");
  }
  for (const materialId of ir.dependencies.materialFamilyIds) {
    const binding = profile.materials.get(materialId);
    if (!binding) {
      throw new TypeError(
        `compatibility profile has no binding for material ${JSON.stringify(materialId)}`,
      );
    }
    assertMaterialPackRegistered(packs, materialId, binding);
  }
  const props = new Map<string, Prefab>();
  for (const propKey of ir.dependencies.propPrefabKeys) {
    const prefab = PROPS[propKey];
    if (!prefab) {
      throw new TypeError(
        `compatibility profile cannot resolve prop ${JSON.stringify(propKey)}`,
      );
    }
    const pack = packs.get(prefab.pack);
    if (!pack) {
      throw new TypeError(
        `prop ${JSON.stringify(propKey)} requires unregistered pack ${JSON.stringify(prefab.pack)}`,
      );
    }
    if (
      prefab.x < 0 ||
      prefab.y < 0 ||
      prefab.w < 1 ||
      prefab.h < 1 ||
      prefab.x + prefab.w > pack.columns ||
      (prefab.y + prefab.h - 1) * pack.columns + prefab.x + prefab.w > pack.tileCount
    ) {
      throw new RangeError(
        `prop ${JSON.stringify(propKey)} extends outside pack ${JSON.stringify(prefab.pack)}`,
      );
    }
    props.set(propKey, prefab);
  }
  const plans = structuralPaintPlans(ir, profile, packs);
  if (plans.length > 1 && plans.some((plan) => plan.kind !== "static-exterior")) {
    throw new TypeError(
      "multiple structural placements initially require static-exterior bindings",
    );
  }
  const staticExteriorSet =
    plans.length > 1
      ? planMaterializedStaticExteriorSetV1(
          plans.map((plan) => {
            if (plan.kind !== "static-exterior") {
              throw new TypeError("mixed multi-structure plan escaped preflight");
            }
            return { placementId: plan.placementId, plan: plan.plan };
          }),
        )
      : null;
  const surfaces = surfacePaintPlans(ir, profile, packs);
  const elevation = elevationPaintPlans(ir, profile, packs);
  const boundary = boundaryPaintPlan(ir, profile, packs);
  return {
    ...surfaces,
    elevation,
    boundary,
    structures: plans,
    staticExteriorSet,
    props,
  };
}

function applyMask(mask: CellMaskV1, write: (x: number, y: number) => void): void {
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (let x = mask.frame.x + span.startOffset; x < mask.frame.x + span.endOffset; x += 1) {
      write(x, y);
    }
  }
}

function singleRectangle(mask: CellMaskV1, path: string) {
  if (mask.spans.length === 0) throw new TypeError(`${path} must not be empty`);
  const first = mask.spans[0]!;
  for (let index = 0; index < mask.spans.length; index += 1) {
    const span = mask.spans[index]!;
    if (
      span.rowOffset !== first.rowOffset + index ||
      span.startOffset !== first.startOffset ||
      span.endOffset !== first.endOffset
    ) {
      throw new TypeError(`${path} must be one solid rectangle`);
    }
  }
  return {
    x: mask.frame.x + first.startOffset,
    y: mask.frame.y + first.rowOffset,
    width: first.endOffset - first.startOffset,
    height: mask.spans.length,
  };
}

function lowerWamAreas(ir: MapIRV1): AreaSpec[] {
  const triggerCount = ir.endpoints.filter((endpoint) => endpoint.trigger !== null).length;
  if (triggerCount !== ir.externalConnections.length) {
    throw new TypeError(
      "the RoomBuilder MapIR lowerer requires one external connection per emitting exit endpoint",
    );
  }
  const connections = new Map(
    ir.externalConnections.map((connection) => [connection.fromEndpointId, connection]),
  );
  const emissions: Array<{
    order: number;
    endpointId: string;
    kind: "arrival" | "trigger";
    area: AreaSpec;
  }> = [];
  for (const endpoint of ir.endpoints) {
    if (endpoint.trigger !== null) {
      if (endpoint.role !== "exit" && endpoint.role !== "bidirectional") {
        throw new TypeError(
          `first-slice endpoint ${JSON.stringify(endpoint.id)} trigger must belong to an exit-capable endpoint`,
        );
      }
      const trigger = endpoint.trigger;
      if (
        trigger.emissionTargets.wam?.rectanglePolicy !== "single" ||
        trigger.emissionTargets.wam.visible !== true ||
        trigger.emissionTargets.tmj !== null
      ) {
        throw new TypeError(
          `first-slice endpoint ${JSON.stringify(endpoint.id)} trigger must be a visible single WAM-only area`,
        );
      }
      const connection = connections.get(endpoint.id);
      if (
        trigger.wamProperties.length !== 1 ||
        trigger.wamProperties[0]?.kind !== "external-exit"
      ) {
        throw new TypeError(
          `first-slice endpoint ${JSON.stringify(endpoint.id)} must emit exactly one external-exit property`,
        );
      }
      if (!connection) {
        throw new TypeError(
          `endpoint ${JSON.stringify(endpoint.id)} has no materialized external connection`,
        );
      }
      emissions.push({
        order: trigger.emissionOrder,
        endpointId: endpoint.id,
        kind: "trigger",
        area: {
          name: trigger.triggerName,
          tiles: singleRectangle(
            trigger.triggerMask,
            `endpoints.${endpoint.id}.trigger.triggerMask`,
          ),
          properties: [areaProps.exit(connection.relativeExitUrl, connection.targetArrivalName)],
        },
      });
    }

    if (endpoint.arrival?.kind === "named-wam-start") {
      if (endpoint.role !== "entry" && endpoint.role !== "bidirectional") {
        throw new TypeError(
          `first-slice endpoint ${JSON.stringify(endpoint.id)} named arrival must belong to an entry-capable endpoint`,
        );
      }
      const arrival = endpoint.arrival;
      if (
        arrival.emissionTargets.wam?.rectanglePolicy !== "single" ||
        arrival.emissionTargets.wam.visible !== true ||
        arrival.emissionTargets.tmj !== null ||
        arrival.wamProperties.length !== 1 ||
        arrival.wamProperties[0]?.kind !== "start" ||
        arrival.wamProperties[0].isDefault !== false
      ) {
        throw new TypeError(
          `first-slice endpoint ${JSON.stringify(endpoint.id)} named arrival must emit exactly one visible, non-default WAM start area`,
        );
      }
      emissions.push({
        order: arrival.emissionOrder,
        endpointId: endpoint.id,
        kind: "arrival",
        area: {
          name: arrival.arrivalTargetName,
          tiles: singleRectangle(
            arrival.arrivalMask,
            `endpoints.${endpoint.id}.arrival.arrivalMask`,
          ),
          properties: [areaProps.start()],
        },
      });
    }
  }

  return emissions
    .sort(
      (left, right) =>
        left.order - right.order ||
        compareUtf8(left.endpointId, right.endpointId) ||
        compareUtf8(left.kind, right.kind),
    )
    .map((emission) => emission.area);
}

function tmjMapUrl(wamPath: string): string {
  const basename = posix.basename(wamPath, ".wam");
  return `./${basename}.tmj`;
}

/**
 * Lower validated renderer-neutral MapIR through the existing RoomBuilder.
 * Geometry and collision come only from MapIR; the profile resolves semantic
 * material families and legacy serialization order.
 */
export function lowerMapIrToTiled(
  input: unknown,
  options: {
    profile: RoomBuilderCompatibilityProfileV1;
    entityCollections: readonly WamEntityCollection[];
  },
): { tmj: TmjMap; wam: WamFile; stampOverlaps: string[] } {
  const ir = assertFirstSliceMapIRSemantics(input);
  const plans = preflightLowering(ir, options.profile);
  const areas = lowerWamAreas(ir);
  const room = new RoomBuilder(ir.frame.width, ir.frame.height);
  for (const pack of options.profile.orderedPacks) room.registerPack(pack);
  room.setColliderGid(
    room.gid(options.profile.collider.packName, options.profile.collider.localId),
  );
  room.setMapProperty("mapName", ir.metadata.tmj.name);
  room.setMapProperty("mapDescription", ir.metadata.tmj.description);
  if (ir.metadata.tmj.copyright !== null) {
    room.setMapProperty("mapCopyright", ir.metadata.tmj.copyright);
  }

  if (plans.ground) paintMaterializedCornerSurfaceV1(room, plans.ground);
  for (const water of plans.water) {
    paintMaterializedCornerSurfaceV1(room, water);
  }
  for (const elevation of plans.elevation) {
    if (elevation.surface !== null) {
      paintMaterializedCornerSurfaceV1(room, elevation.surface);
    }
    if (elevation.face !== null) paintMaterializedCliffFaceV1(room, elevation.face);
  }
  if (plans.boundary !== null) {
    paintMaterializedEdgeBoundaryV1(room, plans.boundary);
  }
  if (plans.staticExteriorSet !== null) {
    paintMaterializedStaticExteriorSetV1(room, plans.staticExteriorSet);
  }
  for (const plan of plans.staticExteriorSet === null ? plans.structures : []) {
    if (plan.kind === "static-exterior") {
      paintMaterializedStaticExteriorV1(room, plan.plan);
      continue;
    }
    if (plan.wall.kind === "wall-kit") {
      paintMaterializedRectShell(room, {
        bounds: plan.placement.bounds,
        floorVisualMask: plan.floorContribution.mask,
        wallVisualMask: plan.wallContribution.mask,
        floor: plan.floor.material,
        wall: plan.wall.wall,
      });
    } else {
      const { composite } = plan.wall;
      const pack = options.profile.orderedPacks.find(
        (candidate) => candidate.name === composite.pack,
      );
      const floorPack = options.profile.orderedPacks.find(
        (candidate) => candidate.name === plan.floor.material.pack,
      );
      if (!pack) {
        throw new TypeError(
          `composite wall pack ${JSON.stringify(composite.pack)} vanished from the profile`,
        );
      }
      if (!floorPack) {
        throw new TypeError(
          `floor pack ${JSON.stringify(plan.floor.material.pack)} vanished from the profile`,
        );
      }
      paintMaterializedLpcRectShell(room, {
        bounds: plan.placement.bounds,
        floorVisualMask: plan.floorContribution.mask,
        primaryWallVisualMask: plan.wallContribution.mask,
        ...(plan.wallSolidMask === null ? {} : { solidWallMask: plan.wallSolidMask }),
        projectedFace: plan.wallContribution.projectedFace,
        floor: plan.floor.material,
        floorPack,
        composite,
        pack,
      });
      if (plan.partitionWall !== null) {
        paintLpcCompositeWalls(room, {
          pack: plan.partitionWall.pack,
          binding: plan.partitionWall.composite,
          plan: plan.partitionWall.plan,
        });
      }
    }
  }
  for (const cluster of ir.sitePropClusters) {
    for (const placement of cluster.placements) {
      const prefab = plans.props.get(placement.propKey);
      if (!prefab) {
        throw new TypeError(
          `preflight prop ${JSON.stringify(placement.propKey)} vanished before lowering`,
        );
      }
      room.stampPrefab(prefab, placement.x, placement.yBase, { collide: false });
    }
  }
  for (const zone of ir.furnishingZones) {
    const placementIndexById = new Map(
      zone.placements.map((placement, index) => [placement.id, index] as const),
    );
    const plan: FurnishPlan = {
      ...(zone.wallProjectionMode === undefined
        ? {}
        : { wallProjectionMode: zone.wallProjectionMode }),
      placements: zone.placements.map((placement, index) => {
        if (placement.hostPlacementId === null) {
          return {
            key: placement.propKey,
            x: placement.x,
            yBase: placement.yBase,
            anchor: placement.anchor,
          };
        }
        const hostIndex = placementIndexById.get(placement.hostPlacementId);
        if (hostIndex === undefined || hostIndex >= index) {
          throw new TypeError(
            `furnishing placement ${JSON.stringify(placement.id)} references missing or ` +
              `non-earlier host ${JSON.stringify(placement.hostPlacementId)}`,
          );
        }
        return {
          key: placement.propKey,
          x: placement.x,
          yBase: placement.yBase,
          anchor: placement.anchor,
          hostIndex,
          hostKey: zone.placements[hostIndex]!.propKey,
        };
      }),
      skipped: structuredClone(zone.skipped),
      collisionCells: [],
      visualCells: [],
    };
    // MapIR owns the final collision mask. Props paint through stampPrefab,
    // but may not independently add a second collision authority.
    applyFurnishings(room, plan, { collide: false });
  }
  applyMask(ir.spatial.collision, (x, y) => room.collide(x, y));
  for (const cliffMass of ir.elevation) {
    applyMask(cliffMass.collisionMask, (x, y) => room.markIntentionalCollision(x, y));
  }

  const startLayer = room.addTileLayer("start");
  const markerGid = room.gid(
    options.profile.startMarker.packName,
    options.profile.startMarker.localId,
  );
  for (const start of ir.starts) {
    applyMask(start.mask, (x, y) => startLayer.set(x, y, markerGid));
  }

  const stampOverlaps = [...room.stampOverlaps()];
  const tmj = room.build();
  const wam = buildWam({
    mapUrl: tmjMapUrl(ir.wamPath),
    name: ir.metadata.wam.name,
    description: ir.metadata.wam.description,
    ...(ir.metadata.wam.copyright === null ? {} : { copyright: ir.metadata.wam.copyright }),
    areas,
    tileSize: ir.tileSizePx,
    entityCollections: options.entityCollections,
  });
  return { tmj, wam, stampOverlaps };
}

/** Test helper for asserting compatibility layer creation without recursion. */
export function flatTileLayers(map: TmjMap): TmjTileLayer[] {
  return map.layers.flatMap((layer) =>
    layer.type === "group"
      ? layer.layers.filter((child): child is TmjTileLayer => child.type === "tilelayer")
      : layer.type === "tilelayer"
        ? [layer]
        : [],
  );
}
