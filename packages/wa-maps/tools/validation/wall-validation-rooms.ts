/**
 * LPC wall-material VALIDATION GALLERY (visual/content track).
 *
 * Dev-only room builders proving the face/top pairing of the 20 materials the
 * PR #178 evidence did not render (12 of 32 were verified there), plus the
 * geometry the sheet must survive: taller face bands (2- and 3-row faces,
 * exercising the nine-slice top/mid/bottom rows for the first time), overhang
 * faces, exposed endpoints, 2-thick partitions, and L / T / cross junctions.
 *
 * Lives in tools/ (outside the compiler source closure) and is reachable by
 * NOTHING in the build: not buildAllRooms, not world-spec selection, not
 * world-registry.ts, not upload/release. Rendered locally by
 * tools/validation/render-validation.ts.
 */
import { importedColors, PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import { RoomBuilder } from "../../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../../src/synthetic-pack.ts";
import { cellKey, planLpcWalls } from "../../src/interiors/lpc-wall-plan.ts";
import {
  LPC_WALL_MATERIALS,
  lpcCompositeBindingFor,
  lpcWallMaterialById,
  type LpcWallMaterial,
} from "../../src/interiors/lpc-wall-materials.ts";
import { paintLpcCompositeWalls, stampLpcRoom } from "../../src/interiors/lpc-wall-paint.ts";
import { paintCornerWangFloorRect, type WangMaterial } from "../../src/rooms/interior.ts";
import type { TmjMap } from "../../src/tmj.ts";

/** Face/top pairings visually verified by the PR #178 evidence renders. */
export const VERIFIED_MATERIAL_IDS: readonly string[] = [
  "wall.lpc.pine-beam",
  "wall.lpc.oak",
  "wall.lpc.brick",
  "wall.lpc.temple-red",
  "wall.lpc.fancy-moulding",
  "wall.lpc.panel-cherry",
  "wall.lpc.stone-gray",
  "wall.lpc.adobe-tan",
  "wall.lpc.panel-white",
  "wall.lpc.brick-light",
  "wall.lpc.walnut",
  "wall.lpc.eggshell-moulding-cherry",
];

/** The remaining 20 pairings this gallery renders and reviews. */
export const REMAINING_MATERIAL_IDS: readonly string[] = LPC_WALL_MATERIALS.map(
  (material) => material.id,
).filter((id) => !VERIFIED_MATERIAL_IDS.includes(id));

/** Tall-face representatives (2-row faces; one family per look). */
export const TALL_FACE_MATERIAL_IDS: readonly string[] = [
  "wall.lpc.cabin",
  "wall.lpc.gray",
  "wall.lpc.brick-dark",
  "wall.lpc.simple-moulding",
  "wall.lpc.panel-pine",
  "wall.lpc.adobe-white",
];

/** 3-row face representative — the nine-slice mid row's first render.
 * (brick-dark, NOT brick-dark-2: the latter's face block is blank art.) */
export const TRIPLE_FACE_MATERIAL_ID = "wall.lpc.brick-dark";

export interface ValidationRoom {
  name: string;
  tmj: TmjMap;
}

function newRoom(width: number, height: number): RoomBuilder {
  const room = new RoomBuilder(width, height);
  room.registerPack(SYNTHETIC_PACK);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCT_WALLS.pack);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

function floorMaterial(): WangMaterial {
  const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const color = colors["Square_Brick_Grey"];
  if (color == null) throw new Error("validation rooms need Square_Brick_Grey");
  return { pack: PACK_LPCT_BRICKS.pack.name, wangSet: "Terrains (legacy)", color };
}

function paintShape(
  room: RoomBuilder,
  material: LpcWallMaterial,
  wallCells: Set<string>,
  floorCells: Set<string>,
  faceRows = 0,
  facePlacement: "overhang" | "in-band" = "overhang",
): void {
  const binding = lpcCompositeBindingFor(material, { faceRows, facePlacement });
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

/** Gallery A: the 20 remaining materials as 2-row-band rooms with doors. */
export function buildRemainingMaterialsGallery(): ValidationRoom {
  const roomW = 9;
  const roomH = 7;
  const gap = 2;
  const cols = 5;
  const rows = Math.ceil(REMAINING_MATERIAL_IDS.length / cols);
  const room = newRoom(gap + cols * (roomW + gap), gap + rows * (roomH + gap));
  const floor = floorMaterial();
  REMAINING_MATERIAL_IDS.forEach((materialId, index) => {
    const material = lpcWallMaterialById(materialId);
    stampLpcRoom(room, {
      x: gap + (index % cols) * (roomW + gap),
      y: gap + Math.floor(index / cols) * (roomH + gap),
      w: roomW,
      h: roomH,
      // Faceless materials (blank face art on the sheet) render ceilings-only.
      northRows: material.facesDrawn ? 2 : 1,
      floor,
      material,
      pack: PACK_LPCT_WALLS.pack,
      doors: [{ side: "s", pos: 3, width: 2 }],
    });
  });
  return { name: "validation/walls-remaining-20", tmj: room.build() };
}

/**
 * Gallery B: taller faces. Six materials with 2-row in-band faces (nine-slice
 * top+bottom rows) and one with a 3-row face (the mid row's first render).
 */
export function buildTallFacesGallery(): ValidationRoom {
  const roomW = 10;
  const roomH = 9;
  const gap = 2;
  const cols = 4;
  const entries = [
    ...TALL_FACE_MATERIAL_IDS.map((id) => ({ id, northRows: 3 })),
    { id: TRIPLE_FACE_MATERIAL_ID, northRows: 4 },
  ];
  const rows = Math.ceil(entries.length / cols);
  const room = newRoom(gap + cols * (roomW + gap), gap + rows * (roomH + gap + 1));
  const floor = floorMaterial();
  entries.forEach((entry, index) => {
    stampLpcRoom(room, {
      x: gap + (index % cols) * (roomW + gap),
      y: gap + Math.floor(index / cols) * (roomH + gap + 1),
      w: roomW,
      h: roomH,
      northRows: entry.northRows,
      floor,
      material: lpcWallMaterialById(entry.id),
      pack: PACK_LPCT_WALLS.pack,
      doors: [{ side: "s", pos: 4, width: 2 }],
    });
  });
  return { name: "validation/walls-tall-faces", tmj: room.build() };
}

/**
 * Gallery C: geometry sweep in remaining-material skins — concave L, 2-thick
 * cross junction, endpoint stub, the 2-thick partition (the 1-tile form is
 * rejected: its annotated piece ships blank art), and an overhang-face ring.
 */
export function buildGeometryGallery(): ValidationRoom {
  const room = newRoom(78, 16);
  const floor = floorMaterial();

  // Concave L (cherry), ceilings only.
  {
    const material = lpcWallMaterialById("wall.lpc.cherry");
    const floorCells = new Set<string>();
    for (let y = 3; y <= 6; y += 1) for (let x = 3; x <= 10; x += 1) floorCells.add(cellKey(x, y));
    for (let y = 3; y <= 12; y += 1) for (let x = 3; x <= 6; x += 1) floorCells.add(cellKey(x, y));
    const wallCells = new Set<string>();
    for (let y = 1; y <= 14; y += 1) {
      for (let x = 1; x <= 12; x += 1) {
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
    paintCornerWangFloorRect(room, { x: 2, y: 2, width: 10, height: 12 }, floor);
    paintShape(room, material, wallCells, floorCells);
  }

  // 2-thick cross junction (temple-blue).
  {
    const material = lpcWallMaterialById("wall.lpc.temple-blue");
    const x0 = 15;
    const y0 = 2;
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: 12, height: 12 }, floor);
    const wallCells = new Set<string>();
    const floorCells = new Set<string>();
    for (let y = 0; y < 12; y += 1) {
      for (let x = 0; x < 12; x += 1) {
        const band = x === 5 || x === 6 || y === 5 || y === 6;
        (band ? wallCells : floorCells).add(cellKey(x0 + x, y0 + y));
      }
    }
    paintShape(room, material, wallCells, floorCells);
  }

  // Endpoint stub room (brick-white).
  {
    const material = lpcWallMaterialById("wall.lpc.brick-white");
    const x0 = 29;
    const y0 = 2;
    const w = 12;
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
      wallCells.add(cellKey(x0 + 5, y));
      wallCells.add(cellKey(x0 + 6, y));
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

  // 2-thick partition between two floors (white) — the CORRECT thin-wall
  // form; the annotated 1-tile "1111" piece ships blank art and is rejected.
  {
    const material = lpcWallMaterialById("wall.lpc.white");
    const x0 = 44;
    const y0 = 2;
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: 8, height: 12 }, floor);
    const wallCells = new Set<string>();
    const floorCells = new Set<string>();
    for (let y = y0; y < y0 + 12; y += 1) {
      for (let x = x0; x < x0 + 8; x += 1) {
        const wall = (x === x0 + 3 || x === x0 + 4) && y >= y0 + 2 && y <= y0 + 9;
        (wall ? wallCells : floorCells).add(cellKey(x, y));
      }
    }
    paintShape(room, material, wallCells, floorCells);
  }

  // Overhang-face ring (pine): 1-tile ring, face on the floor row.
  {
    const material = lpcWallMaterialById("wall.lpc.pine");
    const x0 = 53;
    const y0 = 2;
    const w = 8;
    const h = 12;
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: w, height: h }, floor);
    const wallCells = new Set<string>();
    const floorCells = new Set<string>();
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        const ring = y === y0 || x === x0 || x === x0 + w - 1 || y === y0 + h - 1;
        (ring ? wallCells : floorCells).add(cellKey(x, y));
      }
    }
    paintShape(room, material, wallCells, floorCells, 1, "overhang");
  }

  // 2-thick three-arm T junction (oak-beam): horizontal bar + south stem,
  // floor everywhere around — the production planner resolves the junction
  // shoulders as single-corner pieces (asserted in validation-track tests).
  {
    const material = lpcWallMaterialById("wall.lpc.oak-beam");
    const x0 = 63;
    const y0 = 2;
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: 14, height: 12 }, floor);
    const wallCells = new Set<string>();
    const floorCells = new Set<string>();
    for (let y = y0; y < y0 + 12; y += 1) {
      for (let x = x0; x < x0 + 14; x += 1) {
        const bar = y === y0 + 2 || y === y0 + 3;
        const stem = (x === x0 + 6 || x === x0 + 7) && y >= y0 + 4 && y <= y0 + 10;
        (bar || stem ? wallCells : floorCells).add(cellKey(x, y));
      }
    }
    paintShape(room, material, wallCells, floorCells);
  }

  return { name: "validation/walls-geometry", tmj: room.build() };
}

export function buildWallValidationRooms(): ValidationRoom[] {
  return [buildRemainingMaterialsGallery(), buildTallFacesGallery(), buildGeometryGallery()];
}
