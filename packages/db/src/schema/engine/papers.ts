import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  customType,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { players } from "./players.ts";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** Where a paper can be. It is in one place at a time, with at most one holder. */
export const PAPER_PLACES = ["bag", "box", "ground", "mail", "torn", "withdrawn"] as const;
export type PaperPlace = (typeof PAPER_PLACES)[number];

/**
 * A letter somebody wrote, or a handout from the Guides. There is one row for each paper in
 * the world, and every move changes that row under a lock, so it can't be in two bags
 * (packages/api/src/papers.ts). The words are encrypted like whispers (whisper-escrow.ts);
 * what stands on the outside is for anybody to see.
 */
export const paperColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<"letter" | "handout">().notNull(),
  outside: text("outside").notNull(),
  /** The name it is signed with: any name, or none. Shown to whoever has read it. */
  signed: text("signed"),
  ciphertext: text("ciphertext").notNull(),
  nonce: text("nonce").notNull(),
  keySalt: text("key_salt").notNull(),
  keyVersion: integer("key_version").notNull(),
  paper: text("paper").notNull(),
  hand: text("hand").notNull(),
  /** Its pages in `paperPictures`. Every copy of a handout shows the same ones. */
  pictureSet: uuid("picture_set"),
  /** The seal: its wax and its mark, by number. Null: never sealed. */
  wax: smallint("wax"),
  mark: smallint("mark"),
  /** Anybody who has it, or finds it, can break the seal. It stays broken for everybody. */
  brokenAt: timestamp("broken_at", { withTimezone: true }),
  /** Who really wrote it. Only staff ever see this, on a report. */
  writerPlayerId: uuid("writer_player_id").references(() => players.id, {
    onDelete: "set null",
  }),
  writerCharacterId: uuid("writer_character_id").references(() => characters.id, {
    onDelete: "set null",
  }),
  place: text("place").$type<PaperPlace>().notNull(),
  /**
   * Whose bag or box it is in, who it is in the mail to, who put it down, or who tore it up.
   */
  holderId: uuid("holder_id").references(() => characters.id, { onDelete: "set null" }),
  /** "maps/*.wam" and the spot in map pixels, while it lies about. */
  roomPath: text("room_path"),
  x: integer("x"),
  y: integer("y"),
  /** Since when it is there. */
  movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
  /** The last time it went in the mail: by whom, to what name, and when it arrives. */
  sentBy: uuid("sent_by").references(() => characters.id, { onDelete: "set null" }),
  sentTo: text("sent_to"),
  dueAt: timestamp("due_at", { withTimezone: true }),
  /** They take nothing from its writer. It comes back as if nobody had fetched it. */
  isRefused: boolean("is_refused").notNull().default(false),
  /** It came back to whoever sent it. */
  isReturned: boolean("is_returned").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Who can see more in it, by a key of the game's. The words of it are encrypted with the rest. */
  partKey: text("lore"),
};

export const papers = pgTable(
  "papers",
  paperColumns,
  (t) => [
    index("papers_holder_idx").on(t.holderId, t.place),
    index("papers_room_idx")
      .on(t.roomPath)
      .where(sql`${t.place} = 'ground'`),
    index("papers_sent_by_idx").on(t.sentBy),
    index("papers_picture_set_idx").on(t.pictureSet),
    index("papers_writer_idx").on(t.writerPlayerId, t.createdAt),
    check("papers_kind_known", sql`${t.kind} in ('letter', 'handout')`),
    check(
      "papers_place_known",
      sql`${t.place} in ('bag', 'box', 'ground', 'mail', 'torn', 'withdrawn')`,
    ),
    check("papers_outside_nonempty", sql`btrim(${t.outside}) <> ''`),
    check("papers_sealed_together", sql`(${t.wax} is null) = (${t.mark} is null)`),
    check(
      "papers_spot_on_the_ground",
      sql`(${t.place} = 'ground') = (${t.roomPath} is not null) and (${t.roomPath} is null) = (${t.x} is null) and (${t.roomPath} is null) = (${t.y} is null)`,
    ),
    check("papers_mail_has_a_time", sql`${t.place} <> 'mail' or ${t.dueAt} is not null`),
  ],
);

/** The pictures on a handout, encrypted like the words. Gone once no paper shows them. */
export const paperPictures = pgTable(
  "paper_pictures",
  {
    setId: uuid("set_id").notNull(),
    page: smallint("page").notNull(),
    /** In pixels, so that a page keeps its place before it is there. */
    width: smallint("width").notNull(),
    height: smallint("height").notNull(),
    ciphertext: bytea("ciphertext").notNull(),
    nonce: text("nonce").notNull(),
    keySalt: text("key_salt").notNull(),
    keyVersion: integer("key_version").notNull(),
  },
  (t) => [primaryKey({ columns: [t.setId, t.page] })],
);

/** What one character knows of a paper: whether they read it, and their own note on it. */
export const paperReaderColumns = {
  paperId: uuid("paper_id")
    .notNull()
    .references(() => papers.id, { onDelete: "cascade" }),
  characterId: uuid("character_id")
    .notNull()
    .references(() => characters.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at", { withTimezone: true }),
  /** Only they ever see it. */
  note: text("note").notNull().default(""),
  /** They have seen what `papers.partKey` is for. */
  sawPart: boolean("saw_lore").notNull().default(false),
};

export const paperReaders = pgTable(
  "paper_readers",
  paperReaderColumns,
  (t) => [
    primaryKey({ columns: [t.paperId, t.characterId] }),
    index("paper_readers_character_idx").on(t.characterId),
  ],
);

/** Every move of a paper, never changed afterwards. It holds no words of it. */
export const paperMoves = pgTable(
  "paper_moves",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    paperId: uuid("paper_id")
      .notNull()
      .references(() => papers.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** What happened: "written", "given", "put_down", "mailed" and so on. */
    what: text("what").notNull(),
    /** Null when the game did it by itself. */
    playerId: uuid("player_id").references(() => players.id, { onDelete: "set null" }),
    characterId: uuid("character_id").references(() => characters.id, { onDelete: "set null" }),
    roomPath: text("room_path"),
  },
  (t) => [index("paper_moves_paper_idx").on(t.paperId, t.at)],
);

/** Held out to somebody in the same room, to take or only to read. Gone once it moves. */
export const paperOffers = pgTable(
  "paper_offers",
  {
    paperId: uuid("paper_id")
      .notNull()
      .references(() => papers.id, { onDelete: "cascade" }),
    toPlayerId: uuid("to_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    fromPlayerId: uuid("from_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** The name whoever holds it was seen under. */
    fromName: text("from_name").notNull(),
    isToRead: boolean("is_to_read").notNull(),
    roomPath: text("room_path").notNull(),
    offeredAt: timestamp("offered_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.paperId, t.toPlayerId] }),
    index("paper_offers_to_idx").on(t.toPlayerId),
  ],
);

/** Somebody who takes no more mail or papers from somebody else. */
export const paperRefusals = pgTable(
  "paper_refusals",
  {
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    fromPlayerId: uuid("from_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.playerId, t.fromPlayerId] })],
);
