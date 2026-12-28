/**
 * Overlay snapshot/restore CLI (audit 3A): the pure summaries and the restore
 * round trip against a stubbed map-storage — dry-run performs no write; execute
 * performs exactly one root-path JSON-Patch replace with the bearer header.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatSummaryDelta,
  runOverlayRestore,
  summarizeOverlay,
} from "../tools/overlay-restore.ts";

const EDITOR_ID = "34321302-8ea7-4aa6-822d-f80000deab57";
const COMPILER_ID = "0a1c5903-f904-559f-8a75-c72eeca140b6";
const SNAPSHOT_WAM = {
  version: "1.0.0",
  mapUrl: "./millbrook.tmj",
  entities: { [EDITOR_ID]: { prefabRef: "chair" }, [COMPILER_ID]: { prefabRef: "door" } },
  areas: [{ id: COMPILER_ID, name: "plaza" }],
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "overlay-restore-"));
  process.env.WAM_BACKUP_DIR = root;
  process.env.MAP_STORAGE_URL = "http://map-storage:3000";
  process.env.MAP_STORAGE_AUTHENTICATION_TOKEN = "test-token";
  mkdirSync(join(root, "snap-1", "maps"), { recursive: true });
  writeFileSync(join(root, "snap-1", "maps", "millbrook.wam"), JSON.stringify(SNAPSHOT_WAM));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  delete process.env.WAM_BACKUP_DIR;
  delete process.env.MAP_STORAGE_URL;
  delete process.env.MAP_STORAGE_AUTHENTICATION_TOKEN;
});

describe("summarizeOverlay", () => {
  it("counts totals and editor-authored (v4) ids; null on garbage", () => {
    const summary = summarizeOverlay(Buffer.from(JSON.stringify(SNAPSHOT_WAM)));
    expect(summary).toMatchObject({ entities: 2, editorEntities: 1, areas: 1, editorAreas: 0 });
    expect(summarizeOverlay(Buffer.from("not json"))).toBeNull();
    expect(formatSummaryDelta(summary!, summary)).toContain("entities: snapshot 2 / served 2");
  });
});

describe("restore round trip", () => {
  it("dry-run reads but never writes; --execute PATCHes one root replace", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ ...SNAPSHOT_WAM, entities: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);

    const dry = await runOverlayRestore(
      ["restore", "--room", "maps/millbrook.wam", "--snapshot", "snap-1"],
      { fetchImpl, log },
    );
    expect(dry).toBe(0);
    expect(calls).toHaveLength(1); // the served GET only
    expect(calls[0]!.init?.method).toBeUndefined();
    expect(lines.join("\n")).toContain("DRY RUN");
    expect(lines.join("\n")).toContain("(+2 on restore)");

    calls.length = 0;
    const executed = await runOverlayRestore(
      ["restore", "--room", "maps/millbrook.wam", "--snapshot", "snap-1", "--execute"],
      { fetchImpl, log },
    );
    expect(executed).toBe(0);
    expect(calls).toHaveLength(2); // GET + PATCH
    const patch = calls[1]!;
    expect(patch.init?.method).toBe("PATCH");
    expect((patch.init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
    expect((patch.init?.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json-patch+json",
    );
    const body = JSON.parse(String(patch.init?.body)) as { op: string; path: string }[];
    // Per-top-level-key operations (the storage rejects a root "" path):
    // every snapshot key lands, nothing else.
    expect(body.map((operation) => operation.path).sort()).toEqual([
      "/areas",
      "/entities",
      "/mapUrl",
      "/version",
    ]);
    expect(body.every((operation) => operation.op === "replace")).toBe(true);
  });

  it("lists snapshots and their rooms", async () => {
    const lines: string[] = [];
    expect(await runOverlayRestore(["list"], { log: (l) => lines.push(l) })).toBe(0);
    expect(lines).toEqual(["snap-1"]);
    lines.length = 0;
    expect(await runOverlayRestore(["list", "snap-1"], { log: (l) => lines.push(l) })).toBe(0);
    expect(lines[0]).toContain("maps/millbrook.wam");
  });
});

it("refuses to restore a pruned room over PATCH", async () => {
  const fetchImpl = (async () => new Response("gone", { status: 404 })) as unknown as typeof fetch;
  const lines: string[] = [];
  const code = await runOverlayRestore(
    ["restore", "--room", "maps/millbrook.wam", "--snapshot", "snap-1", "--execute"],
    { fetchImpl, log: (l) => lines.push(l) },
  );
  expect(code).toBe(1);
  expect(lines.join("\n")).toContain("recreate it through the release pipeline");
});
