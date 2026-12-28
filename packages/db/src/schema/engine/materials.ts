import { boolean, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { worlds } from "./worlds.ts";

/**
 * Per-world building-material toggles — the materials manager.
 * The family CATALOG lives in code (wa-maps
 * packs/building-bands.ts buildingMaterialFamilyIds(): namespaced ids like
 * "roof:slate-mauve"); this table stores ONLY per-world overrides, validated
 * against that catalog at write time — mirroring the manifest-reconcile
 * precedent (no seed-SQL drift).
 *
 * NO ROW = ENABLED (fail-open): a family absent from this table is available,
 * so newly shipped catalog families become usable everywhere without a
 * migration or backfill. Rows exist only where staff have toggled a family,
 * and carry the explicit enabled state either way so a re-enable is an
 * auditable row update, not a silent delete.
 */
export const worldMaterialFamilies = pgTable(
  "world_material_families",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    worldId: uuid("world_id")
      .notNull()
      .references(() => worlds.id, { onDelete: "cascade" }),
    // Namespaced catalog id ("roof:slate-mauve"); NOT an FK — the catalog is
    // code, so validity is enforced at the manager write path.
    familyId: text("family_id").notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("world_material_families_world_family_unique").on(t.worldId, t.familyId)],
);
