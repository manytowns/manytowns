import { and, eq, schema, sql, type Db } from "@manytowns/db";
import { managerHold, standingPlay } from "./npc-plays.ts";
import { wornCharacters } from "./worn-looks.ts";

export interface SelectedCharacter {
  id: string;
  name: string;
  status: "active" | "inactive" | "retired" | "dead";
}

const selectedColumns = {
  id: true,
  name: true,
  status: true,
} as const;

export async function loadSelectedCharacter(
  db: Db,
  playerId: string,
): Promise<SelectedCharacter | null> {
  const selection = await db.query.playerCharacterSelections.findFirst({
    where: eq(schema.playerCharacterSelections.playerId, playerId),
  });
  if (!selection) return null;
  const character = await db.query.characters.findFirst({
    columns: selectedColumns,
    where: and(
      eq(schema.characters.id, selection.characterId),
      eq(schema.characters.playerId, playerId),
    ),
  });
  return character ?? null;
}

export interface PlayedCharacter extends SelectedCharacter {
  /** The NPC this player is playing, when they are playing one. */
  possessing: { displayName: string } | null;
}

export interface ShownCharacter extends PlayedCharacter {
  /** The world sees a disguise, not the player's own character. */
  disguised: boolean;
}

/**
 * The character the world currently sees this player as.
 *
 * Deliberately separate from loadSelectedCharacter, because the two answer
 * different questions and only two callers want this one. "Selected" is the
 * character an account owns and chose, and the account's own screens — /me, the
 * character sheet, the roster — must keep showing that or they would lie to a
 * GM about their own data. "Played" is the persona presented to other players,
 * which is what the avatar and the roleplay panel render.
 *
 * Possession is a swap here rather than an Authentik identity takeover. The
 * connection, the game ownership key, and the room token all stay the
 * player's own, so conduct reports and moderation still attribute to the actual
 * human, and the GM never loses their session. The room-access envelope has
 * always separated presented name from authenticating identity — every player
 * already appears as a character rather than an account — so possession only
 * needs to point that existing indirection somewhere else.
 */
export async function loadPlayedCharacter(
  db: Db,
  playerId: string,
): Promise<PlayedCharacter | null> {
  const [play] = await db
    .select({
      id: schema.characters.id,
      name: schema.characters.name,
      status: schema.characters.status,
      displayName: schema.npcPlays.name,
    })
    .from(schema.npcPlays)
    .innerJoin(schema.characters, eq(schema.characters.id, schema.npcPlays.characterId))
    .where(and(eq(schema.npcPlays.playerId, playerId), standingPlay));
  if (play) {
    const { displayName, ...character } = play;
    return { ...character, possessing: { displayName } };
  }
  const lease = await db.query.npcRuntimes.findFirst({
    columns: { displayName: true, characterId: true, playerId: true },
    // The database clock, not the app's, and the same comparison the possession
    // service makes. An expired lease presents nobody: the seat is mid-handover,
    // and the board deliberately calls that "releasing" rather than free.
    where: and(eq(schema.npcRuntimes.possessedByPlayerId, playerId), managerHold),
  });
  if (lease) {
    const npcCharacter = await db.query.characters.findFirst({
      columns: selectedColumns,
      // Bound to the NPC's own player, so a lease can only ever present the
      // character that runtime is registered against.
      where: and(
        eq(schema.characters.id, lease.characterId),
        eq(schema.characters.playerId, lease.playerId),
      ),
    });
    if (npcCharacter) {
      return {
        ...npcCharacter,
        possessing: { displayName: lease.displayName },
      };
    }
  }
  const selected = await loadSelectedCharacter(db, playerId);
  return selected ? { ...selected, possessing: null } : null;
}

/**
 * The name and look the world is given for this player: the NPC they play, or the
 * disguise they wear, or their own character. Only for what others see. A disguised
 * player's sheet, bag, keys and doors stay their own, so everything else asks
 * loadPlayedCharacter.
 */
export async function loadShownCharacter(db: Db, playerId: string): Promise<ShownCharacter | null> {
  const played = await loadPlayedCharacter(db, playerId);
  if (!played) return null;
  if (played.possessing) return { ...played, disguised: false };
  const [disguise] = await db
    .select({
      id: schema.characters.id,
      name: schema.characters.name,
      status: schema.characters.status,
    })
    .from(schema.characters)
    .innerJoin(sql`${wornCharacters()} AS worn`, sql`worn.character_id = ${schema.characters.id}`)
    .where(sql`worn.player_id = ${playerId}`);
  return disguise
    ? { ...disguise, possessing: null, disguised: true }
    : { ...played, disguised: false };
}

export async function setSelectedCharacter(
  db: Db,
  playerId: string,
  characterId: string,
): Promise<SelectedCharacter | null> {
  const character = await db.query.characters.findFirst({
    columns: selectedColumns,
    where: and(eq(schema.characters.id, characterId), eq(schema.characters.playerId, playerId)),
  });
  if (!character) return null;

  await db
    .insert(schema.playerCharacterSelections)
    .values({ playerId, characterId })
    .onConflictDoUpdate({
      target: schema.playerCharacterSelections.playerId,
      set: { characterId, updatedAt: new Date() },
    });
  return character;
}
