import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { characters } from "./characters.ts";
import { mapPlans } from "./map-plans.ts";
import { players } from "./players.ts";

/**
 * Something about a character that opens a door by itself. Which kinds there are, and who
 * has them, is for the game to say: the engine keeps one it does not know and ignores it.
 */
export interface DoorOpener {
  kind: string;
  value: string;
  /** The lowest level that will do, for a kind that has levels. */
  level?: number;
}

/** What players hear of a door. Metal also keeps more of their voices back. */
export type DoorSound = "wood" | "creaky" | "metal" | "silent";

/**
 * A door that opens only for some characters. It leads to a room of its own, or it
 * stands in a doorway inside one map and is open or shut for everybody there.
 *
 * The map says only where the door stands (an area by this name). What opens it
 * and where it leads stay here, because anyone can read a map file. A room that
 * any door leads to is refused to players at /api/room/access unless they hold a
 * pass from having opened one.
 */
export const doorColumns = {
  id: uuid("id").primaryKey().defaultRandom(),
  /** What players see it called, on a key and when somebody knocks. */
  name: text("name").notNull(),
  /**
   * "maps/*.wam" of the room the door stands in, and the area in front of it. For a
   * door inside a map the area covers the doorway itself.
   */
  roomPath: text("room_path").notNull(),
  areaName: text("area_name").notNull(),
  /** "maps/*.wam" of the room behind it, and the start area to arrive at. Null inside a map. */
  targetPath: text("target_path"),
  targetEntry: text("target_entry"),
  opensFor: jsonb("opens_for").$type<DoorOpener[]>().notNull().default([]),
  /** Staff can leave a door open for everybody. */
  unlocked: boolean("unlocked").notNull().default(false),
  /** For a door inside a map. A cell: people inside can't open it either. */
  locksInside: boolean("locks_inside").notNull().default(false),
  /**
   * For doors inside a map and hidden ones (doorSecrets). Null: it stays open until
   * somebody shuts it.
   */
  shutsAfterSeconds: integer("shuts_after_seconds"),
  sound: text("sound").$type<DoorSound>().notNull().default("wood"),
  /** When it was opened; null while it is shut. */
  openedAt: timestamp("opened_at", { withTimezone: true }),
  /**
   * For a door drawn on the Maps page: its map, and the door's own key in that map's
   * plan. Putting the map in the game sets everything above but `unlocked`, and what is
   * on the door: its card, locks and traps.
   */
  mapPlanId: uuid("map_plan_id").references(() => mapPlans.id, { onDelete: "cascade" }),
  planKey: text("plan_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const doors = pgTable(
  "doors",
  doorColumns,
  (t) => [
    unique("doors_room_area_unique").on(t.roomPath, t.areaName),
    unique("doors_plan_key_unique").on(t.mapPlanId, t.planKey),
    check("doors_plan_together", sql`(${t.mapPlanId} is null) = (${t.planKey} is null)`),
    index("doors_target_idx").on(t.targetPath),
    check("doors_name_nonempty", sql`btrim(${t.name}) <> ''`),
    check("doors_area_nonempty", sql`btrim(${t.areaName}) <> ''`),
    check("doors_leads_elsewhere", sql`${t.roomPath} <> ${t.targetPath}`),
    check("doors_shuts_after_positive", sql`${t.shutsAfterSeconds} > 0`),
    check("doors_sound_known", sql`${t.sound} in ('wood', 'creaky', 'metal', 'silent')`),
  ],
);

/** A rectangle of map cells. */
export interface MapCells {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * What makes a door a hidden one: nothing tells a player that it is there. The room
 * has lights anybody can put out or light again and panels anybody can read, all with
 * the same prompts. It opens when only the right lights burn and somebody it opens
 * for touches the right panel often enough in a row, and then everybody in the room
 * may go through until it shuts (doors.opened_at, doors.shuts_after_seconds).
 */
export const doorSecrets = pgTable(
  "door_secrets",
  {
    doorId: uuid("door_id")
      .primaryKey()
      .references(() => doors.id, { onDelete: "cascade" }),
    /** The area in front of each light, and the light's own name (light/room-light.ts). */
    lights: jsonb("lights").$type<{ area: string; light: string }[]>().notNull(),
    /** The area in front of each panel. The door's own area is one of them. */
    panels: jsonb("panels").$type<string[]>().notNull(),
    /** What a panel says to whoever reads it. */
    panelText: text("panel_text").notNull(),
    /** Areas of the lights that must burn while every other is out. */
    leaveLit: jsonb("leave_lit").$type<string[]>().notNull(),
    touches: integer("touches").notNull().default(2),
    /** Cells of wall that go dark while the way is open. */
    opening: jsonb("opening").$type<MapCells>().notNull(),
    /** From here on, how things stand in the room. Areas of the lights that are out. */
    lightsOut: jsonb("lights_out")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Whoever touched the right panel last with the right lights burning, and how often. */
    touchedBy: uuid("touched_by").references(() => characters.id, { onDelete: "set null" }),
    touched: integer("touched").notNull().default(0),
    touchedAt: timestamp("touched_at", { withTimezone: true }),
  },
  (t) => [check("door_secrets_touches_positive", sql`${t.touches} > 0`)],
);

/**
 * Characters a door knows by name: its owners, who may hand out keys; the holders
 * of its keys; and its guest list. No item says which lock a key fits, so
 * keys live here.
 */
export const doorPeople = pgTable(
  "door_people",
  {
    doorId: uuid("door_id")
      .notNull()
      .references(() => doors.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    role: text("role").$type<"owner" | "key" | "guest">().notNull(),
    /**
     * For a key: every name its holder was given it under, when one was a disguise.
     * The owner sees each as a key of its own. Empty: only the character's own name.
     */
    knownAs: text("known_as")
      .array()
      .notNull()
      .default(sql`'{}'`),
    addedByPlayerId: uuid("added_by_player_id").references(() => players.id, {
      onDelete: "set null",
    }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.doorId, t.characterId, t.role] }),
    index("door_people_character_idx").on(t.characterId),
    check("door_people_role_known", sql`${t.role} in ('owner', 'key', 'guest')`),
  ],
);

/**
 * Leave to be in the room behind a door, checked each time the player connects to
 * it. It outlasts a refresh or a dropped connection, and belongs to the character
 * who opened the door, not to the account.
 */
export const doorPasses = pgTable(
  "door_passes",
  {
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    targetPath: text("target_path").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.characterId, t.targetPath] })],
);

export const DOOR_OUTCOMES = [
  "opened",
  "refused",
  "knocked",
  "let_in",
  "picked",
  "stopped",
  "checked",
  "found",
  "disarmed",
  "failed",
  "set_off",
  "relocked",
] as const;
export type DoorOutcome = (typeof DOOR_OUTCOMES)[number];

/**
 * What happened at each door, for staff. A knock waits here for an answer, and whoever
 * found a trap is known by it.
 */
export const doorLog = pgTable(
  "door_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    doorId: uuid("door_id")
      .notNull()
      .references(() => doors.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    outcome: text("outcome").$type<DoorOutcome>().notNull(),
    /** How it opened, who let them in, or which lock or trap it was. */
    detail: text("detail"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("door_log_door_at_idx").on(t.doorId, t.at),
    check(
      "door_log_outcome_known",
      sql`${t.outcome} in (${sql.raw(DOOR_OUTCOMES.map((outcome) => `'${outcome}'`).join(", "))})`,
    ),
  ],
);
