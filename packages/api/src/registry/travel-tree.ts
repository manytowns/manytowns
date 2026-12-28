import { and, eq, isNull, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import { pathsBehindDoors } from "../doors.ts";
import { loadHostedGame, openModulesFor } from "../game-host.ts";
import { mapStorageRoomUrl, moduleDoorOf, moduleDoorPath } from "../world-registry.ts";
import { roomStoragePathFromUrl } from "./room-path.ts";

/**
 * The player-facing TRAVEL PICKER tree (Map Manager, player picker). A separate
 * consumer from the frozen `roomsFromSameWorldDb` (db-registry.ts) — do NOT reuse
 * that: it is a flat, location-aware list proven byte-equal to the golden oracle,
 * with the wrong shape and filter for a hub-first picker. This tree is grouped
 * hubs -> entry rooms, and it is NOT in the compiler-fingerprint closure.
 *
 * The model (owner-decided): the picker is HUB-FIRST and fails CLOSED. A room is a
 * player-pickable travel target only when it is flagged `isEntry` — the flag
 * defaults false, so a forgotten flag hides a room rather than exposing it. A hub
 * may carry MULTIPLE entry rooms (multi-gate settlements). Staff additionally get
 * the full tree (every room, including non-entry, staff-visibility, and the hubless
 * module rooms) so QA can reach rooms players cannot.
 *
 * SECURITY: `staffView` MUST be derived by the caller from the VERIFIED room token
 * (player.isStaff || player.isGm), while `isStaff` is the player's actual staff bit.
 * Global GMs keep the ordinary-room diagnostic view but get only personally admitted
 * modules. Neither permission may come from a client query param. The picker is
 * discovery only; arrival-time confidentiality remains separately enforced.
 */

export interface TravelRoom {
  name: string;
  description: string;
  /** "/~/maps/*.wam" — the exact form WA.nav.goToRoom(url) navigates to in-place. */
  roomUrl: string;
  path: string;
  isEntry: boolean;
  visibility: "public" | "staff";
  source: string;
  isCurrent: boolean;
}

export interface TravelHub {
  slug: string;
  name: string;
  description: string;
  visibility: "public" | "staff";
  /** Player-facing travel targets: the hub's entry rooms (1..N — multi-gate). */
  entries: TravelRoom[];
  /** Staff-only full enumeration of every room in the hub; [] for players. */
  rooms: TravelRoom[];
}

export interface TravelTree {
  /** The default world's display name, or null when no default world exists. */
  world: string | null;
  /** The map path the caller is currently in ("maps/*.wam"), for "you are here". */
  currentPath: string | null;
  staffView: boolean;
  /** True when `modules` is gate-filtered for this player, including global GMs. */
  personalModules: boolean;
  hubs: TravelHub[];
  /** Actual staff: every hubless room. Others: only module gates they may enter. */
  modules: TravelRoom[];
}

type Row = {
  roomPath: string;
  roomName: string;
  roomDescription: string;
  roomVis: "public" | "staff";
  isEntry: boolean;
  isListed: boolean;
  sortOrder: number;
  source: string;
  hubSlug: string | null;
  hubName: string | null;
  hubDescription: string | null;
  hubVis: "public" | "staff" | null;
  hubSort: number | null;
};

export async function worldTreeForPlayer(
  db: Db,
  args: {
    staffView: boolean;
    /** Actual verified staff bit; distinct from the global-GM ordinary diagnostic view. */
    isStaff: boolean;
    /** Verified player id. Required to discover gated modules in a non-staff view. */
    playerId?: string;
    currentRoomUrl?: string;
    config: Pick<ApiConfig, "playUrl" | "publicMapStorageUrl">;
  },
): Promise<TravelTree> {
  const { staffView } = args;
  const personalModules = !args.isStaff;
  const currentPath = roomStoragePathFromUrl(args.currentRoomUrl, args.config) ?? null;

  const world = await db.query.worlds.findFirst({
    where: and(eq(schema.worlds.isDefault, true), isNull(schema.worlds.retiredAt)),
  });
  if (!world) {
    return { world: null, currentPath, staffView, personalModules, hubs: [], modules: [] };
  }

  // The schedule says who may enter a module room now, so the picker asks the same
  // thing the arrival gate does and lists only the rooms that would let them in.
  const admittedModules = new Map<
    string,
    { path: string; name: string; description: string | null }
  >();
  if (personalModules && args.playerId) {
    const now = new Date();
    for (const item of openModulesFor(await loadHostedGame(db, now), args.playerId, now)) {
      const path = moduleDoorPath(item.door!);
      admittedModules.set(path, { path, name: item.name, description: item.row.description });
    }
  }

  // LEFT JOIN hubs (not the frozen sibling's innerJoin) so hubless module
  // module rooms survive into the staff view. Sort/filter/project in JS.
  const rows: Row[] = await db
    .select({
      roomPath: schema.rooms.path,
      roomName: schema.rooms.name,
      roomDescription: schema.rooms.description,
      roomVis: schema.rooms.visibility,
      isEntry: schema.rooms.isEntry,
      isListed: schema.rooms.isListed,
      sortOrder: schema.rooms.sortOrder,
      source: schema.rooms.source,
      hubSlug: schema.hubs.slug,
      hubName: schema.hubs.name,
      hubDescription: schema.hubs.description,
      hubVis: schema.hubs.visibility,
      hubSort: schema.hubs.sortOrder,
    })
    .from(schema.rooms)
    .leftJoin(
      schema.hubs,
      and(eq(schema.hubs.id, schema.rooms.hubId), isNull(schema.hubs.retiredAt)),
    )
    .where(and(eq(schema.rooms.worldId, world.id), isNull(schema.rooms.retiredAt)));

  // Naming a room behind a locked door would give it away.
  const behindDoors = staffView ? new Set<string>() : await pathsBehindDoors(db);

  const toRoom = (r: Row): TravelRoom => ({
    name: r.roomName,
    description: r.roomDescription,
    path: r.roomPath,
    roomUrl: mapStorageRoomUrl(r.roomPath),
    isEntry: r.isEntry,
    visibility: r.roomVis,
    source: r.source,
    isCurrent: r.roomPath === currentPath,
  });
  const cmp = (a: Row, b: Row) => a.sortOrder - b.sortOrder || a.roomName.localeCompare(b.roomName);

  const byHub = new Map<
    string,
    {
      slug: string;
      name: string;
      description: string;
      vis: "public" | "staff";
      sort: number;
      rooms: Row[];
    }
  >();
  const hubless: Row[] = [];
  for (const r of rows) {
    if (behindDoors.has(r.roomPath)) continue;
    if (personalModules && moduleDoorOf(r.roomPath)) continue;
    // Ordinary players share the arrival gate's compiler/staff source boundary.
    // Global GMs retain their ordinary diagnostic bypass; actual staff are untouched.
    if (personalModules && !staffView && r.source !== "compiler" && r.source !== "staff") {
      continue;
    }
    // A room whose hub is retired (LEFT JOIN yields null) or hubless falls here —
    // never shown to ordinary players, surfaced to actual staff in `modules`.
    if (r.hubSlug == null || r.hubVis == null) {
      hubless.push(r);
      continue;
    }
    let g = byHub.get(r.hubSlug);
    if (!g) {
      g = {
        slug: r.hubSlug,
        name: r.hubName!,
        description: r.hubDescription!,
        vis: r.hubVis,
        sort: r.hubSort ?? 0,
        rooms: [],
      };
      byHub.set(r.hubSlug, g);
    }
    g.rooms.push(r);
  }

  const hubs: TravelHub[] = [];
  for (const g of [...byHub.values()].sort(
    (a, b) => a.sort - b.sort || a.name.localeCompare(b.name),
  )) {
    // Players see PUBLIC hubs only; staff see every hub.
    if (!staffView && g.vis !== "public") continue;
    const sorted = [...g.rooms].sort(cmp);
    // Player entries: public + listed + entry. Staff entries: any entry room.
    const entries = sorted
      .filter((r) => r.isEntry && (staffView || (r.roomVis === "public" && r.isListed)))
      .map(toRoom);
    // A hub with nothing a player can travel to is omitted from the player view.
    if (!staffView && entries.length === 0) continue;
    hubs.push({
      slug: g.slug,
      name: g.name,
      description: g.description,
      visibility: g.vis,
      entries,
      rooms: staffView ? sorted.map(toRoom) : [],
    });
  }

  let modules: TravelRoom[] = [];
  if (args.isStaff) {
    // Preserve the legacy actual-staff diagnostic projection exactly. Do not union
    // module-table rows that have not been materialized into the registry.
    modules = [...hubless].sort(cmp).map(toRoom);
  } else {
    modules = [...admittedModules.values()]
      .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
      .map((mod) => ({
        name: mod.name,
        description: mod.description ?? "",
        path: mod.path,
        roomUrl: mapStorageRoomUrl(mod.path),
        isEntry: false,
        visibility: "staff",
        source: "module",
        isCurrent: mod.path === currentPath,
      }));
  }
  return { world: world.name, currentPath, staffView, personalModules, hubs, modules };
}
