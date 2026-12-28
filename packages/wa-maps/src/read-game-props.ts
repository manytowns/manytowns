/** Reads the props a game keeps in its `props` folder. docs/art.md says what is in there. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import { REPO_ROOT } from "./env.ts";
import { gameFolder, type GameProps, type GroundSheet, type PropSheet } from "./game-props.ts";

export const GAME_SHEETS_SCHEMA = "game-prop-sheets@1";
export const GAME_GROUNDS_SCHEMA = "game-ground-sheets@1";
export const GAME_CATALOG_SCHEMA = "game-prop-catalog@1";

/** A file of a game's `props` folder, from the top of the repository. */
export const gamePropFile = (
  game: string,
  file:
    | "catalog.json"
    | "sheets.json"
    | "grounds.json"
    | "manifest.json"
    | "taxonomy.json"
    | "regions.json",
): string => `${gameFolder(game)}/props/${file}`;

function read(path: string, schema: string): Record<string, unknown> {
  const document = JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as Record<
    string,
    unknown
  > | null;
  if (document?.schemaVersion !== schema) throw new Error(`${path} is not a ${schema} file.`);
  return document;
}

/**
 * The props of the game in `games/<game>`, for GameRooms.props and Game.props. Before the first
 * sheet is made there is only the catalog.
 */
export function readGameProps(game: string): GameProps {
  const { entries } = read(gamePropFile(game, "catalog.json"), GAME_CATALOG_SCHEMA);
  const sheets = gamePropFile(game, "sheets.json");
  const grounds = gamePropFile(game, "grounds.json");
  return {
    game,
    catalog: entries as PackCatalogEntry[],
    sheets: existsSync(join(REPO_ROOT, sheets))
      ? (read(sheets, GAME_SHEETS_SCHEMA).sheets as PropSheet[])
      : [],
    ...(existsSync(join(REPO_ROOT, grounds))
      ? { grounds: read(grounds, GAME_GROUNDS_SCHEMA).sheets as GroundSheet[] }
      : {}),
  };
}
