import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";
import { rooms } from "./worlds.ts";

/**
 * Whole maps saved from the map builder (/manager/maps).
 *
 * `plan` is the map as last saved; its shape is `MapPlan` in wa-maps
 * (src/plan/map-plan.ts). Saving changes nothing in the game. Putting the map in
 * the game builds the plan, uploads it to map storage under `built/<slug>/` and
 * keeps a copy in `builtPlan`, so staff can go back to what players see.
 */
export const mapPlans = pgTable(
  "map_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The map's address, fixed once made: links in other maps point at it. */
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    plan: jsonb("plan").$type<Record<string, unknown>>().notNull(),
    /** Goes up by one a save, so two people cannot save over each other. */
    version: integer("version").notNull().default(1),
    builtPlan: jsonb("built_plan").$type<Record<string, unknown>>(),
    /** The version that is in the game. */
    builtVersion: integer("built_version"),
    builtAt: timestamp("built_at", { withTimezone: true }),
    /** What was in the game before that, to bring back when a new version was a mistake. */
    previousPlan: jsonb("previous_plan").$type<Record<string, unknown>>(),
    /** The room players walk into, once the map has been put in the game. */
    roomId: uuid("room_id").references(() => rooms.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => players.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => players.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("map_plans_slug_shape", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("map_plans_name_nonempty", sql`btrim(${t.name}) <> ''`),
    check(
      "map_plans_built_together",
      sql`(${t.builtPlan} is null) = (${t.builtVersion} is null) and (${t.builtPlan} is null) = (${t.builtAt} is null)`,
    ),
  ],
);
