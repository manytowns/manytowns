/** The figures in a room, for a game's own server. Only the game server has them (rpgjs/src/server/figures.ts). */
import { inArray, or, schema, sql, type Db } from "@manytowns/db";
import type { ApiConfig } from "./config.ts";
import type { Faces, Figures, Place } from "./game/figures.ts";
import { idForOthers } from "./identity.ts";
import { playerUuidInRoom } from "./npc-body.ts";
import { peopleInRoom } from "./room-characters.ts";
import type { UnseenBy } from "./unseen-people.ts";

const DEADLINE_MS = 5_000;
const LONGEST_HOLD_MS = 60_000;
const LONGEST_HIDING_MS = 60 * 60_000;
const LONGEST_WORDS = 120;

/** As the game server has them. */
interface InRoom {
  uuid: string;
  name: string;
  isNpc: boolean;
  at: Place;
  faces: Faces;
  isSitting: boolean;
  heldUntil: number | null;
  isUnseen: boolean;
}

const lasts = (forMs: number, longest: number): number => {
  if (!(forMs > 0)) throw new TypeError("forMs has to be more than 0");
  return Math.min(forMs, longest);
};

export function createFigures(
  config: Pick<ApiConfig, "gameAdmin" | "adminApiToken">,
  db: Db,
  fetchImpl: typeof fetch = (...asked) => fetch(...asked),
): Figures & { unseenBy: UnseenBy } {
  async function ask<Answer>(room: string, asked: object): Promise<Answer> {
    if (!config.gameAdmin) throw new Error("This site has no game server");
    const answer = await fetchImpl(new URL("/figures", config.gameAdmin.httpUrl), {
      method: "POST",
      headers: { Authorization: config.adminApiToken, "Content-Type": "application/json" },
      body: JSON.stringify({ room, ...asked }),
      signal: AbortSignal.timeout(DEADLINE_MS),
    });
    if (!answer.ok) throw new Error(`The game server answered ${answer.status}`);
    return ((await answer.json()) as { answer: Answer }).answer;
  }

  /** What rooms know these people by. Whoever doesn't exist is left out. */
  async function uuidsOf(playerIds: readonly string[]): Promise<string[]> {
    if (playerIds.length === 0) return [];
    const rows = await db.query.players.findMany({
      columns: { id: true, gameUserUuid: true },
      where: inArray(schema.players.id, [...playerIds]),
    });
    return rows.map(idForOthers);
  }
  /** And the other way round. */
  async function playersCalled(uuids: string[]): Promise<Map<string, string>> {
    if (uuids.length === 0) return new Map();
    const { players } = schema;
    const rows = await db.query.players.findMany({
      columns: { id: true, gameUserUuid: true },
      where: or(inArray(sql`${players.id}::text`, uuids), inArray(players.gameUserUuid, uuids)),
    });
    return new Map(rows.map((row) => [idForOthers(row), row.id]));
  }
  async function does(room: string, playerId: string, deed: object): Promise<boolean> {
    const [who] = await uuidsOf([playerId]);
    return who !== undefined && ask(room, { ask: "do", who, deed });
  }

  return {
    async in(roomUrl) {
      const all = await ask<InRoom[]>(roomUrl, { ask: "who" });
      const [ids, seen] = await Promise.all([
        playersCalled(all.map(({ uuid }) => playerUuidInRoom(uuid))),
        peopleInRoom(db, roomUrl),
      ]);
      const characters = new Map(seen.map((one) => [one.playerId, one.characterId]));
      return all.map(({ uuid, at, heldUntil, ...figure }) => {
        const playerId = ids.get(playerUuidInRoom(uuid)) ?? null;
        return {
          ...figure,
          ...at,
          playerId,
          characterId: (playerId && characters.get(playerId)) ?? null,
          heldUntil: heldUntil === null ? null : new Date(heldUntil),
        };
      });
    },
    canSee: (roomUrl, from, to) => ask(roomUrl, { ask: "sight", from, to }),
    turn: (roomUrl, playerId, to) => does(roomUrl, playerId, { do: "turn", to }),
    sit: (roomUrl, playerId) => does(roomUrl, playerId, { do: "sit" }),
    stand: (roomUrl, playerId) => does(roomUrl, playerId, { do: "stand" }),
    hold: async (roomUrl, playerId, { forMs, says = "" }) =>
      does(roomUrl, playerId, {
        ...{ do: "hold", forMs: lasts(forMs, LONGEST_HOLD_MS) },
        says: says.trim().slice(0, LONGEST_WORDS),
      }),
    crossings: (roomUrl) => ask(roomUrl, { ask: "crossings" }),
    cross: (roomUrl, playerId, crossing) => does(roomUrl, playerId, { do: "cross", crossing }),
    letGo: (roomUrl, playerId) => does(roomUrl, playerId, { do: "let go" }),
    async hide(roomUrl, playerId, how) {
      const forMs = lasts(how.forMs, LONGEST_HIDING_MS);
      const others =
        "seenBy" in how ? { seenBy: await uuidsOf(how.seenBy) } : { from: await uuidsOf(how.from) };
      return does(roomUrl, playerId, { do: "hide", forMs, ...others });
    },
    show: (roomUrl, playerId) => does(roomUrl, playerId, { do: "show" }),
    async unseenBy(roomUrl, playerId) {
      if (!config.gameAdmin) return new Set();
      const viewer = await db.query.players.findFirst({
        columns: { id: true, gameUserUuid: true, isStaff: true },
        where: (players, { eq }) => eq(players.id, playerId),
      });
      if (!viewer || viewer.isStaff) return new Set();
      const uuids = await ask<string[]>(roomUrl, { ask: "unseen", by: idForOthers(viewer) });
      return new Set((await playersCalled(uuids)).values());
    },
  };
}
