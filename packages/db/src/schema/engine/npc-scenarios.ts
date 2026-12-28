import { sql } from "drizzle-orm";
import { boolean, check, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * Staff-authored NPC scenarios: the behaviors a cast member performs.
 *
 * Room-scoped by design. A scenario's waypoints are tile coordinates that only
 * mean something in one room's geometry — a scenario pretending to be
 * room-agnostic is exactly how "every created NPC walks to the same gate and
 * speaks Wick's lines" happened. Scoping lets the manager
 * offer only scenarios that fit the NPC's room.
 *
 * `document` is the COMPLETE parser-ready scenario the supervisor executes,
 * built exclusively by buildStudioScenarioDocument and re-validated on every
 * save — the row never stores anything the runtime parser would refuse, and
 * the conformance test in spatial-bot pins that contract.
 *
 * `enabled` defaults false: authoring is drafting, offering it to the cast is
 * a second, deliberate act — the same reasoning that creates NPCs off duty.
 */
export const npcScenarios = pgTable(
  "npc_scenarios",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull().unique("npc_scenarios_key_unique"),
    name: text("name").notNull(),
    /** Canonical game join form (/~/maps/*.wam), like npc_runtimes.room_path. */
    roomPath: text("room_path").notNull(),
    document: jsonb("document").$type<Record<string, unknown>>().notNull(),
    enabled: boolean("enabled").notNull().default(false),
    authoredByPlayerId: uuid("authored_by_player_id")
      .notNull()
      .references(() => players.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("npc_scenarios_key_slug", sql`${t.key} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("npc_scenarios_name_nonempty", sql`btrim(${t.name}) <> ''`),
    check("npc_scenarios_room_path_nonempty", sql`btrim(${t.roomPath}) <> ''`),
    check("npc_scenarios_document_object", sql`jsonb_typeof(${t.document}) = 'object'`),
    check("npc_scenarios_updated_after_created", sql`${t.updatedAt} >= ${t.createdAt}`),
  ],
);
