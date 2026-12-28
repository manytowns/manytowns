import { join } from "node:path";
import type { MaterializedStaticExteriorBindingV1 } from "../src/exteriors/materialized-static-exterior.ts";
import type { ProcessedPack } from "./types.ts";

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");
const COPYRIGHT =
  "Paneled House A — Lanea Zimmerman / Eliza Wyatt (DeathsDarling); " +
  "OGA-BY 3.0 elected (CREDITS-lpcr-paneled-house.txt ships)";

/**
 * One exact, reviewed 5x5 extraction from LPC Revised's Structure/Structures
 * quarry. The source sprite remains precomposed; semantic masks own its render
 * split and collision.
 */
export const PACK_LPCR_PANELED_HOUSE: ProcessedPack = {
  retoneLut: true,
  camera: "avatar-band",
  source: {
    image: join(
      REPO_ROOT,
      "assets",
      "lpcr-paneled-house",
      "paneled-house-a.png",
    ),
    tileSize: 32,
    columns: 5,
    rows: 5,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: "lpcr-paneled-house",
    image: "tilesets/lpcr-paneled-house.png",
    imageWidth: 160,
    imageHeight: 160,
    tileWidth: 32,
    tileHeight: 32,
    columns: 5,
    tileCount: 25,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright: COPYRIGHT,
  },
};

/**
 * Compatibility-profile binding only: local IDs stay out of semantic
 * RoomSpec/MapIR contracts.
 */
export const LPCR_PANELED_HOUSE_BINDING = {
  packName: PACK_LPCR_PANELED_HOUSE.pack.name,
  sourceColumn: 0,
  sourceRow: 0,
  widthTiles: 5,
  heightTiles: 5,
} as const satisfies MaterializedStaticExteriorBindingV1;
