/** Reads the character parts a game keeps in its `characters` folder. docs/art.md has the rest. */
import { readFileSync } from "node:fs";
import type { GameCharacterParts } from "../lpc-catalog.ts";

const SCHEMA = "game-character-catalog@1";

/** The parts of the game in `games/<game>`, for Game.characterParts. */
export function readGameCharacterParts(game: string): GameCharacterParts {
  const file = `games/${game}/characters/catalog.json`;
  const parts = JSON.parse(
    readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8"),
  ) as ({ schemaVersion?: string } & GameCharacterParts) | null;
  if (parts?.schemaVersion !== SCHEMA) throw new Error(`${file} is not a ${SCHEMA} file.`);
  return parts;
}
