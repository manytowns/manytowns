import { RoomBuilder } from "../../builder.ts";
import {
  COLLIDER_TILE,
  DIGIT_TILE_0,
  FLOOR_TILE,
  FRAME_TILE,
  MARKER_TILE,
  MAT_TILE,
  SYNTHETIC_PACK,
} from "../../synthetic-pack.ts";
import type { TmjMap } from "../../tmj.ts";
import type { WamEntityCollection, WamFile } from "../../wam.ts";
import { areaProps, buildWam } from "../../wam.ts";
import { NPC_DRIVER_SCRIPT_NAME } from "../../../client/npc-driver-script.ts";
import { stampText } from "../zoo/text.ts";

export const SPATIAL_BOT_TEST_ROOM_PATH = "test/spatial-bot";
export const SPATIAL_BOT_TEST_ROOM_SIZE = { width: 120, height: 20 } as const;
export const SPATIAL_BOT_TEST_SPAWN = { x: 60, y: 10 } as const;

/**
 * Deterministic, asset-free range for browser-driven voice and movement tests.
 * It deliberately contains no ambient audio sources: every decoded track and
 * every MediaStream Web Audio graph must belong to a test participant.
 */
export function buildSpatialBotTestRoom(options: {
  backUrl: string;
  entityCollections: readonly WamEntityCollection[];
}): {
  tmj: TmjMap;
  wam: WamFile;
} {
  const { width: W, height: H } = SPATIAL_BOT_TEST_ROOM_SIZE;
  const room = new RoomBuilder(W, H);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  room.setMapProperty("mapName", "Spatial Bot Test Range");
  room.setMapProperty(
    "mapDescription",
    "Deterministic room for automated voice, attenuation, movement, and NPC behavior tests.",
  );
  room.setMapProperty("mapCopyright", "Manytowns - generated synthetic test map");
  room.setMapProperty("manytownsTestMap", true);
  room.setMapProperty("script", NPC_DRIVER_SCRIPT_NAME);
  room.setMapProperty("spatialTestSpawnX", SPATIAL_BOT_TEST_SPAWN.x);
  room.setMapProperty("spatialTestSpawnY", SPATIAL_BOT_TEST_SPAWN.y);

  const corners = Array.from({ length: H + 1 }, () => new Array<number>(W + 1).fill(1));
  room.paintCornerTerrain(room.layer("ground"), SYNTHETIC_PACK.name, "ground", corners);

  const floor = room.addTileLayer("floor");
  const floorGid = room.gid(SYNTHETIC_PACK.name, FLOOR_TILE);
  floor.fillRect(2, 8, W - 4, 5, floorGid);
  floor.fillRect(SPATIAL_BOT_TEST_SPAWN.x - 1, 12, 3, H - 12, floorGid);

  const guide = room.addTileLayer("deco");
  const frameGid = room.gid(SYNTHETIC_PACK.name, FRAME_TILE);
  for (let x = 10, marker = 0; x < W - 5; x += 10, marker += 1) {
    guide.set(x, 7, frameGid);
    guide.set(x, 13, frameGid);
    guide.set(x, 6, room.gid(SYNTHETIC_PACK.name, DIGIT_TILE_0 + (marker % 10)));
  }

  room.addTileLayer("labels");
  stampText(room, "labels", 2, 2, "SPATIAL BOT TEST RANGE");
  stampText(room, "labels", 2, 3, "VOICE AND MOVEMENT ONLY");

  room.collideOutline(0, 0, W, H);
  room.clearCollision(SPATIAL_BOT_TEST_SPAWN.x - 1, H - 1);
  room.clearCollision(SPATIAL_BOT_TEST_SPAWN.x, H - 1);

  const start = room.addTileLayer("start");
  start.set(
    SPATIAL_BOT_TEST_SPAWN.x,
    SPATIAL_BOT_TEST_SPAWN.y,
    room.gid(SYNTHETIC_PACK.name, MARKER_TILE),
  );

  const matGid = room.gid(SYNTHETIC_PACK.name, MAT_TILE);
  guide.set(SPATIAL_BOT_TEST_SPAWN.x - 1, H - 1, matGid);
  guide.set(SPATIAL_BOT_TEST_SPAWN.x, H - 1, matGid);

  const tmj = room.build();
  const wam = buildWam({
    mapUrl: "./spatial-bot.tmj",
    name: "Spatial Bot Test Range",
    description: "Isolated automated test range for room-spatial voice and bot movement.",
    entityCollections: options.entityCollections,
    vendor: { manytowns: { voiceMode: "roomSpatial" } },
    areas: [
      {
        name: "gate-out",
        tiles: {
          x: SPATIAL_BOT_TEST_SPAWN.x - 1,
          y: H - 1,
          width: 2,
          height: 1,
        },
        properties: [areaProps.exit(options.backUrl)],
      },
    ],
  });

  return { tmj, wam };
}
