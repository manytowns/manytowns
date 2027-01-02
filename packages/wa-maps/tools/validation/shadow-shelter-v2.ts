/**
 * SHADOW-ONLY Shelter-v2 independent content oracle.
 *
 * This tool intentionally assembles the reviewed recipe through the pre-
 * semantic builder APIs. The semantic candidate has a separate RoomSpec ->
 * MapIR -> lowerer path, and tests require their emitted TMJ bytes to agree.
 * Keeping the two paths independent prevents the semantic lowerer from
 * manufacturing its own expected output.
 *
 * Nothing here enters build selection, the world catalog/registry, upload,
 * release, or activation.
 */
import { importedColors, PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import { PROPS } from "../../packs/prop-prefabs.ts";
import { RoomBuilder } from "../../src/builder.ts";
import {
  applyFurnishings,
  placementCollides,
  planFurnishings,
  type FurnishContext,
  type FurnishPlan,
} from "../../src/furnish/planner.ts";
import { cellKey } from "../../src/interiors/lpc-wall-plan.ts";
import { lpcWallMaterialById } from "../../src/interiors/lpc-wall-materials.ts";
import { stampLpcRoom, type LpcRoomShell } from "../../src/interiors/lpc-wall-paint.ts";
import { shelterV2CandidatePropPacksV1 } from "../../test/fixtures/shelter/source/shelter-v2-candidate-compatibility.ts";
import { createShelterV2CandidateRoomSpecV1 } from "../../test/fixtures/shelter/source/current-shelter-v2-candidate.ts";
import type { MapIRV1 } from "../../src/spec/map-ir.ts";
import { materializeRoomSpecV1 } from "../../src/spec/materialize-room-spec.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "../../src/spec/rect-room-shell-prefab.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../../src/synthetic-pack.ts";
import type { TmjMap } from "../../src/tmj.ts";
import type { ValidationRoom } from "./wall-validation-rooms.ts";

export const SHELTER_V2 = {
  // Frozen builder-level recipe, including its one-tile presentation matte.
  // The semantic candidate removes only this matte: acceptance compares the
  // 26x18 crop translated by (-1,-1), never derives this oracle from candidate
  // constants.
  roomSize: { width: 28, height: 20 },
  bounds: { x: 1, y: 1, w: 26, h: 18 },
  northRows: 2,
  material: "wall.lpc.gray",
  doors: [
    { side: "s" as const, pos: 12, width: 2 },
    { side: "e" as const, pos: 8, width: 2 },
  ],
  start: { x: 13, y: 12 },
  zones: [
    {
      zone: "dormitory",
      interior: { x: 2, y: 3, w: 9, h: 9 },
      function: "bedroom" as const,
      density: "normal" as const,
      northAdjacent: true,
    },
    {
      zone: "galley",
      interior: { x: 15, y: 3, w: 11, h: 6 },
      function: "kitchen" as const,
      density: "dense" as const,
      northAdjacent: true,
    },
    {
      zone: "commons",
      interior: { x: 15, y: 12, w: 11, h: 6 },
      function: "social" as const,
      density: "normal" as const,
      northAdjacent: false,
    },
  ],
} as const;

export function shelterV2SpineCells(): Set<string> {
  const spine = new Set<string>();
  for (let y = 9; y <= 17; y += 1) {
    for (let x = 12; x <= 14; x += 1) spine.add(cellKey(x, y));
  }
  for (let x = 12; x <= 25; x += 1) {
    for (let y = 9; y <= 11; y += 1) spine.add(cellKey(x, y));
  }
  return spine;
}

/** Independently derive the runtime-colliding footprint cells of a plan. */
export function planCollisionCells(plan: FurnishPlan): Set<string> {
  const cells = new Set<string>();
  for (const placement of plan.placements) {
    const prefab = PROPS[placement.key]!;
    if (!placementCollides(placement.anchor, prefab)) continue;
    const fx0 = placement.x + (prefab.footprint?.x ?? 0);
    const fw = prefab.footprint?.w ?? prefab.w;
    for (let fy = placement.yBase - prefab.footprintRows + 1; fy <= placement.yBase; fy += 1) {
      for (let fx = fx0; fx < fx0 + fw; fx += 1) cells.add(cellKey(fx, fy));
    }
  }
  return cells;
}

export interface ShadowShelterV2 extends ValidationRoom {
  shell: LpcRoomShell;
  plans: { zone: string; plan: FurnishPlan }[];
  spine: Set<string>;
  overlaps: string[];
}

export function materializeShelterV2Candidate(): MapIRV1 {
  return materializeRoomSpecV1(
    createShelterV2CandidateRoomSpecV1(),
    new Map([[RECT_ROOM_SHELL_PREFAB_V1.id, RECT_ROOM_SHELL_PREFAB_V1]]),
  );
}

export function buildShadowShelterV2(): ShadowShelterV2 {
  const room = new RoomBuilder(SHELTER_V2.roomSize.width, SHELTER_V2.roomSize.height);
  room.registerPack(SYNTHETIC_PACK);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCT_WALLS.pack);
  for (const pack of shelterV2CandidatePropPacksV1()) room.registerPack(pack.pack);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));

  const floorColors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const floorColor = floorColors["Square_Brick_Grey"];
  if (floorColor === undefined) {
    throw new Error("shadow Shelter-v2 cannot resolve Square_Brick_Grey");
  }
  const shell = stampLpcRoom(room, {
    x: SHELTER_V2.bounds.x,
    y: SHELTER_V2.bounds.y,
    w: SHELTER_V2.bounds.w,
    h: SHELTER_V2.bounds.h,
    northRows: SHELTER_V2.northRows,
    floor: {
      pack: PACK_LPCT_BRICKS.pack.name,
      wangSet: "Terrains (legacy)",
      color: floorColor,
    },
    material: lpcWallMaterialById(SHELTER_V2.material),
    pack: PACK_LPCT_WALLS.pack,
    doors: [...SHELTER_V2.doors],
  });

  const spine = shelterV2SpineCells();
  const structuralCollision = new Set(shell.wallCells);
  const accumulatedCollision = new Set(structuralCollision);
  const accumulatedVisual = new Set<string>();
  const navigationDomain = {
    x: SHELTER_V2.bounds.x + 1,
    y: SHELTER_V2.bounds.y + SHELTER_V2.northRows,
    w: SHELTER_V2.bounds.w - 2,
    h: SHELTER_V2.bounds.h - SHELTER_V2.northRows - 1,
  };
  const portApproaches = [
    { x: 25, y: 9 },
    { x: 25, y: 10 },
    { x: 13, y: 17 },
    { x: 14, y: 17 },
  ];
  const plans: { zone: string; plan: FurnishPlan }[] = [];
  for (const zone of SHELTER_V2.zones) {
    const supportWallCells = new Set<string>();
    if (zone.northAdjacent) {
      for (const key of shell.wallCells) {
        const comma = key.indexOf(",");
        const x = Number(key.slice(0, comma));
        const y = Number(key.slice(comma + 1));
        if (
          x >= zone.interior.x &&
          x < zone.interior.x + zone.interior.w &&
          y <= zone.interior.y - 1
        ) {
          supportWallCells.add(key);
        }
      }
    }
    const context: FurnishContext = {
      interior: zone.interior,
      navigationDomain,
      wallCells: supportWallCells,
      northWallRow: zone.interior.y - 1,
      doors: shell.doors.map((door) => door.passage),
      starts: [SHELTER_V2.start],
      portApproaches,
      blockedCells: accumulatedCollision,
      reservedCells: spine,
      blockedVisualCells: accumulatedVisual,
    };
    const plan = planFurnishings(
      {
        function: zone.function,
        density: zone.density,
        seed: `shadow/shelter-v2:${zone.zone}`,
      },
      context,
    );
    applyFurnishings(room, plan);
    for (const key of plan.collisionCells) accumulatedCollision.add(key);
    for (const key of plan.visualCells) accumulatedVisual.add(key);
    plans.push({ zone: zone.zone, plan });
  }

  const overlaps = [...room.stampOverlaps()];
  const tmj: TmjMap = room.build();
  return {
    name: "validation/shadow-shelter-v2",
    tmj,
    shell,
    plans,
    spine,
    overlaps,
  };
}
