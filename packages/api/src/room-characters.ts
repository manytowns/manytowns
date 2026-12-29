import { schema, sql, type Db } from "@manytowns/db";
import { playedCharacters } from "./npc-plays.ts";
import { unseenBy } from "./unseen-people.ts";
import { wornCharacters } from "./worn-looks.ts";

export type RoomCharacter =
  | { playerId: string; name: string; isNpc: boolean }
  | { error: "unknown_target" | "ambiguous_target" };

/**
 * The player another player means when they pick a character name in this room.
 *
 * It MUST be who the client actually sees there. The browser matches nearby game
 * players by the character they are SHOWN as, case-insensitively; a global
 * exact-name lookup would let anyone create a look-alike character and be taken
 * for someone else. So: the selected character, or the disguise a player wears, or the
 * NPC they play, restricted to players verifiably present in THIS room, case-insensitive, and
 * ambiguity fails closed. An NPC somebody is playing is that person, and the
 * game's own body for it is not in the room meanwhile.
 */
export async function findCharacterInRoom(
  db: Db,
  roomUrl: string,
  name: string,
  askingPlayerId: string,
  /** The one whose figure was pressed, as the game knows them, when several have that name. */
  uuid?: string | null,
  /** Also somebody the game hides from them: for a report, or to stop hearing them. */
  isForSafety = false,
): Promise<RoomCharacter> {
  const { rows } = await db.execute<{ playerId: string; name: string; isNpc: boolean }>(sql`
    WITH played AS ${playedCharacters}, worn AS ${wornCharacters()}
    SELECT person.id AS "playerId", seen.name, person.is_npc AS "isNpc"
    FROM ${schema.playerRoomPresence} AS presence
    JOIN ${schema.players} AS person ON person.id = presence.player_id
    LEFT JOIN played ON played.player_id = person.id
    LEFT JOIN worn ON worn.player_id = person.id
    LEFT JOIN ${schema.playerCharacterSelections} AS own ON own.player_id = person.id
    JOIN ${schema.characters} AS seen
      ON seen.id = coalesce(played.character_id, worn.character_id, own.character_id)
    WHERE presence.room_url = ${roomUrl}
      AND lower(seen.name) = lower(${name})
      AND person.id <> ${askingPlayerId}
      ${uuid ? sql`AND ${uuid} IN (person.id::text, person.game_user_uuid::text)` : sql``}
      AND NOT (person.is_npc AND seen.id IN (SELECT character_id FROM played))
    LIMIT 20`);
  const hidden = isForSafety || rows.length === 0 ? null : await unseenBy(roomUrl, askingPlayerId);
  const [found, another] = rows.filter(({ playerId }) => !hidden?.has(playerId));
  if (!found) return { error: "unknown_target" };
  return another ? { error: "ambiguous_target" } : found;
}

/** Somebody in a room, as the others there see them. */
export interface PersonInRoom {
  playerId: string;
  characterId: string;
  name: string;
  /** The game's own NPC, with nobody at its screen. */
  isNpc: boolean;
}

/** The names of the others in this room, for handing something to one of them. */
export async function othersInRoom(db: Db, roomUrl: string, playerId: string): Promise<string[]> {
  const others = (await peopleSeenBy(db, roomUrl, playerId)).filter(
    (one) => one.playerId !== playerId,
  );
  return [...new Set(others.map(({ name }) => name))].sort((a, b) => a.localeCompare(b));
}

/** The same without whoever the game hides from this player. */
export async function peopleSeenBy(
  db: Db,
  roomUrl: string,
  playerId: string,
): Promise<PersonInRoom[]> {
  const [people, hidden] = await Promise.all([
    peopleInRoom(db, roomUrl),
    unseenBy(roomUrl, playerId),
  ]);
  return people.filter((one) => !hidden.has(one.playerId));
}

/** Everybody last seen in this room. The game itself knows who is still there. */
export async function peopleInRoom(db: Db, roomUrl: string): Promise<PersonInRoom[]> {
  const { rows } = await db.execute<PersonInRoom & Record<string, unknown>>(sql`
    WITH played AS ${playedCharacters}, worn AS ${wornCharacters()}
    SELECT person.id AS "playerId", seen.id AS "characterId", seen.name,
      person.is_npc AS "isNpc"
    FROM ${schema.playerRoomPresence} AS presence
    JOIN ${schema.players} AS person ON person.id = presence.player_id
    LEFT JOIN played ON played.player_id = person.id
    LEFT JOIN worn ON worn.player_id = person.id
    LEFT JOIN ${schema.playerCharacterSelections} AS own ON own.player_id = person.id
    JOIN ${schema.characters} AS seen
      ON seen.id = coalesce(played.character_id, worn.character_id, own.character_id)
    WHERE presence.room_url = ${roomUrl}
      AND NOT (person.is_npc AND seen.id IN (SELECT character_id FROM played))
    ORDER BY presence.last_access_at DESC
    LIMIT 300`);
  return rows;
}
