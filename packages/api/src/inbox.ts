/**
 * A player's inbox: what happened to them out of character while they looked elsewhere. It is
 * read each time from where it happened, so a line goes when its reason does: a letter that was
 * fetched, a game that is over. Private messages come to the panel with the chat, which adds
 * them (chat/rp-inbox.ts).
 */
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  schema,
  sql,
  type Db,
} from "@manytowns/db";
import { loadPlayedCharacter } from "./character-selection.ts";
import { CHAT_KEPT_DAYS } from "./chat/ooc-chat.ts";
import type { InboxItem, InboxView } from "./chat/rp-inbox.ts";
import type { EventRules } from "./game/events.ts";
import type { Session } from "./game/game.ts";
import { createTournaments } from "./game-tables/tournaments.ts";
import { GATHER_MS, stateOf } from "./game-schedule.ts";

/** No more than this many of one kind. */
const MOST = 30;
/** The page puts the reader's own time in its place. */
const time = (at: Date) => `{${at.toISOString()}}`;

export function createInbox(db: Db, game: Pick<EventRules, "inbox" | "eventPage"> = {}) {
  const { characters, doorPeople, doors, inboxVisits, modules, papers } = schema;
  const { moduleSignups, staffMessagePlayers, staffMessages } = schema;
  const tournaments = createTournaments(db);
  const since = sql`now() - make_interval(days => ${CHAT_KEPT_DAYS}::int)`;

  async function mail(characterId: string): Promise<InboxItem[]> {
    const [due] = await db
      .select({
        count: sql<number>`count(*)::int`,
        at: sql<string>`to_json(max(${papers.dueAt}))#>>'{}'`,
      })
      .from(papers)
      .where(
        and(
          eq(papers.holderId, characterId),
          eq(papers.place, "mail"),
          eq(papers.isRefused, false),
          lte(papers.dueAt, sql`now()`),
        ),
      );
    if (!due || due.count === 0) return [];
    return [
      {
        id: "mail",
        at: new Date(due.at).toISOString(),
        text:
          due.count === 1
            ? "A letter is waiting for you"
            : `${due.count} letters are waiting for you`,
        about: "At the Post Office",
        opens: "post office",
      },
    ];
  }

  /** What they signed up for or run: about to start, moved or cancelled. */
  async function games(playerId: string, now: Date): Promise<InboxItem[]> {
    const signedUp = db
      .select({ id: moduleSignups.moduleId })
      .from(moduleSignups)
      .innerJoin(characters, eq(characters.id, moduleSignups.characterId))
      .where(
        and(
          eq(characters.playerId, playerId),
          inArray(moduleSignups.status, ["signed_up", "attended"]),
        ),
      );
    const rows = await db
      .select()
      .from(modules)
      .where(
        and(
          or(inArray(modules.id, signedUp), eq(modules.gmPlayerId, playerId)),
          isNull(modules.endedAt),
          isNotNull(modules.startsAt),
          sql`${modules.startsAt} > now() - interval '1 day'`,
          or(
            isNotNull(modules.retimedAt),
            isNotNull(modules.cancelledAt),
            lte(modules.startsAt, new Date(now.getTime() + GATHER_MS)),
          ),
        ),
      )
      .orderBy(desc(modules.startsAt))
      .limit(MOST);
    return rows.flatMap((row): InboxItem[] => {
      const { id, name, startsAt, cancelledAt, retimedAt, retimedFrom } = row;
      const state = stateOf(row, now);
      const item = game.eventPage ?? {};
      if (cancelledAt) {
        return [
          {
            ...{ ...item, id: `off ${id}`, at: cancelledAt.toISOString() },
            ...{ text: `${name} is cancelled`, about: `It was ${time(startsAt!)}` },
          },
        ];
      }
      if (state === "over" || state === "on") return [];
      const moved = retimedAt
        ? [
            {
              ...{ ...item, id: `moved ${id}`, at: retimedAt.toISOString() },
              text: `${name} has a new time`,
              about: `${time(startsAt!)}${retimedFrom ? `, was ${time(retimedFrom)}` : ""}`,
            },
          ]
        : [];
      if (state !== "gathering") return moved;
      const opened = new Date(startsAt!.getTime() - GATHER_MS);
      const at = retimedAt && retimedAt > opened ? retimedAt : opened;
      return [
        {
          ...{ ...item, id: `soon ${id}`, at: at.toISOString() },
          ...{ text: `${name} is about to start`, about: `At ${time(startsAt!)}` },
        },
      ];
    });
  }

  async function keys(playerId: string, characterId: string): Promise<InboxItem[]> {
    const rows = await db
      .select({ id: doors.id, name: doors.name, at: doorPeople.addedAt })
      .from(doorPeople)
      .innerJoin(doors, eq(doors.id, doorPeople.doorId))
      .where(
        and(
          eq(doorPeople.characterId, characterId),
          eq(doorPeople.role, "key"),
          or(isNull(doorPeople.addedByPlayerId), ne(doorPeople.addedByPlayerId, playerId)),
          sql`${doorPeople.addedAt} > ${since}`,
        ),
      )
      .orderBy(desc(doorPeople.addedAt))
      .limit(MOST);
    // Not who gave it: they may have worn a disguise.
    return rows.map(({ id, name, at }) => ({
      ...{ id: `key ${id}`, at: at.toISOString(), opens: "/chat/keys" },
      ...{ text: "You were given a key", about: `To ${name}` },
    }));
  }

  /** Tournaments at the game tables: to sign up for, to play in, and who won. */
  async function atTables(playerId: string, characterId: string | null): Promise<InboxItem[]> {
    const [all, mine] = await Promise.all([
      tournaments.list(playerId, () => false),
      characterId ? tournaments.waitingFor(characterId) : [],
    ]);
    const opens = "/chat/game-table";
    return [
      ...mine.map(({ id, tournament, others, at }) => ({
        ...{ id: `match ${id}`, at: at.toISOString(), opens },
        text: `You play ${others} next`,
        about: `${tournament}. Meet at any game table.`,
      })),
      ...all.flatMap(({ id, name, title, state, winner, people, me, at }) => {
        if (state === "open" && !me) {
          const about = `${title}. ${people.length === 1 ? "1 person has" : `${people.length} people have`} signed up.`;
          return [{ id: `open ${id}`, at, opens, text: `You can sign up for ${name}`, about }];
        }
        if (!winner) return [];
        return [{ id: `won ${id}`, at, opens, text: `${winner} won ${name}`, about: title }];
      }),
    ];
  }

  async function fromStaff(playerId: string): Promise<InboxItem[]> {
    const rows = await db
      .select({ id: staffMessages.id, body: staffMessages.body, at: staffMessages.sentAt })
      .from(staffMessagePlayers)
      .innerJoin(staffMessages, eq(staffMessages.id, staffMessagePlayers.messageId))
      .where(
        and(
          eq(staffMessagePlayers.playerId, playerId),
          isNull(staffMessages.takenBackAt),
          sql`${staffMessages.sentAt} > ${since}`,
        ),
      )
      .orderBy(desc(staffMessages.sentAt))
      .limit(MOST);
    return rows.map(({ id, body, at }) => ({
      ...{ id: `staff ${id}`, at: at.toISOString(), text: "A message from staff", about: body },
      isMessage: true as const,
    }));
  }

  return {
    async read(player: Session["player"], now = new Date()): Promise<InboxView> {
      const playerId = player.id;
      const played = await loadPlayedCharacter(db, playerId);
      // An NPC's mail and keys are the story's, not the player's.
      const own = played && !played.possessing ? played.id : null;
      const [visit, ...found] = await Promise.all([
        db.query.inboxVisits.findFirst({ where: eq(inboxVisits.playerId, playerId) }),
        own ? mail(own) : [],
        games(playerId, now),
        game.inbox?.items({ player }) ?? [],
        own ? keys(playerId, own) : [],
        atTables(playerId, played?.id ?? null),
        fromStaff(playerId),
      ]);
      return {
        seenAt: visit?.seenAt.toISOString() ?? "",
        items: found.flat().sort((a, b) => (a.at < b.at ? 1 : -1)),
      };
    },

    /** They had it open, with everything in it up to then. */
    async see(playerId: string, until: Date): Promise<void> {
      const now = new Date();
      const seenAt = until < now ? until : now;
      await db.transaction(async (tx) => {
        await tx
          .insert(inboxVisits)
          .values({ playerId, seenAt })
          .onConflictDoUpdate({
            target: inboxVisits.playerId,
            set: { seenAt: sql`greatest(${inboxVisits.seenAt}, excluded.seen_at)` },
          });
        await tx
          .update(staffMessagePlayers)
          .set({ seenAt: now })
          .where(
            and(
              eq(staffMessagePlayers.playerId, playerId),
              isNull(staffMessagePlayers.seenAt),
              inArray(
                staffMessagePlayers.messageId,
                tx
                  .select({ id: staffMessages.id })
                  .from(staffMessages)
                  // The page has the time in whole milliseconds.
                  .where(lte(staffMessages.sentAt, new Date(seenAt.getTime() + 1))),
              ),
            ),
          );
      });
    },
  };
}
export type Inbox = ReturnType<typeof createInbox>;
