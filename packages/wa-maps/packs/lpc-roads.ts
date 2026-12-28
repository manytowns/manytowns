import { join } from "node:path";
import type { RoadKit } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import type { WangTileAnnotation } from "../src/pack.ts";
import type { ProcessedPack } from "./types.ts";
import { PACK_LPCT_STREET } from "./lpc-imported.ts";

const ASSETS = join(REPO_ROOT, "assets");

const fullCorner = (tileId: number): WangTileAnnotation => ({
  tileId,
  wangId: [0, 1, 0, 1, 0, 1, 0, 1],
});

const corner = (
  tileId: number,
  [topLeft, topRight, bottomRight, bottomLeft]: readonly number[],
): WangTileAnnotation => ({
  tileId,
  wangId: [0, topRight!, 0, bottomRight!, 0, bottomLeft!, 0, topLeft!],
});

const edge = (tileId: number, mask: number): WangTileAnnotation => ({
  tileId,
  // bit 1=N, 2=E, 4=S, 8=W
  wangId: [mask & 1 ? 1 : 0, 0, mask & 2 ? 1 : 0, 0, mask & 4 ? 1 : 0, 0, mask & 8 ? 1 : 0, 0],
});

/** The light Basxto asphalt variant; geometry matches the existing dark pack. */
export const PACK_LPC_STREET_LIGHT: ProcessedPack = {
  source: {
    image: join(ASSETS, "lpc-streets-bc16/street_light.png"),
    tileSize: 32,
    columns: 6,
    rows: 4,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "lpc-street-light",
    image: "tilesets/lpc-street-light.png",
    imageWidth: 192,
    imageHeight: 128,
    tileWidth: 32,
    tileHeight: 32,
    columns: 6,
    tileCount: 24,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [
      {
        name: "Asphalt Fill",
        type: "corner",
        colors: ["asphalt"],
        tiles: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22].map(
          fullCorner,
        ),
      },
    ],
    copyright:
      "LPC Streets - Basxto et al. (CC-BY-SA elected; SOURCE.txt provenance)",
  },
  retoneLut: true,
  camera: "avatar-band",
};

/**
 * LPC Modern Streets square sidewalk grammar. The first 5x3 block contains
 * every non-empty corner mask exactly once; the remaining source tiles stay
 * available for future rounded/variant families after visual review.
 */
export const PACK_LPC_SIDEWALK: ProcessedPack = {
  source: {
    image: join(ASSETS, "lpc-modern-streets/terrains/sidewalk_terrain.png"),
    tileSize: 32,
    columns: 10,
    rows: 7,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "lpc-sidewalk",
    image: "tilesets/lpc-sidewalk.png",
    imageWidth: 320,
    imageHeight: 224,
    tileWidth: 32,
    tileHeight: 32,
    columns: 10,
    tileCount: 70,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [
      {
        name: "Sidewalk Square",
        type: "corner",
        colors: ["sidewalk"],
        tiles: [
          corner(0, [0, 0, 1, 0]),
          corner(1, [0, 0, 1, 1]),
          corner(2, [0, 0, 0, 1]),
          corner(3, [1, 1, 0, 1]),
          corner(4, [1, 1, 1, 0]),
          corner(10, [0, 1, 1, 0]),
          corner(11, [1, 1, 1, 1]),
          corner(12, [1, 0, 0, 1]),
          corner(13, [1, 0, 1, 1]),
          corner(14, [0, 1, 1, 1]),
          corner(20, [0, 1, 0, 0]),
          corner(21, [1, 1, 0, 0]),
          corner(22, [1, 0, 0, 0]),
          corner(23, [0, 1, 0, 1]),
          corner(24, [1, 0, 1, 0]),
        ],
      },
    ],
    copyright: "LPC Modern Streets - Faufilage (CC0 1.0)",
  },
  retone: true,
  camera: "avatar-band",
};

/**
 * Solid centerline grammar from LPC Modern Streets. The canonical 5x3 block
 * covers all 15 non-empty N/E/S/W connectivity masks, including endpoints,
 * corners, T junctions, and crosses.
 */
export const PACK_LPC_ROAD_MARKINGS: ProcessedPack = {
  source: {
    image: join(ASSETS, "lpc-modern-streets/terrains/traffic_markings.png"),
    tileSize: 32,
    columns: 10,
    rows: 7,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "lpc-road-markings",
    image: "tilesets/lpc-road-markings.png",
    imageWidth: 320,
    imageHeight: 224,
    tileWidth: 32,
    tileHeight: 32,
    columns: 10,
    tileCount: 70,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [
      {
        name: "Solid Markings",
        type: "edge",
        colors: ["marking"],
        tiles: [
          edge(0, 6),
          edge(1, 12),
          edge(2, 10),
          edge(3, 5),
          edge(4, 7),
          edge(10, 3),
          edge(11, 9),
          edge(12, 11),
          edge(13, 14),
          edge(14, 13),
          edge(20, 1),
          edge(21, 4),
          edge(22, 8),
          edge(23, 2),
          edge(24, 15),
        ],
      },
    ],
    copyright: "LPC Modern Streets - Faufilage (CC0 1.0)",
  },
  // Monochrome white-on-alpha art has no luminance range for the generic
  // tone compressor; the LPC LUT preserves its light paint value.
  retoneLut: true,
  camera: "avatar-band",
};

export const LPC_ROAD_DARK: RoadKit = {
  surface: {
    pack: PACK_LPCT_STREET.pack.name,
    wangSet: "Terrains (legacy)",
    color: 1,
  },
  sidewalk: {
    pack: PACK_LPC_SIDEWALK.pack.name,
    wangSet: "Sidewalk Square",
    color: 1,
  },
  markings: {
    pack: PACK_LPC_ROAD_MARKINGS.pack.name,
    wangSet: "Solid Markings",
    color: 1,
  },
};

export const LPC_ROAD_LIGHT: RoadKit = {
  ...LPC_ROAD_DARK,
  surface: {
    pack: PACK_LPC_STREET_LIGHT.pack.name,
    wangSet: "Asphalt Fill",
    color: 1,
  },
};
