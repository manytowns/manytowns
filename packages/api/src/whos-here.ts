/**
 * Who is in the game right now, and where, for staff running it. The game can say more on each
 * (EventRules.whosHere).
 *
 * Every room's script asks for the game's news each half minute, which says who is here. It is
 * kept in memory only.
 */
import { and, eq, inArray, schema, sql, type Db } from "@manytowns/db";
import { QUIET_MS } from "./attendance.ts";
import type { ApiConfig } from "./config.ts";
import type { EventRules } from "./game/events.ts";
import type { Session } from "./game/game.ts";
import { moduleInRoom, type HostedGame } from "./game-host.ts";
import { npcPictures, playerName } from "./npc-parts.ts";
import { playedCharacters } from "./npc-plays.ts";
import { roomNameByPath } from "./registry/db-registry.ts";

const { characters, playerCharacterSelections, players } = schema;

interface Heard {
  at: number;
  roomId: string;
}
/** Somebody on the list; the game's own page may know more on them. */
export interface HerePerson {
  id: string;
  /** The player's own name; staff's screens never show an email. */
  name: string;
  character: string;
  picture: string | null;
  /** Null for somebody who signed up and isn't here. */
  room: string | null;
  /** The NPC they are playing. */
  playing: string | null;
}
export interface HereView {
  /** False between games. */
  game: boolean;
  people: HerePerson[];
}
type Row = Omit<HerePerson, "room" | "picture"> & { characterId: string; heard: Heard | null };

export type WhosHere = ReturnType<typeof createWhosHere>;

export function createWhosHere(
  db: Db,
  config: ApiConfig,
  game: EventRules["whosHere"] = undefined,
) {
  const pictures = npcPictures(db, config);
  const heardFrom = new Map<string, Heard>();

  /** Say that this player's game is running, in this room. */
  function heard({ player, roomId }: Pick<Session, "player" | "roomId">, now: Date): void {
    const at = now.getTime();
    if (heardFrom.size > 5_000) {
      for (const [id, last] of heardFrom) if (at - last.at > QUIET_MS) heardFrom.delete(id);
    }
    heardFrom.set(player.id, { at, roomId });
  }

  /** The players here, and those who signed up and aren't, without staff and Guides. */
  async function load(event: HostedGame | null, now: Date): Promise<Row[]> {
    const standIns = await game?.insteadOfVisitors?.(event, now);
    const at = now.getTime();
    const seen = standIns
      ? new Map(standIns.map(({ playerId, roomId }) => [playerId, { at, roomId }]))
      : heardFrom;
    const here = new Map(
      [...seen].filter(([playerId, { at: heardAt, roomId }]) => {
        if (at - heardAt > QUIET_MS) return false;
        // Whoever runs a module can't be the one to solve it.
        return moduleInRoom(event, roomId, now)?.runner?.id !== playerId;
      }),
    );
    const isHeard = (id: string) => at - (seen.get(id)?.at ?? 0) <= QUIET_MS;
    // Somebody away counts as the character they signed up with.
    const away = new Map(
      (event?.items ?? [])
        .flatMap((item) => item.players)
        .filter(({ playerId }) => !isHeard(playerId))
        .map(({ playerId, characterId }) => [playerId, characterId]),
    );
    const columns = {
      id: players.id,
      displayName: players.displayName,
      email: players.email,
      characterId: characters.id,
      character: characters.name,
    };
    const isPlayer = and(
      eq(players.isNpc, false),
      eq(players.isStaff, false),
      eq(players.isGm, false),
    );
    const [present, absent, plays] = await Promise.all([
      db
        .select(columns)
        .from(players)
        .innerJoin(playerCharacterSelections, eq(playerCharacterSelections.playerId, players.id))
        .innerJoin(characters, eq(characters.id, playerCharacterSelections.characterId))
        .where(and(inArray(players.id, [...here.keys()]), isPlayer)),
      db
        .select(columns)
        .from(characters)
        .innerJoin(players, eq(players.id, characters.playerId))
        .where(and(inArray(characters.id, [...away.values()]), isPlayer)),
      db.execute<{ playerId: string; name: string }>(sql`
        SELECT played.player_id AS "playerId", npc.name
        FROM ${playedCharacters} AS played
        JOIN ${characters} AS npc ON npc.id = played.character_id`),
    ]);
    const playing = new Map(plays.rows.map(({ playerId, name }) => [playerId, name]));
    return [...present, ...absent]
      .map((row): Row => {
        const heardAt = here.get(row.id) ?? null;
        return {
          id: row.id,
          name: playerName(row),
          character: row.character,
          characterId: row.characterId,
          heard: heardAt,
          playing: heardAt ? (playing.get(row.id) ?? null) : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  return {
    heard,

    /** Whether this player's game is running. */
    isHere: (playerId: string, now: Date): boolean =>
      now.getTime() - (heardFrom.get(playerId)?.at ?? 0) <= QUIET_MS,

    /** How many are in the game at all, staff too. */
    everybody(now: Date): number {
      const since = now.getTime() - QUIET_MS;
      return [...heardFrom.values()].filter(({ at }) => at >= since).length;
    },

    /** How many players are here. */
    async count(event: HostedGame | null, now: Date): Promise<number> {
      return (await load(event, now)).filter((row) => row.heard).length;
    },

    async view(event: HostedGame | null, now: Date): Promise<HereView> {
      const rows = await load(event, now);
      const paths = [...new Set(rows.flatMap(({ heard: last }) => last?.roomId ?? []))];
      const ids = rows.map(({ characterId }) => characterId);
      const [rooms, faces, more] = await Promise.all([
        Promise.all(
          paths.map(
            async (path) =>
              [
                path,
                moduleInRoom(event, path, now)?.name ??
                  (await roomNameByPath(db, path)) ??
                  "Another room",
              ] as const,
          ),
        ).then((names) => new Map(names)),
        pictures(ids),
        game?.more(ids),
      ]);
      return {
        game: event !== null,
        people: rows.map(({ characterId, heard: last, ...person }) => ({
          ...person,
          ...more?.get(characterId),
          picture: faces.get(characterId) ?? null,
          room: last ? rooms.get(last.roomId)! : null,
        })),
      };
    },
  };
}
