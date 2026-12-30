/**
 * Papers: letters players write and handouts from the Guides. They are carried, given, put
 * down, mailed and kept, apart from a game's items: a paper is words, and nothing of worth is
 * ever attached to one.
 *
 * There is one row for each paper, in one place at a time. Every move locks that row, checks
 * that the paper is still where whoever moves it thought, changes it and notes it, all in one
 * transaction. When two people reach for the same paper, one gets it and the other is told.
 *
 * What stands on the outside is for anybody to see. The words are sent only to a character
 * who opened the paper, and are searched only for characters who read them.
 */
import type { Db } from "@manytowns/db";
import { POST_OFFICES as POST_ZONES } from "@manytowns/wa-maps/src/plan/zones.ts";
import { and, asc, desc, eq, gt, inArray, isNull, lte, schema, sql } from "@manytowns/db";
import {
  loadPlayedCharacter,
  loadShownCharacter,
  type PlayedCharacter,
} from "./character-selection.ts";
import type { SayLine } from "./chat/rp-events.ts";
import { type Reach as HeardFrom, VERB_META, withA } from "./chat/rp-grammar.ts";
import {
  BOX_MAX,
  EXTRA_MAX,
  HANDS,
  MARKS,
  NOTE_MAX,
  OUTSIDE_MAX,
  PAPER_KINDS,
  SIGNED_MAX,
  WAXES,
  WORDS_MAX,
  type DeskView,
  type PaperCard,
  type PaperChange,
  type PaperHeld,
  type PaperList,
  type PaperLook,
  type PaperRead,
  type PapersNow,
  type PostView,
} from "./chat/rp-paper-types.ts";
import { assertUsableKeyring } from "./chat/whisper-escrow.ts";
import type { ApiConfig } from "./config.ts";
import { isInRoom } from "./doors.ts";
import type { PeopleRules } from "./game/people.ts";
import type { RoomRules } from "./game/rooms.ts";
import { costNow, type Playing, type TownRules } from "./game/town.ts";
import { createPaperPictures } from "./paper-pictures.ts";
import { PaperError } from "./paper-error.ts";
import { hideWords, readWords, type Words } from "./paper-words.ts";
import type { Reach } from "./paper-reach.ts";
import type { ConductReportService } from "./reports/conduct-service.ts";
import { roomNameByPath } from "./registry/db-registry.ts";
import { findCharacterInRoom, peopleSeenBy } from "./room-characters.ts";
import type { MapAt } from "./served-wam.ts";

const { characters, paperMoves, paperOffers, paperReaders, paperRefusals, papers, players } =
  schema;

export const BAG_MAX = 30;
/** Of one character's, at a time. */
export const GROUND_MAX = 10;
export const MAIL_MAX = 10;
/** By one player in a day. */
export const WRITTEN_MAX = 40;
export const MAIL_MINUTES = 10;
/** How long mail waits, a paper lies outdoors, and a torn one can still be put together. */
export const KEPT_DAYS = 30;
const LIST_MAX = 60;
const OFFER_MS = 2 * 60_000;
/** Reading over somebody's shoulder takes longer than taking a paper. */
const READ_MS = 10 * 60_000;
const SWEEP_MS = 10 * 60_000;

export { PaperError };

/** What the game says about papers. */
export type PaperRules = Pick<TownRules, "readers" | "postOffices" | "whyNotAct"> &
  Pick<PeopleRules, "disguises"> &
  Pick<RoomRules, "rooms" | "openSite">;

export interface PaperSession {
  player: { id: string; isStaff: boolean; isGm: boolean; gameUserUuid?: string | null };
  /** "maps/*.wam" */
  roomId: string;
  roomUrl: string;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Paper = typeof papers.$inferSelect;
type Reader = typeof paperReaders.$inferSelect;
type Body = Record<string, unknown>;
type Me = PlayedCharacter & { shownAs: string };

const GONE = "Somebody else got to it first.";
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const isShut = (paper: Paper) => paper.wax !== null && paper.brokenAt === null;
const ago = (days: number) => sql`now() - ${`${days} days`}::interval`;
const runsGames = ({ player }: PaperSession) => player.isStaff || player.isGm;
/** What people see of it in somebody's hand. */
const thing = (paper: Paper) =>
  isShut(paper) ? "a sealed letter" : paper.kind === "handout" ? "a paper" : "a letter";

/** One line of plain text. */
function line(value: unknown, most: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  if (text.length > most) throw new PaperError(`Keep it to ${most} characters.`);
  return text;
}

/** Text of several lines, as it was typed. */
function words(value: unknown, most: number): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/\r\n?/gu, "\n")
    .replace(/[^\P{Cc}\n\t]/gu, "")
    .trim();
  if (text.length > most) throw new PaperError(`Keep it to ${most} characters.`);
  return text;
}

const oneOf = <T extends object>(list: T, value: unknown, otherwise: keyof T & string) =>
  (typeof value === "string" && Object.hasOwn(list, value) ? value : otherwise) as keyof T & string;

function lookOf(paper: Pick<Paper, "paper" | "hand" | "wax" | "mark">): PaperLook {
  return {
    paper: oneOf(PAPER_KINDS, paper.paper, "plain"),
    hand: oneOf(HANDS, paper.hand, "kalam"),
    seal: paper.wax === null ? null : { wax: paper.wax, mark: paper.mark! },
  };
}

function readSeal(value: unknown): { wax: number | null; mark: number | null } {
  if (!value || typeof value !== "object") return { wax: null, mark: null };
  const { wax, mark } = value as Body;
  const isIn = (one: unknown, list: readonly string[]) =>
    typeof one === "number" && Number.isInteger(one) && one >= 0 && one < list.length;
  if (!isIn(wax, WAXES) || !isIn(mark, MARKS)) throw new PaperError("Pick a mark and a wax.");
  return { wax: wax as number, mark: mark as number };
}

export function createPapers(
  db: Db,
  config: Pick<ApiConfig, "whisperKeyring">,
  deps: {
    game: PaperRules;
    reach: Reach;
    reports: Pick<ConductReportService, "create">;
    mapAt?: MapAt;
  },
) {
  const keyring = config.whisperKeyring;
  assertUsableKeyring(keyring);
  const pictures = createPaperPictures(db, keyring);
  const { readers, postOffices = [], whyNotAct, disguises, rooms, openSite } = deps.game;
  /** Copies of a town have its Post Office too. */
  const hasPost = (roomPath: string) => postOffices.includes(rooms?.mapOf?.(roomPath) ?? roomPath);
  /** So does any map somebody drew the zone on. */
  const isPostIn = async (roomPath: string) =>
    hasPost(roomPath) ||
    Boolean(
      (await deps.mapAt?.(roomPath))?.areas.some(({ name }) => POST_ZONES.includes(String(name))),
    );
  const open = (paper: Paper): Words => {
    const read = readWords(keyring, paper);
    if (!read) throw new PaperError("This paper can't be read any more. Tell staff.");
    return read;
  };

  async function meOf({ player }: PaperSession): Promise<Me> {
    const [played, shown] = await Promise.all([
      loadPlayedCharacter(db, player.id),
      loadShownCharacter(db, player.id),
    ]);
    if (!played) throw new PaperError("Pick a character first.");
    return { ...played, shownAs: shown?.name ?? played.name };
  }

  /** Whoever does something with their hands has to be here, and able to. */
  async function handsOf(session: PaperSession): Promise<Me> {
    const why = await whyNotAct?.(session.player.id);
    if (why) throw new PaperError(why);
    if (!(await isInRoom(db, session.player.id, session.roomUrl))) {
      throw new PaperError("You aren't in this place any more. Close this and open it again.");
    }
    return meOf(session);
  }

  async function mustBeAtPost({ roomId }: PaperSession): Promise<void> {
    if (!(await isPostIn(roomId))) throw new PaperError("Go to the Post Office for that.");
  }

  const playing = ({ player }: PaperSession, me: Me): Playing => ({
    playerId: player.id,
    characterId: me.id,
    isNpc: me.possessing !== null,
  });

  const say = (me: Me, body: string): SayLine & { reach: HeardFrom } => ({
    verb: "pose",
    reach: VERB_META.pose.reach,
    body,
    persona: { name: me.shownAs },
  });

  const rowOf = (id: unknown) =>
    isId(id) ? db.query.papers.findFirst({ where: eq(papers.id, id) }) : undefined;

  const readerOf = (paperId: string, characterId: string) =>
    db.query.paperReaders.findFirst({
      where: and(eq(paperReaders.paperId, paperId), eq(paperReaders.characterId, characterId)),
    });

  function cardOf(paper: Paper, reader: Reader | undefined, meId: string): PaperCard {
    const isMine = paper.writerCharacterId === meId;
    const hasRead = Boolean(reader?.readAt);
    return {
      id: paper.id,
      kind: paper.kind,
      outside: paper.outside,
      ...lookOf(paper),
      isShut: isShut(paper),
      wasMailed: paper.sentBy !== null,
      isMine,
      isNew: !isMine && !hasRead,
      signed: isMine || hasRead ? paper.signed : null,
      at: paper.movedAt.toISOString(),
      note: reader?.note ?? "",
    };
  }

  // ── Moving ────────────────────────────────────────────────────────────────

  /** One at a time for a character, so that two moves at once can't pass a limit together. */
  const queueFor = (tx: Tx, characterId: string) =>
    tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`papers ${characterId}`}, 0))`);

  async function countAt(tx: Tx, place: Paper["place"], who: ReturnType<typeof eq>) {
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(papers)
      .where(and(eq(papers.place, place), who));
    return row!.n;
  }

  async function roomInBag(tx: Tx, me: Me): Promise<void> {
    await queueFor(tx, me.id);
    if ((await countAt(tx, "bag", eq(papers.holderId, me.id))) >= BAG_MAX) {
      throw new PaperError(
        `You can carry ${BAG_MAX} papers. Put some in your box at the Post Office first.`,
      );
    }
  }

  /** Change where a paper is, if it is still where they think. The only way a paper moves. */
  async function move(
    tx: Tx,
    id: unknown,
    isStill: (paper: Paper) => boolean,
    to: Partial<Paper> & Pick<Paper, "place">,
    what: string,
    by: { player: string; character: string } | null,
  ): Promise<Paper> {
    if (!isId(id)) throw new PaperError(GONE);
    const [paper] = await tx.select().from(papers).where(eq(papers.id, id)).for("update");
    if (!paper || !isStill(paper)) throw new PaperError(GONE);
    const [moved] = await tx
      .update(papers)
      .set({ roomPath: null, x: null, y: null, movedAt: sql`now()`, ...to })
      .where(eq(papers.id, id))
      .returning();
    await tx.delete(paperOffers).where(eq(paperOffers.paperId, id));
    await tx.insert(paperMoves).values({
      paperId: id,
      what,
      playerId: by?.player,
      characterId: by?.character,
      roomPath: moved!.roomPath ?? paper.roomPath,
    });
    return moved!;
  }

  const inBagOf = (me: Me) => (paper: Paper) => paper.place === "bag" && paper.holderId === me.id;
  const inBoxOf = (me: Me) => (paper: Paper) => paper.place === "box" && paper.holderId === me.id;
  const waitsFor = (me: Me) => (paper: Paper) =>
    paper.place === "mail" &&
    paper.holderId === me.id &&
    !paper.isRefused &&
    paper.dueAt! <= new Date();
  const by = (session: PaperSession, me: Me) => ({ player: session.player.id, character: me.id });

  // ── Reading ───────────────────────────────────────────────────────────────

  async function mustReach(session: PaperSession, at: { x: number; y: number }): Promise<void> {
    const { player, roomUrl } = session;
    const answer = await deps.reach(roomUrl, [player.gameUserUuid, player.id], at);
    if (answer === "ok") return;
    throw new PaperError(
      answer === "wall" ? "You can't get at that from here." : "That is out of reach. Step closer.",
    );
  }

  const freshOffer = (paperId: string, playerId: string, roomPath: string, isToRead: boolean) =>
    db.query.paperOffers.findFirst({
      where: and(
        eq(paperOffers.paperId, paperId),
        eq(paperOffers.toPlayerId, playerId),
        eq(paperOffers.roomPath, roomPath),
        eq(paperOffers.isToRead, isToRead),
        gt(paperOffers.offeredAt, new Date(Date.now() - (isToRead ? READ_MS : OFFER_MS))),
      ),
    });

  /** The paper and how this character gets to look at it. Refuses when they can't. */
  async function inFrontOf(
    session: PaperSession,
    me: Me,
    id: unknown,
  ): Promise<{ paper: Paper; held: PaperHeld }> {
    const paper = await rowOf(id);
    if (!paper) throw new PaperError("That paper is gone.");
    if (inBagOf(me)(paper)) return { paper, held: "bag" };
    if (inBoxOf(me)(paper)) {
      await mustBeAtPost(session);
      return { paper, held: "box" };
    }
    if (paper.place === "ground" && paper.roomPath === session.roomId) {
      await mustReach(session, { x: paper.x!, y: paper.y! });
      return { paper, held: "ground" };
    }
    if (
      paper.place === "bag" &&
      (await freshOffer(paper.id, session.player.id, session.roomId, true))
    ) {
      return { paper, held: "shown" };
    }
    throw new PaperError(paper.place === "torn" ? "It has been torn up." : GONE);
  }

  /** The paper as they read it. Whatever is open is now read. */
  async function view(session: PaperSession, me: Me, at: { paper: Paper; held: PaperHeld }) {
    const { paper, held } = at;
    const shut = isShut(paper);
    if (!shut) {
      await db
        .insert(paperReaders)
        .values({ paperId: paper.id, characterId: me.id, readAt: new Date() })
        .onConflictDoUpdate({
          target: [paperReaders.paperId, paperReaders.characterId],
          set: { readAt: sql`coalesce(${paperReaders.readAt}, now())` },
        });
    }
    const [reader, writer] = await Promise.all([
      readerOf(paper.id, me.id),
      paper.writerCharacterId
        ? db.query.characters.findFirst({
            columns: { playerId: true },
            where: eq(characters.id, paper.writerCharacterId),
          })
        : undefined,
    ]);
    const read = shut ? null : open(paper);
    const canReport =
      paper.kind === "letter" &&
      paper.writerPlayerId !== null &&
      paper.writerPlayerId !== session.player.id &&
      held !== "ground" &&
      held !== "shown";
    let extra: PaperRead["extra"] = null;
    if (readers && read?.extra && paper.partKey) {
      const { keys } = await readers.of(playing(session, me));
      const sees = Boolean(reader?.sawPart) || runsGames(session);
      extra = {
        lore: paper.partKey,
        keyName: readers.name,
        text: sees ? read.extra : null,
        isMine: keys.has(paper.partKey),
        cost: costNow(readers),
      };
    }
    return {
      ...cardOf(paper, reader, me.id),
      held,
      text: read?.text ?? null,
      pictures: shut ? [] : ((await pictures.sizes([paper])).get(paper.pictureSet) ?? []),
      extra,
      canReport,
      canRefuse: canReport && writer?.playerId === paper.writerPlayerId,
    } satisfies PaperRead;
  }

  // ── Names ─────────────────────────────────────────────────────────────────

  /** The Guides' and the town's NPCs that have a part to play. */
  const isNpcInPlay = sql<boolean>`(${players.isNpc} and (
    exists (select 1 from ${schema.npcRuntimes} as stage where stage.character_id = ${characters.id})
    or exists (select 1 from ${schema.npcParts} as part
      where part.character_id = ${characters.id} and part.removed_at is null)))`;

  /** Everybody who gets mail under this name. A disguise's reaches whoever wears it. */
  async function goBy(name: string): Promise<Array<{ id: string; playerId: string }>> {
    const named = await db
      .select({
        id: characters.id,
        playerId: characters.playerId,
        getsMail: sql<boolean>`(not ${players.isNpc} or ${isNpcInPlay})`,
      })
      .from(characters)
      .innerJoin(players, eq(players.id, characters.playerId))
      .where(
        and(
          sql`lower(${characters.name}) = lower(${name})`,
          inArray(characters.status, ["active", "inactive"]),
        ),
      )
      .limit(50);
    const behind = await disguises?.behind(named.map(({ id }) => id));
    const people = new Map<string, { id: string; playerId: string }>();
    for (const { id, playerId, getsMail } of named) {
      const wearer = behind?.get(id);
      const to = wearer ? { id: wearer.characterId, playerId: wearer.playerId } : { id, playerId };
      if (wearer || getsMail) people.set(to.id, to);
    }
    return [...people.values()];
  }

  /** The one of them it is for. */
  async function addressee(
    name: string,
    { roomUrl, player }: PaperSession,
  ): Promise<{ id: string; playerId: string }> {
    const rows = await goBy(name);
    if (rows.length === 1) return rows[0]!;
    // Several of that name: the one who stands here is who they mean.
    const here = rows.length
      ? new Set((await peopleSeenBy(db, roomUrl, player.id)).map(({ playerId }) => playerId))
      : new Set();
    const [near, another] = rows.filter(({ playerId }) => here.has(playerId));
    if (near && !another) return near;
    throw new PaperError(
      rows.length
        ? "Two people go by that name, so it could end up with the wrong one. Hand it over instead."
        : "Nobody by that name gets mail. Check the spelling.",
    );
  }

  const refuses = async (playerId: string, from: (string | null)[]) => {
    const people = from.filter((one) => one !== null);
    if (people.length === 0) return false;
    const row = await db.query.paperRefusals.findFirst({
      where: and(eq(paperRefusals.playerId, playerId), inArray(paperRefusals.fromPlayerId, people)),
    });
    return row !== undefined;
  };

  /** Names this character may know: whoever is here, the NPCs, and who signed what they read. */
  async function namesFor(session: PaperSession, me: Me): Promise<string[]> {
    const [here, npcs, signed] = await Promise.all([
      peopleSeenBy(db, session.roomUrl, session.player.id),
      db
        .selectDistinct({ name: characters.name })
        .from(characters)
        .innerJoin(players, eq(players.id, characters.playerId))
        .where(isNpcInPlay),
      db
        .selectDistinct({ name: papers.signed })
        .from(papers)
        .innerJoin(paperReaders, eq(paperReaders.paperId, papers.id))
        .where(
          and(
            eq(paperReaders.characterId, me.id),
            sql`${paperReaders.readAt} is not null and ${papers.signed} is not null`,
          ),
        )
        .limit(200),
    ]);
    const names = [...here, ...npcs, ...signed].flatMap(({ name }) => name ?? []);
    return [...new Set(names)]
      .filter((name) => name !== me.name && name !== me.shownAs)
      .sort((a, b) => a.localeCompare(b));
  }

  // ── What goes by itself ───────────────────────────────────────────────────

  /** Mail nobody fetched goes back, and what lay outdoors for long goes to its owner's box. */
  async function sweep(): Promise<void> {
    await db.transaction(async (tx) => {
      // One API at a time; whoever comes second has nothing left to do.
      const { rows } = await tx.execute<{ mine: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended('papers sweep', 0)) as mine`,
      );
      if (!rows[0]?.mine) return;
      const stale = await tx
        .select({ id: papers.id, place: papers.place, roomPath: papers.roomPath })
        .from(papers)
        .where(
          sql`(${papers.place} = 'mail' and ${papers.dueAt} < ${ago(KEPT_DAYS)})
            or (${papers.place} = 'ground' and ${papers.movedAt} < ${ago(KEPT_DAYS)})`,
        )
        .limit(500);
      const rooms = [...new Set(stale.flatMap(({ roomPath }) => roomPath ?? []))];
      const homes = rooms.length
        ? await tx
            .selectDistinct({ path: schema.plotClaims.roomPath })
            .from(schema.plotClaims)
            .where(
              and(inArray(schema.plotClaims.roomPath, rooms), isNull(schema.plotClaims.releasedAt)),
            )
        : [];
      // A town has shops that people claimed; its streets are nobody's all the same.
      const kept = new Set(homes.map(({ path }) => path).filter((path) => !hasPost(path)));
      for (const { id, place, roomPath } of stale) {
        if (roomPath && kept.has(roomPath)) continue;
        const [paper] = await tx.select().from(papers).where(eq(papers.id, id)).for("update");
        if (!paper || paper.place !== place) continue;
        const isStill = () => true;
        if (paper.place === "ground" || paper.isReturned) {
          await move(tx, id, isStill, { place: "box" }, "kept", null);
        } else if (paper.sentBy === null) {
          await move(tx, id, isStill, { place: "withdrawn", holderId: null }, "lost", null);
        } else {
          const back = {
            place: "mail" as const,
            holderId: paper.sentBy,
            dueAt: new Date(),
            isReturned: true,
            isRefused: false,
          };
          await move(tx, id, isStill, back, "returned", null);
        }
      }
      await tx
        .delete(papers)
        .where(and(eq(papers.place, "torn"), lte(papers.movedAt, ago(KEPT_DAYS))));
      await pictures.sweep(tx);
      await tx
        .delete(paperOffers)
        .where(lte(paperOffers.offeredAt, new Date(Date.now() - READ_MS)));
    });
  }
  let sweptAt = 0;
  async function sweepSometimes(): Promise<void> {
    if (Date.now() - sweptAt < SWEEP_MS) return;
    sweptAt = Date.now();
    await sweep();
  }

  // ── Writing ───────────────────────────────────────────────────────────────

  function readLetter(asked: Body) {
    const text = words(asked.text, WORDS_MAX);
    const outside = line(asked.outside, OUTSIDE_MAX);
    if (!text) throw new PaperError("Write something first.");
    if (!outside) throw new PaperError("Say what is on the outside.");
    return {
      kind: "letter" as const,
      outside,
      signed: line(asked.signed, SIGNED_MAX) || null,
      paper: oneOf(PAPER_KINDS, asked.sheet, "plain"),
      hand: oneOf(HANDS, asked.hand, "kalam"),
      ...readSeal(asked.seal),
      ...hideWords(keyring, { text }),
    };
  }

  function readHandout(asked: Body) {
    const text = words(asked.text, WORDS_MAX);
    const outside = line(asked.outside, OUTSIDE_MAX);
    const partKey = typeof asked.lore === "string" && asked.lore ? asked.lore : null;
    const extra = partKey ? words(asked.extra, EXTRA_MAX) : "";
    if (!outside) throw new PaperError("Say what it is.");
    if (partKey && !readers?.keys().includes(partKey)) {
      throw new PaperError(`Pick ${withA(readers?.name ?? "part")} from the list.`);
    }
    if (partKey && !extra) {
      throw new PaperError(`Write what ${partKey} finds, or pick no ${readers!.name}.`);
    }
    return {
      isBlank: !text,
      row: {
        kind: "handout" as const,
        outside,
        partKey,
        paper: oneOf(PAPER_KINDS, asked.sheet, "torn"),
        hand: oneOf(HANDS, asked.hand, "elite"),
        ...hideWords(keyring, { text, ...(extra ? { extra } : {}) }),
      },
    };
  }

  async function add(tx: Tx, row: typeof papers.$inferInsert, session: PaperSession, me: Me) {
    const [made] = await tx.insert(papers).values(row).returning();
    await tx.insert(paperMoves).values({
      paperId: made!.id,
      what: "written",
      playerId: session.player.id,
      characterId: me.id,
    });
    return made!;
  }

  const spot = (value: unknown): number => {
    if (typeof value === "number" && value >= 0 && value < 100_000) return Math.round(value);
    throw new PaperError("Pick a spot.");
  };

  /** Told apart by what is pressed. Each answers with what to show and what others see. */
  const acts: Record<string, (asked: Body, session: PaperSession) => Promise<PaperChange>> = {
    async write(asked, session) {
      const me = await handsOf(session);
      const letter = readLetter(asked);
      const made = await db.transaction(async (tx) => {
        await roomInBag(tx, me);
        const [today] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(papers)
          .where(and(eq(papers.writerPlayerId, session.player.id), gt(papers.createdAt, ago(1))));
        if (today!.n >= WRITTEN_MAX && !runsGames(session)) {
          throw new PaperError("You have written a lot today. Try again tomorrow.");
        }
        return add(
          tx,
          {
            ...letter,
            place: "bag",
            holderId: me.id,
            writerPlayerId: session.player.id,
            writerCharacterId: me.id,
          },
          session,
          me,
        );
      });
      return { paper: await view(session, me, { paper: made, held: "bag" }) };
    },

    /** Anybody who has it, or finds it, may. */
    async break(asked, session) {
      const me = await handsOf(session);
      const at = await inFrontOf(session, me, asked.paper);
      if (at.held === "shown") throw new PaperError("It isn't in your hands.");
      const [broken] = await db
        .update(papers)
        .set({ brokenAt: sql`coalesce(${papers.brokenAt}, now())` })
        .where(
          and(
            eq(papers.id, at.paper.id),
            eq(papers.place, at.paper.place),
            at.paper.holderId ? eq(papers.holderId, at.paper.holderId) : isNull(papers.holderId),
          ),
        )
        .returning();
      if (!broken) throw new PaperError(GONE);
      if (isShut(at.paper)) {
        await db.insert(paperMoves).values({
          paperId: broken.id,
          what: "opened",
          playerId: session.player.id,
          characterId: me.id,
          roomPath: broken.roomPath,
        });
      }
      return {
        paper: await view(session, me, { ...at, paper: broken }),
        ...(at.held === "ground" && isShut(at.paper)
          ? { say: say(me, "breaks the seal on a letter lying here.") }
          : {}),
      };
    },

    /** What only some find in it, for what it takes. */
    async look(asked, session) {
      const me = await handsOf(session);
      const at = await inFrontOf(session, me, asked.paper);
      const { paper } = at;
      const { partKey } = paper;
      if (isShut(paper) || !partKey || !readers) {
        throw new PaperError("There is nothing more to see.");
      }
      if (!(await readerOf(paper.id, me.id))?.sawPart) {
        await readers.open(playing(session, me), {
          key: partKey,
          id: `paper|${paper.id}|${me.id}|${partKey}`,
          thing: "Handout",
          where: (await roomNameByPath(db, session.roomId)) ?? "In town",
        });
        await db
          .insert(paperReaders)
          .values({ paperId: paper.id, characterId: me.id, readAt: new Date(), sawPart: true })
          .onConflictDoUpdate({
            target: [paperReaders.paperId, paperReaders.characterId],
            set: { sawPart: true },
          });
      }
      return { paper: await view(session, me, at) };
    },

    async note(asked, session) {
      const me = await meOf(session);
      const note = line(asked.note, NOTE_MAX);
      const paper = await rowOf(asked.paper);
      if (!paper || !(inBagOf(me)(paper) || inBoxOf(me)(paper))) throw new PaperError(GONE);
      await db
        .insert(paperReaders)
        .values({ paperId: paper.id, characterId: me.id, note })
        .onConflictDoUpdate({
          target: [paperReaders.paperId, paperReaders.characterId],
          set: { note },
        });
      return {};
    },

    async put(asked, session) {
      const me = await handsOf(session);
      const at = { x: spot(asked.x), y: spot(asked.y) };
      await mustReach(session, at);
      const paper = await db.transaction(async (tx) => {
        await queueFor(tx, me.id);
        if (
          (await countAt(tx, "ground", eq(papers.holderId, me.id))) >= GROUND_MAX &&
          !runsGames(session)
        ) {
          throw new PaperError(
            `You have ${GROUND_MAX} papers lying about. Pick one up before you put down another.`,
          );
        }
        const to = { place: "ground" as const, roomPath: session.roomId, ...at };
        return move(tx, asked.paper, inBagOf(me), to, "put_down", by(session, me));
      });
      return { id: paper.id, say: say(me, `puts ${thing(paper)} down.`) };
    },

    async take(asked, session) {
      const me = await handsOf(session);
      const found = await rowOf(asked.paper);
      if (found?.place !== "ground" || found.roomPath !== session.roomId) {
        throw new PaperError(GONE);
      }
      await mustReach(session, { x: found.x!, y: found.y! });
      const paper = await db.transaction(async (tx) => {
        await roomInBag(tx, me);
        return move(
          tx,
          found.id,
          (now) => now.place === "ground" && now.movedAt.getTime() === found.movedAt.getTime(),
          { place: "bag", holderId: me.id },
          "picked_up",
          by(session, me),
        );
      });
      return {
        paper: await view(session, me, { paper, held: "bag" }),
        say: say(me, `picks up ${thing(paper)}.`),
      };
    },

    async tear(asked, session) {
      const me = await handsOf(session);
      const paper = await db.transaction((tx) =>
        move(tx, asked.paper, inBagOf(me), { place: "torn" }, "torn", by(session, me)),
      );
      return { id: paper.id, say: say(me, `tears up ${thing(paper)}.`) };
    },

    /** Hold it out: to one person to take, or to everybody here to read. */
    async offer(asked, session) {
      const me = await handsOf(session);
      const paper = await rowOf(asked.paper);
      if (!paper || !inBagOf(me)(paper)) throw new PaperError(GONE);
      const isToRead = asked.toRead === true;
      if (isToRead && isShut(paper)) throw new PaperError("Break the seal first.");
      let to: string[];
      let name = "";
      if (isToRead) {
        const here = await peopleSeenBy(db, session.roomUrl, session.player.id);
        to = here.flatMap((one) =>
          one.isNpc || one.playerId === session.player.id ? [] : one.playerId,
        );
        if (to.length === 0) throw new PaperError("Nobody is here to read it.");
      } else {
        const uuid = typeof asked.uuid === "string" ? asked.uuid : null;
        const target = await findCharacterInRoom(
          db,
          session.roomUrl,
          line(asked.to, 80),
          session.player.id,
          uuid,
        );
        if ("error" in target) {
          throw new PaperError(
            target.error === "ambiguous_target"
              ? "Two people here have that name. Press the one you mean and give it to them there."
              : "They aren't here any more.",
          );
        }
        if (target.isNpc) {
          throw new PaperError(`${target.name} can't take it now. Mail it to them instead.`);
        }
        to = [target.playerId];
        name = target.name;
      }
      await db.transaction(async (tx) => {
        // Only one thing is held out at a time, and what comes now takes its place.
        await tx.delete(paperOffers).where(eq(paperOffers.fromPlayerId, session.player.id));
        await tx.insert(paperOffers).values(
          to.map((toPlayerId) => ({
            paperId: paper.id,
            toPlayerId,
            fromPlayerId: session.player.id,
            fromName: me.shownAs,
            isToRead,
            roomPath: session.roomId,
          })),
        );
      });
      return {
        id: paper.id,
        say: say(
          me,
          isToRead
            ? `holds out ${thing(paper)} for people to read.`
            : `holds out ${thing(paper)} to ${name}.`,
        ),
      };
    },

    async unoffer(_asked, session) {
      await db.delete(paperOffers).where(eq(paperOffers.fromPlayerId, session.player.id));
      return {};
    },

    async decline(asked, session) {
      if (!isId(asked.paper)) return {};
      await db
        .delete(paperOffers)
        .where(
          and(eq(paperOffers.paperId, asked.paper), eq(paperOffers.toPlayerId, session.player.id)),
        );
      return {};
    },

    async accept(asked, session) {
      const me = await handsOf(session);
      const offer = isId(asked.paper)
        ? await freshOffer(asked.paper, session.player.id, session.roomId, false)
        : undefined;
      if (!offer || !(await isInRoom(db, offer.fromPlayerId, session.roomUrl))) {
        throw new PaperError("They aren't holding it out any more.");
      }
      const giver = await loadPlayedCharacter(db, offer.fromPlayerId);
      const paper = await db.transaction(async (tx) => {
        await roomInBag(tx, me);
        return move(
          tx,
          offer.paperId,
          (now) => now.place === "bag" && now.holderId === giver?.id,
          { place: "bag", holderId: me.id },
          "given",
          by(session, me),
        );
      });
      return {
        paper: await view(session, me, { paper, held: "bag" }),
        say: say(me, `takes ${thing(paper)} from ${offer.fromName}.`),
      };
    },

    async report(asked, session) {
      const me = await meOf(session);
      const at = await inFrontOf(session, me, asked.paper);
      const { paper } = at;
      const seen = await view(session, me, at);
      if (!seen.canReport) throw new PaperError("There is nobody to report for this one.");
      const writer = paper.writerCharacterId
        ? await db.query.characters.findFirst({
            columns: { name: true },
            where: eq(characters.id, paper.writerCharacterId),
          })
        : undefined;
      const now = new Date();
      await deps.reports.create({
        reporterPlayerId: session.player.id,
        subjectPlayerId: paper.writerPlayerId!,
        category: "other",
        body: [
          "A letter in the game was reported.",
          `On the outside: ${paper.outside}`,
          `Written by: ${writer?.name ?? "a deleted character"}. Signed: ${paper.signed ?? "nothing"}.`,
          "",
          open(paper).text,
        ].join("\n"),
        roomUrl: session.roomUrl,
        occurredAt: paper.createdAt,
        at: now,
      });
      if (asked.refuse === true && seen.canRefuse) {
        await db
          .insert(paperRefusals)
          .values({ playerId: session.player.id, fromPlayerId: paper.writerPlayerId! })
          .onConflictDoNothing();
      }
      return { done: "Sent to staff. The letter stays with you." };
    },

    // ── At the Post Office ──────────────────────────────────────────────────

    async mail(asked, session) {
      const me = await handsOf(session);
      await mustBeAtPost(session);
      const name = line(asked.to, 80);
      if (!name) throw new PaperError("Say who it goes to.");
      const to = await addressee(name, session);
      if (to.id === me.id) throw new PaperError("That is you.");
      const letter = await rowOf(asked.paper);
      if (!letter) throw new PaperError("Pick a paper to send.");
      const isRefused = await refuses(to.playerId, [letter.writerPlayerId, session.player.id]);
      await db.transaction(async (tx) => {
        await queueFor(tx, me.id);
        const onItsWay = and(
          eq(papers.sentBy, me.id),
          eq(papers.isReturned, false),
          gt(papers.dueAt, new Date()),
        );
        if ((await countAt(tx, "mail", onItsWay!)) >= MAIL_MAX && !runsGames(session)) {
          throw new PaperError(
            `You have ${MAIL_MAX} letters on their way. Wait until one has arrived.`,
          );
        }
        const sent = {
          place: "mail" as const,
          holderId: to.id,
          sentBy: me.id,
          sentTo: name,
          dueAt: new Date(Date.now() + MAIL_MINUTES * 60_000),
          isRefused,
          isReturned: false,
        };
        await move(tx, letter.id, inBagOf(me), sent, "mailed", by(session, me));
      });
      return { done: `It's on its way to ${name}. It gets there in ${MAIL_MINUTES} minutes.` };
    },

    async collect(asked, session) {
      const me = await handsOf(session);
      await mustBeAtPost(session);
      const paper = await db.transaction(async (tx) => {
        await roomInBag(tx, me);
        const to = { place: "bag" as const, isReturned: false };
        return move(tx, asked.paper, waitsFor(me), to, "fetched", by(session, me));
      });
      return { paper: await view(session, me, { paper, held: "bag" }) };
    },

    /** One paper, or everything they carry. */
    async store(asked, session) {
      const me = await handsOf(session);
      await mustBeAtPost(session);
      await db.transaction(async (tx) => {
        await queueFor(tx, me.id);
        const ids =
          asked.paper === undefined
            ? await tx
                .select({ id: papers.id })
                .from(papers)
                .where(and(eq(papers.place, "bag"), eq(papers.holderId, me.id)))
                .orderBy(asc(papers.id))
            : [{ id: asked.paper }];
        const boxed = await countAt(tx, "box", eq(papers.holderId, me.id));
        if (boxed + ids.length > BOX_MAX) {
          throw new PaperError(`Your box holds ${BOX_MAX} papers, and there isn't enough room.`);
        }
        for (const { id } of ids) {
          await move(tx, id, inBagOf(me), { place: "box" }, "stored", by(session, me));
        }
      });
      return {};
    },

    async unstore(asked, session) {
      const me = await handsOf(session);
      await mustBeAtPost(session);
      const paper = await db.transaction(async (tx) => {
        await roomInBag(tx, me);
        return move(tx, asked.paper, inBoxOf(me), { place: "bag" }, "taken_out", by(session, me));
      });
      return { paper: await view(session, me, { paper, held: "bag" }) };
    },
  };

  // ── The Guides' desk ──────────────────────────────────────────────────────

  const isHandout = (paper: Paper) => paper.kind === "handout";
  /** Letters that reached an NPC, whoever plays it now. */
  const npcMail = and(
    eq(papers.place, "mail"),
    lte(papers.dueAt, sql`now()`),
    eq(papers.isReturned, false),
    sql`exists (select 1 from ${characters} as npc join ${players} as owner on owner.id = npc.player_id
      where npc.id = ${papers.holderId} and owner.is_npc)`,
  );

  async function npcLetter(id: unknown) {
    const [letter] = isId(id)
      ? await db
          .select()
          .from(papers)
          .where(and(eq(papers.id, id), npcMail))
      : [];
    if (!letter) throw new PaperError("Somebody has dealt with that letter.");
    return letter;
  }

  const deskActs: typeof acts = {
    async handout(asked, session) {
      const me = await meOf(session);
      const { row, isBlank } = readHandout(asked);
      // Anybody may be a Guide on an open site.
      if (asked.pictures !== undefined && openSite) {
        throw new PaperError("The demo takes no pictures.");
      }
      const pages = await pictures.take(asked.pictures);
      const mustSay = (pictureSet: string | null) => {
        if (!isBlank || pictureSet) return;
        throw new PaperError(
          openSite ? "Write what it says." : "Write what it says, or add a picture.",
        );
      };
      return db.transaction(async (tx) => {
        if (asked.paper === undefined) {
          const pictureSet = await pictures.keep(tx, pages, null);
          mustSay(pictureSet);
          const made = await add(
            tx,
            {
              ...{ ...row, place: "bag", holderId: me.id, writerPlayerId: session.player.id },
              pictureSet,
            },
            session,
            me,
          );
          return { id: made.id, done: "It's in your bag." };
        }
        const [old] = isId(asked.paper)
          ? await tx
              .select()
              .from(papers)
              .where(and(eq(papers.id, asked.paper), eq(papers.kind, "handout")))
              .for("update")
          : [];
        if (!old) throw new PaperError("That handout is gone.");
        const pictureSet =
          asked.pictures === undefined
            ? old.pictureSet
            : await pictures.keep(tx, pages, old.pictureSet);
        mustSay(pictureSet);
        await tx
          .update(papers)
          .set({ ...row, pictureSet })
          .where(eq(papers.id, old.id));
        if (pictureSet !== old.pictureSet) await pictures.drop(tx, old.pictureSet);
        return { id: old.id, done: "Saved." };
      });
    },

    async copy(asked, session) {
      const me = await meOf(session);
      const made = await db.transaction(async (tx) => {
        // Held, so that its pictures aren't changed and dropped in between.
        const [paper] = isId(asked.paper)
          ? await tx.select().from(papers).where(eq(papers.id, asked.paper)).for("share")
          : [];
        if (!paper || !isHandout(paper)) throw new PaperError("That handout is gone.");
        const { outside, partKey, hand, paper: sheet, pictureSet } = paper;
        return add(
          tx,
          {
            ...{ kind: "handout", outside, partKey, hand, paper: sheet, pictureSet },
            ...hideWords(keyring, open(paper)),
            ...{ place: "bag", holderId: me.id, writerPlayerId: session.player.id },
          },
          session,
          me,
        );
      });
      return { id: made.id, done: "Another copy is in your bag." };
    },

    async withdraw(asked, session) {
      const me = await meOf(session);
      await db.transaction((tx) =>
        move(
          tx,
          asked.paper,
          (paper) => (isHandout(paper) ? paper.place !== "withdrawn" : isLost(paper)),
          { place: "withdrawn" },
          "withdrawn",
          by(session, me),
        ),
      );
      return { done: "Taken away." };
    },

    /** Back to whoever put it down or tore it up. */
    async restore(asked, session) {
      const me = await meOf(session);
      await db.transaction((tx) =>
        move(
          tx,
          asked.paper,
          (paper) => isLost(paper) && paper.holderId !== null,
          { place: "box" },
          "restored",
          by(session, me),
        ),
      );
      return { done: "It's in their box at the Post Office." };
    },

    async answer(asked, session) {
      const me = await meOf(session);
      const letter = await npcLetter(asked.reply);
      if (!letter.sentBy) throw new PaperError("Whoever sent it is gone.");
      const written = readLetter(asked);
      const to = await db.query.characters.findFirst({
        columns: { name: true },
        where: eq(characters.id, letter.sentBy),
      });
      await db.transaction(async (tx) => {
        await move(
          tx,
          letter.id,
          ({ place, holderId }) => place === "mail" && holderId === letter.holderId,
          { place: "box" },
          "answered",
          by(session, me),
        );
        const made = await add(
          tx,
          {
            ...written,
            ...{ place: "mail", holderId: letter.sentBy, sentBy: letter.holderId },
            sentTo: to?.name ?? "",
            dueAt: new Date(Date.now() + MAIL_MINUTES * 60_000),
            writerPlayerId: session.player.id,
            writerCharacterId: letter.holderId,
          },
          session,
          me,
        );
        await tx
          .insert(paperMoves)
          .values({ paperId: made.id, what: "mailed", playerId: session.player.id });
      });
      return { done: `The answer gets to ${to?.name ?? "them"} in ${MAIL_MINUTES} minutes.` };
    },

    async dealt(asked, session) {
      const me = await meOf(session);
      const letter = await npcLetter(asked.paper);
      await db.transaction((tx) =>
        move(
          tx,
          letter.id,
          ({ place, holderId }) => place === "mail" && holderId === letter.holderId,
          { place: "box" },
          "dealt_with",
          by(session, me),
        ),
      );
      return {};
    },
  };
  const isLost = (paper: Paper) => paper.place === "ground" || paper.place === "torn";

  async function desk(session: PaperSession): Promise<DeskView> {
    const me = await meOf(session);
    const [handouts, letters, lost] = await Promise.all([
      db.query.papers.findMany({
        where: eq(papers.kind, "handout"),
        orderBy: desc(papers.createdAt),
        limit: 200,
      }),
      db.select().from(papers).where(npcMail).orderBy(asc(papers.dueAt)).limit(200),
      db.query.papers.findMany({
        where: and(eq(papers.kind, "letter"), inArray(papers.place, ["ground", "torn"])),
        orderBy: desc(papers.movedAt),
        limit: 200,
      }),
    ]);
    const all = [...handouts, ...letters, ...lost];
    const ids = [
      ...new Set(
        all.flatMap((one) => [one.holderId, one.sentBy, one.writerCharacterId]).filter(isId),
      ),
    ];
    const reads = handouts.length
      ? await db
          .select({
            paperId: paperReaders.paperId,
            name: characters.name,
            sawPart: paperReaders.sawPart,
          })
          .from(paperReaders)
          .innerJoin(characters, eq(characters.id, paperReaders.characterId))
          .where(
            and(
              inArray(
                paperReaders.paperId,
                handouts.map(({ id }) => id),
              ),
              sql`${paperReaders.readAt} is not null`,
            ),
          )
          .orderBy(asc(paperReaders.readAt))
      : [];
    const people = ids.length
      ? await db.query.characters.findMany({
          columns: { id: true, name: true },
          where: inArray(characters.id, ids),
        })
      : [];
    const nameOf = (id: string | null) =>
      people.find((one) => one.id === id)?.name ?? "somebody who is gone";
    const paths = [...new Set(all.flatMap(({ roomPath }) => roomPath ?? []))];
    const rooms = new Map(
      await Promise.all(
        paths.map(async (path) => [path, (await roomNameByPath(db, path)) ?? path] as const),
      ),
    );
    const where = (paper: Paper): string => {
      const who = nameOf(paper.holderId);
      switch (paper.place) {
        case "bag":
          return `${who} has it`;
        case "box":
          return `In ${who}'s box at the Post Office`;
        case "ground":
          return `Lying about in ${rooms.get(paper.roomPath!)}`;
        case "mail":
          return paper.dueAt! > new Date()
            ? `In the mail to ${who}`
            : `Waiting at the Post Office for ${who}`;
        case "torn":
          return `Torn up by ${who}`;
        case "withdrawn":
          return "Taken away";
      }
    };
    const pages = await pictures.sizes(handouts);
    const plain = (paper: Paper) => cardOf(paper, undefined, me.id);
    const wordsOf = (paper: Paper) =>
      readWords(keyring, paper) ?? { text: "This can't be read any more." };
    return {
      draftOwner: `${session.player.id}:${me.id}`,
      handouts: handouts.map((paper) => {
        const { text, extra = "" } = wordsOf(paper);
        const readers = reads.filter(({ paperId }) => paperId === paper.id);
        return {
          ...plain(paper),
          ...{ text, extra, lore: paper.partKey, where: where(paper) },
          pictures: pages.get(paper.pictureSet) ?? [],
          isHere: inBagOf(me)(paper),
          isGone: paper.place === "torn" || paper.place === "withdrawn",
          readBy: readers.map(({ name }) => name),
          loreBy: readers.filter(({ sawPart }) => sawPart).map(({ name }) => name),
        };
      }),
      letters: letters.map((paper) => {
        const sender = nameOf(paper.sentBy);
        const writer = nameOf(paper.writerCharacterId);
        return {
          ...plain(paper),
          signed: paper.signed,
          to: nameOf(paper.holderId),
          sender,
          from: writer === sender ? sender : `${sender}, written by ${writer}`,
          text: wordsOf(paper).text,
        };
      }),
      lost: lost.map((paper) => ({
        ...plain(paper),
        where: where(paper),
        by: nameOf(paper.holderId),
        isTorn: paper.place === "torn",
      })),
      lores: [...(readers?.keys() ?? [])].sort(),
      keyName: readers?.name ?? "",
      ...(readers?.cost && { cost: `${readers.cost.count} ${readers.cost.of}` }),
      hasPictures: !openSite,
    };
  }

  // ── What the screens ask for ──────────────────────────────────────────────

  const waitingFor = (me: Me) =>
    and(
      eq(papers.place, "mail"),
      eq(papers.holderId, me.id),
      eq(papers.isRefused, false),
      lte(papers.dueAt, sql`now()`),
    );

  async function cards(me: Me, where: ReturnType<typeof and>) {
    const rows = await db
      .select({ paper: papers, reader: paperReaders })
      .from(papers)
      .leftJoin(
        paperReaders,
        and(eq(paperReaders.paperId, papers.id), eq(paperReaders.characterId, me.id)),
      )
      .where(where)
      .orderBy(desc(papers.movedAt), desc(papers.createdAt));
    return rows.map(({ paper, reader }) => ({
      paper,
      reader: reader ?? undefined,
      card: cardOf(paper, reader ?? undefined, me.id),
    }));
  }

  return {
    sweep,

    /** `isPeek`: only what stands on the outside, for picking one from a pile. */
    async read(session: PaperSession, id: unknown, isPeek = false): Promise<PaperRead> {
      const me = await meOf(session);
      const at = await inFrontOf(session, me, id);
      if (!isPeek) return view(session, me, at);
      return {
        ...cardOf(at.paper, await readerOf(at.paper.id, me.id), me.id),
        ...{ held: at.held, text: null, extra: null, canReport: false, canRefuse: false },
        pictures: [],
      };
    },

    /** One page, for whoever has the paper open, and for Guides at their desk. */
    async picture(session: PaperSession, id: unknown, page: number): Promise<Buffer> {
      const paper = runsGames(session) ? await rowOf(id) : undefined;
      const shown =
        paper?.kind === "handout"
          ? paper
          : (await inFrontOf(session, await meOf(session), id)).paper;
      const picture = isShut(shown) ? null : await pictures.read(shown.pictureSet, page);
      if (!picture) throw new PaperError("That page can't be shown.");
      return picture;
    },

    async list(session: PaperSession, asked: Record<string, unknown>): Promise<PaperList> {
      const me = await meOf(session);
      const isAtPost = await isPostIn(session.roomId);
      const place = asked.where === "box" ? "box" : "bag";
      if (place === "box") await mustBeAtPost(session);
      const [rows, waiting] = await Promise.all([
        cards(me, and(eq(papers.place, place), eq(papers.holderId, me.id))),
        db.$count(papers, waitingFor(me)),
      ]);
      const looked = typeof asked.q === "string" ? asked.q.trim().toLowerCase().slice(0, 80) : "";
      const isShown = ({ card }: (typeof rows)[number]) =>
        asked.show === "letters"
          ? card.kind === "letter"
          : asked.show === "handouts"
            ? card.kind === "handout"
            : asked.show !== "unread" || card.isNew;
      const matches = rows.filter(isShown).flatMap(({ paper, reader, card }) => {
        if (!looked) return [card];
        const has = (text: string | null) => text?.toLowerCase().includes(looked);
        if (has(card.outside) || has(card.signed) || has(card.note)) return [card];
        // Only what they have read, and of the part for some only what they saw.
        if (card.isShut || !(card.isMine || reader?.readAt)) return [];
        const read = readWords(keyring, paper);
        const text = [read?.text, reader?.sawPart ? read?.extra : ""]
          .join(" ")
          .replace(/\s+/gu, " ");
        const at = text.toLowerCase().indexOf(looked);
        if (at < 0) return [];
        const from = Math.max(0, at - 18);
        return [
          {
            ...card,
            found: `${from > 0 ? "..." : ""}${text.slice(from, at + looked.length + 24)}...`,
          },
        ];
      });
      const byText = (a: string | null, b: string | null) =>
        (a ?? "\uffff").localeCompare(b ?? "\uffff");
      if (asked.sort === "old") matches.reverse();
      else if (asked.sort === "name") matches.sort((a, b) => byText(a.outside, b.outside));
      else if (asked.sort === "from") matches.sort((a, b) => byText(a.signed, b.signed));
      const skip = Math.max(0, Math.min(1_000, Number(asked.skip) || 0));
      return {
        papers: matches.slice(skip, skip + LIST_MAX),
        total: matches.length,
        all: rows.length,
        waiting,
        isAtPost,
      };
    },

    async post(session: PaperSession): Promise<PostView> {
      const me = await meOf(session);
      await mustBeAtPost(session);
      const [waiting, bag, sent, boxed, names] = await Promise.all([
        cards(me, waitingFor(me)),
        cards(me, and(eq(papers.place, "bag"), eq(papers.holderId, me.id))),
        db.query.papers.findMany({
          where: and(
            eq(papers.place, "mail"),
            eq(papers.sentBy, me.id),
            eq(papers.isReturned, false),
            gt(papers.dueAt, new Date()),
          ),
          orderBy: asc(papers.dueAt),
        }),
        db.$count(papers, and(eq(papers.place, "box"), eq(papers.holderId, me.id))),
        namesFor(session, me),
      ]);
      return {
        waiting: waiting.map(({ card, paper }) => ({
          ...card,
          ...(paper.isReturned ? { note: "It came back to you." } : {}),
        })),
        bag: bag.map(({ card }) => card),
        onItsWay: sent.map((paper) => ({
          id: paper.id,
          outside: paper.outside,
          to: paper.sentTo ?? "",
          minutes: Math.max(1, Math.ceil((paper.dueAt!.getTime() - Date.now()) / 60_000)),
        })),
        names,
        boxed,
      };
    },

    desk,

    /** For the room's script, every half minute. */
    async now(session: PaperSession): Promise<PapersNow> {
      await sweepSometimes();
      const me = await loadPlayedCharacter(db, session.player.id);
      const offersSince = (ms: number) => new Date(Date.now() - ms);
      const [ground, mine, offers, held, toNpcs] = await Promise.all([
        db.query.papers.findMany({
          where: and(eq(papers.place, "ground"), eq(papers.roomPath, session.roomId)),
          orderBy: asc(papers.movedAt),
          limit: 300,
        }),
        me
          ? db
              .select({ place: papers.place, n: sql<number>`count(*)::int` })
              .from(papers)
              .leftJoin(
                paperReaders,
                and(eq(paperReaders.paperId, papers.id), eq(paperReaders.characterId, me.id)),
              )
              .where(
                sql`${papers.holderId} = ${me.id} and (
                  (${papers.place} = 'bag' and ${papers.writerCharacterId} is distinct from ${me.id}
                    and ${papers.writerPlayerId} is distinct from ${session.player.id}
                    and ${paperReaders.readAt} is null)
                  or (${papers.place} = 'mail' and not ${papers.isRefused} and ${papers.dueAt} <= now()))`,
              )
              .groupBy(papers.place)
          : [],
        db
          .select({ offer: paperOffers, paper: papers })
          .from(paperOffers)
          .innerJoin(papers, eq(papers.id, paperOffers.paperId))
          .where(
            and(
              eq(paperOffers.toPlayerId, session.player.id),
              eq(paperOffers.roomPath, session.roomId),
              gt(paperOffers.offeredAt, offersSince(OFFER_MS)),
            ),
          )
          .orderBy(asc(paperOffers.offeredAt)),
        db
          .select({ id: paperOffers.paperId, isToRead: paperOffers.isToRead })
          .from(paperOffers)
          .where(
            and(
              eq(paperOffers.fromPlayerId, session.player.id),
              eq(paperOffers.roomPath, session.roomId),
              gt(paperOffers.offeredAt, offersSince(OFFER_MS)),
            ),
          )
          .limit(1),
        runsGames(session) ? db.$count(papers, npcMail) : null,
      ]);
      const count = (place: string) => mine.find((one) => one.place === place)?.n ?? 0;
      // Whoever they take nothing from is never told so.
      let offer: PapersNow["offer"] = null;
      for (const { offer: one, paper } of offers) {
        if (await refuses(session.player.id, [one.fromPlayerId, paper.writerPlayerId])) continue;
        offer = {
          id: paper.id,
          from: one.fromName,
          outside: paper.outside,
          what: thing(paper),
          isToRead: one.isToRead,
        };
        break;
      }
      return {
        ground: ground.map((paper) => ({
          id: paper.id,
          x: paper.x!,
          y: paper.y!,
          isShut: isShut(paper),
          what: thing(paper),
        })),
        unread: count("bag"),
        waiting: count("mail"),
        offer,
        holding: held[0] ? { id: held[0].id, isToRead: held[0].isToRead } : null,
        ...(toNpcs === null ? {} : { toNpcs }),
      };
    },

    /** A button on one of the screens, or in the room. */
    async act(session: PaperSession, asked: Body): Promise<PaperChange> {
      const name = typeof asked.do === "string" ? asked.do : "";
      if (Object.hasOwn(acts, name)) return acts[name]!(asked, session);
      if (Object.hasOwn(deskActs, name) && runsGames(session))
        return deskActs[name]!(asked, session);
      throw new PaperError("That didn't go through.");
    },
  };
}

export type Papers = ReturnType<typeof createPapers>;
