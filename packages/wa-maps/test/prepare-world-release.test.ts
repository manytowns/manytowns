import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  overlayReleaseInput,
  releasePreparationVersionInput,
  WORLD_RELEASE_BUMP_CLASS_ENV,
  WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV,
  WORLD_RELEASE_PREDECESSOR_VERSION_ENV,
  WORLD_RELEASE_VERSION_ENV,
  writeReleasePreparationResult,
} from "../tools/prepare-world-release.ts";

function versionEnvironment(overrides: Record<string, string | undefined> = {}) {
  return {
    [WORLD_RELEASE_VERSION_ENV]: "0.1.1",
    [WORLD_RELEASE_PREDECESSOR_VERSION_ENV]: "0.1.0",
    [WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV]: "a".repeat(64),
    ...overrides,
  };
}

describe("release:prepare version transition", () => {
  it("requires an exact predecessor and defaults to the immediate patch successor", () => {
    expect(
      releasePreparationVersionInput(
        versionEnvironment({ [WORLD_RELEASE_VERSION_ENV]: undefined }),
        "0.1.0",
      ),
    ).toEqual({
      releaseVersion: "0.1.1",
      bumpClass: "patch",
      predecessor: {
        releaseVersion: "0.1.0",
        recordSha256: "a".repeat(64),
      },
      lineBase: "0.1.0",
    });
  });

  it("accepts explicit immediate minor and major transitions", () => {
    expect(
      releasePreparationVersionInput(
        versionEnvironment({
          [WORLD_RELEASE_VERSION_ENV]: "0.2.0",
          [WORLD_RELEASE_BUMP_CLASS_ENV]: "minor",
        }),
        "0.1.0",
      ),
    ).toMatchObject({ releaseVersion: "0.2.0", bumpClass: "minor" });
    expect(
      releasePreparationVersionInput(
        versionEnvironment({
          [WORLD_RELEASE_VERSION_ENV]: "1.0.0",
          [WORLD_RELEASE_BUMP_CLASS_ENV]: "major",
        }),
        "0.1.0",
      ),
    ).toMatchObject({ releaseVersion: "1.0.0", bumpClass: "major" });
  });

  it("succeeds the changelog LINE while chaining the lagging world record", () => {
    // App-only releases advanced the line to 0.1.10; the last world record is
    // 0.1.8. The new release succeeds the line; the chain names the record.
    expect(
      releasePreparationVersionInput(
        versionEnvironment({
          [WORLD_RELEASE_VERSION_ENV]: undefined,
          [WORLD_RELEASE_PREDECESSOR_VERSION_ENV]: "0.1.8",
        }),
        "0.1.10",
      ),
    ).toEqual({
      releaseVersion: "0.1.11",
      bumpClass: "patch",
      predecessor: {
        releaseVersion: "0.1.8",
        recordSha256: "a".repeat(64),
      },
      lineBase: "0.1.10",
    });
  });

  it("rejects a world-record chain that leads the release line", () => {
    expect(() =>
      releasePreparationVersionInput(
        versionEnvironment({
          [WORLD_RELEASE_VERSION_ENV]: undefined,
          [WORLD_RELEASE_PREDECESSOR_VERSION_ENV]: "0.2.0",
        }),
        "0.1.10",
      ),
    ).toThrow(/cannot lead the release line/);
  });

  it.each([
    [WORLD_RELEASE_PREDECESSOR_VERSION_ENV, undefined],
    [WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV, undefined],
    [WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV, "A".repeat(64)],
    [WORLD_RELEASE_PREDECESSOR_RECORD_SHA256_ENV, `${"a".repeat(64)}\n`],
    [WORLD_RELEASE_VERSION_ENV, "0.1.2"],
    [WORLD_RELEASE_BUMP_CLASS_ENV, "bootstrap"],
  ])("rejects missing or invalid %s", (name, value) => {
    expect(() =>
      releasePreparationVersionInput(versionEnvironment({ [name]: value }), "0.1.0"),
    ).toThrow();
  });
});

describe("release:prepare machine-readable result", () => {
  it("creates one mode-0600 result bound to the exact record bytes", () => {
    const root = mkdtempSync(join(tmpdir(), "release-prepare-result-"));
    try {
      const recordPath = join(root, "world-release.json");
      const resultPath = join(root, "result.json");
      const recordBytes = Buffer.from('{"schemaVersion":"world-release@2"}\n');
      writeFileSync(recordPath, recordBytes);

      const result = writeReleasePreparationResult(resultPath, {
        bundleDir: join(root, "bundle"),
        recordPath,
        record: {
          schemaVersion: "world-release@2",
          releaseVersion: "0.1.1",
          bumpClass: "patch",
          predecessor: { releaseVersion: "0.1.0", recordSha256: "a".repeat(64) },
          gitSha: "b".repeat(40),
          buildId: "build-1",
        },
      });

      expect(result.recordSha256).toBe(createHash("sha256").update(recordBytes).digest("hex"));
      expect(JSON.parse(readFileSync(resultPath, "utf8"))).toEqual(result);
      expect(statSync(resultPath).mode & 0o777).toBe(0o600);
      expect(statSync(resultPath).nlink).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never overwrites an existing path or follows a destination symlink", () => {
    const root = mkdtempSync(join(tmpdir(), "release-prepare-result-collision-"));
    try {
      const recordPath = join(root, "world-release.json");
      const occupied = join(root, "occupied.json");
      const linked = join(root, "linked.json");
      writeFileSync(recordPath, "record\n");
      writeFileSync(occupied, "keep\n");
      symlinkSync(occupied, linked);
      const source = {
        bundleDir: join(root, "bundle"),
        recordPath,
        record: {
          schemaVersion: "world-release@2" as const,
          releaseVersion: "0.1.1",
          bumpClass: "patch" as const,
          predecessor: { releaseVersion: "0.1.0", recordSha256: "a".repeat(64) },
          gitSha: "b".repeat(40),
          buildId: "build-1",
        },
      };

      expect(() => writeReleasePreparationResult(occupied, source)).toThrow();
      expect(() => writeReleasePreparationResult(linked, source)).toThrow();
      expect(readFileSync(occupied, "utf8")).toBe("keep\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("world release overlay metadata", () => {
  it("passes the one policy/inventory/raw-byte snapshot into release freezing", () => {
    const snapshotBytes = new Map([
      ["maps/a.wam", Buffer.from("served-a")],
      ["maps/z.wam", Buffer.from("served-z")],
    ]);
    const policies = new Map([
      ["maps/a.wam", "merge" as const],
      ["maps/z.wam", "frozen" as const],
    ]);
    const input = overlayReleaseInput({
      skipped: false,
      backup: {
        snapshotDir: "/backups/snapshot-1",
        inventoryPaths: ["maps/a.wam", "maps/z.wam"],
        snapshotBytes,
        backedUp: 2,
        failed: [],
        pruned: [],
      },
      merge: {
        merged: ["maps/a.wam", "maps/z.wam"],
        firstDeploy: [],
        regenerated: 2,
      },
      wipes: [],
      policies,
    });

    expect(input).toEqual({
      backupFailures: [],
      policies,
      servedPaths: ["maps/a.wam", "maps/z.wam"],
      servedSnapshotBytes: snapshotBytes,
    });
  });

  it("retains explicit absence for genuine first deploys", () => {
    const input = overlayReleaseInput({
      skipped: false,
      backup: {
        snapshotDir: "/backups/snapshot-1",
        inventoryPaths: [],
        snapshotBytes: new Map(),
        backedUp: 0,
        failed: [],
        pruned: [],
      },
      merge: {
        merged: [],
        firstDeploy: ["maps/new.wam"],
        regenerated: 1,
      },
      wipes: [],
      policies: new Map([["maps/new.wam", "merge"]]),
    });

    expect(input.servedPaths).toEqual([]);
    expect(input.servedSnapshotBytes.size).toBe(0);
    expect(input.policies.get("maps/new.wam")).toBe("merge");
  });

  it("carries partial-backup failures so canonical freezing aborts", () => {
    const input = overlayReleaseInput({
      skipped: false,
      backup: {
        snapshotDir: "/backups/snapshot-1",
        inventoryPaths: ["maps/a.wam", "maps/b.wam"],
        snapshotBytes: new Map([["maps/a.wam", Buffer.from("served-a")]]),
        backedUp: 1,
        failed: ["maps/b.wam (HTTP 500)"],
        pruned: [],
      },
      merge: {
        merged: ["maps/a.wam"],
        firstDeploy: [],
        regenerated: 0,
      },
      wipes: [],
      policies: new Map([
        ["maps/a.wam", "merge"],
        ["maps/b.wam", "merge"],
      ]),
    });

    expect(input.backupFailures).toEqual(["maps/b.wam (HTTP 500)"]);
  });
});
