import { integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { rooms } from "./worlds.ts";

/**
 * Constructor building placements. A row is one building the
 * constructor placed in a room: a footprint plus the material dials. The map
 * compiler reads a room's rows at build time and stamps them
 * (stampBandedBuilding / stampMansardBuilding via applyBuildingRecord), so
 * player/staff buildings are deterministic compiler INPUT — a redeploy
 * re-stamps them (deploy-safe) and there is no editable-entity grief surface.
 *
 * The record SHAPE + validation live in code (wa-maps packs/building-bands.ts
 * BuildingRecord / validateBuildingRecord); this table persists it. Material
 * ids are validated against the code catalog AND the world's enabled set
 * at the manager write path, never here.
 */
export const roomBuildings = pgTable("room_buildings", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id")
    .notNull()
    .references(() => rooms.id, { onDelete: "cascade" }),
  // "banded" | "mansard" — the stamp family. Kept as text (the discriminant
  // lives in code); validated on write.
  kind: text("kind").notNull(),
  // Footprint: NW tile of the ground plan + its width/depth in tiles.
  x: integer("x").notNull(),
  y: integer("y").notNull(),
  width: integer("width").notNull(),
  depth: integer("depth").notNull(),
  // Namespaced-less material ids (the code catalog resolves them). roofRecipe is
  // null for mansard (single recipe).
  roofRecipe: text("roof_recipe"),
  roofFamily: text("roof_family").notNull(),
  // Bottom-first wall floors: [{ family }, ...].
  floors: jsonb("floors").notNull(),
  storefront: text("storefront"),
  // Optional facade door: { prefab, col } (wall-mount prefab name + column).
  door: jsonb("door"),
  // Optional window style: { prefab } — placement is derived, never stored
  // (buildingWindowLayout in wa-maps packs/building-bands.ts).
  windows: jsonb("windows"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
