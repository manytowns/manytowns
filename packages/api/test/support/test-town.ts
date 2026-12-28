/** The game the engine's own tests run with: a town that answers just what they ask about. */
import type { Game } from "../../src/game/game.ts";
import type { LookGuide } from "../../src/game/people.ts";
import type { PartReaders } from "../../src/game/town.ts";
import { Refusal } from "../../src/game/town.ts";

/** Two towns with a post office. */
export const TOWN = "maps/first-town.wam";
export const OTHER_TOWN = "maps/second-town.wam";

/** What the game says of a character's look, by the character's id. */
export const lookGuides = new Map<string, LookGuide>();
export const lookGuide = async (characterId: string) => lookGuides.get(characterId) ?? null;

/** Staff may hide a part for who knows the old script. Nobody here does. */
const readers: PartReaders = {
  name: "Skill",
  keys: () => ["Old Script"],
  of: async () => ({ keys: new Set() }),
  open: async () => {
    throw new Refusal("You can't read the old script.");
  },
};

export const testTown: Game = {
  name: "test-town",
  open: () => ({
    postOffices: [TOWN, OTHER_TOWN],
    characters: { lookGuide },
    readers,
    eventPage: { opens: "/chat/tonight", frame: ["Tonight", "center"] },
  }),
};
