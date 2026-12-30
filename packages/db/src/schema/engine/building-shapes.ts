import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { players } from "./players.ts";

/**
 * Buildings that staff kept in the map maker, to put on any map again. `shape` is a `BuildingShape`
 * in wa-maps (src/plan/building-shapes.ts). Maps hold copies, so taking one away changes no map.
 */
export const buildingShapes = pgTable(
  "building_shapes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    shape: jsonb("shape").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by").references(() => players.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("building_shapes_name_unique").on(sql`lower(${t.name})`),
    check("building_shapes_name_nonempty", sql`btrim(${t.name}) <> ''`),
  ],
);
