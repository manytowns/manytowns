import { FRONT_PREFABS } from "./brick-fronts.ts";
import { join } from "node:path";
import type { Prefab } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import { gamePieces } from "../src/game-pieces.ts";
import { propPrefab, propSheetPack, withGameProps } from "../src/game-props.ts";
import { PROP_PREFAB_SHEETS, type GeneratedPrefabSheet } from "./prop-prefabs.generated.ts";
import {
  PROMOTED_PROP_PREFAB_SHEETS,
  type PromotedPrefab,
} from "./prop-prefabs.promoted.generated.ts";
import type { ProcessedPack } from "./types.ts";
import { CARS, PACK_CARS } from "./wrecks.ts";

/**
 * The owner-curated prop prefab library: 685
 * sprites from eight upstream sheets, reviewed box-by-box in the
 * markup/prop-extents loop, composed onto tile-aligned atlases by
 * tools/parse-prop-markup.py. This is the room vocabulary —
 * every chest, barrel, door, window, wreck, and dead tree the rebuilds
 * stamp comes from PROPS.
 *
 * Retone routing follows the source palettes: trees/containers/
 * rocks are classic-LPC-palette sheets (tone-mapped Oklab), the
 * windows-doors sheets are LPC-Revised-palette (exact-LUT path).
 */

const LEGACY_SHEET_PACKS: Record<string, { name: string; retoneLut: boolean; copyright: string }> =
  {
    "trees-dead": {
      name: "props-trees",
      retoneLut: false,
      copyright:
        "[LPC] Trees — bluecarrot16 et al. (CC-BY-SA elected; " + "CREDITS-trees.txt ships)",
    },
    doors: {
      name: "props-doors",
      retoneLut: true,
      copyright:
        "[LPC] Windows & Doors — bluecarrot16 et al. (CC-BY-SA elected; " +
        "credits in ATTRIBUTION.md register + folder SOURCE.txt)",
    },
    windows: {
      name: "props-windows",
      retoneLut: true,
      copyright:
        "[LPC] Windows & Doors — bluecarrot16 et al. (CC-BY-SA elected; " +
        "credits in ATTRIBUTION.md register + folder SOURCE.txt)",
    },
    containers: {
      name: "props-containers",
      retoneLut: false,
      copyright:
        "[LPC] Containers — bluecarrot16 et al. (CC-BY-SA elected; " +
        "CREDITS-container.txt ships)",
    },
    "beach-desert": {
      name: "props-beach-desert",
      retoneLut: false, // classic-LPC-palette (bluecarrot16) → tone-mapped Oklab
      copyright:
        "[LPC] Beach / Desert — bluecarrot16 et al. (CC-BY-SA 3.0 elected; " +
        "CREDITS-beach-desert.txt ships)",
    },
    rocks: {
      name: "props-rocks",
      retoneLut: false, // classic-LPC natural stone → tone-mapped Oklab
      copyright:
        "[LPC] Rocks — bluecarrot16 et al. (CC-BY-SA elected; " + "CREDITS-rocks.txt ships)",
    },
    signposts: {
      name: "props-signposts",
      retoneLut: false,
      copyright:
        "[LPC] Signposts, graves, line cloths and scarecrow — Reemax et al. " +
        "(CC-BY-SA elected; credits in ATTRIBUTION.md register + SOURCE.txt)",
    },
  };

function legacySheetPack(key: string, sheet: GeneratedPrefabSheet): ProcessedPack {
  const meta = LEGACY_SHEET_PACKS[key]!;
  return {
    ...(meta.retoneLut ? { retoneLut: true } : { retone: true }),
    source: {
      image: join(REPO_ROOT, "assets", sheet.image),
      tileSize: 32,
      columns: sheet.columns,
      rows: sheet.rows,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name: meta.name,
      image: `tilesets/${meta.name}.png`,
      imageWidth: sheet.columns * 32,
      imageHeight: sheet.rows * 32,
      tileWidth: 32,
      tileHeight: 32,
      columns: sheet.columns,
      tileCount: sheet.columns * sheet.rows,
      margin: 0,
      spacing: 0,
      collides: [], // collision is builder-owned
      wangSets: [],
      copyright: meta.copyright,
    },
  };
}

/** Measured before the bad cuts were repaired (markup/prop-repairs.json), so nothing else on the
 * sheet changed color with them. */
const TONE_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  "props-reviewed-medieval": [0.20475, 0.91607],
};

/** The promoted sheets in the order the maps list them. The file is alphabetical; the ruins sheet
 * keeps the place its old name gave it, so no map's tile numbers change. */
const PROMOTED_SHEETS = Object.entries(PROMOTED_PROP_PREFAB_SHEETS)
  .map(([key, sheet]) => ({
    place: key === "authored-drawn-ruins" ? "authored-drawn-abbey" : key,
    sheet,
  }))
  .sort((a, b) => (a.place < b.place ? -1 : 1))
  .map(({ sheet }) => sheet);

/** Sheets that a map gets only when something on it is drawn from them, after all the others, as with
 * a game's: a new sheet among the rest would change the tile numbers of every map. */
const ON_DEMAND: ReadonlySet<string> = new Set([
  "props-authored-everyday-bright",
  "props-authored-everyday-food",
  "props-authored-everyday-garden",
  "props-authored-everyday-home",
  "props-authored-market-stalls",
]);

const promotedPack = (sheet: (typeof PROMOTED_SHEETS)[number]): ProcessedPack =>
  propSheetPack({ ...sheet, toneRange: TONE_RANGES[sheet.packName] });

/** The engine's sheets that are listed in every map. A game's are gamePropPacks(). */
export const PROP_PACKS: ProcessedPack[] = [
  // The cars keep the old car sheet's place, so the maps' sheets keep their order.
  ...Object.entries(PROP_PREFAB_SHEETS).flatMap(([key, sheet]) =>
    key === "containers" ? [legacySheetPack(key, sheet), PACK_CARS] : [legacySheetPack(key, sheet)],
  ),
  ...PROMOTED_SHEETS.filter(({ packName }) => !ON_DEMAND.has(packName)).map(promotedPack),
];

/** The engine's other sheets of props. */
export const ON_DEMAND_PROP_PACKS: ProcessedPack[] = PROMOTED_SHEETS.filter(({ packName }) =>
  ON_DEMAND.has(packName),
).map(promotedPack);

/** All of the engine's sheets of props. */
export const ENGINE_PROP_PACKS: ProcessedPack[] = [...PROP_PACKS, ...ON_DEMAND_PROP_PACKS];

function semanticClass(name: string, fallback: Prefab["class"]): Prefab["class"] {
  if (name === "SAND_CRATER" || name === "PUDDLE_SMALL") return "ground-decal";
  if (name.startsWith("DEADTREE_") || name === "OASIS_TREE") return "flora";
  return fallback;
}

/** Flat prefab namespace — semantic names are unique across all sheets
 * (TREE_/DOOR_/WINDOW_/CAR_ prefixes and the container class families are
 * disjoint; enforced by test/prop-prefabs.test.ts). */
const LEGACY_PROPS: Record<string, Prefab> = Object.fromEntries(
  Object.entries(PROP_PREFAB_SHEETS).flatMap(([key, sheet]) =>
    Object.entries(sheet.prefabs).map(([name, p]) => [
      name,
      {
        pack: LEGACY_SHEET_PACKS[key]!.name,
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
        footprintRows: p.footprintRows,
        ...(p.footprint ? { footprint: p.footprint } : {}),
        class: semanticClass(name, sheet.class),
      } satisfies Prefab,
    ]),
  ),
);

const PROMOTED_PROPS: Record<string, Prefab> = Object.fromEntries(
  PROMOTED_SHEETS.flatMap((sheet) =>
    Object.entries(sheet.prefabs).map(([name, prefab]) => [name, propPrefab(sheet, prefab)]),
  ),
);

const duplicateNames = Object.keys(PROMOTED_PROPS).filter((name) => name in LEGACY_PROPS);
if (duplicateNames.length > 0) {
  throw new Error(
    `Promoted prefab names collide with the legacy catalog: ${duplicateNames.join(", ")}`,
  );
}

/** The engine's own, whatever game is in. */
export const ENGINE_PROPS: Readonly<Record<string, Prefab>> = {
  ...LEGACY_PROPS,
  ...CARS,
  ...PROMOTED_PROPS,
};

/** Every prop there is: the engine's, and the game's once it is put in. */
export const PROPS: Record<string, Prefab> = withGameProps(ENGINE_PROPS);

/** The art behind a door, window or sign name on a building record. */
export function facadePrefab(name: string): Prefab | undefined {
  return PROPS[name] ?? FRONT_PREFABS[name];
}

/** A door or window a building record can name. */
export interface FacadePiece {
  name: string;
  w: number;
  h: number;
  /** Drawn for brick: a cabin can't have it. */
  brickOnly?: true;
}
function facadePieces(fits: (name: string, prefab: Prefab) => boolean): FacadePiece[] {
  return Object.entries({ ...PROPS, ...FRONT_PREFABS })
    .filter(([name, prefab]) => fits(name, prefab))
    .map(([name, { w, h }]) => ({
      name,
      w,
      h,
      ...(name in FRONT_PREFABS ? { brickOnly: true as const } : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The boards that can hang over a brick building's door. */
export function buildingSignPrefabs(): FacadePiece[] {
  return facadePieces((name, p) => name.startsWith("HANGING_SHOP_SIGN_") && p.w === 1 && p.h === 1);
}

/**
 * The facade-door catalog for constructor buildings: every DOOR_* wall-mount
 * prefab, and the game's own (GamePieces.doors). BuildingRecord.door names one of these; the manager serves the
 * catalog to the studio and the stamp resolves the same names at build time.
 */
export function buildingDoorPrefabs(): FacadePiece[] {
  const { doors } = gamePieces();
  return facadePieces(
    (name, prefab) =>
      (name.startsWith("DOOR_") || doors.includes(name)) && prefab.class === "wall-mount",
  );
}

/**
 * The facade-window catalog for constructor buildings: every WINDOW_*
 * wall-mount prefab, and the game's own (GamePieces.windows). BuildingRecord.windows names one of these as the
 * building's window STYLE; buildingWindowLayout places it.
 */
export function buildingWindowPrefabs(): FacadePiece[] {
  const { windows = [] } = gamePieces();
  return facadePieces(
    (name, prefab) =>
      (name.startsWith("WINDOW_") || windows.includes(name)) && prefab.class === "wall-mount",
  );
}

export interface PropSemanticMetadata {
  class: NonNullable<Prefab["class"]>;
  semanticRoles: readonly string[];
  zoneTags: readonly string[];
  terrainTags: readonly string[];
  placementAnchors: readonly string[];
  source: PromotedPrefab["source"];
}

/** Owner-accepted placement metadata for the engine's interactively promoted prefabs. */
export const PROP_SEMANTICS: Record<string, PropSemanticMetadata> = Object.fromEntries(
  PROMOTED_SHEETS.flatMap((sheet) =>
    Object.entries(sheet.prefabs).map(([name, prefab]) => [
      name,
      {
        class: prefab.class,
        semanticRoles: prefab.semanticRoles,
        zoneTags: prefab.zoneTags,
        terrainTags: prefab.terrainTags,
        placementAnchors: prefab.placementAnchors,
        source: prefab.source,
      },
    ]),
  ),
);
