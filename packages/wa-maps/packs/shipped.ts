import { PACK_BRICK_FRONTS } from "./brick-fronts.ts";
import { CITY_CORNER_PACKS } from "./bent-walls.ts";
import { SLOPED_ROOF_PACKS } from "./sloped-roofs.ts";
import { PACK_CABIN_DOORS, PACK_CABIN_WINDOWS, PACK_STEP_DOORS } from "./cabin-fronts.ts";
import { PACK_CABIN_PORCH } from "./cabin-porch.ts";
import { PACK_CITY_DAMAGE } from "./broken-walls.ts";
import { PACK_CITY_FRONTS } from "./city-fronts.ts";
import { PACK_CITY_STREETS } from "./city-streets.ts";
import { PACK_FITTINGS } from "./fittings.ts";
import { assertGameCatalog, folderForSourcePath } from "./catalog.ts";
import {
  LPC_IMPORTED_PACKS,
  PACK_LPCT_CONTAINERS,
  PACK_LPCT_TREES,
  PACK_LPCU_PROPS,
} from "./lpc-imported.ts";
import {
  PACK_LPCR_BRICK_EDGING,
  PACK_LPCR_BUILDINGS,
  PACK_LPCR_TERRAIN,
  PACK_LPCW_DOORS,
  PACK_LPCW_WINDOWS,
} from "./lpc-revised.ts";
import { PACK_LPCR_PANELED_HOUSE } from "./lpcr-paneled-house.ts";
import { LPCR_ROOFING_PACKS } from "./lpcr-roofing.ts";
import { PACK_LPC_FENCE } from "./lpc-streets.ts";
import { PACK_LPC_ROAD_MARKINGS, PACK_LPC_SIDEWALK, PACK_LPC_STREET_LIGHT } from "./lpc-roads.ts";
import { ON_DEMAND_PROP_PACKS, PROP_PACKS } from "./prop-prefabs.ts";
import { PACK_RUINED_SHOPS } from "./ruined-shops.ts";
import { finishedPacks, gameFolder, gamePropLayers, gamePropPacks } from "../src/game-props.ts";
import type { ProcessedPack } from "./types.ts";
import { PACK_CLEAN_CARS, WRECK_PACKS } from "./wrecks.ts";

/**
 * The authoritative list of player-facing art packs the build ships
 * (normalized to WORLD_TILE_PX + extruded). SINGLE SOURCE OF TRUTH: build.ts
 * processes these, and the catalog utilization lint checks against them, so
 * a pack can't quietly ship without a catalog row OR be cataloged
 * "active-lpc" while wired into nothing (the dark-inventory problem).
 */
export const SHIPPED_PACKS: ProcessedPack[] = [
  PACK_LPC_FENCE,
  PACK_LPC_STREET_LIGHT,
  PACK_LPC_SIDEWALK,
  PACK_LPC_ROAD_MARKINGS,
  PACK_LPCR_TERRAIN,
  PACK_LPCR_BUILDINGS,
  PACK_LPCR_BRICK_EDGING,
  PACK_LPCW_DOORS,
  PACK_LPCW_WINDOWS,
  PACK_LPCR_PANELED_HOUSE,
  ...LPCR_ROOFING_PACKS,
  ...LPC_IMPORTED_PACKS,
  PACK_LPCT_TREES,
  PACK_LPCT_CONTAINERS,
  PACK_LPCU_PROPS,
  ...PROP_PACKS,
  ...WRECK_PACKS,
  PACK_RUINED_SHOPS,
  PACK_CABIN_DOORS,
  PACK_CABIN_WINDOWS,
  PACK_CABIN_PORCH,
  PACK_STEP_DOORS,
  PACK_BRICK_FRONTS,
  PACK_CITY_STREETS,
  PACK_CITY_FRONTS,
  PACK_FITTINGS,
  ...CITY_CORNER_PACKS,
  ...SLOPED_ROOF_PACKS,
  PACK_CITY_DAMAGE,
  PACK_CLEAN_CARS,
  ...ON_DEMAND_PROP_PACKS,
];

const unfinishedPacks = (): ProcessedPack[] => [...SHIPPED_PACKS, ...gamePropPacks()];

/** The engine's sheets and then the game's: what a build ships for this game. */
export const shippedPacks = (): ProcessedPack[] => finishedPacks(unfinishedPacks());

/** Stops a game whose sheets or folders have names the engine uses, or no credits, or that has a
 * finished picture for a sheet that isn't there. */
export function assertGamePropsFit(): void {
  assertGameCatalog();
  const engines = new Set(SHIPPED_PACKS.map(({ pack }) => pack.name));
  for (const { pack } of gamePropPacks()) {
    if (engines.has(pack.name) || !/^props-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(pack.name)) {
      throw new Error(
        `The game cannot call a sheet "${pack.name}": it has to start with "props-", and the engine must not have one of that name.`,
      );
    }
  }
  const all = new Set(unfinishedPacks().map(({ pack }) => pack.name));
  for (const { game, finished = {} } of gamePropLayers()) {
    const unknown = Object.keys(finished).filter((name) => !all.has(name));
    if (unknown.length === 0) continue;
    throw new Error(
      `${gameFolder(game)}/props/finished.json names sheets that aren't there: ${unknown.join(", ")}.`,
    );
  }
}

/**
 * Folders consumed by the prop-markup pipeline (tools/parse-prop-markup.py)
 * that don't otherwise appear as a SHIPPED_PACKS source image — they feed
 * the composed prop atlases. Kept in sync with that tool's SHEETS.
 */
export const MARKUP_SOURCE_FOLDERS = [
  // `compose-props.py` builds lpc-composed/props.png from this Objects tree.
  "lpc-revised-upstream",
  // The everyday set, cut from it (markup/authored-prop-regions.json).
  "lpc-revised-everyday",
  // Market stalls put together from other packs' pieces (markup/authored-prop-regions.json).
  "lpc-market-stalls",
  // A garden, an orchard and a boat, out of other packs (markup/authored-prop-regions.json).
  "lpc-everyday-garden",
  // Interactive candidate review and mask-preserving runtime promotion sources.
  "home-objects",
  "lpc-city-inside",
  "lpc-city-outside",
  "lpc-conifers",
  "lpc-desert-ruins",
  "lpc-flowers-plants-fungi-wood",
  "lpc-house-interior-and-decorations",
  "lpc-medieval-village-decorations",
  "lpc-trees",
  "lpc-windows-doors",
  "lpc-containers",
  "lpc-beach-desert",
  "lpc-rocks",
  "lpc-signposts-graves",
  "lpc-composed",
];

/** Folders sourced by the character/WOKA pipeline, including marker preprocessing. */
export const CHARACTER_SOURCE_FOLDERS = [
  "undead lpc pack", // packages/avatar-media/tools/process-undead-pack.py -> universal-lpc-generator/undead
  "universal-lpc-generator",
];

/** Every assets/ folder actually wired into a shipped pack or pipeline. */
export function utilizedFolders(): Set<string> {
  const set = new Set<string>();
  // A finished picture is made from the one it replaces, whose artists stay credited.
  for (const p of [...unfinishedPacks(), ...shippedPacks()]) {
    const f = folderForSourcePath(p.source.image);
    if (f) set.add(f);
  }
  for (const f of MARKUP_SOURCE_FOLDERS) set.add(f);
  for (const f of CHARACTER_SOURCE_FOLDERS) set.add(f);
  return set;
}
