/**
 * backupServedOverlays — the pre-deploy WAM snapshot (Map Manager). Injected
 * fetch + a temp backup root; no live map-storage.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backupServedOverlays } from "../tools/backup-served-overlays.ts";

let root: string;
const INVENTORY = {
  version: "abc",
  maps: {
    "maps/demo/mainstreet.wam": { mapUrl: "./x.tmj" },
    "maps/interiors/shelter.wam": { mapUrl: "./y.tmj" },
  },
};

/** fetch stub: /maps → inventory; a .wam path → its (path-tagged) body. */
function stubFetch(
  overrides: Record<string, { status: number; body?: string }> = {},
): typeof fetch {
  return (async (url: string) => {
    const u = String(url);
    if (u.endsWith("/maps")) return new Response(JSON.stringify(INVENTORY), { status: 200 });
    const path = u.replace(/^.*:3000\//, "");
    if (overrides[path]) {
      const o = overrides[path]!;
      return new Response(o.body ?? "err", { status: o.status });
    }
    return new Response(`WAM ${path}`, { status: 200 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  root = mkdtemp();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function mkdtemp() {
  const d = join(tmpdir(), `p2-backup-${Math.random().toString(36).slice(2)}`);
  mkdirSync(d, { recursive: true });
  return d;
}

describe("backupServedOverlays", () => {
  it("archives every served WAM under a timestamped snapshot dir", async () => {
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      backupRoot: root,
      timestamp: "2026-07-14T00-00-00Z",
      fetchImpl: stubFetch(),
    });
    expect(res.backedUp).toBe(2);
    expect(res.failed).toEqual([]);
    expect(res.inventoryPaths).toEqual(["maps/demo/mainstreet.wam", "maps/interiors/shelter.wam"]);
    expect(res.snapshotBytes.get("maps/demo/mainstreet.wam")?.toString("utf8")).toBe(
      "WAM maps/demo/mainstreet.wam",
    );
    expect(readFileSync(join(res.snapshotDir, "maps/demo/mainstreet.wam"), "utf8")).toBe(
      "WAM maps/demo/mainstreet.wam",
    );
    expect(existsSync(join(res.snapshotDir, "maps/interiors/shelter.wam"))).toBe(true);
  });

  it("FAILS CLOSED (throws) when the inventory itself is unreachable", async () => {
    const badInv = (async (url: string) =>
      String(url).endsWith("/maps")
        ? new Response("down", { status: 502 })
        : new Response("x", { status: 200 })) as unknown as typeof fetch;
    await expect(
      backupServedOverlays({
        mapStorageUrl: "http://map-storage:3000",
        backupRoot: root,
        timestamp: "t",
        fetchImpl: badInv,
      }),
    ).rejects.toThrow(/ABORTED.*GET \/maps.*502/);
  });

  it("FAILS CLOSED when map-storage redirects the inventory", async () => {
    const response = new Response(JSON.stringify(INVENTORY), { status: 200 });
    Object.defineProperties(response, {
      redirected: { value: true },
      url: { value: "http://other:3000/maps" },
    });
    const redirected = vi.fn(async () => response) as unknown as typeof fetch;
    await expect(
      backupServedOverlays({
        mapStorageUrl: "http://map-storage:3000",
        backupRoot: root,
        timestamp: "t",
        fetchImpl: redirected,
      }),
    ).rejects.toThrow(/GET \/maps redirected/);
    expect(vi.mocked(redirected).mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("records a per-WAM fetch failure without aborting the whole backup", async () => {
    mkdirSync(join(root, "2026-01-01T00-00-00Z"), { recursive: true });
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      backupRoot: root,
      timestamp: "t",
      keep: 1,
      fetchImpl: stubFetch({ "maps/interiors/shelter.wam": { status: 500 } }),
    });
    expect(res.backedUp).toBe(1); // mainstreet only
    expect(res.failed).toEqual(["maps/interiors/shelter.wam (HTTP 500)"]);
    expect(res.pruned).toEqual([]);
    expect(existsSync(join(res.snapshotDir, "INCOMPLETE"))).toBe(true);
    expect(existsSync(join(root, "2026-01-01T00-00-00Z"))).toBe(true);
  });

  it("refuses to reuse a snapshot id", async () => {
    mkdirSync(join(root, "already-used"), { recursive: true });
    await expect(
      backupServedOverlays({
        mapStorageUrl: "http://map-storage:3000",
        backupRoot: root,
        timestamp: "already-used",
        fetchImpl: stubFetch(),
      }),
    ).rejects.toThrow(/snapshot id already exists/);
  });

  it("prunes old snapshots beyond `keep`, never the current one", async () => {
    for (const t of ["2026-01-01T00-00-00Z", "2026-02-01T00-00-00Z"]) {
      mkdirSync(join(root, t), { recursive: true });
    }
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      backupRoot: root,
      timestamp: "2026-03-01T00-00-00Z",
      keep: 2, // keep newest 2 of the 3 total
      fetchImpl: stubFetch(),
    });
    expect(res.pruned).toEqual(["2026-01-01T00-00-00Z"]); // oldest pruned
    const remaining = readdirSync(root).sort();
    expect(remaining).toEqual(["2026-02-01T00-00-00Z", "2026-03-01T00-00-00Z"]);
  });

  it("does not count an incomplete directory against complete-snapshot retention", async () => {
    for (const t of ["2026-01-01T00-00-00Z", "2026-02-01T00-00-00Z"]) {
      mkdirSync(join(root, t), { recursive: true });
    }
    mkdirSync(join(root, "2026-02-15T00-00-00Z"), { recursive: true });
    writeFileSync(join(root, "2026-02-15T00-00-00Z", "INCOMPLETE"), "partial\n");
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      backupRoot: root,
      timestamp: "2026-03-01T00-00-00Z",
      keep: 2,
      fetchImpl: stubFetch(),
    });
    expect(res.pruned).toEqual(["2026-01-01T00-00-00Z"]);
    expect(existsSync(join(root, "2026-02-15T00-00-00Z", "INCOMPLETE"))).toBe(true);
  });

  it("FAILS CLOSED on a 200 with the wrong inventory shape (no silent 0-file backup)", async () => {
    const wrongShape = (async (url: string) =>
      String(url).endsWith("/maps")
        ? new Response(JSON.stringify({ success: false }), { status: 200 }) // no `maps`
        : new Response("x", { status: 200 })) as unknown as typeof fetch;
    await expect(
      backupServedOverlays({
        mapStorageUrl: "http://map-storage:3000",
        backupRoot: root,
        timestamp: "t",
        fetchImpl: wrongShape,
      }),
    ).rejects.toThrow(/unexpected shape/);
  });

  it("a legitimately-empty inventory backs up 0 and prunes NOTHING (no recovery erosion)", async () => {
    mkdirSync(join(root, "2026-01-01T00-00-00Z"), { recursive: true });
    const emptyInv = (async (url: string) =>
      String(url).endsWith("/maps")
        ? new Response(JSON.stringify({ maps: {} }), { status: 200 }) // valid but empty
        : new Response("x", { status: 200 })) as unknown as typeof fetch;
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      backupRoot: root,
      timestamp: "2026-03-01T00-00-00Z",
      keep: 0, // would prune everything IF prune ran
      fetchImpl: emptyInv,
    });
    expect(res.backedUp).toBe(0);
    expect(res.pruned).toEqual([]); // skipped because backedUp===0
    expect(existsSync(join(root, "2026-01-01T00-00-00Z"))).toBe(true); // old snapshot preserved
    expect(existsSync(join(res.snapshotDir, "INCOMPLETE"))).toBe(true); // future retention skips it
  });

  it("skips an unsafe inventory key that would escape the snapshot dir (never writes it)", async () => {
    const evil = (async (url: string) =>
      String(url).endsWith("/maps")
        ? new Response(JSON.stringify({ maps: { "../../evil.wam": {}, "maps/ok.wam": {} } }), {
            status: 200,
          })
        : new Response("x", { status: 200 })) as unknown as typeof fetch;
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      backupRoot: root,
      timestamp: "t",
      fetchImpl: evil,
    });
    expect(res.failed).toContain("../../evil.wam (unsafe path, skipped)");
    expect(res.backedUp).toBe(1); // only maps/ok.wam
  });

  /**
   * map-storage's inventory lists every namespace it holds. Production carried 15
   * orphaned WAMs under `maps-cache-smoke/` from a retired smoke test, and pulling
   * them into the release's predecessor set aborted preparation on a non-canonical
   * path. A release governs exactly one namespace.
   */
  const MIXED = {
    version: "abc",
    maps: {
      "maps/demo/mainstreet.wam": { mapUrl: "./x.tmj" },
      "maps-cache-smoke/zoo/terrain.wam": { mapUrl: "./z.tmj" },
    },
  };
  const mixedFetch = (async (url: string) =>
    String(url).endsWith("/maps")
      ? new Response(JSON.stringify(MIXED), { status: 200 })
      : new Response("x", { status: 200 })) as unknown as typeof fetch;

  it("captures only the requested namespace, ignoring foreign served namespaces", async () => {
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      namespace: "maps",
      backupRoot: root,
      timestamp: "t-scoped",
      fetchImpl: mixedFetch,
    });
    expect(res.inventoryPaths).toEqual(["maps/demo/mainstreet.wam"]);
    expect(res.backedUp).toBe(1);
    expect(res.failed).toEqual([]);
  });

  it("captures every namespace when none is requested", async () => {
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      backupRoot: root,
      timestamp: "t-unscoped",
      fetchImpl: mixedFetch,
    });
    expect(res.inventoryPaths).toHaveLength(2);
    expect(res.backedUp).toBe(2);
  });

  it("does not treat a namespace as a bare string prefix", async () => {
    const res = await backupServedOverlays({
      mapStorageUrl: "http://map-storage:3000",
      namespace: "maps",
      backupRoot: root,
      timestamp: "t-prefix",
      fetchImpl: mixedFetch,
    });
    expect(res.inventoryPaths).not.toContain("maps-cache-smoke/zoo/terrain.wam");
  });
});
