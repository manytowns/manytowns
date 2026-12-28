import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** A part of the week with its own music. Hours are "HH:MM"; an end at or before the start is on the next day. */
export interface RadioBlock {
  name: string;
  /** 0 is Sunday. */
  days: number[];
  from: string;
  to: string;
  styles: string[];
}

/** The one station the radios in the game play. */
export const radioStation = pgTable(
  "radio_station",
  {
    id: integer("id").primaryKey().default(1),
    name: text("name").notNull(),
    onAir: boolean("on_air").notNull().default(true),
    /** How bad the reception is. The sounds are in the client. */
    static: text("static").$type<"clear" | "some" | "heavy">().notNull().default("some"),
    /** The time zone the blocks' hours are in. */
    zone: text("zone").notNull().default("UTC"),
    /** The first block that covers a moment has it. At other hours every song can play. */
    blocks: jsonb("blocks").$type<RadioBlock[]>().notNull().default([]),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("radio_station_only_one", sql`${t.id} = 1`),
    check("radio_station_static_known", sql`${t.static} in ('clear', 'some', 'heavy')`),
  ],
);

/**
 * What it plays. Staff load a programme made by the station's own software, and it
 * replaces the one before. A song needs its licence and its credit: the permission the
 * live station has for its music covers playing at games only.
 */
export const radioClips = pgTable(
  "radio_clips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<"news" | "ad" | "psa" | "id" | "song" | "opening">().notNull(),
    title: text("title").notNull(),
    seconds: real("seconds").notNull(),
    license: text("license"),
    credit: text("credit"),
    /** A song's kind of music: the blocks go by it. */
    style: text("style"),
    /** The block an opening is for. */
    block: text("block"),
    /** Not played after this. */
    until: timestamp("until", { withTimezone: true }),
    /** An mp3. */
    audio: bytea("audio").notNull(),
    /** The load this clip came with, until all of that load is in. Null once it can play. */
    waitingFor: uuid("waiting_for"),
  },
  (t) => [
    check(
      "radio_clips_kind_known",
      sql`${t.kind} in ('news', 'ad', 'psa', 'id', 'song', 'opening')`,
    ),
    check("radio_clips_length", sql`${t.seconds} > 0 and ${t.seconds} <= 900`),
    check(
      "radio_clips_song_licensed",
      sql`${t.kind} <> 'song' or (${t.license} is not null and ${t.credit} is not null)`,
    ),
  ],
);
