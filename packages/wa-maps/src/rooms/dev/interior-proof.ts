/**
 * DEV-ONLY interior proof rooms — the walkable/renderable evidence for the
 * LPC composite-wall assembler and the furnisher.
 *
 * Deliberately OUTSIDE every publication surface: nothing here is called by
 * buildAllRooms, listed in the world spec, present in world-registry.ts or
 * the DB rooms, or reachable by the upload/release flow. Tests build these
 * rooms in-memory; tools/render-interior-proof.ts renders them to PNGs for
 * review evidence. Promotion into any selected world is a separate, explicit
 * decision.
 */
import { importedColors, PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../../../packs/lpc-imported.ts";
import { PROP_PACKS } from "../../../packs/prop-prefabs.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../../../packs/prop-prefabs.promoted.generated.ts";
import { RoomBuilder } from "../../builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../../synthetic-pack.ts";
import {
  applyFurnishings,
  furnishContextFromShell,
  planFurnishings,
  type FurnishFunction,
} from "../../furnish/planner.ts";
import { cellKey, planLpcWalls } from "../../interiors/lpc-wall-plan.ts";
import {
  lpcCompositeBindingFor,
  lpcWallMaterialById,
  type LpcWallMaterial,
} from "../../interiors/lpc-wall-materials.ts";
import {
  paintLpcCompositeWalls,
  stampLpcRoom,
} from "../../interiors/lpc-wall-paint.ts";
import { paintCornerWangFloorRect, type WangMaterial } from "../interior.ts";
import type { TmjMap } from "../../tmj.ts";

export interface InteriorProofRoom {
  /** Dev-namespace slug; never a registry/world path. */
  name: string;
  tmj: TmjMap;
}

/** The representative materials the showcase renders (one per family). */
export const SHOWCASE_MATERIAL_IDS: readonly string[] = [
  "wall.lpc.pine-beam",
  "wall.lpc.oak",
  "wall.lpc.brick",
  "wall.lpc.temple-red",
  "wall.lpc.fancy-moulding",
  "wall.lpc.panel-cherry",
  "wall.lpc.stone-gray",
  "wall.lpc.adobe-tan",
];

export const FURNISHED_SCENES: readonly {
  scene: FurnishFunction;
  materialId: string;
}[] = [
  { scene: "bedroom", materialId: "wall.lpc.panel-white" },
  { scene: "kitchen", materialId: "wall.lpc.brick-light" },
  { scene: "study", materialId: "wall.lpc.walnut" },
  { scene: "parlor", materialId: "wall.lpc.eggshell-moulding-cherry" },
];

const INTERIOR_PACK_NAMES = new Set(
  Object.values(PROMOTED_PROP_PREFAB_SHEETS).map((sheet) => sheet.packName),
);

function newRoom(width: number, height: number, withProps: boolean): RoomBuilder {
  const room = new RoomBuilder(width, height);
  room.registerPack(SYNTHETIC_PACK);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCT_WALLS.pack);
  if (withProps) {
    for (const pack of PROP_PACKS) {
      if (INTERIOR_PACK_NAMES.has(pack.pack.name)) room.registerPack(pack.pack);
    }
  }
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

function proofFloor(): WangMaterial {
  const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const color = colors["Square_Brick_Grey"];
  if (color == null) throw new Error("proof rooms need Square_Brick_Grey in lpct-bricks");
  return { pack: PACK_LPCT_BRICKS.pack.name, wangSet: "Terrains (legacy)", color };
}

/** Paint a hand-shaped wall set (ceilings only) and collide exactly its cells. */
function paintShape(
  room: RoomBuilder,
  material: LpcWallMaterial,
  wallCells: Set<string>,
  floorCells: Set<string>,
): void {
  const binding = lpcCompositeBindingFor(material, { faceRows: 0 });
  const plan = planLpcWalls({
    wallCells,
    floorCells,
    faceRows: binding.faceRows,
    facePlacement: binding.facePlacement,
  });
  paintLpcCompositeWalls(room, { pack: PACK_LPCT_WALLS.pack, binding, plan });
  for (const key of wallCells) {
    const comma = key.indexOf(",");
    room.collide(Number(key.slice(0, comma)), Number(key.slice(comma + 1)));
  }
}

/**
 * Hall 1 — material showcase: eight representative materials as furnished-
 * ready rect rooms (2-row north band, in-band faces, a south door each),
 * then the junction row: a concave L, a 2-thick cross junction, and a room
 * with a partition stub (exposed endpoint caps).
 */
export function buildWallShowcase(): InteriorProofRoom {
  const roomW = 9;
  const roomH = 7;
  const gap = 2;
  const cols = 4;
  const width = gap + cols * (roomW + gap);
  const junctionTop = gap + 2 * (roomH + gap);
  const height = junctionTop + 14 + gap;
  const room = newRoom(width, height, false);
  const floor = proofFloor();

  SHOWCASE_MATERIAL_IDS.forEach((materialId, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    stampLpcRoom(room, {
      x: gap + col * (roomW + gap),
      y: gap + row * (roomH + gap),
      w: roomW,
      h: roomH,
      floor,
      material: lpcWallMaterialById(materialId),
      pack: PACK_LPCT_WALLS.pack,
      doors: [{ side: "s", pos: 3, width: 2 }],
    });
  });

  // Concave L room (1-tile ring, ceilings only — the junction-resolution demo).
  {
    const material = lpcWallMaterialById("wall.lpc.stone-white");
    const x0 = gap;
    const y0 = junctionTop;
    const floorCells = new Set<string>();
    for (let y = y0 + 1; y <= y0 + 4; y += 1) {
      for (let x = x0 + 1; x <= x0 + 10; x += 1) floorCells.add(cellKey(x, y));
    }
    for (let y = y0 + 1; y <= y0 + 11; y += 1) {
      for (let x = x0 + 1; x <= x0 + 4; x += 1) floorCells.add(cellKey(x, y));
    }
    const wallCells = new Set<string>();
    for (let y = y0 - 1; y <= y0 + 13; y += 1) {
      for (let x = x0 - 1; x <= x0 + 12; x += 1) {
        const key = cellKey(x, y);
        if (floorCells.has(key)) continue;
        let touches = false;
        for (let dy = -1; dy <= 1 && !touches; dy += 1) {
          for (let dx = -1; dx <= 1 && !touches; dx += 1) {
            if (floorCells.has(cellKey(x + dx, y + dy))) touches = true;
          }
        }
        if (touches) wallCells.add(key);
      }
    }
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: 12, height: 13 }, floor);
    paintShape(room, material, wallCells, floorCells);
  }

  // 2-thick cross junction between four floor quadrants.
  {
    const material = lpcWallMaterialById("wall.lpc.brick-gray");
    const x0 = gap + 14;
    const y0 = junctionTop;
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: 12, height: 12 }, floor);
    const wallCells = new Set<string>();
    const floorCells = new Set<string>();
    for (let y = 0; y < 12; y += 1) {
      for (let x = 0; x < 12; x += 1) {
        const key = cellKey(x0 + x, y0 + y);
        (x === 5 || x === 6 || y === 5 || y === 6 ? wallCells : floorCells).add(key);
      }
    }
    paintShape(room, material, wallCells, floorCells);
  }

  // Partition stub: a rect room with a 2-thick wall stub from the north band —
  // exposed endpoint caps + inner corners where the stub meets the band.
  {
    const material = lpcWallMaterialById("wall.lpc.soft-stone-tan");
    const x0 = gap + 28;
    const y0 = junctionTop;
    const w = 13;
    const h = 12;
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: w, height: h }, floor);
    const wallCells = new Set<string>();
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        if (y === y0 || x === x0 || x === x0 + w - 1 || y === y0 + h - 1) {
          wallCells.add(cellKey(x, y));
        }
      }
    }
    for (let y = y0 + 1; y <= y0 + 6; y += 1) {
      wallCells.add(cellKey(x0 + 6, y));
      wallCells.add(cellKey(x0 + 7, y));
    }
    const floorCells = new Set<string>();
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        const key = cellKey(x, y);
        if (!wallCells.has(key)) floorCells.add(key);
      }
    }
    paintShape(room, material, wallCells, floorCells);
  }

  return { name: "dev/interior-proof/walls-showcase", tmj: room.build() };
}

/** One furnished scene: LPC shell + deterministic furnishing, normal density. */
export function buildFurnishedScene(scene: FurnishFunction, materialId: string): InteriorProofRoom {
  const room = newRoom(18, 15, true);
  const shell = stampLpcRoom(room, {
    x: 1,
    y: 1,
    w: 16,
    h: 13,
    floor: proofFloor(),
    material: lpcWallMaterialById(materialId),
    pack: PACK_LPCT_WALLS.pack,
    doors: [{ side: "s", pos: 7, width: 2 }],
  });
  const start = { x: 12, y: 10 };
  const plan = planFurnishings(
    { function: scene, density: "normal", seed: `dev/interior-proof:${scene}` },
    furnishContextFromShell(shell, { starts: [start] }),
  );
  applyFurnishings(room, plan);
  return { name: `dev/interior-proof/${scene}`, tmj: room.build() };
}

export function buildInteriorProofRooms(): InteriorProofRoom[] {
  return [
    buildWallShowcase(),
    ...FURNISHED_SCENES.map(({ scene, materialId }) => buildFurnishedScene(scene, materialId)),
  ];
}
