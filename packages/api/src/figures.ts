/** The figures in a room, for a game's own server. Only the game server has them (rpgjs/src/server/figures.ts). */
import { inArray, or, schema, sql, type Db } from "@manytowns/db";
import type { ApiConfig } from "./config.ts";
import type { Faces, FigureOrderResult, Figures, Place } from "./game/figures.ts";
import type { Session } from "./game/game.ts";
import { idForOthers } from "./identity.ts";
import { playerUuidInRoom } from "./npc-body.ts";
import { npcSourceUuid } from "./npc-source.ts";
import { peopleInRoom } from "./room-characters.ts";
import type { UnseenBy } from "./unseen-people.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const DEADLINE_MS = 5_000;
const LONGEST_HOLD_MS = 60_000;
const LONGEST_HIDING_MS = 60 * 60_000;
const LONGEST_WORDS = 120;

/** As the game server has them. */
interface InRoom {
  id?: string;
  placedBy?: string | null;
  /** Of a placed figure: who it was placed as. */
  characterId?: string | null;
  uuid: string;
  name: string;
  isNpc: boolean;
  at: Place;
  faces: Faces;
  isSitting: boolean;
  heldUntil: number | null;
  isUnseen: boolean;
}

type FigureConfig = Pick<ApiConfig, "gameAdmin" | "adminApiToken">;

async function askFigures<Answer>(
  config: FigureConfig,
  room: string,
  asked: object,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<Answer> {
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

/** The game server's live reservations, including figures somebody has stepped into. */
export async function placedNpcSources(
  config: FigureConfig & Pick<ApiConfig, "playUrl">,
  fetchImpl?: typeof fetch,
): Promise<{ characterIds: Set<string>; npcIds: Set<string> }> {
  if (!config.gameAdmin) return { characterIds: new Set(), npcIds: new Set() };
  const answer = await askFigures<{ characterIds: unknown; npcIds: unknown }>(
    config,
    config.playUrl,
    { ask: "npc sources" },
    fetchImpl,
  );
  if (
    !Array.isArray(answer?.characterIds) ||
    answer.characterIds.some((id) => typeof id !== "string") ||
    !Array.isArray(answer.npcIds) ||
    answer.npcIds.some((id) => typeof id !== "string")
  )
    throw new Error("The game server did not list the NPC sources.");
  return {
    characterIds: new Set((answer.characterIds as string[]).map((id) => id.toLowerCase())),
    npcIds: new Set((answer.npcIds as string[]).map((id) => id.toLowerCase())),
  };
}

/** Browser callers never choose their actor, staff flag or room. */
export async function placedForSession(
  config: FigureConfig,
  db: Db,
  session: Session,
  command: object,
): Promise<FigureOrderResult> {
  const player = await db.query.players.findFirst({
    columns: { id: true, gameUserUuid: true, isStaff: true, isGm: true },
    where: (players, { eq }) => eq(players.id, session.player.id),
  });
  if (!player) return { ok: false, why: "You are signed out.", figures: [] };
  return askFigures(config, session.roomUrl, {
    ask: "placed",
    actor: { id: player.id, uuid: idForOthers(player), isStaff: player.isStaff || player.isGm },
    command,
  });
}

const lasts = (forMs: number, longest: number): number => {
  if (!(forMs > 0)) throw new TypeError("forMs has to be more than 0");
  return Math.min(forMs, longest);
};

export function createFigures(
  config: FigureConfig,
  db: Db,
  fetchImpl: typeof fetch = (...asked) => fetch(...asked),
): Figures & { unseenBy: UnseenBy } {
  async function ask<Answer>(room: string, asked: object): Promise<Answer> {
    return askFigures(config, room, asked, fetchImpl);
  }
  const placed = (room: string, command: object): Promise<FigureOrderResult> =>
    ask(room, {
      ask: "placed",
      actor: { id: "server", uuid: "server", isStaff: true },
      command,
    });

  /** What rooms know these people by. Whoever doesn't exist is left out. */
  async function uuidsOf(playerIds: readonly string[]): Promise<string[]> {
    if (playerIds.length === 0) return [];
    const rows = await db.query.players.findMany({
      columns: { id: true, gameUserUuid: true },
      where: inArray(schema.players.id, [...playerIds]),
    });
    return rows.map(idForOthers);
  }
  /** A place, or what the room knows this figure by. A game may have either id of a player. */
  async function standingAs(end: Place | string): Promise<Place | string> {
    if (typeof end !== "string" || !UUID.test(end)) return end;
    return (await uuidsOf([end]))[0] ?? end;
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
    if (playerId.startsWith("placed:")) return ask(room, { ask: "do", who: playerId, deed });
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
      return all.map(({ uuid, id, placedBy, characterId, at, heldUntil, ...figure }) => {
        const playerId = ids.get(playerUuidInRoom(uuid)) ?? null;
        return {
          ...figure,
          ...at,
          id: id ?? uuid,
          placedBy: placedBy ?? null,
          playerId,
          // Somebody playing a ready-made kind may wear a copy: the figure stays who it was placed as.
          characterId: characterId ?? (playerId && characters.get(playerId)) ?? null,
          heldUntil: heldUntil === null ? null : new Date(heldUntil),
        };
      });
    },
    async place(room, who) {
      const sourceUuid = who.characterId ? await npcSourceUuid(db, who.characterId) : undefined;
      return placed(room, { do: "place", ...who, ...(sourceUuid && { sourceUuid, single: true }) });
    },
    walk: (room, ids, at) => placed(room, { do: "walk", ids, at }),
    face: (room, ids, at) => placed(room, { do: "face", ids, at }),
    stop: (room, ids) => placed(room, { do: "stop", ids }),
    say: (room, ids, text) => placed(room, { do: "say", ids, text }),
    remove: (room, ids) => placed(room, { do: "remove", ids }),
    async canSee(roomUrl, one, other) {
      const [from, to] = await Promise.all([one, other].map(standingAs));
      return ask(roomUrl, { ask: "sight", from, to });
    },
    async turn(roomUrl, playerId, to) {
      if (playerId.startsWith("placed:")) {
        return (await placed(roomUrl, { do: "turn", ids: [playerId], to })).ok;
      }
      const [who] = await uuidsOf([playerId]);
      return who
        ? ask(roomUrl, { ask: "do", who, deed: { do: "turn", to } })
        : (await placed(roomUrl, { do: "turn", ids: [playerId], to })).ok;
    },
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
      if (!viewer) return new Set();
      const uuids = await ask<string[]>(roomUrl, { ask: "unseen", by: idForOthers(viewer) });
      return new Set((await playersCalled(uuids.map(playerUuidInRoom))).values());
    },
  };
}
