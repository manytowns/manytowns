import { asc, eq, schema, sql, type Db } from "@manytowns/db";
import {
  MANSARD_FAMILIES,
  ROOF_FAMILIES,
  STOREFRONT_FAMILIES,
  WALL_VICTORIAN,
  buildingMaterialFamilyIds,
} from "@manytowns/wa-maps/packs/building-bands.ts";
import {
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
} from "@manytowns/wa-maps/packs/timber-buildings.ts";
import { formValue, loadWorlds, type ManagerWorld } from "./registry.ts";

/**
 * Building-materials manager domain. The family CATALOG is
 * compiler data (wa-maps packs/building-bands.ts) imported here at the one
 * seam that needs it; the DB stores ONLY per-world toggle rows validated
 * against that catalog at write time. NO ROW = ENABLED (fail-open), so newly
 * shipped families are usable everywhere without a backfill.
 */

export type BuildingMaterialKind = "roof" | "wall" | "storefront";

export interface BuildingMaterialFamily {
  /** Namespaced catalog id, e.g. "roof:slate-mauve" — the DB toggle key. */
  id: string;
  name: string;
  kind: BuildingMaterialKind;
}

export interface ResolvedMaterialFamily extends BuildingMaterialFamily {
  enabled: boolean;
}

/**
 * The display catalog, in buildingMaterialFamilyIds() order (roofs, mansard
 * shingles, walls, storefronts, then timber roofs and walls) with the human
 * names the pack tables carry.
 */
export function buildingMaterialCatalog(): readonly BuildingMaterialFamily[] {
  return [
    ...ROOF_FAMILIES.map((f) => ({ id: `roof:${f.id}`, name: f.name, kind: "roof" as const })),
    ...MANSARD_FAMILIES.map((f) => ({ id: `roof:${f.id}`, name: f.name, kind: "roof" as const })),
    ...WALL_VICTORIAN.families.map((f) => ({
      id: `wall:${f.id}`,
      name: f.name,
      kind: "wall" as const,
    })),
    ...STOREFRONT_FAMILIES.map((f) => ({
      id: `storefront:${f.id}`,
      name: f.name,
      kind: "storefront" as const,
    })),
    ...TIMBER_ROOF_FAMILIES.map((f) => ({
      id: `roof:${f.id}`,
      name: f.name,
      kind: "roof" as const,
    })),
    ...TIMBER_WALL_FAMILIES.map((f) => ({
      id: `wall:${f.id}`,
      name: f.name,
      kind: "wall" as const,
    })),
  ];
}

/** Write-time validation set — the catalog ids the DB may reference. */
export function buildingMaterialFamilyIdSet(): ReadonlySet<string> {
  return new Set(buildingMaterialFamilyIds());
}

export interface MaterialToggleRow {
  familyId: string;
  enabled: boolean;
}

/** Overlay the per-world rows onto the catalog: no row = enabled. */
export function resolveMaterialFamilies(
  catalog: readonly BuildingMaterialFamily[],
  rows: readonly MaterialToggleRow[],
): ResolvedMaterialFamily[] {
  const overrides = new Map(rows.map((row) => [row.familyId, row.enabled]));
  return catalog.map((family) => ({ ...family, enabled: overrides.get(family.id) ?? true }));
}

export interface MaterialsAdminService {
  loadWorlds(): Promise<ManagerWorld[]>;
  loadToggles(worldId: string): Promise<MaterialToggleRow[]>;
  /** Upsert one explicit enabled state per (world, family) pair. */
  setFamilies(worldId: string, familyIds: readonly string[], enabled: boolean): Promise<void>;
}

export function createMaterialsAdminService(db: Db): MaterialsAdminService {
  return {
    loadWorlds: () => loadWorlds(db),
    loadToggles: async (worldId) =>
      db
        .select({
          familyId: schema.worldMaterialFamilies.familyId,
          enabled: schema.worldMaterialFamilies.enabled,
        })
        .from(schema.worldMaterialFamilies)
        .where(eq(schema.worldMaterialFamilies.worldId, worldId))
        .orderBy(asc(schema.worldMaterialFamilies.familyId)),
    setFamilies: async (worldId, familyIds, enabled) => {
      if (!familyIds.length) return;
      await db
        .insert(schema.worldMaterialFamilies)
        .values(familyIds.map((familyId) => ({ worldId, familyId, enabled })))
        .onConflictDoUpdate({
          target: [schema.worldMaterialFamilies.worldId, schema.worldMaterialFamilies.familyId],
          set: { enabled, updatedAt: sql`now()` },
        });
    },
  };
}

/** Load per-world toggle rows for the runtime endpoint (no service object). */
export async function loadWorldMaterialToggles(
  db: Db,
  worldId: string,
): Promise<MaterialToggleRow[]> {
  return db
    .select({
      familyId: schema.worldMaterialFamilies.familyId,
      enabled: schema.worldMaterialFamilies.enabled,
    })
    .from(schema.worldMaterialFamilies)
    .where(eq(schema.worldMaterialFamilies.worldId, worldId));
}

export interface MaterialToggleForm {
  worldId?: unknown;
  familyId?: unknown;
  enabled?: unknown;
}

export interface MaterialBulkForm {
  worldId?: unknown;
  ids?: unknown;
  enabled?: unknown;
}

export interface NormalizedMaterialToggle {
  worldId: string;
  familyId: string;
  enabled: boolean;
}

export interface NormalizedMaterialBulk {
  worldId: string;
  familyIds: string[];
  enabled: boolean;
}

/** Scalars read last-wins through formValue (the manager parser may hand back
 * arrays for repeated keys); enabled is an explicit "true"/"false" so an
 * absent or mangled value fails closed to disable-nothing ("false"-only
 * writes still record an explicit state, never an implicit default). */
export function normalizeMaterialToggleForm(body: MaterialToggleForm): NormalizedMaterialToggle {
  return {
    worldId: formValue(body.worldId)?.trim() || "",
    familyId: formValue(body.familyId)?.trim() || "",
    enabled: formValue(body.enabled) === "true",
  };
}

const MAX_BULK_FAMILY_IDS = 100;

/** Repeated `ids` keys survive the manager parser as an array (a single
 * checked box arrives as a plain string) — normalize both shapes, dedupe,
 * and cap defensively above the catalog size. */
export function normalizeMaterialBulkForm(body: MaterialBulkForm): NormalizedMaterialBulk | null {
  const raw = Array.isArray(body.ids) ? body.ids : body.ids === undefined ? [] : [body.ids];
  const familyIds = [
    ...new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0)),
  ];
  if (familyIds.length > MAX_BULK_FAMILY_IDS) return null;
  return {
    worldId: formValue(body.worldId)?.trim() || "",
    familyIds,
    enabled: formValue(body.enabled) === "true",
  };
}
