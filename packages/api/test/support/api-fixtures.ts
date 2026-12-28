import { schema } from "@manytowns/db";
import { db } from "./api-harness.ts";

/** Creates an appearance-ready character and makes it the player's selection. */
export async function createReadyCharacter(
  playerId: string,
  name = `Ready ${crypto.randomUUID()}`,
) {
  const [character] = await db.insert(schema.characters).values({ playerId, name }).returning();
  await db.insert(schema.characterAppearance).values({
    characterId: character!.id,
    bodyBase: "human",
    bodyType: "male",
    skinTint: "light",
    layers: {},
    paletteClass: "wasteland_grime",
    matchesPhysrep: true,
  });
  await db.insert(schema.playerCharacterSelections).values({
    playerId,
    characterId: character!.id,
  });
  return character!;
}
