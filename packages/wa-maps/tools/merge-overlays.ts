/**
 * Overlay merge for the deploy fetch-merge-reship (Map Manager). Every
 * deploy re-ships each room's `.wam`, and the compiler emits `entities: {}`, so
 * without this the deploy WIPES all staff in-game edits. Per the room's
 * `overlayPolicy` (regenerate | merge | frozen) this splices the served overlay's
 * staff-owned parts back into the freshly-built WAM.
 *
 * BASE ON THE COMPILER WAM, not the served one: the compiled WAM carries the fresh
 * `mapUrl` (with the `?v=<buildId>` that deploy.ts verifies) and the current areas —
 * basing on the served file would re-ship a stale buildId. We only splice the
 * served STAFF-OWNED parts back in: `entities` (props), their trusted staff-placement
 * provenance, and any staff-added areas (an area whose id is NOT one of the
 * compiler's deterministic UUIDs).
 *
 * Deliberately in tools/ (out of the compiler-fingerprint closure) — this is a
 * deploy post-processing step, not compiler output, so it never changes the
 * fingerprint. Pure + version-agnostic: it preserves unknown fields via spread.
 */

export type OverlayPolicy = "regenerate" | "merge" | "frozen";

export interface OverlayArea {
  id: string;
  name?: string;
  properties?: OverlayAreaProperty[];
  [key: string]: unknown;
}
export interface OverlayAreaProperty {
  type?: string;
  ownerId?: string | null;
  [key: string]: unknown;
}
export interface OverlayCollection {
  url?: string;
  [key: string]: unknown;
}
export interface OverlayWam {
  version?: string;
  mapUrl?: string;
  entities?: Record<string, unknown>;
  areas?: OverlayArea[];
  entityCollections?: OverlayCollection[];
  vendor?: unknown;
  metadata?: unknown;
  [key: string]: unknown;
}

/**
 * A collection's identity is its PATH, not its full href. Origin is
 * environment-derived state, not staff state: after a domain change the served
 * entries differ from the compiled ones by origin alone, and a full-href dedup
 * keeps both — shipping every merge-policy room six collections where three
 * point at the retired origin. `releaseEntityCollections` then rejects the
 * bundle at publish time, which is correct and is what caught this, but it
 * costs a whole prepare cycle.
 *
 * Non-parsing URLs are skipped rather than thrown on, exactly as non-string
 * ones already are: `releaseEntityCollections` is the validating authority and
 * stays the single place that rejects malformed input.
 */
function collectionPath(collection: OverlayCollection): string | null {
  if (typeof collection.url !== "string") return null;
  try {
    return new URL(collection.url).pathname;
  } catch {
    return null;
  }
}

/** Union entity collections by PATH: the compiler's, plus any served-only ones
 * (staff custom uploads), so preserved staff entities never lose the collection
 * they reference — while a compiler-known collection always keeps the
 * compiler's origin. */
function unionCollections(
  compiled: OverlayCollection[],
  served: OverlayCollection[],
): OverlayCollection[] {
  const seen = new Set(compiled.map(collectionPath).filter((p): p is string => p !== null));
  return [
    ...compiled,
    ...served.filter((c) => {
      const path = collectionPath(c);
      return path !== null && !seen.has(path);
    }),
  ];
}

/**
 * Is this area id one the COMPILER authored? Compiler areas are deterministic
 * UUIDv5 (deterministicUuid in wam.ts forces the version nibble to 5); the game's
 * in-game editor generates v4 area ids. This UUID-VERSION check is the authorship
 * signal — classifying by set-difference against only the CURRENT build would keep a
 * REMOVED compiler area (its v5 id gone from the current set but still in the served
 * WAM) as a phantom "staff" area, and a RENAMED area would duplicate (new v5 emitted +
 * old v5 lingering). The version nibble is stable across builds regardless of renames.
 */
function isCompilerAreaId(id: unknown): boolean {
  return (
    typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  );
}

function personalAreaProperty(area: OverlayArea | undefined): OverlayAreaProperty | undefined {
  return area?.properties?.find((property) => property.type === "personalAreaPropertyData");
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const STAFF_PLACEMENT_PROVENANCE_ERROR = "Staff placement provenance is malformed; write denied";

/**
 * `vendor.manytowns.staffPlacedEntityIds` is runtime state written by the patched
 * map-storage command handler. It must travel with the served entities through a
 * merge release, while every other vendor field remains compiler-owned. Mirror
 * map-storage's fail-closed shape checks so a release cannot silently launder
 * malformed provenance into an empty, player-counted set.
 */
function servedStaffPlacedEntityIds(servedVendor: unknown): string[] | undefined {
  if (servedVendor === undefined) return undefined;
  const vendor = objectRecord(servedVendor);
  if (!vendor) throw new Error(STAFF_PLACEMENT_PROVENANCE_ERROR);

  const manytownsValue = vendor.manytowns;
  if (manytownsValue === undefined) return undefined;
  const manytowns = objectRecord(manytownsValue);
  if (!manytowns) throw new Error(STAFF_PLACEMENT_PROVENANCE_ERROR);

  const value = manytowns.staffPlacedEntityIds;
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(STAFF_PLACEMENT_PROVENANCE_ERROR);

  const entityIds = new Set<string>();
  for (const entityId of value) {
    if (typeof entityId !== "string" || entityId === "" || entityIds.has(entityId)) {
      throw new Error(STAFF_PLACEMENT_PROVENANCE_ERROR);
    }
    entityIds.add(entityId);
  }
  return [...entityIds].sort();
}

function mergedVendorWithServedStaffProvenance(
  compiledVendor: unknown,
  servedVendor: unknown,
): unknown {
  const staffPlacedEntityIds = servedStaffPlacedEntityIds(servedVendor);
  if (staffPlacedEntityIds === undefined) return compiledVendor;

  const compiled = compiledVendor === undefined ? {} : objectRecord(compiledVendor);
  if (!compiled) throw new Error(STAFF_PLACEMENT_PROVENANCE_ERROR);
  const compiledManytownsValue = compiled.manytowns;
  const compiledManytowns =
    compiledManytownsValue === undefined ? {} : objectRecord(compiledManytownsValue);
  if (!compiledManytowns) throw new Error(STAFF_PLACEMENT_PROVENANCE_ERROR);

  return {
    ...compiled,
    manytowns: {
      ...compiledManytowns,
      staffPlacedEntityIds,
    },
  };
}

/**
 * Frozen rooms remain staff-owned except for durable plot classification. The
 * release reconciler consumes `vendor.manytowns.plotType` from the final archive,
 * so a stale or editor-injected served marker must never override compiler
 * intent. Preserve every other served vendor field and copy (or remove) only
 * that one compiler-owned property.
 */
function frozenVendorWithCompilerPlotType(compiledVendor: unknown, servedVendor: unknown): unknown {
  const compiledManytowns = objectRecord(objectRecord(compiledVendor)?.manytowns);
  const hasCompiledPlotType =
    compiledManytowns !== undefined && Object.hasOwn(compiledManytowns, "plotType");
  const servedRecord = objectRecord(servedVendor);
  const servedManytowns = objectRecord(servedRecord?.manytowns);

  if (!servedRecord) {
    return hasCompiledPlotType
      ? { manytowns: { plotType: compiledManytowns!.plotType } }
      : servedVendor;
  }
  if (!servedManytowns) {
    return hasCompiledPlotType
      ? { ...servedRecord, manytowns: { plotType: compiledManytowns!.plotType } }
      : servedVendor;
  }

  const manytowns = { ...servedManytowns };
  if (hasCompiledPlotType) {
    manytowns.plotType = compiledManytowns!.plotType;
  } else {
    delete manytowns.plotType;
  }
  return { ...servedRecord, manytowns };
}

/** Name-derived v5 ids do not encode geometry, so compare the compiler-owned
 * rectangle explicitly. A moved or resized unit deliberately releases its claim. */
export function sameAreaGeometry(left: OverlayArea, right: OverlayArea): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

/**
 * Compiler-authored personal areas keep their current shape and behavior, but their
 * claim owner is runtime state. Carry only that one field from the exact same served
 * area id. An old compiler area absent from the new build is never considered here,
 * so a renamed or removed unit cannot be resurrected.
 */
function preservePersonalAreaOwners(
  compiledAreas: readonly OverlayArea[],
  servedAreas: readonly OverlayArea[],
): OverlayArea[] {
  const servedById = new Map(servedAreas.map((area) => [area.id, area]));
  return compiledAreas.map((compiledArea) => {
    const compiledPersonalArea = personalAreaProperty(compiledArea);
    if (!compiledPersonalArea) return compiledArea;
    const servedArea = servedById.get(compiledArea.id);
    if (!servedArea || !sameAreaGeometry(compiledArea, servedArea)) return compiledArea;
    const servedOwnerId = personalAreaProperty(servedArea)?.ownerId;
    if (typeof servedOwnerId !== "string") return compiledArea;
    return {
      ...compiledArea,
      properties: compiledArea.properties!.map((property) =>
        property.type === "personalAreaPropertyData"
          ? { ...property, ownerId: servedOwnerId }
          : property,
      ),
    };
  });
}

export interface MergeOverlayOptions {
  /**
   * Name of a compiler-owned area that staff placements are measured from. When
   * the room is rebuilt at a new size and that area keeps its size but moves,
   * served entities and staff-added areas move with it. A second release finds
   * the served area already in place and moves nothing.
   */
  reanchorOnArea?: string;
  /**
   * Served entities to leave out of the merged room: staff placements the
   * owner has retired because the compiler now builds that spot. Named by id,
   * so anything placed there later is kept.
   */
  dropEntityIds?: readonly string[];
  /**
   * Served entities to shift because the compiler moved what they hang on. A
   * move applies only while the entity still stands at `from`, so a second
   * release, or an owner who has since moved it, changes nothing.
   */
  moveEntities?: readonly EntityMove[];
}

export interface EntityMove {
  id: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

function withoutRetired(vendor: unknown, retired: ReadonlySet<string>): unknown {
  const record = objectRecord(vendor);
  const manytowns = record ? objectRecord(record.manytowns) : undefined;
  if (!record || !manytowns || !Array.isArray(manytowns.staffPlacedEntityIds)) return vendor;
  return {
    ...record,
    manytowns: {
      ...manytowns,
      staffPlacedEntityIds: manytowns.staffPlacedEntityIds.filter((id) => !retired.has(id)),
    },
  };
}

function reanchorDelta(
  compiledAreas: readonly OverlayArea[],
  servedAreas: readonly OverlayArea[],
  name: string | undefined,
): { dx: number; dy: number } | null {
  if (name === undefined) return null;
  const compiled = compiledAreas.filter((area) => area.name === name);
  if (compiled.length !== 1) return null;
  const anchor = compiled[0]!;
  const served = servedAreas.find((area) => area.id === anchor.id);
  if (!served) return null;
  const numbers = [anchor.x, anchor.y, served.x, served.y];
  if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  if (anchor.width !== served.width || anchor.height !== served.height) return null;
  const dx = (anchor.x as number) - (served.x as number);
  const dy = (anchor.y as number) - (served.y as number);
  return dx === 0 && dy === 0 ? null : { dx, dy };
}

function moved<T>(value: T, delta: { dx: number; dy: number }): T {
  const record = objectRecord(value);
  if (!record || typeof record.x !== "number" || typeof record.y !== "number") return value;
  return { ...record, x: record.x + delta.dx, y: record.y + delta.dy } as T;
}

/**
 * Produce the WAM to ship for a room, given the freshly-compiled WAM and the
 * currently-served WAM (null when the room has never been deployed / can't be
 * fetched — caller decides whether that's allowed for merge/frozen).
 */
export function mergeOverlay(
  compiled: OverlayWam,
  served: OverlayWam | null,
  policy: OverlayPolicy,
  options: MergeOverlayOptions = {},
): OverlayWam {
  // regenerate — and any room with nothing served yet — ships the fresh compiler
  // WAM verbatim. Any prior overlay is intentionally discarded.
  if (policy === "regenerate" || served === null) return compiled;

  if (policy === "frozen") {
    // Staff own the whole overlay: keep every served entity/area/collection/vendor,
    // refresh the compiler-owned base linkage and plot classification so the
    // room points at the fresh .tmj and archive reconciliation cannot inherit a
    // stale/editor-injected claim type.
    const frozen = {
      ...served,
      ...(compiled.version !== undefined ? { version: compiled.version } : {}),
      ...(compiled.mapUrl !== undefined ? { mapUrl: compiled.mapUrl } : {}),
      // Spreading `served` wholesale keeps its collections entirely, so after a
      // domain change a frozen room carries ONLY stale origins and hits the same
      // publish guard. Latent today (no frozen rooms exist), same defect, so it
      // lands here rather than waiting to be rediscovered: compiler-known paths
      // take the compiler's origin, staff-only packs are untouched.
      ...(compiled.entityCollections !== undefined || served.entityCollections !== undefined
        ? {
            entityCollections: unionCollections(
              compiled.entityCollections ?? [],
              served.entityCollections ?? [],
            ),
          }
        : {}),
    };
    const vendor = frozenVendorWithCompilerPlotType(compiled.vendor, served.vendor);
    if (vendor === undefined) delete frozen.vendor;
    else frozen.vendor = vendor;
    return frozen;
  }

  // merge — compiler owns areas, base linkage, and ordinary vendor metadata;
  // preserve the served WAM's entities, their validated staff-placement provenance,
  // and STAFF-added areas. Staff areas are identified by UUID version (editor = v4),
  // NOT by absence from the current build — so removed/renamed compiler areas (v5)
  // are correctly dropped instead of lingering as phantom or duplicate areas.
  const servedAreas = served.areas ?? [];
  const delta = reanchorDelta(compiled.areas ?? [], servedAreas, options.reanchorOnArea);
  const staffAreas = servedAreas
    .filter((a) => !isCompilerAreaId(a.id))
    .map((area) => (delta ? moved(area, delta) : area));
  const retired = new Set(options.dropEntityIds ?? []);
  const servedEntities = Object.fromEntries(
    Object.entries(served.entities ?? {}).filter(([id]) => !retired.has(id)),
  );
  const reanchored = delta
    ? Object.fromEntries(
        Object.entries(servedEntities).map(([id, entity]) => [id, moved(entity, delta)]),
      )
    : servedEntities;
  const moves = new Map((options.moveEntities ?? []).map((move) => [move.id, move]));
  const entities = Object.fromEntries(
    Object.entries(reanchored).map(([id, entity]) => {
      const move = moves.get(id);
      const at = objectRecord(entity);
      if (!move || !at || at.x !== move.from.x || at.y !== move.from.y) return [id, entity];
      return [id, moved(entity, { dx: move.to.x - move.from.x, dy: move.to.y - move.from.y })];
    }),
  );
  const compiledAreas = preservePersonalAreaOwners(compiled.areas ?? [], servedAreas);
  const vendor = withoutRetired(
    mergedVendorWithServedStaffProvenance(compiled.vendor, served.vendor),
    retired,
  );
  return {
    ...compiled,
    entities,
    areas: [...compiledAreas, ...staffAreas],
    entityCollections: unionCollections(
      compiled.entityCollections ?? [],
      served.entityCollections ?? [],
    ),
    ...(vendor === undefined ? {} : { vendor }),
  };
}
