/**
 * Out-of-character talk: a channel for each room, for each town and across all of them,
 * private messages between two people, and staff announcements to one town or to all of them.
 *
 * People are only ever known to each other by the name they were shown under.
 * Somebody who writes in a disguise is written back to under that name, and
 * nothing here tells anyone that two names are one person. A panel gets a handle
 * (`to`) in place of an account, good for that viewer and that pair of names.
 */
import { createHmac } from "node:crypto";
import { and, desc, eq, inArray, isNull, or, schema, sql, type Db } from "@manytowns/db";
import { loadShownCharacter } from "../character-selection.ts";
import { isVisitor } from "../identity.ts";
import type { OocLine, OocNow, OocPerson, OocReach, OocThread, SilenceFor } from "./rp-ooc-view.ts";
import type { PrivateMessage, WhisperEscrowService } from "./whisper-escrow.ts";

const { chatMessages, chatSilences, characters, playerAdminAudit, playerMutes, players, worlds } =
  schema;

export const CHAT_KEPT_DAYS = 30;
/** Rooms are used again by the next group, who should not read back what the last one wrote. */
export const ROOM_KEPT_DAYS = 1;
export const MAX_OOC_BODY = 400;
const LINES = 100;
const PRIVATE = 200;
const ANNOUNCED_FOR = sql`interval '24 hours'`;
const announcedIn = (town: string) =>
  sql`(${chatMessages.town} IS NULL OR ${chatMessages.town} = ${town})`;
/** A panel asks every few seconds; one that has gone quiet this long is closed. */
const ONLINE_MS = 45_000;

const HOURS: Record<SilenceFor, number | null> = { hour: 1, day: 24, week: 24 * 7, lifted: null };

export interface ChatPlayer {
  id: string;
  authentikSub: string;
  isStaff: boolean;
  isGm: boolean;
}
/** Who asks, and the room and town they stand in (registry/town.ts). */
export interface Visitor {
  player: ChatPlayer;
  town: string;
  room: string;
}
type Me = Visitor & { name: string; isOwnName: boolean };
export interface Person {
  playerId: string;
  name: string;
  /** What the viewer is called in their conversation. */
  as: string;
}

export const isStaff = (player: ChatPlayer) => player.isStaff || player.isGm;

/** Something the person asking can be told in as many words. */
export class OocRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const stillSilenced = sql`(${chatSilences.liftedAt} IS NULL
  AND (${chatSilences.until} IS NULL OR ${chatSilences.until} > now()))`;

/** Whether this viewer muted whoever wrote the line, under the name they wrote it with. */
const mutedLine = (viewerId: string) => sql`EXISTS (
  SELECT 1 FROM ${playerMutes} AS m
  WHERE m.muter_id = ${viewerId} AND m.muted_id = ${chatMessages.playerId}
    AND NOT (m.of_disguise AND ${chatMessages.isOwnName}))`;

/** The silence that holds for somebody now. */
export async function activeSilence(db: Db, playerId: string) {
  const [row] = await db
    .select()
    .from(chatSilences)
    .where(and(eq(chatSilences.playerId, playerId), stillSilenced))
    .orderBy(desc(chatSilences.issuedAt))
    .limit(1);
  return row ?? null;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
const audit = (
  tx: Tx,
  entry: Pick<typeof playerAdminAudit.$inferInsert, "action" | "before" | "after" | "reason"> & {
    actorPlayerId: string;
    targetPlayerId: string;
  },
) => tx.insert(playerAdminAudit).values(entry);

/** Let somebody write again. False when nothing was stopping them. */
export async function liftSilence(
  db: Db,
  actorPlayerId: string,
  targetPlayerId: string,
  reason: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const lifted = await tx
      .update(chatSilences)
      .set({ liftedAt: sql`now()` })
      .where(and(eq(chatSilences.playerId, targetPlayerId), stillSilenced))
      .returning({ id: chatSilences.id });
    if (lifted.length === 0) return false;
    await audit(tx, { actorPlayerId, targetPlayerId, action: "chat.silence.lift", reason });
    return true;
  });
}

/** Stop somebody from writing out of character. It replaces a silence that already holds. */
export async function silencePlayer(
  db: Db,
  actorPlayerId: string,
  targetPlayerId: string,
  length: SilenceFor,
  reason: string,
): Promise<void> {
  if (!reason.trim()) throw new OocRefusal(400, "Say why. They will see it.");
  if (actorPlayerId === targetPlayerId) throw new OocRefusal(409, "That's you.");
  const hours = HOURS[length];
  await db.transaction(async (tx) => {
    const [target] = await tx
      .select({ isStaff: players.isStaff, isGm: players.isGm })
      .from(players)
      .where(eq(players.id, targetPlayerId))
      .for("update");
    if (!target) throw new OocRefusal(404, "That player is gone.");
    if (target.isStaff || target.isGm) {
      throw new OocRefusal(409, "They are staff too. Talk to them, or to an owner.");
    }
    await tx
      .update(chatSilences)
      .set({ liftedAt: sql`now()` })
      .where(and(eq(chatSilences.playerId, targetPlayerId), stillSilenced));
    const [made] = await tx
      .insert(chatSilences)
      .values({
        playerId: targetPlayerId,
        issuedBy: actorPlayerId,
        reason: reason.trim(),
        until: hours === null ? null : sql`now() + make_interval(hours => ${hours})`,
      })
      .returning({ until: chatSilences.until });
    await audit(tx, {
      actorPlayerId,
      targetPlayerId,
      action: "chat.silence",
      after: { until: made!.until?.toISOString() ?? null },
      reason: reason.trim(),
    });
  });
}

/** Everything said more than 30 days ago goes, as the panel promises. */
export async function sweepChat(db: Db): Promise<number> {
  const gone = await db
    .delete(chatMessages)
    .where(
      sql`${chatMessages.at} <= now() - make_interval(days =>
        CASE WHEN ${chatMessages.lane} = 'room' THEN ${ROOM_KEPT_DAYS}::int ELSE ${CHAT_KEPT_DAYS}::int END)`,
    )
    .returning({ id: chatMessages.id });
  return gone.length;
}

export type OocChat = ReturnType<typeof createOocChat>;

export function createOocChat(
  db: Db,
  { escrow, secret }: { escrow: WhisperEscrowService; secret: string },
) {
  /** When each player's panel last asked. The record of who is here lives in memory only. */
  const heardFrom = new Map<string, { at: number; town: string }>();

  const handle = (viewerId: string, { playerId, name, as }: Person) =>
    createHmac("sha256", secret)
      .update(JSON.stringify([viewerId, playerId, name.toLowerCase(), as.toLowerCase()]))
      .digest("base64url")
      .slice(0, 24);

  async function whoIs({ player, town, room }: Visitor): Promise<Me> {
    const shown = await loadShownCharacter(db, player.id);
    return {
      player,
      town,
      room,
      name: shown?.name ?? "Somebody",
      isOwnName: !shown?.disguised && !shown?.possessing,
    };
  }

  const other = (viewerId: string, message: PrivateMessage): Person => {
    const mine = message.senderPlayerId === viewerId;
    return mine
      ? {
          playerId: message.recipientPlayerId,
          name: message.names.recipient,
          as: message.names.sender,
        }
      : {
          playerId: message.senderPlayerId,
          name: message.names.sender,
          as: message.names.recipient,
        };
  };

  /** Private messages this player may see: not those of people they muted. */
  async function readPrivate(viewerId: string): Promise<PrivateMessage[]> {
    const messages = await escrow.readOwnPrivate(viewerId, PRIVATE);
    if (messages.length === 0) return messages;
    const mutes = await db.select().from(playerMutes).where(eq(playerMutes.muterId, viewerId));
    return messages.filter((message) => {
      const { playerId, name } = other(viewerId, message);
      return !mutes.some(
        (mute) =>
          mute.mutedId === playerId &&
          (!mute.ofDisguise || mute.name.toLowerCase() === name.toLowerCase()),
      );
    });
  }

  const linesFor = ({ town, room }: Me, reach: OocReach) =>
    reach === "room"
      ? and(
          eq(chatMessages.lane, "room"),
          eq(chatMessages.roomId, room),
          sql`${chatMessages.at} > now() - make_interval(days => ${ROOM_KEPT_DAYS}::int)`,
        )
      : and(
          eq(chatMessages.lane, "ooc"),
          reach === "all" ? isNull(chatMessages.town) : eq(chatMessages.town, town),
        );
  const readLines = (me: Me, reach: OocReach, limit = LINES) =>
    db
      .select({ line: chatMessages, isSilenced: silencedAuthor })
      .from(chatMessages)
      .where(
        and(
          linesFor(me, reach),
          sql`NOT ${mutedLine(me.player.id)}`,
          // Staff still see what was taken down, and so does whoever wrote it.
          isStaff(me.player)
            ? undefined
            : or(isNull(chatMessages.removedAt), eq(chatMessages.playerId, me.player.id)),
        ),
      )
      .orderBy(desc(chatMessages.id))
      .limit(limit);
  // IN, not EXISTS: Drizzle drops table names here, so a comparison would be a column with itself.
  const silencedAuthor = sql<boolean>`${chatMessages.playerId} IN (
    SELECT ${chatSilences.playerId} FROM ${chatSilences} WHERE ${stillSilenced})`;

  /** People in the same town with their panel open, by the name everybody knows them by. */
  async function online(me: Me, now: number): Promise<Person[]> {
    const ids = [...heardFrom]
      .filter(
        ([id, { at, town }]) => now - at <= ONLINE_MS && town === me.town && id !== me.player.id,
      )
      .map(([id]) => id);
    if (ids.length === 0) return [];
    const rows = await db
      .select({ playerId: players.id, name: characters.name })
      .from(players)
      .innerJoin(
        schema.playerCharacterSelections,
        eq(schema.playerCharacterSelections.playerId, players.id),
      )
      .innerJoin(characters, eq(characters.id, schema.playerCharacterSelections.characterId))
      .where(and(inArray(players.id, ids), eq(players.isNpc, false)))
      .orderBy(characters.name);
    // Somebody in a disguise or playing an NPC would be given away by being listed.
    const seen = await Promise.all(rows.map((row) => loadShownCharacter(db, row.playerId)));
    return rows
      .filter((_, at) => seen[at] && !seen[at].disguised && !seen[at].possessing)
      .map((row) => ({ ...row, as: me.name }));
  }

  async function isAllTownsOpen(): Promise<boolean> {
    const world = await db.query.worlds.findFirst({
      columns: { allTownsChat: true },
      where: eq(worlds.isDefault, true),
    });
    return world?.allTownsChat ?? false;
  }

  /** The person behind a handle this player was given. */
  async function find(visitor: Visitor, to: string): Promise<Person> {
    const { player } = visitor;
    const me = await whoIs(visitor);
    const [messages, inRoom, inTown, inAll, here] = await Promise.all([
      readPrivate(player.id),
      readLines(me, "room"),
      readLines(me, "town"),
      readLines(me, "all"),
      online(me, Date.now()),
    ]);
    const known: Person[] = [
      ...messages.reverse().map((message) => other(player.id, message)),
      ...[...inRoom, ...inTown, ...inAll].map(({ line }) => ({
        playerId: line.playerId,
        name: line.name,
        as: me.name,
      })),
      ...here,
    ];
    const found = known.find((person) => handle(player.id, person) === to);
    if (!found || found.playerId === player.id) {
      throw new OocRefusal(404, "That person can't be reached any more. Pick them again.");
    }
    return found;
  }

  async function line(id: number) {
    const found = await db.query.chatMessages.findFirst({
      where: and(
        eq(chatMessages.id, id),
        inArray(chatMessages.lane, ["ooc", "room", "announcement"]),
      ),
    });
    if (!found) throw new OocRefusal(404, "That message is gone.");
    return found;
  }

  async function mayWrite(playerId: string): Promise<void> {
    if (await activeSilence(db, playerId)) {
      throw new OocRefusal(403, "Staff have stopped you from writing out of character.");
    }
  }

  return {
    find,
    line,

    /** Cheap to ask every few seconds: null while nothing changed since `rev`. */
    async now(visitor: Visitor, rev: string | undefined, now = Date.now()): Promise<OocNow | null> {
      const { player, town, room } = visitor;
      if (heardFrom.size > 5_000) {
        for (const [id, { at }] of heardFrom) if (now - at > ONLINE_MS) heardFrom.delete(id);
      }
      heardFrom.set(player.id, { at: now, town });
      const { whisperEscrow } = schema;
      const { rows } = await db.execute<{ rev: string }>(sql`SELECT concat_ws('.',
        (SELECT max(${chatMessages.id}) FROM ${chatMessages} WHERE ${chatMessages.lane} = 'ooc' AND ${chatMessages.town} = ${town}),
        (SELECT max(${chatMessages.id}) FROM ${chatMessages}
          WHERE ${chatMessages.lane} = 'ooc' AND ${chatMessages.town} IS NULL),
        (SELECT max(${chatMessages.id}) FROM ${chatMessages}
          WHERE ${chatMessages.lane} = 'room' AND ${chatMessages.roomId} = ${room}),
        (SELECT ${worlds.allTownsChat}::text FROM ${worlds} WHERE ${worlds.isDefault}),
        (SELECT extract(epoch FROM max(${chatMessages.removedAt})) FROM ${chatMessages}
          WHERE ${chatMessages.removedAt} IS NOT NULL),
        (SELECT max(${chatMessages.id}) FROM ${chatMessages}
          WHERE ${chatMessages.lane} = 'announcement' AND ${chatMessages.removedAt} IS NULL
            AND ${chatMessages.at} > now() - ${ANNOUNCED_FOR} AND ${announcedIn(town)}),
        (SELECT max(${whisperEscrow.id}) FROM ${whisperEscrow}
          WHERE ${whisperEscrow.senderName} IS NOT NULL
            AND ${whisperEscrow.senderPlayerId} = ${player.id}),
        (SELECT max(${whisperEscrow.id}) FROM ${whisperEscrow}
          WHERE ${whisperEscrow.senderName} IS NOT NULL
            AND ${whisperEscrow.recipientPlayerId} = ${player.id}),
        (SELECT concat(count(*), ':', extract(epoch FROM max(${playerMutes.at}))) FROM ${playerMutes}
          WHERE ${playerMutes.muterId} = ${player.id}),
        (SELECT string_agg(${chatSilences.id}::text, ',') FROM ${chatSilences}
          WHERE ${stillSilenced}
            ${isStaff(player) ? sql`` : sql`AND ${chatSilences.playerId} = ${player.id}`}),
        ${isStaff(player) ? "s" : "p"}::text,
        ${town}::text,
        ${room}::text
      ) AS rev`);
      const newest = createHmac("sha256", secret)
        .update(rows[0]!.rev)
        .digest("base64url")
        .slice(0, 16);
      if (newest === rev) return null;

      const me = await whoIs(visitor);
      const isOpen = await isAllTownsOpen();
      const [inRoom, lines, inAll, messages, muted, silence, [announced]] = await Promise.all([
        readLines(me, "room"),
        readLines(me, "town"),
        isOpen ? readLines(me, "all") : [],
        readPrivate(player.id),
        db
          .selectDistinct({ name: playerMutes.name })
          .from(playerMutes)
          .where(eq(playerMutes.muterId, player.id))
          .orderBy(playerMutes.name),
        activeSilence(db, player.id),
        db
          .select()
          .from(chatMessages)
          .where(
            and(
              eq(chatMessages.lane, "announcement"),
              isNull(chatMessages.removedAt),
              sql`${chatMessages.at} > now() - ${ANNOUNCED_FOR}`,
              announcedIn(town),
            ),
          )
          .orderBy(desc(chatMessages.id))
          .limit(1),
      ]);

      const shownAs = (found: typeof lines) =>
        found.reverse().map(({ line: said, isSilenced }): OocLine => {
          const isMine = said.playerId === player.id;
          return {
            id: said.id,
            name: said.name,
            body: said.body,
            at: said.at.toISOString(),
            ...(isMine
              ? { isMine }
              : {
                  to: handle(player.id, { playerId: said.playerId, name: said.name, as: me.name }),
                }),
            ...(said.removedAt ? { isRemoved: true } : {}),
            ...(isStaff(player) && isSilenced ? { isSilenced } : {}),
          };
        });

      const threads = new Map<string, OocThread>();
      for (const message of messages) {
        const person = other(player.id, message);
        const to = handle(player.id, person);
        const thread = threads.get(to) ?? {
          to,
          name: person.name,
          ...(person.as.toLowerCase() === me.name.toLowerCase() ? {} : { as: person.as }),
          lines: [],
        };
        thread.lines.push({
          id: message.id,
          isMine: message.senderPlayerId === player.id,
          body: message.body,
          at: message.at.toISOString(),
        });
        threads.set(to, thread);
      }
      return {
        rev: newest,
        town,
        room,
        name: me.name,
        isStaff: isStaff(player),
        isVisitor: isVisitor(player),
        lines: shownAs(lines),
        inRoom: shownAs(inRoom),
        allTowns: isOpen || isStaff(player) ? { isOpen, lines: shownAs(inAll) } : null,
        threads: [...threads.values()],
        announcement: announced
          ? { id: announced.id, body: announced.body, at: announced.at.toISOString() }
          : null,
        muted: muted.map(({ name }) => name),
        silence: silence
          ? { until: silence.until?.toISOString() ?? null, reason: silence.reason }
          : null,
      };
    },

    /** Who can be written to now. */
    async people(visitor: Visitor): Promise<OocPerson[]> {
      const me = await whoIs(visitor);
      return (await online(me, Date.now())).map((person) => ({
        to: handle(me.player.id, person),
        name: person.name,
      }));
    },

    async say(
      visitor: Visitor,
      body: string,
      txn: string,
      { reach, isAnnouncement }: { reach: OocReach; isAnnouncement: boolean },
    ) {
      const { player, town, room } = visitor;
      if (isAnnouncement && !isStaff(player)) {
        throw new OocRefusal(403, "Only staff can make an announcement.");
      }
      await mayWrite(player.id);
      if (isAnnouncement && reach === "room") {
        throw new OocRefusal(400, "An announcement goes to a whole town.");
      }
      if (reach === "all" && !isAnnouncement && !(await isAllTownsOpen())) {
        throw new OocRefusal(403, "Staff have turned off the chat of all towns.");
      }
      const me = await whoIs(visitor);
      await db
        .insert(chatMessages)
        .values({
          lane: isAnnouncement ? "announcement" : reach === "room" ? "room" : "ooc",
          town: reach === "town" ? town : null,
          roomId: reach === "room" ? room : null,
          playerId: player.id,
          name: me.name,
          isOwnName: me.isOwnName,
          body,
          txn,
        })
        .onConflictDoNothing();
    },

    async sayPrivately(visitor: Visitor, to: string, body: string): Promise<void> {
      const { player } = visitor;
      await mayWrite(player.id);
      const person = await find(visitor, to);
      await escrow.record({
        senderPlayerId: player.id,
        recipientPlayerId: person.playerId,
        body,
        at: new Date(),
        names: { sender: person.as, recipient: person.name },
      });
    },

    /** The last thing in a private conversation, which says which day's to open for staff. */
    async lastWith(player: ChatPlayer, person: Person): Promise<PrivateMessage | null> {
      const messages = await escrow.readOwnPrivate(player.id, PRIVATE);
      const theirs = messages.filter((message) => {
        const them = other(player.id, message);
        return them.playerId === person.playerId && them.name === person.name;
      });
      return theirs.findLast((message) => message.senderPlayerId !== player.id) ?? null;
    },

    /** Staff turn the chat across all towns on or off, for everybody. */
    async openAllTowns(isOpen: boolean): Promise<void> {
      await db.update(worlds).set({ allTownsChat: isOpen }).where(eq(worlds.isDefault, true));
    },

    /** Staff take a line down. */
    async remove(player: ChatPlayer, id: number): Promise<void> {
      const said = await line(id);
      await db.transaction(async (tx) => {
        const [taken] = await tx
          .update(chatMessages)
          .set({ removedAt: sql`now()`, removedBy: player.id })
          .where(and(eq(chatMessages.id, id), isNull(chatMessages.removedAt)))
          .returning({ id: chatMessages.id });
        if (!taken) return;
        await audit(tx, {
          actorPlayerId: player.id,
          targetPlayerId: said.playerId,
          action: "chat.message.remove",
          before: { name: said.name, body: said.body, at: said.at.toISOString() },
          reason: "Taken down from the game's chat",
        });
      });
    },
  };
}
