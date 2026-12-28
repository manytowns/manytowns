import { RoomBuilder } from "../builder.ts";
import {
  COLLIDER_TILE,
  CRATE_TILE,
  FLOOR_TILE,
  MARKER_TILE,
  SYNTHETIC_PACK,
} from "../synthetic-pack.ts";
import type { TmjMap } from "../tmj.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { areaProps, buildWam } from "../wam.ts";

/**
 * Pipeline-proof room using only the synthetic tileset: wang terrain, collision
 * border, props, start marker, and one WAM area of each kind we care about
 * (start, silent, character hub, megaphone stage pair).
 */
export function buildTestRoom(
  viewerUrl: string,
  entityCollections: readonly WamEntityCollection[],
): {
  tmj: TmjMap;
  wam: WamFile;
} {
  const W = 24;
  const H = 16;
  const room = new RoomBuilder(W, H);
  room.registerPack(SYNTHETIC_PACK);
  room.setMapProperty("mapName", "Generator Test Room");
  room.setMapProperty("mapDescription", "Synthetic-tileset proof of the map pipeline.");
  room.setMapProperty("mapCopyright", "Manytowns — generated");

  // Terrain: dust field with a rock outcrop in the north-east quadrant.
  // Corner grid is (H+1) x (W+1); 1 = dust, 2 = rock.
  const corners = Array.from({ length: H + 1 }, (_, y) =>
    Array.from({ length: W + 1 }, (_, x) => (y <= 5 && x >= 14 && x <= 21 ? 2 : 1)),
  );
  const ground = room.addTileLayer("ground");
  room.paintCornerTerrain(ground, SYNTHETIC_PACK.name, "ground", corners);

  // Floor plates: a path from spawn toward the character hub.
  const floor = room.addTileLayer("floor");
  const floorGid = room.gid(SYNTHETIC_PACK.name, FLOOR_TILE);
  floor.fillRect(3, 8, 14, 2, floorGid);
  floor.fillRect(15, 5, 2, 5, floorGid);

  // Furniture: crates (collide via tileset property).
  const furniture = room.addTileLayer("furniture");
  const crateGid = room.gid(SYNTHETIC_PACK.name, CRATE_TILE);
  furniture.set(6, 6, crateGid);
  furniture.set(7, 6, crateGid);
  furniture.set(6, 12, crateGid);

  // Collision border around the map edge.
  const collisions = room.addTileLayer("collisions");
  collisions.outlineRect(0, 0, W, H, room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));

  // Spawn markers (Tiled-style start layer).
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  start.set(3, 9, markerGid);
  start.set(4, 9, markerGid);

  const tmj = room.build();

  const wam = buildWam({
    mapUrl: "./generator-test.tmj",
    name: "Generator Test Room",
    description: "Synthetic-tileset proof of the map pipeline.",
    entityCollections,
    areas: [
      {
        name: "character-hub",
        tiles: { x: 15, y: 4, width: 2, height: 2 },
        properties: [
          areaProps.openWebsite(viewerUrl, {
            trigger: "onaction",
            triggerMessage: "Press SPACE to open your character file",
            width: 50,
            closable: true,
          }),
        ],
      },
      {
        name: "stage-podium",
        tiles: { x: 18, y: 10, width: 3, height: 2 },
        properties: [areaProps.speakerMegaphone("test-stage")],
      },
      {
        name: "stage-audience",
        tiles: { x: 10, y: 10, width: 7, height: 5 },
        properties: [areaProps.listenerMegaphone("test-stage")],
      },
    ],
  });

  return { tmj, wam };
}
