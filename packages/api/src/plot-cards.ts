/**
 * Plot cards: something to read that staff leave in a room. Anybody reads the front.
 * A part for some is sent only to a character who has its key and chose to read it, so it
 * cannot be dug out of the page. The game says who has which key, and what reading takes
 * (`readers` in game/town.ts).
 *
 * A card can also be for some only: the characters with one key, or the ones staff
 * picked. Nobody else's game is told that it is there. Noticing it is free.
 */
import type { Db } from "@manytowns/db";
import { and, asc, eq, inArray, isNotNull, isNull, or, schema } from "@manytowns/db";
import { QUIET_MS } from "./attendance.ts";
import { loadPlayedCharacter } from "./character-selection.ts";
import type { CardLook, CardRead, StaffCard } from "./chat/rp-cards.ts";
import { withA } from "./chat/rp-grammar.ts";
import type { ApiConfig } from "./config.ts";
import { type PartReaders, type Playing, type Readable, Refusal } from "./game/town.ts";
import { npcPictures } from "./npc-parts.ts";
import { roomNameByPath } from "./registry/db-registry.ts";
import { characterAvatarUrl } from "./woka.ts";

export const CARD_NAME_MAX = 80;
export const CARD_TEXT_MAX = 1000;
export const CARD_PARTS_MAX = 6;
/** What can lie there, beside "person:" and the id of a town NPC. */
export const CARD_LOOKS = {
  paper: "A paper",
  "tracks-up": "Tracks going up",
  "tracks-right": "Tracks going right",
  "tracks-down": "Tracks going down",
  "tracks-left": "Tracks going left",
  blood: "Blood",
  sign: "A chalk sign",
  rubble: "Rubble",
} as const;
const PERSON = "person:";
/** What a character can notice hardly changes, so the game is asked this seldom. */
const KEYS_KEPT_MS = 60 * 60_000;
/** The room's news doesn't wait longer than this for it; the next look finds the answer. */
const KEYS_WAIT_MS = 2_000;

/** Something whoever pressed can put right themselves; the message is shown to them. */
export class CardError extends Refusal {}

type Card = typeof schema.plotCards.$inferSelect;
type Body = Record<string, unknown>;
type Played = NonNullable<Awaited<ReturnType<typeof loadPlayedCharacter>>>;

const whoIs = (playerId: string, { id, possessing }: Played): Playing => ({
  playerId,
  characterId: id,
  isNpc: possessing !== null,
});

const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f-]{36}$/iu.test(value);
/** The NPC a card looks like, if it looks like one. */
const personIn = (look: string) => (look.startsWith(PERSON) ? look.slice(PERSON.length) : null);

function text(body: Body, key: string, max: number): string {
  const value = body[key];
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length > max) throw new CardError(`Keep it to ${max} characters.`);
  return trimmed;
}

/** What cards can be kept for. A game without `readers` has nothing here. */
type Keys = Pick<PartReaders, "name" | "keys">;
const NO_KEYS: Keys = { name: "part", keys: () => [] };

/** Who a card is for, as staff picked it. */
function readSeen(body: Body, { name, keys }: Keys): Pick<Card, "seenKey" | "seenBy"> {
  if (body.seen === "lore") {
    const key = body.seenLore;
    if (typeof key !== "string" || !keys().includes(key)) {
      throw new CardError(`Pick the ${name} that notices it.`);
    }
    return { seenKey: key, seenBy: [] };
  }
  if (body.seen === "people") {
    const picked = Array.isArray(body.seenBy) ? (body.seenBy as unknown[]) : [];
    const seenBy = [...new Set(picked.filter(isId))];
    if (seenBy.length === 0) throw new CardError("Pick who sees it.");
    return { seenKey: null, seenBy };
  }
  return { seenKey: null, seenBy: [] };
}

/** What staff typed for a card, checked. */
export function readCardForm(body: Body, keys: Keys) {
  const name = text(body, "name", CARD_NAME_MAX);
  const front = text(body, "front", CARD_TEXT_MAX);
  if (!name) throw new CardError("Give it a name, so you can find it again.");
  if (!front) throw new CardError("Write what they read.");
  const typed = Array.isArray(body.more) ? (body.more as unknown[]) : [];
  const more = typed.flatMap((one) => {
    const part = (one ?? {}) as Body;
    const lore = typeof part.lore === "string" ? part.lore : "";
    const words = text(part, "text", CARD_TEXT_MAX);
    if (!lore && !words) return [];
    if (!keys.keys().includes(lore)) {
      throw new CardError(`Pick ${withA(keys.name)} for each extra part.`);
    }
    if (!words) throw new CardError(`Write what ${lore} adds, or take that part off.`);
    return { lore, text: words };
  });
  if (more.length > CARD_PARTS_MAX) throw new CardError(`A card has room for ${CARD_PARTS_MAX}.`);
  if (new Set(more.map(({ lore }) => lore)).size < more.length) {
    throw new CardError(`Each ${keys.name} can be on a card once.`);
  }
  const look = typeof body.look === "string" ? body.look : "paper";
  if (!Object.hasOwn(CARD_LOOKS, look) && !isId(personIn(look))) {
    throw new CardError("Pick what it looks like.");
  }
  return { name, front, more, look, ...readSeen(body, keys) };
}

/** What somebody who sees a card is told when it is not for everybody. */
function someOf(
  { seenKey, seenBy }: Pick<Card, "seenKey" | "seenBy">,
  { name }: Keys,
): { some?: string } {
  if (seenKey !== null) return { some: `Your ${seenKey} ${name} makes you notice this.` };
  if (seenBy.length === 0) return {};
  return { some: seenBy.length === 1 ? "Only you see this." : "Only some of you see this." };
}

/** Who a card is for, in staff's words. Null: everybody. */
function whoSees(
  { seenKey, seenBy }: Pick<Card, "seenKey" | "seenBy">,
  names: ReadonlyMap<string, string>,
  { name }: Keys,
): string | null {
  if (seenKey !== null) return `${seenKey} ${name}`;
  if (seenBy.length === 0) return null;
  // Somebody whose character was deleted can't see it, but the card is still not for all.
  return seenBy.flatMap((id) => names.get(id) ?? []).join(", ") || "Nobody any more";
}

/** False while the answer is not in yet. */
const soon = (answer: Promise<boolean>): Promise<boolean> =>
  Promise.race([
    answer,
    new Promise<boolean>((done) => setTimeout(() => done(false), KEYS_WAIT_MS).unref()),
  ]);

export function createPlotCards(
  db: Db,
  config: Pick<ApiConfig, "avatarPublicUrl" | "avatarInternalToken">,
  { readers }: { readers?: PartReaders },
) {
  const keys = readers ?? NO_KEYS;
  const readable = async (playerId: string, played: Played): Promise<Readable> =>
    (await readers?.of(whoIs(playerId, played))) ?? { keys: new Set() };
  const pictures = npcPictures(db, config, characterAvatarUrl);

  /** By player: where their game last asked from. It asks every half minute. */
  const asked = new Map<string, { at: number; roomPath: string }>();
  const known = new Map<string, { at: number; keys: ReadonlySet<string> }>();

  /** Whether this character has the key, as far as the game said lately. */
  async function notices(playerId: string, played: Played, key: string): Promise<boolean> {
    const last = known.get(played.id);
    if (last && Date.now() - last.at < KEYS_KEPT_MS) return last.keys.has(key);
    const { keys: has, unsure } = await readable(playerId, played);
    if (unsure === undefined) {
      if (known.size > 5_000) known.clear();
      known.set(played.id, { at: Date.now(), keys: has });
    }
    return has.has(key);
  }

  /** Whether this character is one the card is for. */
  async function sees(
    playerId: string,
    played: Played | null,
    card: Pick<Card, "seenKey" | "seenBy">,
  ) {
    if (card.seenKey !== null) {
      return played !== null && (await notices(playerId, played, card.seenKey));
    }
    return card.seenBy.length === 0 || (played !== null && card.seenBy.includes(played.id));
  }

  /** The names of everybody these cards were picked for. */
  async function namesOf(cards: ReadonlyArray<Pick<Card, "seenBy">>): Promise<Map<string, string>> {
    const ids = [...new Set(cards.flatMap(({ seenBy }) => seenBy))];
    if (ids.length === 0) return new Map();
    const rows = await db.query.characters.findMany({
      columns: { id: true, name: true },
      where: inArray(schema.characters.id, ids),
    });
    return new Map(rows.map(({ id, name }) => [id, name]));
  }

  /** The town's NPCs that have a look of their own. */
  const folk = () =>
    db
      .selectDistinct({ id: schema.characters.id, name: schema.characters.name })
      .from(schema.characters)
      .innerJoin(schema.players, eq(schema.players.id, schema.characters.playerId))
      .innerJoin(
        schema.characterAppearance,
        eq(schema.characterAppearance.characterId, schema.characters.id),
      )
      .leftJoin(schema.npcRuntimes, eq(schema.npcRuntimes.characterId, schema.characters.id))
      .leftJoin(schema.npcParts, eq(schema.npcParts.characterId, schema.characters.id))
      .where(
        and(
          eq(schema.players.isNpc, true),
          isNull(schema.npcParts.removedAt),
          or(isNotNull(schema.npcRuntimes.id), isNotNull(schema.npcParts.id)),
        ),
      )
      .orderBy(asc(schema.characters.name));

  const cardAt = (id: string) =>
    db.query.plotCards.findFirst({ where: eq(schema.plotCards.id, id) });

  async function mustFind(id: unknown): Promise<Card> {
    const card = isId(id) ? await cardAt(id) : null;
    if (!card) throw new CardError("That card is gone.");
    return card;
  }

  function view(card: Card, opened: readonly string[], { keys: has, unsure }: Readable): CardRead {
    const cost = readers?.cost && !readers.cost.isWaived() ? readers.cost : null;
    return {
      id: card.id,
      front: card.front,
      lores: unsure === undefined ? "ok" : "unknown",
      ...(unsure === undefined ? {} : { unsure }),
      cost: cost?.count ?? 0,
      ...(cost && { of: cost.of }),
      ...someOf(card, keys),
      parts: card.more.map(({ lore, text: words }) => ({
        lore,
        text: opened.includes(lore) ? words : null,
        mine: has.has(lore),
      })),
    };
  }

  /** A card as the player in this room reads it, or null when it is not there. */
  async function forReader(playerId: string, roomPath: string, id: unknown, part?: string) {
    const card = isId(id) ? await cardAt(id) : null;
    const played = await loadPlayedCharacter(db, playerId);
    if (!card || card.roomPath !== roomPath || !played) return null;
    if (!(await sees(playerId, played, card))) return null;
    const has = await readable(playerId, played);
    const key = and(
      eq(schema.plotCardReads.cardId, card.id),
      eq(schema.plotCardReads.characterId, played.id),
    );
    await db
      .insert(schema.plotCardReads)
      .values({ cardId: card.id, characterId: played.id })
      .onConflictDoNothing();
    const [read] = await db.select().from(schema.plotCardReads).where(key);
    let opened = read?.openedKeys ?? [];
    if (part !== undefined && !opened.includes(part)) {
      if (!readers || !card.more.some(({ lore }) => lore === part)) {
        throw new CardError("That part is gone.");
      }
      await readers.open(whoIs(playerId, played), {
        key: part,
        id: `${card.id}|${played.id}|${part}`,
        thing: "Plot card",
        where: (await roomNameByPath(db, roomPath)) || "In town",
      });
      opened = [...opened, part];
      await db.update(schema.plotCardReads).set({ openedKeys: opened }).where(key);
    }
    return view(card, opened, has);
  }

  return {
    /** What a part of a card can be for, and what one of those is called. */
    keys: () => ({ lores: [...keys.keys()].sort(), keyName: keys.name }),

    /**
     * The cards in a room that this player's game may know of: what lies where, and for
     * staff, who are told of them all, the name and who else sees it.
     */
    async inRoom(playerId: string, roomPath: string, forStaff: boolean) {
      if (!forStaff) asked.set(playerId, { at: Date.now(), roomPath });
      const cards = await db.query.plotCards.findMany({
        where: eq(schema.plotCards.roomPath, roomPath),
        orderBy: asc(schema.plotCards.createdAt),
      });
      if (cards.length === 0) return [];
      const played = forStaff ? null : await loadPlayedCharacter(db, playerId);
      const shown = await Promise.all(
        cards.map((card) => forStaff || soon(sees(playerId, played, card))),
      );
      const mine = cards.filter((_, index) => shown[index]);
      const faces = await pictures(mine.flatMap(({ look }) => personIn(look) ?? []));
      const names = await namesOf(forStaff ? mine : []);
      return mine.map((card) => {
        const person = personIn(card.look);
        return {
          id: card.id,
          x: card.x!,
          y: card.y!,
          // An NPC whose looks are gone leaves a paper behind.
          look: person === null ? card.look : faces.has(person) ? "person" : "paper",
          ...(person !== null && faces.has(person) ? { picture: faces.get(person)! } : {}),
          ...someOf(card, keys),
          ...(forStaff ? { name: card.name, for: whoSees(card, names, keys) } : {}),
        };
      });
    },

    read: (playerId: string, roomPath: string, id: unknown) => forReader(playerId, roomPath, id),

    /** Read what one of the character's keys opens. */
    openPart: (playerId: string, roomPath: string, id: unknown, part: unknown) =>
      forReader(playerId, roomPath, id, typeof part === "string" ? part : ""),

    /** Every card, for staff: where it lies and who has read it. */
    async all(): Promise<StaffCard[]> {
      const cards = await db.query.plotCards.findMany({ orderBy: asc(schema.plotCards.name) });
      const reads =
        cards.length === 0
          ? []
          : await db
              .select({
                cardId: schema.plotCardReads.cardId,
                name: schema.characters.name,
                lores: schema.plotCardReads.openedKeys,
              })
              .from(schema.plotCardReads)
              .innerJoin(
                schema.characters,
                eq(schema.characters.id, schema.plotCardReads.characterId),
              )
              .where(
                inArray(
                  schema.plotCardReads.cardId,
                  cards.map(({ id }) => id),
                ),
              )
              .orderBy(asc(schema.plotCardReads.readAt));
      const paths = [...new Set(cards.flatMap(({ roomPath }) => roomPath ?? []))];
      const names = new Map(
        await Promise.all(
          paths.map(async (path) => [path, (await roomNameByPath(db, path)) ?? path] as const),
        ),
      );
      const picked = await namesOf(cards);
      return cards.map((card) => ({
        id: card.id,
        name: card.name,
        front: card.front,
        more: card.more,
        look: card.look,
        seenLore: card.seenKey,
        seenBy: card.seenBy.flatMap((id) => {
          const name = picked.get(id);
          return name ? { id, name } : [];
        }),
        for: whoSees(card, picked, keys),
        room: card.roomPath ? { path: card.roomPath, name: names.get(card.roomPath)! } : null,
        x: card.x,
        y: card.y,
        readBy: reads
          .filter(({ cardId }) => cardId === card.id)
          .map(({ name, lores }) => ({ name, lores })),
      }));
    },

    /** The characters in the game now, for staff to pick from. Whoever plays an NPC is not one. */
    async here(): Promise<Array<{ id: string; name: string; roomPath: string }>> {
      for (const [id, { at }] of asked) if (Date.now() - at > QUIET_MS) asked.delete(id);
      const people = await Promise.all(
        [...asked].map(async ([playerId, { roomPath }]) => {
          const played = await loadPlayedCharacter(db, playerId);
          return played && !played.possessing
            ? [{ id: played.id, name: played.name, roomPath }]
            : [];
        }),
      );
      return people.flat();
    },

    /** Everything a card can look like, for staff to pick from. */
    async looks(): Promise<CardLook[]> {
      const people = await folk();
      return [
        ...Object.entries(CARD_LOOKS).map(([id, name]) => ({ id, name })),
        ...people.map(({ id, name }) => ({ id: PERSON + id, name, isPerson: true })),
      ];
    },

    async save(body: Body, playerId: string): Promise<string> {
      const form = readCardForm(body, keys);
      const person = personIn(form.look);
      // Never a player's own character.
      if (person !== null && !(await folk()).some(({ id }) => id === person)) {
        throw new CardError("That NPC is gone. Pick another look.");
      }
      if (body.card === undefined || body.card === null) {
        const [made] = await db
          .insert(schema.plotCards)
          .values({ ...form, createdBy: playerId })
          .returning({ id: schema.plotCards.id });
        return made!.id;
      }
      const card = await mustFind(body.card);
      await db
        .update(schema.plotCards)
        .set({ ...form, updatedAt: new Date() })
        .where(eq(schema.plotCards.id, card.id));
      return card.id;
    },

    /** Lay a card in the room staff are standing in, at a spot in map pixels. */
    async place(id: unknown, roomPath: string, spot: { x: number; y: number }): Promise<Card> {
      const card = await mustFind(id);
      await db
        .update(schema.plotCards)
        .set({ roomPath, x: spot.x, y: spot.y, updatedAt: new Date() })
        .where(eq(schema.plotCards.id, card.id));
      return card;
    },

    async pickUp(id: unknown): Promise<Card> {
      const card = await mustFind(id);
      await db
        .update(schema.plotCards)
        .set({ roomPath: null, x: null, y: null, updatedAt: new Date() })
        .where(eq(schema.plotCards.id, card.id));
      return card;
    },

    async remove(id: unknown): Promise<Card> {
      const card = await mustFind(id);
      await db.delete(schema.plotCards).where(eq(schema.plotCards.id, card.id));
      return card;
    },

    /** The rooms that have a card in them. */
    async rooms(): Promise<string[]> {
      const rows = await db
        .selectDistinct({ path: schema.plotCards.roomPath })
        .from(schema.plotCards)
        .where(isNotNull(schema.plotCards.roomPath));
      return rows.map(({ path }) => path!);
    },
  };
}

export type PlotCards = ReturnType<typeof createPlotCards>;
