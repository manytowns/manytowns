/**
 * Map Manager — pure reconciliation logic (no DB). Classifies each row as
 * served / no-map / unregistered / retired by cross-referencing the DB registry
 * against what map-storage serves.
 */
import { describe, expect, it } from "vitest";
import {
  filterInventory,
  groupInventory,
  playerReachability,
  reconcile,
  type DbRoomInv,
  type ServableMapMeta,
} from "../src/routes/manager.ts";

function room(overrides: Partial<DbRoomInv> & { path: string; name: string }): DbRoomInv {
  return {
    id: `id-${overrides.path}`,
    worldSlug: "test-dev",
    worldName: "Test / Dev",
    hubSlug: "oldtown",
    hubName: "Oldtown",
    visibility: "public",
    isEntry: false,
    isListed: true,
    editorVisible: true,
    sortOrder: 0,
    source: "compiler",
    retiredAt: null,
    overlayPolicy: "merge",
    hubVisibility: "public",
    hubRetiredAt: null,
    worldRetiredAt: null,
    worldIsDefault: true,
    behindDoor: false,
    ...overrides,
  };
}
const served = (entries: Record<string, string | undefined>): Map<string, ServableMapMeta> =>
  new Map(Object.entries(entries).map(([k, name]) => [k, name ? { metadata: { name } } : {}]));

describe("map manager — reconcile()", () => {
  it("marks a registered + servable room as ok, carrying the served name", () => {
    const rows = reconcile(
      [room({ path: "maps/a.wam", name: "A" })],
      served({ "maps/a.wam": "Served A" }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "ok", served: true, servedName: "Served A" });
  });

  it("flags a registry room with no servable map as registered-not-served", () => {
    const rows = reconcile(
      [room({ path: "maps/gone.wam", name: "Gone" })],
      served({ "maps/other.wam": "Other" }),
    );
    const gone = rows.find((r) => r.path === "maps/gone.wam");
    expect(gone?.status).toBe("registered-not-served");
    expect(gone?.served).toBe(false);
  });

  it("flags a servable map with no registry row as built-not-registered", () => {
    const rows = reconcile(
      [room({ path: "maps/a.wam", name: "A" })],
      served({ "maps/a.wam": "A", "maps/orphan.wam": "Orphan" }),
    );
    const orphan = rows.find((r) => r.path === "maps/orphan.wam");
    expect(orphan?.status).toBe("built-not-registered");
    expect(orphan?.room).toBeUndefined();
    expect(orphan?.servedName).toBe("Orphan");
  });

  it("retired beats served — a retired room is never 'ok' even if its map is served", () => {
    const rows = reconcile(
      [room({ path: "maps/r.wam", name: "R", retiredAt: new Date() })],
      served({ "maps/r.wam": "R" }),
    );
    expect(rows[0]?.status).toBe("retired");
  });

  it("when map-storage is unreachable (served=null): no drift is asserted, only retirement", () => {
    const rows = reconcile(
      [
        room({ path: "maps/a.wam", name: "A" }),
        room({ path: "maps/r.wam", name: "R", retiredAt: new Date() }),
      ],
      null,
    );
    expect(rows.find((r) => r.path === "maps/a.wam")?.status).toBe("ok");
    expect(rows.find((r) => r.path === "maps/r.wam")?.status).toBe("retired");
    // no built-not-registered rows can appear without a served list
    expect(rows.every((r) => r.status !== "built-not-registered")).toBe(true);
    expect(rows.every((r) => r.served === false)).toBe(true);
  });

  it("is sorted by path (stable, mixed registered + orphan)", () => {
    const rows = reconcile(
      [room({ path: "maps/z.wam", name: "Z" }), room({ path: "maps/a.wam", name: "A" })],
      served({ "maps/m.wam": "M" }),
    );
    expect(rows.map((r) => r.path)).toEqual(["maps/a.wam", "maps/m.wam", "maps/z.wam"]);
  });
});

describe("map manager — groupInventory()", () => {
  it("groups rooms by world → hub, buckets hubless rooms, splits orphans", () => {
    const rows = reconcile(
      [
        room({
          path: "maps/a.wam",
          name: "A",
          hubSlug: "oldtown",
          hubName: "Oldtown",
          sortOrder: 20,
        }),
        room({
          path: "maps/b.wam",
          name: "B",
          hubSlug: "oldtown",
          hubName: "Oldtown",
          sortOrder: 10,
        }),
        room({ path: "maps/z.wam", name: "Zoo", hubSlug: "zoo", hubName: "Zoo", sortOrder: 900 }),
        room({ path: "maps/gate.wam", name: "Gate", hubSlug: null, hubName: null, sortOrder: 0 }),
      ],
      served({ "maps/a.wam": "A", "maps/orphan.wam": "Orphan" }),
    );
    const { worlds, orphans } = groupInventory(rows);
    expect(worlds).toHaveLength(1);
    const w = worlds[0]!;
    expect(w.hubs.map((h) => h.name).sort()).toEqual(["Oldtown", "Zoo"]);
    expect(w.noHub.map((r) => r.path)).toEqual(["maps/gate.wam"]);
    expect(orphans.map((r) => r.path)).toEqual(["maps/orphan.wam"]);
    // rooms within a hub sort by sortOrder (B before A despite path order)
    const oldtown = w.hubs.find((h) => h.name === "Oldtown")!;
    expect(oldtown.rows.map((r) => r.path)).toEqual(["maps/b.wam", "maps/a.wam"]);
  });
});

describe("playerReachability — the arrival-gate conjunction, computed for display", () => {
  const base = { path: "maps/x.wam", name: "X" };
  it("mirrors roomAccessDecisionByPath: every clause failure names its reason", () => {
    expect(playerReachability(room(base))).toEqual({ state: "reachable" });
    expect(playerReachability(room({ ...base, source: "module" }))).toEqual({
      state: "module-gated",
    });
    expect(playerReachability(room({ ...base, retiredAt: new Date() }))).toEqual({
      state: "blocked",
      reason: "room retired",
    });
    expect(playerReachability(room({ ...base, source: "claimed" }))).toEqual({
      state: "blocked",
      reason: "source claimed",
    });
    expect(playerReachability(room({ ...base, visibility: "staff" }))).toEqual({
      state: "blocked",
      reason: "room staff-gated",
    });
    expect(playerReachability(room({ ...base, worldRetiredAt: new Date() }))).toEqual({
      state: "blocked",
      reason: "world retired",
    });
    expect(playerReachability(room({ ...base, worldIsDefault: false }))).toEqual({
      state: "blocked",
      reason: "world not default",
    });
    expect(playerReachability(room({ ...base, hubSlug: null, hubName: null }))).toEqual({
      state: "blocked",
      reason: "no hub",
    });
    expect(playerReachability(room({ ...base, hubRetiredAt: new Date() }))).toEqual({
      state: "blocked",
      reason: "hub retired",
    });
    expect(playerReachability(room({ ...base, hubVisibility: "staff" }))).toEqual({
      state: "blocked",
      reason: "hub staff-gated",
    });
  });

  it("drives the reach filter facet", () => {
    const rows = reconcile(
      [
        room({ id: "a", path: "maps/a.wam", name: "A" }),
        room({ id: "b", path: "maps/b.wam", name: "B", visibility: "staff" }),
      ],
      served({ "maps/a.wam": "A", "maps/b.wam": "B" }),
    );
    const none = { q: "", status: "", world: "", visibility: "", source: "", policy: "" } as const;
    expect(filterInventory(rows, { ...none, reach: "reachable" }).map((r) => r.path)).toEqual([
      "maps/a.wam",
    ]);
    expect(filterInventory(rows, { ...none, reach: "blocked" }).map((r) => r.path)).toEqual([
      "maps/b.wam",
    ]);
  });
});
