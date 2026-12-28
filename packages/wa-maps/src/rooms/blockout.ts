import type { TilesetPack } from "../pack.ts";
import { RoomBuilder } from "../builder.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../synthetic-pack.ts";
import type { TmjMap } from "../tmj.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { areaProps, buildWam } from "../wam.ts";

/**
 * Walkable AI-concept blockout: the
 * snapped/sliced concept image becomes a room so layout can be FELT at avatar
 * scale before any real tiling. PLACEHOLDER ONLY — never ships (no AI
 * terrain). Interior is deliberately collision-free
 * apart from the border: it is a layout mood-walk, not a playable space.
 */

export interface BlockoutSpec {
  width: number;
  height: number;
  columns: number;
  tileCount: number;
  imageWidth: number;
  imageHeight: number;
  grid: number[];
  source: string;
}

export function buildBlockout(
  spec: BlockoutSpec,
  options: { hubUrl: string; entityCollections: readonly WamEntityCollection[] },
): { tmj: TmjMap; wam: WamFile } {
  const pack: TilesetPack = {
    name: "blockout",
    image: "tilesets/blockout.png",
    imageWidth: spec.imageWidth,
    imageHeight: spec.imageHeight,
    tileWidth: 32,
    tileHeight: 32,
    columns: spec.columns,
    tileCount: spec.tileCount,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright: `AI concept blockout (${spec.source}) — placeholder only, never shipped`,
  };

  const room = new RoomBuilder(spec.width, spec.height);
  room.registerPack(pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setMapProperty("mapName", "Concept Blockout (placeholder)");
  room.setMapProperty(
    "mapDescription",
    "Walkable AI concept — layout evaluation only, art is throwaway.",
  );
  room.setMapProperty("mapCopyright", pack.copyright!);

  const ground = room.addTileLayer("ground");
  for (let i = 0; i < spec.grid.length; i++) {
    ground.layer.data[i] = room.gid(pack.name, spec.grid[i]!);
  }

  const collisions = room.addTileLayer("collisions");
  collisions.outlineRect(
    0,
    0,
    spec.width,
    spec.height,
    room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE),
  );

  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  const midX = Math.floor(spec.width / 2);
  start.set(midX, spec.height - 3, markerGid);
  start.set(midX + 1, spec.height - 3, markerGid);
  collisions.set(midX, spec.height - 1, 0);
  collisions.set(midX + 1, spec.height - 1, 0);

  const tmj = room.build();
  const wam = buildWam({
    mapUrl: "./blockout.tmj",
    name: "Concept Blockout (placeholder)",
    description: "Walkable AI concept — layout evaluation only.",
    entityCollections: options.entityCollections,
    areas: [
      {
        name: "door-to-hub",
        tiles: { x: midX, y: spec.height - 1, width: 2, height: 1 },
        properties: [areaProps.exit(options.hubUrl)],
      },
    ],
  });

  return { tmj, wam };
}
