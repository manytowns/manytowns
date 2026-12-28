/** Who a player has muted, by the name they saw. The browser hides by name; the server remembers whom. */
import { and, eq, schema, sql, type Db } from "@manytowns/db";
import { loadSelectedCharacter } from "../character-selection.ts";

const { playerMutes } = schema;

export async function mute(
  db: Db,
  muterId: string,
  target: { playerId: string; name: string },
): Promise<void> {
  // An NPC they play counts as a disguise: nobody is to learn who that was either.
  const own = await loadSelectedCharacter(db, target.playerId);
  const ofDisguise = own?.name.toLowerCase() !== target.name.toLowerCase();
  await db
    .insert(playerMutes)
    .values({ muterId, mutedId: target.playerId, name: target.name, ofDisguise })
    .onConflictDoNothing();
}

export async function unmute(db: Db, muterId: string, name: string): Promise<void> {
  await db
    .delete(playerMutes)
    .where(and(eq(playerMutes.muterId, muterId), sql`lower(${playerMutes.name}) = lower(${name})`));
}
