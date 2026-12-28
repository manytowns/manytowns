/** What staff write to players' inboxes, out of character, and how many have seen it. */
import { and, desc, eq, inArray, isNull, schema, sql, type Db } from "@manytowns/db";
import { CHAT_KEPT_DAYS } from "./chat/ooc-chat.ts";
import { MESSAGE_MAX, type SentMessage, type StaffMessagesView } from "./chat/rp-messages.ts";
import type { HostedGame } from "./game-host.ts";
import { playerName } from "./npc-parts.ts";
import { RunError, type Body } from "./run-error.ts";
import type { WhosHere } from "./whos-here.ts";

const { characters, players, staffMessagePlayers, staffMessages } = schema;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const SENT_MAX = 30;

export function createStaffMessages(
  db: Db,
  here: Pick<WhosHere, "view">,
  /** The demo: anybody may be staff there, so it reaches no other visitor. */
  isDemo = false,
) {
  /** Who can be picked. Players only: staff have each other's ear. */
  async function groups(game: HostedGame | null, now: Date) {
    const { people } = await here.view(game, now);
    const present = people.filter(({ room }) => room !== null);
    const signedUp = new Set(
      (game?.items ?? [])
        .filter(({ kind, cancelledAt }) => kind === "module" && !cancelledAt)
        .flatMap((item) => item.players.map(({ playerId }) => playerId)),
    );
    const everybody = people.filter(({ id }) => signedUp.has(id));
    return { present, everybody, people };
  }

  /** Anybody with a character, by the name staff know them by and their character's. */
  async function anybody() {
    const rows = await db
      .select({
        ...{ id: players.id, displayName: players.displayName, email: players.email },
        character: characters.name,
      })
      .from(players)
      .innerJoin(characters, eq(characters.playerId, players.id))
      .where(and(eq(players.isNpc, false), eq(players.isStaff, false), eq(players.isGm, false)))
      .orderBy(characters.name)
      .limit(2_000);
    return rows.map(({ id, character, ...player }) => ({
      id,
      name: `${character} (${playerName(player)})`,
    }));
  }

  async function sent(staffId: string): Promise<SentMessage[]> {
    const rows = await db
      .select({
        message: staffMessages,
        displayName: players.displayName,
        email: players.email,
        seen: sql<number>`(select count(*)::int from ${staffMessagePlayers} as got
          where got.message_id = ${staffMessages}.id and got.seen_at is not null)`,
      })
      .from(staffMessages)
      .leftJoin(players, eq(players.id, staffMessages.fromPlayerId))
      .where(
        and(
          isNull(staffMessages.takenBackAt),
          sql`${staffMessages.sentAt} > now() - make_interval(days => ${CHAT_KEPT_DAYS}::int)`,
          isDemo ? eq(staffMessages.fromPlayerId, staffId) : undefined,
        ),
      )
      .orderBy(desc(staffMessages.sentAt))
      .limit(SENT_MAX);
    return rows.map(({ message, displayName, email, seen }) => ({
      id: message.id,
      body: message.body,
      to: message.sentTo,
      from:
        message.fromPlayerId === staffId
          ? "You"
          : displayName && email
            ? playerName({ displayName, email })
            : "Somebody who has left",
      at: message.sentAt.toISOString(),
      count: message.sentCount,
      seen,
    }));
  }

  async function view(
    staffId: string,
    game: HostedGame | null,
    now = new Date(),
  ): Promise<StaffMessagesView> {
    const { present, everybody, people } = await groups(game, now);
    return {
      signedUp: everybody.length,
      here: present.length,
      people: isDemo
        ? people.map(({ id, name, character }) => ({ id, name: `${character} (${name})` }))
        : await anybody(),
      sent: await sent(staffId),
    };
  }

  async function send(
    staffId: string,
    game: HostedGame | null,
    body: Body,
    now: Date,
  ): Promise<string> {
    const words = typeof body.text === "string" ? body.text.trim() : "";
    if (!words) throw new RunError("Write what it says.");
    if (words.length > MESSAGE_MAX) throw new RunError(`Keep it to ${MESSAGE_MAX} characters.`);
    const { present, everybody } = await groups(game, now);
    let ids: string[];
    let sentTo: string;
    if (body.to === "signedUp") {
      ids = everybody.map(({ id }) => id);
      sentTo = `Everybody signed up for ${game?.row.name ?? "the game"}`;
    } else if (body.to === "here") {
      ids = present.map(({ id }) => id);
      sentTo = "Everybody in the game then";
    } else {
      const { people } = await view(staffId, game, now);
      const one =
        typeof body.player === "string" && UUID.test(body.player)
          ? people.find(({ id }) => id === body.player)
          : undefined;
      if (!one) throw new RunError("Pick who gets it from the list.");
      ids = [one.id];
      sentTo = one.name;
    }
    ids = [...new Set(ids)];
    if (ids.length === 0) throw new RunError("Nobody is on that list now, so nothing was sent.");
    await db.transaction(async (tx) => {
      const [message] = await tx
        .insert(staffMessages)
        .values({ fromPlayerId: staffId, sentTo, sentCount: ids.length, body: words })
        .returning({ id: staffMessages.id });
      // In the demo whoever sends it gets it too, to see what a player sees.
      const all = isDemo ? [...new Set([...ids, staffId])] : ids;
      await tx
        .insert(staffMessagePlayers)
        .values(all.map((playerId) => ({ messageId: message!.id, playerId })));
    });
    return ids.length === 1 ? "Sent." : `Sent to ${ids.length} players.`;
  }

  return {
    view,

    async change(
      staffId: string,
      game: HostedGame | null,
      body: Body,
      now = new Date(),
    ): Promise<string> {
      if (body.do === "send") return send(staffId, game, body, now);
      if (body.do !== "takeBack" || typeof body.id !== "string" || !UUID.test(body.id)) {
        throw new RunError("We don't know that one. Reload and try again.");
      }
      const [gone] = await db
        .update(staffMessages)
        .set({ takenBackAt: now })
        .where(
          and(
            eq(staffMessages.id, body.id),
            isNull(staffMessages.takenBackAt),
            isDemo ? eq(staffMessages.fromPlayerId, staffId) : undefined,
          ),
        )
        .returning({ id: staffMessages.id });
      if (!gone) throw new RunError("That one is gone already.");
      return "Taken back. It's out of every inbox.";
    },
  };
}
export type StaffMessages = ReturnType<typeof createStaffMessages>;

/** Everything older than the inbox promises to keep goes. */
export async function sweepStaffMessages(db: Db): Promise<number> {
  const old = db
    .select({ id: staffMessages.id })
    .from(staffMessages)
    .where(sql`${staffMessages.sentAt} <= now() - make_interval(days => ${CHAT_KEPT_DAYS}::int)`);
  const gone = await db
    .delete(staffMessages)
    .where(inArray(staffMessages.id, old))
    .returning({ id: staffMessages.id });
  return gone.length;
}
