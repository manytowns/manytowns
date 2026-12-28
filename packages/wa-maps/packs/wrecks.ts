/**
 * Cars and wrecks: MinZinn's "Pixel Vehicles", rusted or burnt by tools/build_wrecks.py.
 *
 * Two uses of the one art. The CAR_* props (packs/prop-prefabs.ts) are the ones staff can stand up
 * inside the game, four ways round, and PACK_CLEAN_CARS has the same cars unrusted. The WRECK_* pieces here are for whole maps: every vehicle from
 * eight sides, compiled into the map's tiles and not in the editor's prop collection.
 */
import { join } from "node:path";
import type { Prefab } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import type { ProcessedPack } from "./types.ts";
import { CLEAN_CAR_SHEET } from "./clean-cars.generated.ts";
import { CAR_SHEET, WRECK_SHEETS, type WreckSheet } from "./wrecks.generated.ts";

function packOf(
  name: string,
  sheet: WreckSheet,
  change = "enlarged and rusted or burnt for this game",
): ProcessedPack {
  // Not retoned: the palette turns the rust pink and the burnt ones pale.
  return {
    source: {
      image: join(REPO_ROOT, "assets", sheet.image),
      tileSize: 32,
      columns: sheet.columns,
      rows: sheet.rows,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name,
      image: `tilesets/${name}.png`,
      imageWidth: sheet.columns * 32,
      imageHeight: sheet.rows * 32,
      tileWidth: 32,
      tileHeight: 32,
      columns: sheet.columns,
      tileCount: sheet.columns * sheet.rows,
      margin: 0,
      spacing: 0,
      collides: [],
      wangSets: [],
      copyright:
        "Pixel Vehicles by MinZinn (CC BY 4.0, https://minzinn.itch.io/pixelvehicles), " +
        change,
    },
  };
}

function prefabsOf(pack: ProcessedPack, sheet: WreckSheet): Record<string, Prefab> {
  return Object.fromEntries(
    Object.entries(sheet.prefabs).map(([name, place]) => [
      name,
      { pack: pack.pack.name, ...place, class: "vehicle" } satisfies Prefab,
    ]),
  );
}

// The old car sheet's pack name: placed cars are known by it.
export const PACK_CARS = packOf("props-cars", CAR_SHEET);
export const CARS = prefabsOf(PACK_CARS, CAR_SHEET);

/** The same cars as they came, before the rust. Like the wrecks they are for whole maps, not in the
 * editor's prop collection. */
export const PACK_CLEAN_CARS = packOf(
  "props-cars-clean",
  CLEAN_CAR_SHEET,
  "enlarged and repainted for this game",
);
export const CLEAN_CARS = prefabsOf(PACK_CLEAN_CARS, CLEAN_CAR_SHEET);

const WRECK_ART = Object.entries(WRECK_SHEETS).map(([name, sheet]) => ({
  sheet,
  pack: packOf(`props-wreck-${name}`, sheet),
}));
/** A sheet for each wreck: a map loads only the ones it has. */
export const WRECK_PACKS: readonly ProcessedPack[] = WRECK_ART.map(({ pack }) => pack);

/** Every wreck a map can have, in the order the map editor's shelf shows them. */
export const WRECKS: Readonly<Record<string, Prefab>> = Object.assign(
  {},
  ...WRECK_ART.map(({ pack, sheet }) => prefabsOf(pack, sheet)),
);

const OLD_VEHICLES: Readonly<Record<string, string>> = {
  BOXTRUCK: "BOXTRUCK",
  COUPE: "COUPE",
  HATCH: "HATCHBACK",
  LIMO: "LIMO",
  POLICE: "POLICE",
  SEDAN: "SEDAN",
  VAN: "VAN",
  WAGON: "WAGON",
};

/** Which way the old picture faced. Its east and west had each other's names, and so had the
 * hatchbacks' north and south against the rest. */
function oldHeading(vehicle: string, facing: string): string {
  if (facing === "SIDE_E") return "W";
  if (facing === "SIDE_W") return "E";
  return (facing === "TOP_N") === (vehicle === "HATCH") ? "N" : "S";
}

/** The wrecks a map saved before these ones can name (WRECK_SEDAN_BLUE_SIDE_E), as the nearest of
 * these facing the same way. Every old wreck had a car of the same name. */
export const OLD_WRECKS: Readonly<Record<string, Prefab>> = Object.fromEntries(
  Object.keys(CARS).map((car) => {
    const [, vehicle, facing] = /^CAR_([A-Z]+)_.*?((?:SIDE|TOP)_[NESW])$/u.exec(car)!;
    const wreck = `WRECK_${OLD_VEHICLES[vehicle!]}_RUSTED_${oldHeading(vehicle!, facing!)}`;
    return [car.replace(/^CAR_/u, "WRECK_"), WRECKS[wreck]!];
  }),
);
