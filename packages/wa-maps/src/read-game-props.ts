/** Reads the props a game keeps in its `props` folder. docs/art.md says what is in there. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import { REPO_ROOT } from "./env.ts";
import type { GamePieces } from "./game-pieces.ts";
import { gameFolder, type GameProps, type GroundSheet, type PropSheet } from "./game-props.ts";

export const GAME_SHEETS_SCHEMA = "game-prop-sheets@1";
export const GAME_GROUNDS_SCHEMA = "game-ground-sheets@1";
export const GAME_CATALOG_SCHEMA = "game-prop-catalog@1";
export const GAME_PIECES_SCHEMA = "game-prop-pieces@1";

/** A file of a game's `props` folder, from the top of the repository. */
export const gamePropFile = (
  game: string,
  file:
    | "catalog.json"
    | "sheets.json"
    | "grounds.json"
    | "pieces.json"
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

const isThere = (path: string): boolean => existsSync(join(REPO_ROOT, path));

const NAMED: readonly string[] = ["lights", "unlit", "fronts", "railings"];
const LISTED: readonly string[] = ["flicker", "doors", "frames"];

/** Only the names of its parts are checked here. What they say of each prop is up to its maker. */
function readPieces(path: string): Partial<GamePieces> {
  const { schemaVersion: _, ...pieces } = read(path, GAME_PIECES_SCHEMA);
  for (const [part, value] of Object.entries(pieces)) {
    const isList = LISTED.includes(part);
    if (!isList && !NAMED.includes(part)) {
      const parts = [...NAMED, ...LISTED].join(", ");
      throw new Error(`${path} has "${part}", and only ${parts} can be there.`);
    }
    if (typeof value !== "object" || value === null || Array.isArray(value) !== isList) {
      throw new Error(`${path}: "${part}" has to be ${isList ? "a list" : "by the names of props"}.`);
    }
  }
  return pieces;
}

/**
 * The props of the game in `games/<game>`, for GameRooms.props and Game.props. Before the first
 * sheet is made there is only the catalog. With a `setting`, those in `games/<setting>` are under
 * them, and the game needs none of its own.
 */
export function readGameProps(game: string, setting?: string): GameProps {
  const catalog = gamePropFile(game, "catalog.json");
  if (setting !== undefined) {
    if (setting === game) throw new Error(`"${game}" is the game's own folder, not its setting's.`);
    if (!isThere(gameFolder(game))) throw new Error(`There is no games/${game}.`);
    const under = readGameProps(setting);
    const kept = under.catalog.filter(({ committable }) => !committable);
    if (kept.length > 0) {
      const folders = kept.map(({ folder }) => folder).join(", ");
      throw new Error(
        `The setting in games/${setting} has art that may not be passed on: ${folders}. Only a game can have that, for itself.`,
      );
    }
    return isThere(catalog) ? { ...readGameProps(game), setting: under } : under;
  }
  const { entries } = read(catalog, GAME_CATALOG_SCHEMA);
  const sheets = gamePropFile(game, "sheets.json");
  const grounds = gamePropFile(game, "grounds.json");
  const pieces = gamePropFile(game, "pieces.json");
  return {
    game,
    catalog: entries as PackCatalogEntry[],
    sheets: isThere(sheets) ? (read(sheets, GAME_SHEETS_SCHEMA).sheets as PropSheet[]) : [],
    ...(isThere(grounds)
      ? { grounds: read(grounds, GAME_GROUNDS_SCHEMA).sheets as GroundSheet[] }
      : {}),
    ...(isThere(pieces) ? { pieces: readPieces(pieces) } : {}),
  };
}
