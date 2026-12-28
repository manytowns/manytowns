export interface ServableMapMeta {
  mapUrl?: string;
  metadata?: { name?: string; description?: string };
}

export interface DbRoomInv {
  id: string;
  worldSlug: string;
  worldName: string;
  hubSlug: string | null;
  hubName: string | null;
  path: string;
  name: string;
  visibility: "public" | "staff";
  isEntry: boolean;
  isListed: boolean;
  editorVisible: boolean;
  sortOrder: number;
  source: "compiler" | "staff" | "module" | "claimed";
  retiredAt: Date | null;
  overlayPolicy: "merge" | "regenerate" | "frozen";
  hubVisibility: "public" | "staff" | null;
  hubRetiredAt: Date | null;
  worldRetiredAt: Date | null;
  worldIsDefault: boolean;
  /** The map on the Maps page this room is part of. */
  mapPlanId?: string | null;
  /** A door leads here, so players need to have opened one. */
  behindDoor: boolean;
}

/**
 * The player's-eye view of a registry row: the same conjunction the arrival
 * gate evaluates (registry/db-registry.ts roomAccessDecisionByPath), computed
 * for display so misconfigurations stop being silent. Module rooms are gated
 * by signups, not this conjunction — they report their own state instead of a
 * false "blocked".
 */
/**
 * Resolve the platform arrival URL (START_ROOM_URL, "/~/<registry path>") to
 * its registry path. Non-registry arrival URLs (the game starter-kit default)
 * resolve to null — no registry row can match, so no guardrail applies.
 */
export function arrivalRegistryPath(startRoomUrl: string): string | null {
  return startRoomUrl.startsWith("/~/") ? startRoomUrl.slice("/~/".length) : null;
}

export const ROOMS_BULK_MAX_IDS = 100;

export type RoomsBulkAction =
  "set-visibility-public" | "set-visibility-staff" | "set-listed" | "set-unlisted" | "retire";

export interface RoomsBulkSubmission {
  ids: string[];
  action: RoomsBulkAction;
  reason?: string;
}

const BULK_ACTIONS: readonly RoomsBulkAction[] = [
  "set-visibility-public",
  "set-visibility-staff",
  "set-listed",
  "set-unlisted",
  "retire",
];

/** The prop-assets bulk idiom (repeated `ids` checkbox keys survive the
 * manager form parser); retire requires one shared reason. Pure. */
export function parseRoomsBulkForm(form: {
  ids?: unknown;
  action?: unknown;
  reason?: unknown;
}): { ok: true; value: RoomsBulkSubmission } | { ok: false; error: string } {
  const raw = Array.isArray(form.ids) ? form.ids : form.ids !== undefined ? [form.ids] : [];
  const ids: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || !value.trim()) {
      return { ok: false, error: "The bulk selection contained an unusable room id." };
    }
    if (!ids.includes(value)) ids.push(value);
  }
  if (!ids.length) return { ok: false, error: "Select at least one room for a bulk action." };
  if (ids.length > ROOMS_BULK_MAX_IDS) {
    return { ok: false, error: `Select ${ROOMS_BULK_MAX_IDS} or fewer rooms per bulk action.` };
  }
  const action = BULK_ACTIONS.find((candidate) => candidate === form.action);
  if (!action) return { ok: false, error: "Choose a supported bulk action." };
  if (action === "retire") {
    const reason = typeof form.reason === "string" ? form.reason.trim() : "";
    if (!reason || reason.length > 1000) {
      return {
        ok: false,
        error: "A retirement reason is required (1000 characters or fewer) for bulk retire.",
      };
    }
    return { ok: true, value: { ids, action, reason } };
  }
  return { ok: true, value: { ids, action } };
}

export type Reachability =
  | { state: "reachable" }
  | { state: "module-gated" }
  | { state: "behind-door" }
  | { state: "blocked"; reason: string };

export function playerReachability(room: DbRoomInv): Reachability {
  if (room.source === "module") return { state: "module-gated" };
  if (room.retiredAt) return { state: "blocked", reason: "room retired" };
  if (room.behindDoor && !room.worldRetiredAt) return { state: "behind-door" };
  if (room.source !== "compiler" && room.source !== "staff")
    return { state: "blocked", reason: `source ${room.source}` };
  if (room.visibility !== "public") return { state: "blocked", reason: "room staff-gated" };
  if (room.worldRetiredAt) return { state: "blocked", reason: "world retired" };
  if (!room.worldIsDefault) return { state: "blocked", reason: "world not default" };
  if (!room.hubSlug) return { state: "blocked", reason: "no hub" };
  if (room.hubRetiredAt) return { state: "blocked", reason: "hub retired" };
  if (room.hubVisibility !== "public") return { state: "blocked", reason: "hub staff-gated" };
  return { state: "reachable" };
}

export type DriftStatus = "ok" | "registered-not-served" | "retired" | "built-not-registered";

export interface InventoryRow {
  path: string;
  status: DriftStatus;
  room?: DbRoomInv;
  servedName?: string;
  served: boolean;
}

/**
 * Cross-reference DB rooms with the servable-map keys. `served` is null when
 * map-storage was unreachable (we then can't assert drift, so nothing is flagged
 * registered-not-served / built-not-registered — only retired status shows).
 */
export function reconcile(
  dbRooms: DbRoomInv[],
  served: Map<string, ServableMapMeta> | null,
): InventoryRow[] {
  const rows: InventoryRow[] = [];
  const dbPaths = new Set<string>();
  for (const room of dbRooms) {
    dbPaths.add(room.path);
    const isServed = served ? served.has(room.path) : false;
    let status: DriftStatus;
    if (room.retiredAt) status = "retired";
    else if (served && !isServed) status = "registered-not-served";
    else status = "ok";
    rows.push({
      path: room.path,
      status,
      room,
      served: isServed,
      ...(served?.get(room.path)?.metadata?.name
        ? { servedName: served.get(room.path)!.metadata!.name }
        : {}),
    });
  }
  if (served) {
    for (const [path, meta] of served) {
      if (!dbPaths.has(path)) {
        rows.push({
          path,
          status: "built-not-registered",
          served: true,
          ...(meta.metadata?.name ? { servedName: meta.metadata.name } : {}),
        });
      }
    }
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

export interface RoomsInventoryFilter {
  q: string;
  status: DriftStatus | "";
  world: string;
  visibility: "" | "public" | "staff";
  source: "" | DbRoomInv["source"];
  policy: "" | DbRoomInv["overlayPolicy"];
  reach: "" | "reachable" | "blocked";
}

/** Server-side inventory filtering: case-insensitive substring on the room name
 * (or the served name, for unregistered maps) OR the path, plus drift status and
 * world slug. Orphan rows have no registry world, so a world filter excludes
 * them. Pure — unit-tested through the HTML route. */
export function filterInventory(
  rows: InventoryRow[],
  filter: RoomsInventoryFilter,
): InventoryRow[] {
  const q = filter.q.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.status && row.status !== filter.status) return false;
    if (filter.world && row.room?.worldSlug !== filter.world) return false;
    if (filter.visibility && row.room?.visibility !== filter.visibility) return false;
    if (filter.source && row.room?.source !== filter.source) return false;
    if (filter.policy && row.room?.overlayPolicy !== filter.policy) return false;
    if (filter.reach) {
      if (!row.room) return false;
      const reach = playerReachability(row.room);
      if (filter.reach === "reachable" && reach.state !== "reachable") return false;
      if (filter.reach === "blocked" && reach.state !== "blocked") return false;
    }
    if (!q) return true;
    const name = row.room?.name ?? row.servedName ?? "";
    return name.toLowerCase().includes(q) || row.path.toLowerCase().includes(q);
  });
}

export interface WorldGroup {
  slug: string;
  name: string;
  hubs: Array<{ name: string; rows: InventoryRow[] }>;
  noHub: InventoryRow[];
}

export interface GroupedInventory {
  worlds: WorldGroup[];
  orphans: InventoryRow[];
}

/** Group the flat inventory into worlds → hubs (+ a hubless bucket per world) for
 * the grouped view; orphan servable maps (no registry row) split out separately.
 * Rooms sort by sortOrder then path within a hub. Pure — unit-tested. */
export function groupInventory(rows: InventoryRow[]): GroupedInventory {
  const orphans: InventoryRow[] = [];
  const worlds = new Map<
    string,
    {
      slug: string;
      name: string;
      hubs: Map<string, { name: string; rows: InventoryRow[] }>;
      noHub: InventoryRow[];
    }
  >();
  for (const r of rows) {
    if (!r.room) {
      orphans.push(r);
      continue;
    }
    const room = r.room;
    let w = worlds.get(room.worldSlug);
    if (!w) {
      w = { slug: room.worldSlug, name: room.worldName, hubs: new Map(), noHub: [] };
      worlds.set(room.worldSlug, w);
    }
    if (room.hubSlug) {
      let h = w.hubs.get(room.hubSlug);
      if (!h) {
        h = { name: room.hubName ?? room.hubSlug, rows: [] };
        w.hubs.set(room.hubSlug, h);
      }
      h.rows.push(r);
    } else {
      w.noHub.push(r);
    }
  }
  const bySortThenPath = (a: InventoryRow, b: InventoryRow) =>
    a.room!.sortOrder - b.room!.sortOrder || a.path.localeCompare(b.path);
  // Order hubs by their lowest room sortOrder — reuses the sortOrder the seed
  // already encodes (Oldtown < Module Staging < … < Pipeline Lab) with no extra
  // column. Empty hubs sort last.
  const minSort = (rs: InventoryRow[]) =>
    rs.reduce((m, r) => Math.min(m, r.room!.sortOrder), Infinity);
  return {
    worlds: [...worlds.values()].map((w) => ({
      slug: w.slug,
      name: w.name,
      hubs: [...w.hubs.values()]
        .map((h) => ({ name: h.name, rows: [...h.rows].sort(bySortThenPath) }))
        .sort((a, b) => minSort(a.rows) - minSort(b.rows)),
      noHub: [...w.noHub].sort(bySortThenPath),
    })),
    orphans: orphans.sort((a, b) => a.path.localeCompare(b.path)),
  };
}
