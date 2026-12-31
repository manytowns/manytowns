/** The autonomous body behind a character, when it has one. Placement borrows it in memory. */
import { and, eq, schema, type Db } from "@manytowns/db";
import { idForOthers } from "./identity.ts";
import { NPC_UUID_PREFIX } from "./npc-body.ts";

export async function npcSourceUuid(db: Db, characterId: string): Promise<string | undefined> {
  const [source] = await db
    .select({ id: schema.players.id, gameUserUuid: schema.players.gameUserUuid })
    .from(schema.npcRuntimes)
    .innerJoin(schema.players, eq(schema.players.id, schema.npcRuntimes.playerId))
    .where(and(eq(schema.npcRuntimes.characterId, characterId), eq(schema.players.isNpc, true)))
    .limit(1);
  return source ? `${NPC_UUID_PREFIX}${idForOthers(source)}` : undefined;
}
