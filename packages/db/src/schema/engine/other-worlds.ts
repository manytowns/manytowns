import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { players } from "./players.ts";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * Worlds on sites of their own that staff know. A door on a map may name any address, and leads
 * there only while the address is in here.
 */
export const otherWorlds = pgTable(
  "other_worlds",
  {
    /** Where people play there, without a path: "https://play.example.com". */
    address: text("address").primaryKey(),
    name: text("name").notNull(),
    /** Who runs it, in words players read before they go there. */
    runBy: text("run_by").notNull(),
    /** Our players may walk there, with a pass from us. */
    leadsThere: boolean("leads_there").notNull().default(false),
    /** Its players may come in here, with a pass from it. */
    welcomes: boolean("welcomes").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("other_worlds_address_valid", sql`${t.address} ~ '^https?://[^/?#[:space:]]+$'`),
    check("other_worlds_name_nonempty", sql`btrim(${t.name}) <> ''`),
    check("other_worlds_run_by_nonempty", sql`btrim(${t.runBy}) <> ''`),
  ],
);

/** Who was told that a world is run by somebody else, and went there all the same. */
export const worldCrossings = pgTable(
  "world_crossings",
  {
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** One of ours, or one found in a list, which can come and go. */
    address: text("address").notNull(),
    /** Who ran it then. With somebody else in charge, they are asked again. */
    runBy: text("run_by").notNull(),
    agreedAt: timestamp("agreed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.playerId, t.address] })],
);

/**
 * What this world signs its passes with: one row, made the first time it is needed. It is kept here
 * and not in the settings so that a world that moves, or changes its settings, stays the same one.
 */
export const worldKeys = pgTable(
  "world_keys",
  {
    isOnly: boolean("is_only").primaryKey().default(true),
    /** Ed25519, as PKCS 8 in base64url. */
    privateKey: text("private_key").notNull(),
    /** What makes a player's id at each other world, so that no two can compare them. */
    idSecret: text("id_secret").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("world_keys_one_row", sql`${t.isOnly}`)],
);

/** Who may come in here from other worlds, and what our players see of them: at most one row. */
export const worldGate = pgTable(
  "world_gate",
  {
    isOnly: boolean("is_only").primaryKey().default(true),
    /** Players from every official world of our setting, without each being on our own list. */
    welcomesOfficial: boolean("welcomes_official").notNull().default(false),
    /** What guests need besides: nothing, the password, or an invite. */
    lock: text("lock", { enum: ["open", "password", "invited"] })
      .notNull()
      .default("open"),
    passwordHash: text("password_hash"),
    /** The end of the invite link. Whoever has it comes in, once and from then on. */
    inviteCode: text("invite_code"),
    /** The Travel tab has the other worlds of our setting. */
    showsOthers: boolean("shows_others").notNull().default(true),
    /** It stands in the list of its setting. Off until whoever runs this world turns it on. */
    isListed: boolean("is_listed").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("world_gate_one_row", sql`${t.isOnly}`),
    check("world_gate_lock_known", sql`${t.lock} in ('open', 'password', 'invited')`),
    check("world_gate_has_password", sql`${t.lock} <> 'password' or ${t.passwordHash} is not null`),
  ],
);

/** Guests who gave the password or came with an invite, and so needn't again. */
export const worldGuests = pgTable(
  "world_guests",
  {
    playerId: uuid("player_id")
      .primaryKey()
      .references(() => players.id, { onDelete: "cascade" }),
    /** Those with the password are asked again when it changes. */
    admittedBy: text("admitted_by", { enum: ["password", "invite"] }).notNull(),
    admittedAt: timestamp("admitted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("world_guests_admitted_by_known", sql`${t.admittedBy} in ('password', 'invite')`)],
);

/** The list of our setting's worlds as it was last read, so that it holds while the list is down. */
export const worldFinds = pgTable(
  "world_finds",
  {
    isOnly: boolean("is_only").primaryKey().default(true),
    /** Who keeps the list. */
    keeper: text("keeper").notNull(),
    worlds: jsonb("worlds").notNull(),
    /** Marks of the addresses its staff took off. Nobody goes there with a pass from us. */
    leftOut: jsonb("left_out").$type<string[]>().notNull().default([]),
    heardAt: timestamp("heard_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("world_finds_one_row", sql`${t.isOnly}`)],
);

/** Only in a world that keeps the list for its setting: the worlds that reported in. */
export const listedWorlds = pgTable(
  "listed_worlds",
  {
    address: text("address").primaryKey(),
    /** All of this is what it says about itself. */
    name: text("name").notNull(),
    runBy: text("run_by"),
    lock: text("lock", { enum: ["open", "password", "invited"] }).notNull(),
    welcomesOfficial: boolean("welcomes_official").notNull(),
    people: integer("people").notNull(),
    /** False once it has asked not to be public any more. */
    isListed: boolean("is_listed").notNull().default(true),
    /** And this is what the people who run the setting say about it. */
    standing: text("standing", { enum: ["unofficial", "official", "hidden"] })
      .notNull()
      .default("unofficial"),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("listed_worlds_address_valid", sql`${t.address} ~ '^https?://[^/?#[:space:]]+$'`),
    check("listed_worlds_lock_known", sql`${t.lock} in ('open', 'password', 'invited')`),
    check(
      "listed_worlds_standing_known",
      sql`${t.standing} in ('unofficial', 'official', 'hidden')`,
    ),
    check("listed_worlds_people_nonnegative", sql`${t.people} >= 0`),
  ],
);

export interface SettingLook {
  /** Behind its lettering. */
  dark?: string;
  /** The words on its panel. */
  ink?: string;
  /** "Coming soon". */
  mark?: string;
  /** Where the words lead somewhere. */
  link?: string;
  isStamped?: boolean;
  /** Its font is only for "Coming soon". */
  isFontForMark?: boolean;
}

/** Only in the world that keeps the directory: which settings there are, and who keeps their lists. */
export const listedSettings = pgTable(
  "listed_settings",
  {
    /** As worlds write it: "old-mill". */
    setting: text("setting").primaryKey(),
    name: text("name").notNull(),
    /** Null while it is still being made: people read that it is coming, and worlds don't find it here yet. */
    home: text("home"),
    /** What it is, for people. Each line is a paragraph. */
    about: text("about"),
    /** A website about it, such as that of the event it belongs to, and the words that lead there. */
    site: text("site"),
    siteWords: text("site_words"),
    /** What its makers have to say on every page that shows it, such as whose name and art it is. */
    notice: text("notice"),
    /** False while staff are still getting it ready: nobody else reads anything of it. */
    isShown: boolean("is_shown").notNull().default(true),
    /** Colors of its own, "#1a171a", and whether "Coming soon" is stamped on. */
    look: jsonb("look").$type<SettingLook>().notNull().default({}),
    /** A versioned public organizer page. The API validates its plain text and image addresses. */
    page: jsonb("page"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("listed_settings_setting_valid", sql`${t.setting} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("listed_settings_home_valid", sql`${t.home} ~ '^https?://[^/?#[:space:]]+$'`),
    check("listed_settings_site_valid", sql`${t.site} ~ '^https://[^[:space:]]+$'`),
    check(
      "listed_settings_site_has_words",
      sql`(${t.site} is null) = (${t.siteWords} is null)`,
    ),
  ],
);

/** Pictures and lettering of a setting's own (setting-files.ts). Without them, those of its home. */
export const listedSettingFiles = pgTable(
  "listed_setting_files",
  {
    setting: text("setting")
      .notNull()
      .references(() => listedSettings.setting, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["banner", "front", "phone", "phone-front", "logo", "panel", "post", "font", "license"],
    }).notNull(),
    bytes: bytea("bytes").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.setting, t.kind] }),
    check(
      "listed_setting_files_kind_known",
      sql`${t.kind} in ('banner', 'front', 'phone', 'phone-front', 'logo', 'panel', 'post', 'font', 'license')`,
    ),
  ],
);
