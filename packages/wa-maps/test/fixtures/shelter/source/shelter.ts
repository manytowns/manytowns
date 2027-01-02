import { importedColors, PACK_LPCT_BRICKS } from "../../../../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING } from "../../../../packs/lpc-revised.ts";
import { RoomBuilder } from "../../../../src/builder.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../../../../src/synthetic-pack.ts";
import type { TmjMap } from "../../../../src/tmj.ts";
import {
  areaProps,
  buildWam,
  type WamEntityCollection,
  type WamFile,
} from "../../../../src/wam.ts";
import { stampRoom } from "../../../../src/rooms/interior.ts";
import { brickEdgingKit } from "../../../../src/rooms/wall-kits.ts";

/**
 * The first STRUCTURAL interior: a walled shelter built entirely from
 * stampRoom/cutDoor — enclosed masonry, a south doorway back to the module
 * lobby, spawn inside. UNDECORATED by design: furniture/deco is a separate pass
 * (owner-decoupled — structure is the "robust enough" bar). This proves the
 * interior structure grammar + the reachability lint compose into a shippable,
 * non-legacy room. The exit rect is DERIVED from the door cut (cutDoor's return),
 * so the opening and the exit can't drift.
 */
export function buildShelter(options: {
  backUrl: string;
  entityCollections: readonly WamEntityCollection[];
}): {
  tmj: TmjMap;
  wam: WamFile;
} {
  const W = 16;
  const H = 12;
  const room = new RoomBuilder(W, H);
  room.registerPack(PACK_LPCR_BRICK_EDGING.pack);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  room.setMapProperty("mapName", "Shelter");
  room.setMapProperty("mapDescription", "A walled shelter (structure only — dressing pending).");
  room.setMapProperty(
    "mapCopyright",
    "Manytowns — generated interior; tiles: LPC (see ATTRIBUTION.md)",
  );

  const BC = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const shell = stampRoom(room, {
    x: 0,
    y: 0,
    w: W,
    h: H,
    floor: {
      pack: PACK_LPCT_BRICKS.pack.name,
      wangSet: "Terrains (legacy)",
      // Calm orthogonal stone grid — reads flatter than the herringbone pavers.
      color: BC["Square_Brick_Grey"] ?? 1,
    },
    // Explicit grey stone nine-slice — placed by ring role, not autotiled.
    wall: brickEdgingKit("grey"),
  });
  // South doorway back to the lobby; its rect feeds the exit area 1:1.
  const door = shell.cutDoor("s", 7, 2);

  // Spawn in the interior, well north of the south door (spawn-on-exit clear).
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  const sx = shell.interior.x + Math.floor(shell.interior.w / 2) - 1;
  const sy = shell.interior.y + 1;
  start.set(sx, sy, markerGid);
  start.set(sx + 1, sy, markerGid);

  const tmj = room.build();
  const wam = buildWam({
    mapUrl: "./shelter.tmj",
    name: "Shelter",
    description: "A walled shelter (structure only).",
    entityCollections: options.entityCollections,
    areas: [
      {
        name: "door-to-lobby",
        tiles: {
          x: door.x,
          y: door.y,
          width: door.width,
          height: door.height,
        },
        properties: [areaProps.exit(options.backUrl)],
      },
    ],
  });
  return { tmj, wam };
}
