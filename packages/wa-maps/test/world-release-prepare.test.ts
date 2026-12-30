import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  publishPreparedWorldRelease,
  reconcilePublishedWorldReleasePlotClaims,
  recordTargetForSelection,
  WorldReleasePublicationOutcomeUnknownError,
  type ExplicitWorldReleaseTarget,
  type UploadTarget,
} from "../src/upload.ts";
import {
  assertReleaseArchiveTarget,
  assertReleaseArchive,
  prepareWorldReleaseArchive,
  readPreparedWorldRelease,
  type OverlayReleaseInput,
} from "../src/world-release-bundle.ts";
import {
  PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH,
  renderPlotClassificationManifest,
  type PlotClassificationManifestV1,
  type PlotTypeV1,
} from "../src/plot-classification-contract.ts";
import { sha256Hex } from "../src/world-release.ts";
import {
  assembleV5bHEvidence,
  renderV5bHEvidence,
  V5B_H_EVIDENCE_ARCHIVE_PATH,
  type V5bHArtifactRef,
  type V5bHMediaType,
} from "../src/v5b-h-evidence.ts";
import { preflightDrCollectionAssets } from "../tools/prepare-world-release.ts";

const roots: string[] = [];
const WORLD_ID = "11111111-1111-4111-8111-111111111111";
const WORLD_SLUG = "manytowns";
interface TestPropAssetManifestItem {
  manifestKey: string;
  imagePath: string;
  sourceAtlas: { path: string };
}
interface TestPropAssetManifest {
  itemCount: number;
  items: TestPropAssetManifestItem[];
}
const COMMITTED_PROP_ASSET_MANIFEST = JSON.parse(
  readFileSync(new URL("../generated/prop-asset-manifest.json", import.meta.url), "utf8"),
) as TestPropAssetManifest;
const TEST_CHANGELOG_BYTES = Buffer.from(
  `${JSON.stringify({
    schemaVersion: "world-release-changelog@1",
    releaseVersion: "0.1.1",
    predecessorVersion: "0.1.0",
    entries: [{ category: "changed", text: "Test entry" }],
  })}\n`,
  "utf8",
);

const EMPTY_CLAIM_RESULT = {
  observed: 0,
  inserted: 0,
  released: 0,
  violationCount: 0,
};

function publicationResponse(plotClaims: typeof EMPTY_CLAIM_RESULT = EMPTY_CLAIM_RESULT): Response {
  return new Response(JSON.stringify({ schemaVersion: "world-publication-result@1", plotClaims }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "world-release-prepare-"));
  roots.push(root);
  return root;
}

interface DrComposedAssetFixture {
  root: string;
  manifestPath: string;
  collectionRoot: string;
  collectionPath: string;
  manifest: TestPropAssetManifest;
  collection: { collection: Array<{ id: string }> };
}

function writeFixtureFile(root: string, relativePath: string): string {
  const path = join(root, ...relativePath.split("/"));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "fixture\n");
  return path;
}

function writeFixtureCollection(fixture: DrComposedAssetFixture): void {
  writeFileSync(fixture.collectionPath, `${JSON.stringify(fixture.collection)}\n`);
}

function mtComposedAssetFixture(writeCollection = true): DrComposedAssetFixture {
  const root = tempRoot();
  const manifest = structuredClone(COMMITTED_PROP_ASSET_MANIFEST);
  const manifestPath = join(root, "packages", "wa-maps", "generated", "prop-asset-manifest.json");
  const collectionRoot = join(root, "assets", "lpc-composed", "props");
  const collectionPath = join(collectionRoot, "PropCollection.json");
  mkdirSync(dirname(manifestPath), { recursive: true });
  mkdirSync(collectionRoot, { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  for (const imagePath of new Set(manifest.items.map((item) => item.imagePath))) {
    writeFixtureFile(collectionRoot, imagePath);
  }
  for (const atlasPath of new Set(manifest.items.map((item) => item.sourceAtlas.path))) {
    writeFixtureFile(root, atlasPath);
  }
  const fixture = {
    root,
    manifestPath,
    collectionRoot,
    collectionPath,
    manifest,
    collection: {
      collection: manifest.items.map((item) => ({ id: item.manifestKey })),
    },
  };
  if (writeCollection) writeFixtureCollection(fixture);
  return fixture;
}

function runDrCollectionPreflight(fixture: DrComposedAssetFixture) {
  return preflightDrCollectionAssets({
    repositoryRoot: fixture.root,
    manifestPath: fixture.manifestPath,
    collectionRoot: fixture.collectionRoot,
  });
}

function mtCollectionPreflightFailure(fixture: DrComposedAssetFixture): string {
  try {
    runDrCollectionPreflight(fixture);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected prop collection preflight to refuse preparation");
}

function png(marker = 0, width = 192, height = 256): Buffer {
  const bytes = Buffer.alloc(25);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = marker;
  return bytes;
}

function artifact(path: string, bytes: Uint8Array, mediaType: V5bHMediaType): V5bHArtifactRef {
  return {
    path,
    mediaType,
    sha256: sha256Hex(bytes),
    byteLength: bytes.byteLength,
    pixelDimensions:
      mediaType === "image/png"
        ? {
            width: Buffer.from(bytes).readUInt32BE(16),
            height: Buffer.from(bytes).readUInt32BE(20),
          }
        : null,
  };
}

function fixture() {
  const root = tempRoot();
  const dist = join(root, "dist");
  const releaseRoot = join(root, "releases");
  const lpcManifestPath = join(root, "lpc-collection.json");
  const room = join(dist, "demo", "room.wam");
  const priorRoom = Buffer.from(
    `${JSON.stringify({ version: "1.0.0", mapUrl: "./room.tmj?v=prior", staff: true })}\n`,
  );
  const texture = png(7);
  const compiledAtlas = png(8, 68, 102);
  const syntheticAtlas = png(9, 256, 256);
  const sourceAtlas = png(10, 64, 64);
  const attribution = Buffer.from("# Test attribution\n");
  const credit = Buffer.from("Fixture credit\n");
  const mtCollection = Buffer.from("{}\n");
  const supportJson = Buffer.from("{}\n");
  const wokaManifest = Buffer.from("[]\n");
  mkdirSync(join(dist, "demo"), { recursive: true });
  mkdirSync(join(dist, "demo", "tilesets"), { recursive: true });
  mkdirSync(join(dist, "collections", "props"), { recursive: true });
  mkdirSync(join(dist, "credits", "fixture"), { recursive: true });
  mkdirSync(join(dist, "wokas", "lpc"), { recursive: true });
  writeFileSync(join(dist, "BUILD_ID"), "build-1\n");
  writeFileSync(
    room,
    JSON.stringify({
      version: "1.0.0",
      mapUrl: "./room.tmj?v=build-1",
      entityCollections: [
        {
          url: "https://play.example.test/collections/FurnitureCollection.json",
          type: "file",
        },
        {
          url: "https://play.example.test/collections/OfficeCollection.json",
          type: "file",
        },
        {
          url: "https://maps.example.test/maps/collections/props/PropCollection.json",
          type: "file",
        },
      ],
      overlay: "preserved-staff-edit",
    }),
  );
  writeFileSync(
    join(dist, "demo", "room.tmj"),
    JSON.stringify({
      infinite: false,
      properties: [{ name: "buildId", type: "string", value: "build-1" }],
      layers: [{ type: "tilelayer", data: [1, 7] }],
      tilesets: [
        {
          firstgid: 1,
          name: "fixture-pack",
          image: "tilesets/fixture-pack.build-1.png",
          imagewidth: 68,
          imageheight: 102,
          tilewidth: 32,
          tileheight: 32,
          columns: 2,
          tilecount: 6,
          margin: 1,
          spacing: 2,
        },
        {
          firstgid: 7,
          name: "synthetic-test",
          image: "tilesets/synthetic.build-1.png",
          imagewidth: 256,
          imageheight: 256,
          tilewidth: 32,
          tileheight: 32,
          columns: 8,
          tilecount: 64,
          margin: 0,
          spacing: 0,
        },
      ],
    }),
  );
  writeFileSync(join(dist, "ATTRIBUTION.md"), attribution);
  writeFileSync(join(dist, "collections", "props", "PropCollection.json"), mtCollection);
  writeFileSync(join(dist, "credits", "fixture", "CREDITS.txt"), credit);
  writeFileSync(join(dist, "wokas", "lpc", "survivor.png"), texture);
  writeFileSync(join(dist, "demo", "tilesets", "fixture-pack.build-1.png"), compiledAtlas);
  writeFileSync(join(dist, "demo", "tilesets", "synthetic.build-1.png"), syntheticAtlas);
  writeFileSync(
    lpcManifestPath,
    `${JSON.stringify(
      {
        collectionName: "Ready-made",
        attribution: "Test attribution",
        textures: [
          {
            id: "survivor",
            name: "Runner",
            url: `maps/wokas/lpc/survivor.png?v=${sha256Hex(texture)}`,
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  const lpcManifestBytes = readFileSync(lpcManifestPath);
  const v5bHEvidenceBytes = renderV5bHEvidence(
    assembleV5bHEvidence({
      authorizationReference: "test-review-1",
      source: {
        gitCommitSha: "a".repeat(40),
        compilerSourceTreeSha256: "b".repeat(64),
        generatorVersion: "fixture-generator-v1",
      },
      toolchain: {
        platform: "linux",
        architecture: "x64",
        nodeVersion: "v24.0.0",
        zlibVersion: "1.3.1",
        pngEncoder: "pngjs-sync-write-lockfile-pinned",
      },
      sourceInputs: [
        {
          kind: "credit-source" as const,
          logicalId: "credits/fixture/CREDITS.txt",
          electedLicense: "project-owned",
          artifact: artifact("assets/fixture/CREDITS.txt", credit, "text/plain"),
        },
        {
          kind: "atlas-source" as const,
          logicalId: "assets/fixture/source.png",
          electedLicense: "project-owned",
          artifact: artifact("assets/fixture/source.png", sourceAtlas, "image/png"),
        },
        {
          kind: "mt-collection-source" as const,
          logicalId: "PropCollection.json",
          electedLicense: null,
          artifact: artifact(
            "assets/lpc-composed/props/PropCollection.json",
            mtCollection,
            "application/json",
          ),
        },
        {
          kind: "woka-source" as const,
          logicalId: "manifest.json",
          electedLicense: null,
          artifact: artifact(
            "packages/wa-maps/.lpc-wokas/manifest.json",
            wokaManifest,
            "application/json",
          ),
        },
        {
          kind: "woka-source" as const,
          logicalId: "survivor.png",
          electedLicense: "project-owned",
          artifact: artifact("packages/wa-maps/.lpc-wokas/survivor.png", texture, "image/png"),
        },
        {
          kind: "tracked-manifest" as const,
          logicalId: "packages/wa-maps/generated/prop-asset-manifest.json",
          electedLicense: null,
          artifact: artifact(
            "packages/wa-maps/generated/prop-asset-manifest.json",
            supportJson,
            "application/json",
          ),
        },
        {
          kind: "liberated-lut" as const,
          logicalId: "packages/wa-maps/palette/liberated-lut.json",
          electedLicense: null,
          artifact: artifact(
            "packages/wa-maps/palette/liberated-lut.json",
            supportJson,
            "application/json",
          ),
        },
        {
          kind: "palette" as const,
          logicalId: "packages/wa-maps/palette/master-palette.json",
          electedLicense: null,
          artifact: artifact(
            "packages/wa-maps/palette/master-palette.json",
            supportJson,
            "application/json",
          ),
        },
      ].sort((left, right) =>
        Buffer.compare(
          Buffer.from(`${left.artifact.path}\u0000${left.kind}\u0000${left.logicalId}`),
          Buffer.from(`${right.artifact.path}\u0000${right.kind}\u0000${right.logicalId}`),
        ),
      ),
      compiledAtlases: [
        {
          packName: "fixture-pack",
          sourcePath: "assets/fixture/source.png",
          artifact: artifact("tilesets/fixture-pack.png", compiledAtlas, "image/png"),
        },
      ],
      runtimeArtifacts: [
        {
          kind: "attribution",
          artifact: artifact("ATTRIBUTION.md", attribution, "text/markdown"),
        },
        {
          kind: "mt-collection",
          artifact: artifact(
            "collections/props/PropCollection.json",
            mtCollection,
            "application/json",
          ),
        },
        {
          kind: "credit",
          artifact: artifact("credits/fixture/CREDITS.txt", credit, "text/plain"),
        },
        {
          kind: "woka",
          artifact: artifact("wokas/lpc/survivor.png", texture, "image/png"),
        },
      ],
      syntheticAtlas: artifact("tilesets/synthetic.png", syntheticAtlas, "image/png"),
      lpcManifest: artifact("lpc-collection.json", lpcManifestBytes, "application/json"),
    }),
  );
  const target: UploadTarget = {
    mapStorageUrl: "https://maps.example.test",
    directory: "maps",
    playBase: "https://play.example.test",
    appBase: "https://app.example.test",
  };
  const selection: ExplicitWorldReleaseTarget = {
    environment: "preview",
    target,
    databaseUrl: "postgres://platform:secret@db.example.test:5432/platform",
    registry: {
      databaseHost: "db.example.test",
      databasePort: "5432",
      databaseName: "platform",
    },
  };
  const overlay: OverlayReleaseInput = {
    backupFailures: [],
    policies: new Map([["maps/demo/room.wam", "merge"]]),
    servedPaths: ["maps/demo/room.wam"],
    servedSnapshotBytes: new Map([["maps/demo/room.wam", priorRoom]]),
  };
  const plotClassificationManifest: PlotClassificationManifestV1 = {
    schemaVersion: "plot-classification-manifest@1",
    rooms: [],
  };
  return {
    root,
    dist,
    releaseRoot,
    lpcManifestPath,
    room,
    priorRoom,
    texture,
    target,
    selection,
    overlay,
    plotClassificationManifest,
    v5bHEvidenceBytes,
  };
}

function prepare(input = fixture()) {
  return {
    input,
    prepared: prepareWorldReleaseArchive({
      releaseVersion: "0.1.1",
      bumpClass: "patch",
      predecessor: {
        releaseVersion: "0.1.0",
        recordSha256: "c".repeat(64),
      },
      gitSha: "a".repeat(40),
      targetNamespace: input.target.directory,
      target: recordTargetForSelection(input.selection, {
        worldId: WORLD_ID,
        worldSlug: WORLD_SLUG,
      }),
      overlay: input.overlay,
      plotClassificationManifest: input.plotClassificationManifest,
      distDir: input.dist,
      releaseRoot: input.releaseRoot,
      lpcManifestPath: input.lpcManifestPath,
      v5bHEvidenceBytes: input.v5bHEvidenceBytes,
      changelog: {
        entryName: "changelog/CHANGELOG-0.1.1.json",
        jsonBytes: TEST_CHANGELOG_BYTES,
      },
    }),
  };
}

function classifyFixtureRoom(
  input: ReturnType<typeof fixture>,
  plotType: PlotTypeV1 = "home",
): void {
  input.plotClassificationManifest.rooms = [{ path: "maps/demo/room.wam", plotType }];
}

function unchangedLiveState(input: ReturnType<typeof fixture>) {
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const value = String(url);
    if (value.endsWith("/maps")) {
      return new Response(JSON.stringify({ maps: { "maps/demo/room.wam": {} } }), {
        status: 200,
      });
    }
    if (value.endsWith("/maps/demo/room.wam")) {
      return new Response(input.priorRoom, { status: 200 });
    }
    if (value.endsWith("/upload") && init?.method === "POST") {
      return publicationResponse();
    }
    throw new Error(`unexpected fetch ${value}`);
  }) as unknown as typeof fetch;
  const loadPolicySnapshot = vi.fn(async () => ({
    worldId: WORLD_ID,
    worldSlug: WORLD_SLUG,
    policies: new Map([["maps/demo/room.wam", "merge" as const]]),
  }));
  return { fetchImpl, loadPolicySnapshot };
}

function policySnapshot(policy: "regenerate" | "merge" | "frozen") {
  return {
    worldId: WORLD_ID,
    worldSlug: WORLD_SLUG,
    policies: new Map([["maps/demo/room.wam", policy]]),
  };
}

describe("composed asset release preflight", () => {
  it("accepts a current composed tree before release preparation", () => {
    const input = mtComposedAssetFixture();
    expect(runDrCollectionPreflight(input)).toEqual({
      itemCount: input.manifest.items.length,
      sourceAtlasCount: new Set(input.manifest.items.map((item) => item.sourceAtlas.path)).size,
    });
  });

  it("refuses a collection missing one manifest item with the key and both counts", () => {
    const input = mtComposedAssetFixture();
    const missing = input.manifest.items[0]!;
    input.collection.collection = input.collection.collection.slice(1);
    writeFixtureCollection(input);

    const failure = mtCollectionPreflightFailure(input);
    expect(failure).toContain("prop collection is stale");
    expect(failure).toContain(`composed item count ${input.manifest.items.length - 1}`);
    expect(failure).toContain(`manifest itemCount ${input.manifest.items.length}`);
    expect(failure).toContain(`missing item ids: ${missing.manifestKey}`);
    expect(failure).toContain("(1 total)");
  });

  it("refuses a collection with an unexpected item and names it", () => {
    const input = mtComposedAssetFixture();
    const unexpectedId = "mt:test:UNEXPECTED_RELEASE_PROP";
    input.collection.collection.push({ id: unexpectedId });
    writeFixtureCollection(input);

    const failure = mtCollectionPreflightFailure(input);
    expect(failure).toContain(`composed item count ${input.manifest.items.length + 1}`);
    expect(failure).toContain(`manifest itemCount ${input.manifest.items.length}`);
    expect(failure).toContain(`unexpected item ids: ${unexpectedId}`);
  });

  it("limits long item-id mismatch diagnostics to ten names and reports the total", () => {
    const input = mtComposedAssetFixture();
    const removedIds = input.collection.collection
      .splice(0, 11)
      .map((item) => item.id)
      .sort();
    writeFixtureCollection(input);

    const failure = mtCollectionPreflightFailure(input);
    for (const id of removedIds.slice(0, 10)) expect(failure).toContain(id);
    expect(failure).not.toContain(removedIds[10]!);
    expect(failure).toContain("and 1 more (11 total)");
  });

  it("refuses a manifest imagePath that does not resolve under the collection root", () => {
    const input = mtComposedAssetFixture();
    const missing = input.manifest.items[0]!;
    rmSync(join(input.collectionRoot, ...missing.imagePath.split("/")));

    const failure = mtCollectionPreflightFailure(input);
    expect(failure).toContain("missing or unsafe collection image paths");
    expect(failure).toContain(missing.imagePath);
  });

  it("refuses a missing manifest sourceAtlas PNG", () => {
    const input = mtComposedAssetFixture();
    const missingPath = input.manifest.items[0]!.sourceAtlas.path;
    rmSync(join(input.root, ...missingPath.split("/")));

    const failure = mtCollectionPreflightFailure(input);
    expect(failure).toContain("missing or unsafe source atlas paths");
    expect(failure).toContain(missingPath);
  });

  it("retains the composed-asset guidance when PropCollection.json is absent", () => {
    const input = mtComposedAssetFixture(false);

    const failure = mtCollectionPreflightFailure(input);
    expect(failure).toContain(`prop collection not composed at ${input.collectionPath}`);
    expect(failure).toContain(
      "python3 packages/wa-maps/tools/emit-entity-collection.py assets/lpc-composed/props",
    );
    expect(failure).toContain("sync assets/lpc-composed/props/ to the deploy host");
  });

  it("refuses an unparseable PropCollection.json with regeneration guidance", () => {
    const input = mtComposedAssetFixture();
    writeFileSync(input.collectionPath, "{\n");

    const failure = mtCollectionPreflightFailure(input);
    expect(failure).toContain("PropCollection.json does not parse");
    expect(failure).toContain("prop collection is stale");
    expect(failure).toContain("promote:prefabs");
  });
});

describe("immutable world release preparation", () => {
  it("freezes overlay bytes and a digest-bound rollback snapshot without mutating dist", () => {
    const { input, prepared } = prepare();
    const source = readFileSync(input.room, "utf8");
    expect(source).toContain("preserved-staff-edit");

    const archived = execFileSync("unzip", ["-p", prepared.archivePath, "demo/room.wam"], {
      encoding: "utf8",
    });
    expect(archived).toContain("preserved-staff-edit");
    expect(prepared.record.archive.sha256).toBe(sha256Hex(readFileSync(prepared.archivePath)));
    expect(prepared.record).toMatchObject({
      schemaVersion: "world-release@2",
      releaseVersion: "0.1.1",
      bumpClass: "patch",
      predecessor: {
        releaseVersion: "0.1.0",
        recordSha256: "c".repeat(64),
      },
    });
    expect(prepared.record.chatManifestSha256).toBeNull();
    expect(prepared.record.target).not.toHaveProperty("matrixDomain");
    expect(prepared.record.overlay.snapshotId).toMatch(/^[0-9a-f]{64}$/);
    expect(prepared.record.overlay.affectedRooms).toEqual(["maps/demo/room.wam"]);
    expect(prepared.overlayRollbackBytes.get("maps/demo/room.wam")).toEqual(input.priorRoom);
    expect(prepared.archiveEntries).not.toContain("lpc-collection.json");
    expect(prepared.archiveEntries).toContain(V5B_H_EVIDENCE_ARCHIVE_PATH);
    expect(prepared.archiveEntries).toContain(PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH);
    expect(prepared.plotClassificationManifest).toEqual({
      schemaVersion: "plot-classification-manifest@1",
      rooms: [],
    });
    expect(readFileSync(prepared.lpcManifestPath)).toEqual(readFileSync(input.lpcManifestPath));
  });

  it("refuses an archive that map storage wouldn't take", () => {
    const tooBig = Buffer.alloc(512 * 1024 * 1024 + 1);
    expect(() =>
      assertReleaseArchive(
        {} as Parameters<typeof assertReleaseArchive>[0],
        tooBig,
        Buffer.alloc(0),
      ),
    ).toThrow("prepared archive is 513 MB; map storage takes 512 MB at most");
  });

  it("cross-binds record and every archived TMJ to the same build id", () => {
    const { prepared } = prepare();
    expect(() =>
      assertReleaseArchive(
        { ...prepared.record, buildId: "other-build" },
        prepared.archiveBytes,
        prepared.lpcManifestBytes,
      ),
    ).toThrow(/BUILD_ID.*does not match/);

    const input = fixture();
    writeFileSync(
      join(input.dist, "demo", "room.tmj"),
      JSON.stringify({
        infinite: false,
        properties: [{ name: "buildId", value: "stale" }],
        layers: [{ type: "tilelayer", data: [1, 7] }],
        tilesets: [
          {
            firstgid: 1,
            name: "fixture-pack",
            image: "tilesets/fixture-pack.build-1.png",
            imagewidth: 68,
            imageheight: 102,
            tilewidth: 32,
            tileheight: 32,
            columns: 2,
            tilecount: 6,
            margin: 1,
            spacing: 2,
          },
          {
            firstgid: 7,
            name: "synthetic-test",
            image: "tilesets/synthetic.build-1.png",
            imagewidth: 256,
            imageheight: 256,
            tilewidth: 32,
            tileheight: 32,
            columns: 8,
            tilecount: 64,
            margin: 0,
            spacing: 0,
          },
        ],
      }),
    );
    expect(() => prepare(input)).toThrow(/TMJ buildId does not match/);
  });

  it("rejects final post-overlay WAM markers missing from or extra to WorldSpec intent", () => {
    const missing = fixture();
    missing.plotClassificationManifest.rooms = [{ path: "maps/demo/room.wam", plotType: "home" }];
    expect(() => prepare(missing)).toThrow(/missing WAM marker home/);
    expect(existsSync(join(missing.releaseRoot, "build-1"))).toBe(false);

    const extra = fixture();
    const sourceWam = JSON.parse(readFileSync(extra.room, "utf8"));
    sourceWam.vendor = { manytowns: { plotType: "shop" } };
    writeFileSync(extra.room, JSON.stringify(sourceWam));
    expect(() => prepare(extra)).toThrow(/extra WAM marker shop/);
    expect(existsSync(join(extra.releaseRoot, "build-1"))).toBe(false);
  });

  it("uploads the captured archive and uses frozen entries after the path changes", async () => {
    const { input, prepared } = prepare();
    const expectedArchive = Buffer.from(prepared.archiveBytes);
    writeFileSync(input.room, "mutated dist");
    writeFileSync(input.lpcManifestPath, "mutated source manifest");
    const live = unchangedLiveState(input);
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).endsWith("/upload")) return live.fetchImpl(url, init);
      writeFileSync(prepared.archivePath, "mutated bundle path");
      const form = init!.body as FormData;
      const file = form.get("file") as File;
      expect(Buffer.from(await file.arrayBuffer())).toEqual(expectedArchive);
      expect(form.get("directory")).toBe("maps");
      expect(JSON.parse(String(form.get("predecessorWamDigests")))).toEqual({
        schemaVersion: "world-predecessor-wam-digests@1",
        wams: [{ path: "maps/demo/room.wam", sha256: sha256Hex(input.priorRoom) }],
      });
      // The ceremony is retired: ordinary uploads carry only the bearer token.
      expect(new Headers(init!.headers).get("X-Manytowns-Release-Approval-Id")).toBeNull();
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return publicationResponse();
    }) as unknown as typeof fetch;

    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot: live.loadPolicySnapshot,
      }),
    ).resolves.toMatchObject({
      record: { buildId: "build-1" },
      archiveEntries: expect.arrayContaining(["demo/room.wam", "demo/room.tmj"]),
    });
    expect(live.loadPolicySnapshot).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(vi.mocked(fetchImpl).mock.calls.every(([, init]) => init?.redirect === "error")).toBe(
      true,
    );
  });

  it("retains a served-only predecessor room for upload CAS and recovery deletion", async () => {
    const input = fixture();
    const removedPath = "maps/demo/removed.wam";
    const removedBytes = Buffer.from('{"lateClaim":"owner-1"}\n');
    input.overlay = {
      ...input.overlay,
      policies: new Map([...input.overlay.policies, [removedPath, "merge"]]),
      servedPaths: [...input.overlay.servedPaths, removedPath],
      servedSnapshotBytes: new Map([
        ...input.overlay.servedSnapshotBytes,
        [removedPath, removedBytes],
      ]),
    };
    const { prepared } = prepare(input);
    expect(prepared.overlaySnapshot.rooms.map((room) => room.path)).toEqual([
      "maps/demo/removed.wam",
      "maps/demo/room.wam",
    ]);
    expect(prepared.overlayRollbackBytes.get(removedPath)).toEqual(removedBytes);

    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      expect(request.publishedWams.wams.map((wam: { path: string }) => wam.path)).toEqual([
        "maps/demo/room.wam",
      ]);
      expect(request.predecessorWams).toEqual({
        schemaVersion: "world-predecessor-wam-digests@1",
        wams: [
          { path: removedPath, sha256: sha256Hex(removedBytes) },
          { path: "maps/demo/room.wam", sha256: sha256Hex(input.priorRoom) },
        ],
      });
      expect(request.plotClassificationSha256).toMatch(/^[0-9a-f]{64}$/);
      return publicationResponse();
    }) as unknown as typeof fetch;
    await reconcilePublishedWorldReleasePlotClaims(prepared.bundleDir, {
      selection: input.selection,
      authenticationToken: "test-upload-token-000000000000000001",
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("preflights archive owners read-only, then accepts only the server-finalized result", async () => {
    const input = fixture();
    const sourceWam = JSON.parse(readFileSync(input.room, "utf8"));
    sourceWam.vendor = { manytowns: { plotType: "shop" } };
    sourceWam.areas = [
      {
        id: "0a1c5903-f904-559f-8a75-c72eeca140b6",
        name: "unit-1",
        x: 32,
        y: 64,
        width: 96,
        height: 128,
        properties: [{ type: "personalAreaPropertyData", ownerId: "mt:38886" }],
      },
    ];
    writeFileSync(input.room, JSON.stringify(sourceWam));
    classifyFixtureRoom(input, "shop");
    const { prepared } = prepare(input);
    const live = unchangedLiveState(input);
    const events: string[] = [];
    const preflightPlotClaims = vi.fn(async ({ archiveSnapshot, classificationManifest }) => {
      events.push("preflight");
      expect(classificationManifest.rooms).toEqual([
        { path: "maps/demo/room.wam", plotType: "shop" },
      ]);
      expect(archiveSnapshot.snapshotBytes.get("maps/demo/room.wam")?.toString()).toContain(
        '"ownerId":"mt:38886"',
      );
      return {
        claims: [
          {
            roomPath: "maps/demo/room.wam",
            areaId: "0a1c5903-f904-559f-8a75-c72eeca140b6",
            areaName: "unit-1",
            ownerId: "mt:38886",
            playerId: "player-42",
            plotType: "shop" as const,
          },
        ],
        authoritativeRooms: [{ roomPath: "maps/demo/room.wam", plotType: "shop" as const }],
        observed: 1,
      };
    });
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).endsWith("/upload")) return live.fetchImpl(url, init);
      events.push("post");
      return publicationResponse({
        ...EMPTY_CLAIM_RESULT,
        observed: 1,
        inserted: 1,
      });
    }) as unknown as typeof fetch;

    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot: live.loadPolicySnapshot,
        preflightPlotClaims,
      }),
    ).resolves.toMatchObject({ plotClaims: { observed: 1, inserted: 1 } });
    expect(events).toEqual(["preflight", "post"]);
  });

  it("rejects an unstorable claimed area UUID before any upload POST", async () => {
    const input = fixture();
    const sourceWam = JSON.parse(readFileSync(input.room, "utf8"));
    sourceWam.vendor = { manytowns: { plotType: "home" } };
    sourceWam.areas = [
      {
        id: "not-a-postgres-uuid",
        name: "unit-1",
        x: 32,
        y: 64,
        width: 96,
        height: 128,
        properties: [{ type: "personalAreaPropertyData", ownerId: "mt:38886" }],
      },
    ];
    writeFileSync(input.room, JSON.stringify(sourceWam));
    classifyFixtureRoom(input);
    const { prepared } = prepare(input);
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const loadPolicySnapshot = vi.fn() as never;

    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/non-canonical v4\/v5 area UUID/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(loadPolicySnapshot).not.toHaveBeenCalled();
  });

  it("distinguishes a definitive pre-commit rejection from an indeterminate post-persistence failure", async () => {
    const rejected = prepare();
    const rejectedLive = unchangedLiveState(rejected.input);
    const rejectedFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).endsWith("/upload")) return rejectedLive.fetchImpl(url, init);
      return new Response("rejected", { status: 400 });
    }) as unknown as typeof fetch;
    await expect(
      publishPreparedWorldRelease(rejected.prepared.bundleDir, {
        selection: rejected.input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl: rejectedFetch,
        loadPolicySnapshot: rejectedLive.loadPolicySnapshot,
      }),
    ).rejects.toThrow(/upload failed: HTTP 400/);

    const published = prepare();
    const publishedLive = unchangedLiveState(published.input);
    const publishedFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).endsWith("/upload")) return publishedLive.fetchImpl(url, init);
      return new Response("database unavailable after storage persistence", { status: 503 });
    }) as unknown as typeof fetch;
    const failure = await publishPreparedWorldRelease(published.prepared.bundleDir, {
      selection: published.input.selection,
      authenticationToken: "test-upload-token",
      fetchImpl: publishedFetch,
      loadPolicySnapshot: publishedLive.loadPolicySnapshot,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorldReleasePublicationOutcomeUnknownError);
    expect(failure).toMatchObject({ buildId: "build-1" });
    expect((failure as Error).message).toMatch(/may already be published.*do not republish/s);
    expect(
      vi.mocked(publishedFetch).mock.calls.filter(([url]) => String(url).endsWith("/upload")),
    ).toHaveLength(1);
  });

  it("treats a lost POST response as potentially published and recovers without republishing", async () => {
    const { input, prepared } = prepare();
    const live = unchangedLiveState(input);
    let storageAccepted = false;
    const publishFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).endsWith("/upload")) return live.fetchImpl(url, init);
      storageAccepted = true;
      throw new TypeError("response lost after storage accepted the archive");
    }) as unknown as typeof fetch;

    const failure = await publishPreparedWorldRelease(prepared.bundleDir, {
      selection: input.selection,
      authenticationToken: "test-upload-token",
      fetchImpl: publishFetch,
      loadPolicySnapshot: live.loadPolicySnapshot,
    }).catch((error: unknown) => error);
    expect(storageAccepted).toBe(true);
    expect(failure).toBeInstanceOf(WorldReleasePublicationOutcomeUnknownError);
    expect(failure).toMatchObject({ buildId: "build-1" });
    expect((failure as Error).message).toMatch(/may already be published.*do not republish/s);
    expect(
      vi.mocked(publishFetch).mock.calls.filter(([url]) => String(url).endsWith("/upload")),
    ).toHaveLength(1);

    const recoveryFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const value = String(url);
      expect(value.endsWith("/upload")).toBe(false);
      expect(value.endsWith("/internal/reconcile-published-plot-claims")).toBe(true);
      expect(init?.method).toBe("POST");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const manifest = JSON.parse(String(init?.body));
      expect(manifest).toMatchObject({
        schemaVersion: "world-publication-reconciliation@1",
        publishedWams: {
          schemaVersion: "published-plot-claim-reconciliation@1",
          wams: [{ path: "maps/demo/room.wam", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }],
        },
        predecessorWams: {
          schemaVersion: "world-predecessor-wam-digests@1",
          wams: [{ path: "maps/demo/room.wam", sha256: sha256Hex(input.priorRoom) }],
        },
        plotClassificationSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      return publicationResponse();
    }) as unknown as typeof fetch;
    await expect(
      reconcilePublishedWorldReleasePlotClaims(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token-000000000000000001",
        fetchImpl: recoveryFetch,
      }),
    ).resolves.toMatchObject({ buildId: "build-1" });
    expect(recoveryFetch).toHaveBeenCalledOnce();
  });

  it("reconcile-only is server-fenced, rejects stale candidates, and never uploads", async () => {
    const { input, prepared } = prepare();
    const unsafeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url).endsWith("/upload")).toBe(false);
      expect(init?.method).toBe("POST");
      return new Response(JSON.stringify({ error: "published_plot_claim_candidate_not_live" }), {
        status: 409,
      });
    }) as unknown as typeof fetch;
    await expect(
      reconcilePublishedWorldReleasePlotClaims(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token-000000000000000001",
        fetchImpl: unsafeFetch,
      }),
    ).rejects.toThrow(/candidate is not the exact live world release/);

    let call = 0;
    const safeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const value = String(url);
      expect(value.endsWith("/upload")).toBe(false);
      expect(value.endsWith("/internal/reconcile-published-plot-claims")).toBe(true);
      expect(init?.method).toBe("POST");
      call++;
      return publicationResponse(
        call === 1 ? { ...EMPTY_CLAIM_RESULT, inserted: 1 } : EMPTY_CLAIM_RESULT,
      );
    }) as unknown as typeof fetch;
    const recoveryOptions = {
      selection: input.selection,
      authenticationToken: "test-upload-token-000000000000000001",
      fetchImpl: safeFetch,
    };
    await expect(
      reconcilePublishedWorldReleasePlotClaims(prepared.bundleDir, recoveryOptions),
    ).resolves.toMatchObject({ buildId: "build-1", plotClaims: { inserted: 1 } });
    await expect(
      reconcilePublishedWorldReleasePlotClaims(prepared.bundleDir, recoveryOptions),
    ).resolves.toMatchObject({ buildId: "build-1", plotClaims: EMPTY_CLAIM_RESULT });
    for (const [url, init] of vi.mocked(safeFetch).mock.calls) {
      expect(String(url).endsWith("/upload")).toBe(false);
      expect(init?.method).toBe("POST");
    }
    expect(safeFetch).toHaveBeenCalledTimes(2);
  });

  it("rejects archive, manifest, or rollback tampering before any POST", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const loadPolicySnapshot = vi.fn() as never;

    const first = prepare();
    writeFileSync(first.prepared.archivePath, Buffer.alloc(first.prepared.archiveBytes.length, 1));
    await expect(
      publishPreparedWorldRelease(first.prepared.bundleDir, {
        selection: first.input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/archive SHA-256/);

    const second = prepare();
    writeFileSync(second.prepared.lpcManifestPath, "{}\n");
    await expect(
      publishPreparedWorldRelease(second.prepared.bundleDir, {
        selection: second.input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow();

    const third = prepare();
    writeFileSync(
      join(third.prepared.bundleDir, "overlay-snapshot", "maps", "demo", "room.wam"),
      "tampered rollback",
    );
    await expect(
      publishPreparedWorldRelease(third.prepared.bundleDir, {
        selection: third.input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/rollback bytes do not match/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects the wrong publication namespace or public origins before any fetch", async () => {
    const { input, prepared } = prepare();
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const loadPolicySnapshot = vi.fn() as never;
    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: {
          ...input.selection,
          target: { ...input.target, directory: "maps/test" },
        },
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/only the canonical/);
    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: {
          ...input.selection,
          target: { ...input.target, playBase: "https://other-play.example.test" },
        },
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/target does not match/);

    for (const selection of [
      {
        ...input.selection,
        target: { ...input.target, appBase: "https://other-app.example.test" },
      },
      {
        ...input.selection,
        databaseUrl: "postgres://platform:secret@other-db.example.test:5432/platform",
        registry: { ...input.selection.registry, databaseHost: "other-db.example.test" },
      },
    ]) {
      await expect(
        publishPreparedWorldRelease(prepared.bundleDir, {
          selection,
          authenticationToken: "test-upload-token",
          fetchImpl,
          loadPolicySnapshot,
        }),
      ).rejects.toThrow(/target does not match/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(loadPolicySnapshot).not.toHaveBeenCalled();
  });

  it("allows same-target staff collections but rejects cross-origin custom collections", () => {
    const allowed = fixture();
    const allowedWam = JSON.parse(readFileSync(allowed.room, "utf8"));
    allowedWam.entityCollections.push({
      url: "https://play.example.test/collections/StaffCustomPack.json",
      type: "file",
    });
    writeFileSync(allowed.room, JSON.stringify(allowedWam));
    const allowedPrepared = prepare(allowed).prepared;
    expect(() =>
      assertReleaseArchiveTarget(
        allowedPrepared.archiveBytes,
        allowedPrepared.archiveEntries,
        allowed.target.playBase,
        allowed.target.mapStorageUrl,
      ),
    ).not.toThrow();

    const foreign = fixture();
    const foreignWam = JSON.parse(readFileSync(foreign.room, "utf8"));
    foreignWam.entityCollections.push({
      url: "https://foreign.example.test/collections/StaffCustomPack.json",
      type: "file",
    });
    writeFileSync(foreign.room, JSON.stringify(foreignWam));
    const foreignPrepared = prepare(foreign).prepared;
    expect(() =>
      assertReleaseArchiveTarget(
        foreignPrepared.archiveBytes,
        foreignPrepared.archiveEntries,
        foreign.target.playBase,
        foreign.target.mapStorageUrl,
      ),
    ).toThrow(/unapproved origin/);
  });

  it("rejects a coincident-policy registry with the wrong world identity before map reads", async () => {
    const { input, prepared } = prepare();
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const loadPolicySnapshot = vi.fn(async () => ({
      ...policySnapshot("merge"),
      worldId: "22222222-2222-4222-8222-222222222222",
    }));
    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/default world does not match/);
    expect(loadPolicySnapshot).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("blocks review-window byte drift and policy drift with zero POSTs", async () => {
    const bytesCase = prepare();
    const bytesFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("/maps")) {
        return new Response(JSON.stringify({ maps: { "maps/demo/room.wam": {} } }), {
          status: 200,
        });
      }
      return new Response("changed staff bytes", { status: 200 });
    }) as unknown as typeof fetch;
    await expect(
      publishPreparedWorldRelease(bytesCase.prepared.bundleDir, {
        selection: bytesCase.input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl: bytesFetch,
        loadPolicySnapshot: async () => policySnapshot("merge"),
      }),
    ).rejects.toThrow(/served room changed during review/);
    expect(vi.mocked(bytesFetch).mock.calls.some(([url]) => String(url).endsWith("/upload"))).toBe(
      false,
    );

    const policyCase = prepare();
    const live = unchangedLiveState(policyCase.input);
    const loadPolicySnapshot = vi
      .fn()
      .mockResolvedValueOnce(policySnapshot("merge"))
      .mockResolvedValueOnce(policySnapshot("frozen"));
    await expect(
      publishPreparedWorldRelease(policyCase.prepared.bundleDir, {
        selection: policyCase.input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl: live.fetchImpl,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/overlay policy changed during review/);
    expect(
      vi.mocked(live.fetchImpl).mock.calls.some(([url]) => String(url).endsWith("/upload")),
    ).toBe(false);

    const worldCase = prepare();
    const worldLive = unchangedLiveState(worldCase.input);
    const driftingWorld = vi
      .fn()
      .mockResolvedValueOnce(policySnapshot("merge"))
      .mockResolvedValueOnce({
        ...policySnapshot("merge"),
        worldId: "22222222-2222-4222-8222-222222222222",
      });
    await expect(
      publishPreparedWorldRelease(worldCase.prepared.bundleDir, {
        selection: worldCase.input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl: worldLive.fetchImpl,
        loadPolicySnapshot: driftingWorld,
      }),
    ).rejects.toThrow(/default world does not match/);
    expect(
      vi.mocked(worldLive.fetchImpl).mock.calls.some(([url]) => String(url).endsWith("/upload")),
    ).toBe(false);
  });

  it("blocks final inventory drift after byte verification with zero POSTs", async () => {
    const { input, prepared } = prepare();
    let inventoryReads = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const value = String(url);
      if (value.endsWith("/maps")) {
        inventoryReads++;
        return new Response(
          JSON.stringify({
            maps: inventoryReads === 1 ? { "maps/demo/room.wam": {} } : {},
          }),
          { status: 200 },
        );
      }
      if (value.endsWith("/maps/demo/room.wam")) {
        return new Response(input.priorRoom, { status: 200 });
      }
      if (value.endsWith("/upload")) {
        return new Response("unexpected upload", { status: 200 });
      }
      throw new Error(`unexpected fetch ${value}`);
    }) as unknown as typeof fetch;

    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot: async () => policySnapshot("merge"),
      }),
    ).rejects.toThrow(/served room disappeared during review/);
    expect(inventoryReads).toBe(2);
    expect(vi.mocked(fetchImpl).mock.calls.some(([url]) => String(url).endsWith("/upload"))).toBe(
      false,
    );
  });

  it("blocks a late served-only room before upload instead of silently deleting it", async () => {
    const { input, prepared } = prepare();
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const value = String(url);
      if (value.endsWith("/maps")) {
        return new Response(
          JSON.stringify({
            maps: {
              "maps/demo/room.wam": {},
              "maps/removed-but-late-claimed.wam": {},
            },
          }),
          { status: 200 },
        );
      }
      if (value.endsWith("/upload")) {
        return new Response("unexpected upload", { status: 200 });
      }
      throw new Error(`unexpected fetch ${value}`);
    }) as unknown as typeof fetch;

    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot: async () => policySnapshot("merge"),
      }),
    ).rejects.toThrow(/served WAM inventory for this namespace changed/);
    expect(vi.mocked(fetchImpl).mock.calls.some(([url]) => String(url).endsWith("/upload"))).toBe(
      false,
    );
  });

  /**
   * map-storage held 15 orphaned WAMs under `maps-cache-smoke/` from a retired
   * smoke test. A release governs one namespace and neither ships nor prunes the
   * others, so unrelated content beside the world must not make publication
   * impossible — while a change INSIDE the namespace still blocks (above).
   */
  it("ignores a foreign served namespace during the pre-upload inventory recheck", async () => {
    const { input, prepared } = prepare();
    const live = unchangedLiveState(input);
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/maps")) {
        return new Response(
          JSON.stringify({
            maps: {
              "maps/demo/room.wam": {},
              "maps-cache-smoke/zoo/terrain.wam": {},
              "maps-cache-smoke/interiors/shelter.wam": {},
            },
          }),
          { status: 200 },
        );
      }
      return live.fetchImpl(url, init);
    }) as unknown as typeof fetch;

    const published = await publishPreparedWorldRelease(prepared.bundleDir, {
      selection: input.selection,
      authenticationToken: "test-upload-token",
      fetchImpl,
      loadPolicySnapshot: live.loadPolicySnapshot,
    });
    expect(published.record.buildId).toBe("build-1");
    expect(vi.mocked(fetchImpl).mock.calls.some(([url]) => String(url).endsWith("/upload"))).toBe(
      true,
    );
  });

  it("rejects a redirected live inventory before an upload POST", async () => {
    const { input, prepared } = prepare();
    const response = new Response(JSON.stringify({ maps: { "maps/demo/room.wam": {} } }), {
      status: 200,
    });
    Object.defineProperties(response, {
      redirected: { value: true },
      url: { value: "https://other.example.test/maps" },
    });
    const fetchImpl = vi.fn(async () => response) as unknown as typeof fetch;
    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot: async () => policySnapshot("merge"),
      }),
    ).rejects.toThrow(/inventory redirected/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("records first-deploy absence even on regenerate and blocks if the room appears", async () => {
    const input = fixture();
    input.overlay = {
      backupFailures: [],
      policies: new Map([["maps/demo/room.wam", "regenerate"]]),
      servedPaths: [],
      servedSnapshotBytes: new Map(),
    };
    const { prepared } = prepare(input);
    expect(prepared.record.overlay.snapshotId).toMatch(/^[0-9a-f]{64}$/);
    expect(prepared.overlaySnapshot.rooms[0]).toMatchObject({
      path: "maps/demo/room.wam",
      policy: "regenerate",
      prior: null,
    });
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ maps: { "maps/demo/room.wam": {} } }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(
      publishPreparedWorldRelease(prepared.bundleDir, {
        selection: input.selection,
        authenticationToken: "test-upload-token",
        fetchImpl,
        loadPolicySnapshot: async () => policySnapshot("regenerate"),
      }),
    ).rejects.toThrow(/first-deploy room appeared during review/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("blocks canonical preparation on any incomplete overlay backup", () => {
    const input = fixture();
    input.overlay = {
      ...input.overlay,
      backupFailures: ["maps/other.wam (HTTP 500)"],
    };
    expect(() => prepare(input)).toThrow(/unreadable overlay backup/);
    expect(existsSync(join(input.releaseRoot, "build-1"))).toBe(false);
  });

  it("rejects mismatched archived WOKA bytes", () => {
    const wrongWoka = fixture();
    writeFileSync(join(wrongWoka.dist, "wokas", "lpc", "survivor.png"), png(8));
    expect(() => prepare(wrongWoka)).toThrow(
      /runtime artifact bytes do not match evidence.*wokas\/lpc\/survivor/u,
    );
  });

  it("embeds the exact changelog bytes at the versioned archive entry", () => {
    const { prepared } = prepare();
    const embedded = execFileSync("unzip", [
      "-p",
      prepared.archivePath,
      "changelog/CHANGELOG-0.1.1.json",
    ]);
    expect(Buffer.from(embedded).equals(TEST_CHANGELOG_BYTES)).toBe(true);
  });

  it("revalidates the embedded classification manifest against exact archive WAMs", () => {
    const { prepared } = prepare();
    const replacementRoot = tempRoot();
    const mutatedArchive = join(replacementRoot, "dist.zip");
    writeFileSync(mutatedArchive, prepared.archiveBytes);
    const replacementPath = join(replacementRoot, PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH);
    mkdirSync(join(replacementRoot, "metadata"), { recursive: true });
    writeFileSync(
      replacementPath,
      renderPlotClassificationManifest({
        schemaVersion: "plot-classification-manifest@1",
        rooms: [{ path: "maps/demo/room.wam", plotType: "home" }],
      }),
    );
    execFileSync("zip", ["-q", "-d", mutatedArchive, PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH]);
    execFileSync("zip", ["-q", mutatedArchive, PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH], {
      cwd: replacementRoot,
    });
    const mutatedBytes = readFileSync(mutatedArchive);
    expect(() =>
      assertReleaseArchive(
        {
          ...prepared.record,
          archive: { sha256: sha256Hex(mutatedBytes), byteLength: mutatedBytes.byteLength },
        },
        mutatedBytes,
        prepared.lpcManifestBytes,
      ),
    ).toThrow(/missing WAM marker home/);
  });

  it("rejects a changelog entry that does not name this release", () => {
    const input = fixture();
    expect(() =>
      prepareWorldReleaseArchive({
        releaseVersion: "0.1.1",
        bumpClass: "patch",
        predecessor: {
          releaseVersion: "0.1.0",
          recordSha256: "c".repeat(64),
        },
        gitSha: "a".repeat(40),
        targetNamespace: input.target.directory,
        target: recordTargetForSelection(input.selection, {
          worldId: WORLD_ID,
          worldSlug: WORLD_SLUG,
        }),
        overlay: input.overlay,
        plotClassificationManifest: input.plotClassificationManifest,
        distDir: input.dist,
        releaseRoot: input.releaseRoot,
        lpcManifestPath: input.lpcManifestPath,
        v5bHEvidenceBytes: input.v5bHEvidenceBytes,
        changelog: {
          entryName: "changelog/CHANGELOG-9.9.9.json",
          jsonBytes: TEST_CHANGELOG_BYTES,
        },
      }),
    ).toThrow(/does not name this release/);
    expect(existsSync(join(input.releaseRoot, "build-1"))).toBe(false);
  });

  it("refuses to overwrite an existing immutable build-id bundle", () => {
    const { input, prepared } = prepare();
    expect(() =>
      prepareWorldReleaseArchive({
        releaseVersion: "0.1.1",
        bumpClass: "patch",
        predecessor: {
          releaseVersion: "0.1.0",
          recordSha256: "c".repeat(64),
        },
        gitSha: "a".repeat(40),
        targetNamespace: input.target.directory,
        target: recordTargetForSelection(input.selection, {
          worldId: WORLD_ID,
          worldSlug: WORLD_SLUG,
        }),
        overlay: input.overlay,
        plotClassificationManifest: input.plotClassificationManifest,
        distDir: input.dist,
        releaseRoot: input.releaseRoot,
        lpcManifestPath: input.lpcManifestPath,
        v5bHEvidenceBytes: input.v5bHEvidenceBytes,
        changelog: {
          entryName: "changelog/CHANGELOG-0.1.1.json",
          jsonBytes: TEST_CHANGELOG_BYTES,
        },
      }),
    ).toThrow(/bundle already exists/);
    expect(readPreparedWorldRelease(prepared.bundleDir).record.buildId).toBe("build-1");
  });
});
