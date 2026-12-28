import { describe, expect, it, vi } from "vitest";
import {
  createWorldReleaseRecord,
  parseLpcCollectionManifest,
  parseWorldReleaseRecord,
  parseWorldReleaseRecordBytes,
  sha256Hex,
  validateWorldReleaseArtifacts,
  verifyServedWokaRoster,
} from "../src/world-release.ts";
import {
  buildWorldReleaseOverlaySnapshot,
  parseWorldReleaseOverlaySnapshotBytes,
} from "../src/world-release-overlay.ts";

function png(width = 192, height = 256, marker = 0): Uint8Array {
  const bytes = new Uint8Array(25);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes[24] = marker;
  return bytes;
}

function manifest(textures = [{ id: "survivor-a", name: "Survivor A", bytes: png() }]) {
  return {
    collectionName: "Ready-made",
    attribution: "Test attribution",
    textures: textures.map((texture) => ({
      id: texture.id,
      name: texture.name,
      url: `maps/wokas/lpc/${texture.id}.png?v=${sha256Hex(texture.bytes)}`,
    })),
  };
}

function manifestBytes(value = manifest()): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function target() {
  return {
    environment: "preview" as const,
    playOrigin: "https://play.example.test",
    appOrigin: "https://app.example.test",
    mapStorageOrigin: "https://maps.example.test",
    registry: {
      databaseHost: "db.example.test",
      databasePort: "5432",
      databaseName: "platform",
      worldId: "11111111-1111-4111-8111-111111111111",
      worldSlug: "manytowns",
    },
  };
}

function record() {
  return createWorldReleaseRecord({
    releaseVersion: "0.1.1",
    bumpClass: "patch",
    predecessor: {
      releaseVersion: "0.1.0",
      recordSha256: "c".repeat(64),
    },
    gitSha: "a".repeat(40),
    buildId: "build-1",
    targetNamespace: "maps",
    target: target(),
    archiveBytes: Buffer.from("zip-bytes"),
    lpcManifestBytes: manifestBytes(),
    overlaySnapshotId: "2026-07-16T00-00-00Z",
    overlayAffectedRooms: ["maps/z.wam", "maps/a.wam", "maps/a.wam"],
    chatManifestSha256: "b".repeat(64),
  });
}

function legacyRecord() {
  const {
    schemaVersion: _schemaVersion,
    releaseVersion: _releaseVersion,
    bumpClass: _bumpClass,
    predecessor: _predecessor,
    ...common
  } = record();
  return { schemaVersion: "world-release@1" as const, ...common };
}

describe("world-release records", () => {
  it("emits a strict record with sorted unique overlay paths and explicit chat state", () => {
    const value = record();
    expect(value).toEqual({
      schemaVersion: "world-release@2",
      releaseVersion: "0.1.1",
      bumpClass: "patch",
      predecessor: {
        releaseVersion: "0.1.0",
        recordSha256: "c".repeat(64),
      },
      gitSha: "a".repeat(40),
      buildId: "build-1",
      targetNamespace: "maps",
      target: target(),
      archive: {
        sha256: sha256Hex(Buffer.from("zip-bytes")),
        byteLength: 9,
      },
      lpcManifest: {
        sha256: sha256Hex(manifestBytes()),
        rosterCount: 1,
      },
      overlay: {
        snapshotId: "2026-07-16T00-00-00Z",
        affectedRooms: ["maps/a.wam", "maps/z.wam"],
      },
      chatManifestSha256: "b".repeat(64),
    });
    expect(parseWorldReleaseRecord(value)).toEqual(value);

    const noChat = { ...value, chatManifestSha256: null };
    expect(parseWorldReleaseRecord(noChat).chatManifestSha256).toBeNull();

    // Releases from before R253 name the chat server they were made for.
    const old = { ...value, target: { ...target(), matrixDomain: "chat.example.test" } };
    expect(parseWorldReleaseRecord(old)).toEqual(old);
    expect(() =>
      parseWorldReleaseRecord({ ...value, target: { ...target(), matrixDomain: "a/b" } }),
    ).toThrow(/matrixDomain/);

    const maximumBuildId = "b".repeat(128);
    expect(parseWorldReleaseRecord({ ...value, buildId: maximumBuildId }).buildId).toBe(
      maximumBuildId,
    );
    expect(() => parseWorldReleaseRecord({ ...value, buildId: "b".repeat(129) })).toThrow(
      /buildId/,
    );
  });

  it("validates the version against lineBase when the chain lags the line", () => {
    // App-only releases advanced the line to 0.1.10 while the last world
    // record is 0.1.8: the version succeeds the LINE and the record says so.
    const value = {
      ...record(),
      releaseVersion: "0.1.11",
      lineBase: "0.1.10",
      predecessor: { releaseVersion: "0.1.8", recordSha256: "c".repeat(64) },
    };
    expect(parseWorldReleaseRecord(value)).toEqual(value);
    // The chain may lag the line, never lead it.
    expect(() =>
      parseWorldReleaseRecord({
        ...value,
        predecessor: { releaseVersion: "0.2.0", recordSha256: "c".repeat(64) },
      }),
    ).toThrow(/cannot lead the release line/);
    // With a lineBase, the version must succeed the LINE, not the chain.
    expect(() => parseWorldReleaseRecord({ ...value, releaseVersion: "0.1.9" })).toThrow(
      /not the patch successor/,
    );
  });

  it("retains strict read compatibility for historical world-release@1 records", () => {
    const value = legacyRecord();
    expect(parseWorldReleaseRecord(value)).toEqual(value);
    expect(() => parseWorldReleaseRecord({ ...value, releaseVersion: "0.1.0" })).toThrow(
      /unexpected fields/,
    );
  });

  it("accepts only canonical generated bytes for world-release@2", () => {
    const value = record();
    const canonical = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    expect(parseWorldReleaseRecordBytes(canonical)).toEqual(value);
    expect(() => parseWorldReleaseRecordBytes(Buffer.from(JSON.stringify(value), "utf8"))).toThrow(
      /canonical generated JSON encoding/,
    );

    const duplicate = canonical
      .toString("utf8")
      .replace(
        '  "schemaVersion": "world-release@2",',
        '  "schemaVersion": "world-release@2",\n  "schemaVersion": "world-release@2",',
      );
    expect(() => parseWorldReleaseRecordBytes(Buffer.from(duplicate, "utf8"))).toThrow(
      /canonical generated JSON encoding/,
    );
  });

  it("rejects missing and unknown fields at every contract level", () => {
    const value = record() as unknown as Record<string, unknown>;
    expect(() => parseWorldReleaseRecord({ ...value, unexpected: true })).toThrow(
      /unexpected fields/,
    );
    const { chatManifestSha256: _missing, ...missingChat } = value;
    expect(() => parseWorldReleaseRecord(missingChat)).toThrow(/unexpected fields/);
    expect(() =>
      parseWorldReleaseRecord({
        ...value,
        archive: { ...(value.archive as object), unexpected: true },
      }),
    ).toThrow(/archive has unexpected fields/);
    expect(() =>
      parseWorldReleaseRecord({
        ...value,
        target: { ...(value.target as object), unexpected: true },
      }),
    ).toThrow(/target has unexpected fields/);
    expect(() =>
      parseWorldReleaseRecord({
        ...value,
        predecessor: { ...(value.predecessor as object), unexpected: true },
      }),
    ).toThrow(/predecessor has unexpected fields/);
    expect(() =>
      parseLpcCollectionManifest({ ...manifest(), privateSourcePath: "/vault/source.png" }),
    ).toThrow(/unexpected fields/);
  });

  it.each([
    ["git SHA", { gitSha: "ABC" }],
    ["build id", { buildId: "bad/build" }],
    ["namespace alias", { targetNamespace: "./maps" }],
    ["noncanonical namespace", { targetNamespace: "preview" }],
    ["archive digest", { archive: { sha256: "A".repeat(64), byteLength: 9 } }],
    ["archive length", { archive: { sha256: "a".repeat(64), byteLength: 0 } }],
    ["roster count", { lpcManifest: { sha256: "a".repeat(64), rosterCount: 0 } }],
    ["snapshot", { overlay: { snapshotId: "../bad", affectedRooms: [] } }],
    ["app origin", { target: { ...target(), appOrigin: "http://app.example.test" } }],
    ["world id", { target: { ...target(), registry: { ...target().registry, worldId: "bad" } } }],
    ["version prefix", { releaseVersion: "v0.1.1" }],
    ["skipped patch", { releaseVersion: "0.1.2" }],
    ["wrong bump", { releaseVersion: "0.2.0", bumpClass: "patch" }],
    ["predecessor digest", { predecessor: { releaseVersion: "0.1.0", recordSha256: "C" } }],
    [
      "predecessor digest newline",
      { predecessor: { releaseVersion: "0.1.0", recordSha256: `${"c".repeat(64)}\n` } },
    ],
  ])("rejects malformed %s", (_label, replacement) => {
    expect(() => parseWorldReleaseRecord({ ...record(), ...replacement })).toThrow();
  });

  it.each([
    ["wrong namespace", ["other/room.wam"]],
    ["traversal", ["maps/../room.wam"]],
    ["encoded traversal", ["maps/%2e%2e/room.wam"]],
    ["query", ["maps/room.wam?v=x"]],
    ["fragment", ["maps/room.wam#x"]],
    ["unsorted", ["maps/z.wam", "maps/a.wam"]],
    ["duplicate", ["maps/a.wam", "maps/a.wam"]],
  ])("rejects %s overlay paths", (_label, affectedRooms) => {
    expect(() =>
      parseWorldReleaseRecord({
        ...record(),
        overlay: { snapshotId: "snapshot", affectedRooms },
      }),
    ).toThrow();
  });

  it("binds archive bytes, LPC bytes, and roster count", () => {
    const value = record();
    expect(() =>
      validateWorldReleaseArtifacts(value, Buffer.from("zip-bytes"), manifestBytes()),
    ).not.toThrow();
    expect(() =>
      validateWorldReleaseArtifacts(value, Buffer.from("zip-byteS"), manifestBytes()),
    ).toThrow(/archive SHA-256/);
    const changedManifest = manifestBytes(
      manifest([
        { id: "survivor-a", name: "Survivor A", bytes: png() },
        { id: "survivor-b", name: "Survivor B", bytes: png(192, 256, 1) },
      ]),
    );
    expect(() =>
      validateWorldReleaseArtifacts(value, Buffer.from("zip-bytes"), changedManifest),
    ).toThrow(/LPC manifest SHA-256/);
  });
});

describe("digest-bound overlay snapshot", () => {
  it("binds every overwritten WAM's policy and exact prior bytes", () => {
    const prior = Buffer.from('{"staff":true}\n');
    const snapshot = buildWorldReleaseOverlaySnapshot({
      targetNamespace: "maps",
      archiveWamEntries: ["z.wam", "a.wam"],
      policies: new Map([
        ["maps/a.wam", "regenerate"],
        ["maps/z.wam", "merge"],
      ]),
      servedPaths: ["maps/z.wam"],
      servedSnapshotBytes: new Map([["maps/z.wam", prior]]),
    });
    expect(snapshot.snapshotId).toBe(sha256Hex(snapshot.manifestBytes));
    expect(snapshot.manifest.rooms).toEqual([
      { path: "maps/a.wam", policy: "regenerate", prior: null },
      {
        path: "maps/z.wam",
        policy: "merge",
        prior: { sha256: sha256Hex(prior), byteLength: prior.byteLength },
      },
    ]);
    expect(parseWorldReleaseOverlaySnapshotBytes(snapshot.manifestBytes, "maps")).toEqual(
      snapshot.manifest,
    );
  });

  it("binds served-only rooms so a late claim cannot be silently deleted", () => {
    const candidatePrior = Buffer.from('{"candidate":true}\n');
    const removedPrior = Buffer.from('{"removed":true}\n');
    const snapshot = buildWorldReleaseOverlaySnapshot({
      targetNamespace: "maps",
      archiveWamEntries: ["candidate.wam", "new.wam"],
      policies: new Map([
        ["maps/candidate.wam", "merge"],
        ["maps/removed.wam", "merge"],
      ]),
      servedPaths: ["maps/removed.wam", "maps/candidate.wam"],
      servedSnapshotBytes: new Map([
        ["maps/candidate.wam", candidatePrior],
        ["maps/removed.wam", removedPrior],
      ]),
    });
    expect(snapshot.manifest.rooms).toEqual([
      {
        path: "maps/candidate.wam",
        policy: "merge",
        prior: { sha256: sha256Hex(candidatePrior), byteLength: candidatePrior.byteLength },
      },
      { path: "maps/new.wam", policy: "regenerate", prior: null },
      {
        path: "maps/removed.wam",
        policy: "merge",
        prior: { sha256: sha256Hex(removedPrior), byteLength: removedPrior.byteLength },
      },
    ]);
    expect(snapshot.rollbackBytes.get("maps/removed.wam")).toEqual(removedPrior);
  });

  it("changes identity on policy/presence changes and rejects noncanonical manifests", () => {
    const build = (policy: "regenerate" | "merge", served: boolean) =>
      buildWorldReleaseOverlaySnapshot({
        targetNamespace: "maps",
        archiveWamEntries: ["room.wam"],
        policies: new Map([["maps/room.wam", policy]]),
        servedPaths: served ? ["maps/room.wam"] : [],
        servedSnapshotBytes: served
          ? new Map([["maps/room.wam", Buffer.from("prior")]])
          : new Map(),
      });
    expect(build("regenerate", false).snapshotId).not.toBe(build("merge", false).snapshotId);
    expect(build("merge", false).snapshotId).not.toBe(build("merge", true).snapshotId);

    const malformed = {
      schemaVersion: "world-release-overlay@1",
      rooms: [
        { path: "maps/z.wam", policy: "merge", prior: null },
        { path: "maps/a.wam", policy: "merge", prior: null },
      ],
    };
    expect(() =>
      parseWorldReleaseOverlaySnapshotBytes(Buffer.from(JSON.stringify(malformed)), "maps"),
    ).toThrow(/bytewise sorted/);
    expect(() =>
      parseWorldReleaseOverlaySnapshotBytes(
        Buffer.from(
          JSON.stringify({
            schemaVersion: "world-release-overlay@1",
            rooms: [{ path: "maps/%2e%2e/x.wam", policy: "merge", prior: null }],
          }),
        ),
        "maps",
      ),
    ).toThrow(/canonical/);
  });
});

describe("served Survivors release verification", () => {
  it("requires the exact ordered roster and verifies every digest-bound PNG", async () => {
    const sheets = [
      { id: "survivor-a", name: "Survivor A", bytes: png(192, 256, 1) },
      { id: "survivor-b", name: "Survivor B", bytes: png(192, 256, 2) },
    ];
    const candidate = manifest(sheets);
    const servedTextures = candidate.textures.map((texture) => ({
      ...texture,
      url: `https://maps.example.test/${texture.url}`,
    }));
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const index = servedTextures.findIndex((texture) => texture.url === String(url));
      return new Response(sheets[index]!.bytes, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      verifyServedWokaRoster({
        manifest: candidate,
        servedWokaList: {
          woka: {
            collections: [
              { name: "Ready-made", textures: servedTextures },
              { name: "Defaults", textures: [] },
            ],
          },
        },
        publicMapStorageUrl: "https://maps.example.test",
        fetchImpl,
      }),
    ).resolves.toEqual({ rosterCount: 2, urlsVerified: 2 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["missing", (textures: unknown[]) => textures.slice(0, 1)],
    ["reordered", (textures: unknown[]) => [textures[1], textures[0]]],
    [
      "renamed",
      (textures: unknown[]) => [{ ...(textures[0] as object), name: "Other" }, textures[1]],
    ],
    [
      "extra field",
      (textures: unknown[]) => [{ ...(textures[0] as object), layer: "x" }, textures[1]],
    ],
  ])("rejects a %s served roster before URL checks", async (_label, mutate) => {
    const sheets = [
      { id: "survivor-a", name: "Survivor A", bytes: png(192, 256, 1) },
      { id: "survivor-b", name: "Survivor B", bytes: png(192, 256, 2) },
    ];
    const candidate = manifest(sheets);
    const served = candidate.textures.map((texture) => ({
      ...texture,
      url: `https://maps.example.test/${texture.url}`,
    }));
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    await expect(
      verifyServedWokaRoster({
        manifest: candidate,
        servedWokaList: {
          woka: { collections: [{ name: "Ready-made", textures: mutate(served) }] },
        },
        publicMapStorageUrl: "https://maps.example.test",
        fetchImpl,
      }),
    ).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fetches the full roster before reporting URL failures", async () => {
    const sheets = [
      { id: "survivor-a", name: "Survivor A", bytes: png(192, 256, 1) },
      { id: "survivor-b", name: "Survivor B", bytes: png(192, 256, 2) },
    ];
    const candidate = manifest(sheets);
    const served = candidate.textures.map((texture) => ({
      ...texture,
      url: `https://maps.example.test/${texture.url}`,
    }));
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(png(192, 256, 9), { status: 200 }))
      .mockResolvedValueOnce(new Response("missing", { status: 404 })) as unknown as typeof fetch;
    await expect(
      verifyServedWokaRoster({
        manifest: candidate,
        servedWokaList: { woka: { collections: [{ name: "Ready-made", textures: served }] } },
        publicMapStorageUrl: "https://maps.example.test",
        fetchImpl,
      }),
    ).rejects.toThrow(/content digest mismatch.*HTTP 404/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects a digest-valid non-WOKA PNG geometry", async () => {
    const bad = png(96, 128);
    const candidate = manifest([{ id: "bad", name: "Bad", bytes: bad }]);
    const served = candidate.textures.map((texture) => ({
      ...texture,
      url: `https://maps.example.test/${texture.url}`,
    }));
    await expect(
      verifyServedWokaRoster({
        manifest: candidate,
        servedWokaList: { woka: { collections: [{ name: "Ready-made", textures: served }] } },
        publicMapStorageUrl: "https://maps.example.test",
        fetchImpl: (async () => new Response(bad, { status: 200 })) as typeof fetch,
      }),
    ).rejects.toThrow(/expected 192x256 PNG/);
  });
});
