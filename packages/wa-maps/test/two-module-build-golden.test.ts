import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { creditFilesForEntry } from "../packs/catalog.ts";
import { CHARACTER_SOURCE_FOLDERS, SHIPPED_PACKS } from "../packs/shipped.ts";
import { renderShippedAttributionEntries, shippedCreditFiles } from "../src/attribution.ts";
import { sha256Hex } from "../src/spec/canonical-json.ts";
import type { BuildInputsV1 } from "../src/spec/build-inputs.ts";
import { externalModuleRowsSha256 } from "../src/spec/rollout-flags.ts";
import { currentEntityCollections } from "../src/spec/validate-inputs.ts";
import {
  collisionMaskSha256,
  evaluateFixtureLobbyCollision,
  evaluateLobbyScriptBinding,
  executeFixture,
  FIXTURE_ROOT,
  fixtureRuntimeRoomPaths,
  fixtureLobbyScriptCandidate,
  LOBBY_PACK_ORDER,
  verifyRuntimeSourceManifest,
  type ArtifactDigest,
  type CapturedAssetCatalog,
  type CollisionMaskOracle,
  type FixtureExecution,
  type RuntimeSourceManifest,
} from "./fixtures/build/two-modules/fixture-lib.ts";

interface FixtureArtifactDigests {
  schemaVersion: string;
  runtimeArtifacts: ArtifactDigest[];
  metadataArtifacts: ArtifactDigest[];
}

interface FixtureManifest {
  schemaVersion: string;
  fixtureProfile: string;
  publishable: boolean;
  contentHash: string;
  inputSnapshotHash: string;
  runtimeArtifacts: ArtifactDigest[];
  metadataArtifacts: ArtifactDigest[];
  dependencies: {
    id: string;
    kind: string;
    outputMode?: string;
    catalogEntryIds: string[];
    catalogRecords: {
      folder: string;
      electedLicense: string;
      creditsFile: string | null;
      creditFiles: { folder: string; path: string }[];
      sourceMode: string;
    }[];
    attributionPaths: string[];
    emittedArtifactPaths: string[];
    sourceInputKind: string;
    sourceInputSha256: string[];
  }[];
  attribution: {
    mainSha256: string;
    creditSourceMode: string;
    literalElectedCreditFileByteParity: string;
    proxyCreditFiles: ArtifactDigest[];
  };
  compatibilityEvidence: {
    lobby: {
      registeredPackOrder: string[];
      script: { path: string; generator: string; sha256: string };
      physicallyEmittedTilesetArtifacts: string[];
      entityCollections: { url: string; type: string }[];
      wamOrderingProfileSource: { path: string; sha256: string; byteLength: number };
      fullWamTopLevelKeyOrder: string[];
      goldenWamTopLevelKeyOrder: string[];
      presentWamTopLevelKeyOrder: string[];
      observedWamTopLevelKeyOrder: string[];
    };
  };
}

interface FixtureValidationReport {
  schemaVersion: string;
  status: string;
  summary: { passed: number; failed: number; warnings: number; exemptedWarnings: number };
  checks: {
    id: string;
    checkId: string;
    status: string;
    scopeId: string;
    entityId: string | null;
    location: { path: string | null };
  }[];
}

const buildInputsBytes = readFileSync(join(FIXTURE_ROOT, "build-inputs.json"), "utf8");
const buildInputs = JSON.parse(buildInputsBytes) as BuildInputsV1;
const checkedAssetCatalog = JSON.parse(
  readFileSync(join(FIXTURE_ROOT, ...buildInputs.catalogs.assetCatalog.path.split("/")), "utf8"),
) as CapturedAssetCatalog;
const runtimeSourceManifestPath = (
  buildInputs.policies as {
    fixtureHarness: { runtimeSourceManifest: { path: string } };
  }
).fixtureHarness.runtimeSourceManifest.path;
const checkedRuntimeSourceManifest = JSON.parse(
  readFileSync(join(FIXTURE_ROOT, ...runtimeSourceManifestPath.split("/")), "utf8"),
) as RuntimeSourceManifest;
const expectedArtifactDigestsBytes = readFileSync(
  join(FIXTURE_ROOT, "artifact-digests.json"),
  "utf8",
);
const expectedValidationReportBytes = readFileSync(
  join(FIXTURE_ROOT, "validation-report.json"),
  "utf8",
);
const expectedBuildManifestBytes = readFileSync(join(FIXTURE_ROOT, "build-manifest.json"), "utf8");

let execution: FixtureExecution;
let artifacts: FixtureArtifactDigests;
let manifest: FixtureManifest;
let report: FixtureValidationReport;

describe.runIf(process.platform === "linux")(
  "complete two-module build compatibility fixture",
  () => {
    beforeAll(async () => {
      execution = await executeFixture(buildInputs, buildInputsBytes);
      artifacts = execution.artifactDigests as unknown as FixtureArtifactDigests;
      manifest = execution.buildManifest as unknown as FixtureManifest;
      report = execution.validationReport as unknown as FixtureValidationReport;
    }, 120_000);

    it("treats the captured build-input bytes as the sole execution authority", async () => {
      const conflictingObject = structuredClone(buildInputs);
      conflictingObject.seed = "conflicting-object-must-not-drive-output";
      await expect(executeFixture(conflictingObject, buildInputsBytes)).rejects.toThrow(
        /bytes and the supplied BuildInputs object differ/,
      );
    });

    it("normalizes module row permutations before deriving runtime order", () => {
      const reversed = structuredClone(buildInputs);
      reversed.external.moduleInput.modules.reverse();

      expect(fixtureRuntimeRoomPaths(reversed)).toEqual(fixtureRuntimeRoomPaths(buildInputs));
      expect(fixtureRuntimeRoomPaths(reversed)).toEqual([
        "lobby/module-lobby",
        "modules/wave1-listening-station",
        "modules/wave2-grave-silence",
      ]);
    });

    it("captures the source-selected semantic Shelter provider", () => {
      expect(buildInputs.rollout.shelterProvider).toBe("semantic-primary");
    });

    it("derives collision parity from the checked mask and rejects a mutated oracle", () => {
      const collisionOraclePath = (
        buildInputs.policies as {
          fixtureHarness: { collisionOracle: { path: string } };
        }
      ).fixtureHarness.collisionOracle.path;
      const oracle = JSON.parse(
        readFileSync(join(FIXTURE_ROOT, ...collisionOraclePath.split("/")), "utf8"),
      ) as CollisionMaskOracle;
      expect(evaluateFixtureLobbyCollision(buildInputs, oracle)).toMatchObject({ matches: true });

      const mutated = structuredClone(oracle);
      expect(mutated.blockedSpans.pop()).toBeDefined();
      mutated.maskSha256 = collisionMaskSha256(mutated);
      const negative = evaluateFixtureLobbyCollision(buildInputs, mutated);
      expect(negative.oracleSelfDigest).toBe(mutated.maskSha256);
      expect(negative.matches).toBe(false);
    });

    it("binds every consumer to bounded substitutes and rejects closure mutations", () => {
      const sourceManifest = checkedRuntimeSourceManifest;

      expect(() => verifyRuntimeSourceManifest(sourceManifest, checkedAssetCatalog)).not.toThrow();
      expect(sourceManifest.schemaVersion).toBe("runtime-source-manifest@2");
      expect(sourceManifest.processedAtlasSources).toHaveLength(SHIPPED_PACKS.length);
      expect(
        sourceManifest.processedAtlasSources.every(
          (entry) =>
            entry.productionSourcePath.startsWith("assets/") &&
            entry.fixtureSubstitute.kind === "project-owned-deterministic-synthetic-png" &&
            entry.fixtureSubstitute.generatorId === "two-module-project-owned-sparse-atlas-v1",
        ),
      ).toBe(true);
      expect(sourceManifest.creditSources).toHaveLength(
        shippedCreditFiles(checkedAssetCatalog.records).length,
      );
      expect(
        sourceManifest.creditSources.every(
          (entry) =>
            entry.productionSourcePath.startsWith("assets/") &&
            entry.targetPath.startsWith("credits/") &&
            entry.fixtureSubstitute.kind === "catalog-metadata-credit-proxy" &&
            entry.fixtureSubstitute.generatorId === "two-module-catalog-credit-proxy-v1",
        ),
      ).toBe(true);

      const exteriorOwner = checkedAssetCatalog.records.find(
        (entry) => entry.folder === "lpc-revised-exterior-tilesets",
      )!;
      const physicalSource = checkedAssetCatalog.records.find(
        (entry) => entry.folder === "lpc-revised-upstream",
      )!;
      expect(creditFilesForEntry(exteriorOwner)).toContainEqual({
        folder: physicalSource.folder,
        path: "Credits.txt",
      });
      const capturedFolders = new Set(checkedAssetCatalog.records.map((entry) => entry.folder));
      for (const owner of checkedAssetCatalog.records) {
        for (const ref of creditFilesForEntry(owner)) {
          expect(capturedFolders.has(ref.folder), `${owner.folder} -> ${ref.folder}`).toBe(true);
        }
      }
      const crossFolderCredit = sourceManifest.creditSources.find(
        (entry) => entry.targetPath === "credits/lpc-revised-upstream/Credits.txt",
      );
      expect(crossFolderCredit).toMatchObject({
        folder: physicalSource.folder,
        productionSourcePath: "assets/lpc-revised-upstream/Credits.txt",
        targetPath: "credits/lpc-revised-upstream/Credits.txt",
        fixtureSubstitute: {
          catalogMetadata: {
            title: physicalSource.title,
            vendor: physicalSource.vendor,
          },
        },
      });
      expect(crossFolderCredit?.fixtureSubstitute.catalogMetadata.title).not.toBe(
        exteriorOwner.title,
      );
      expect(
        sourceManifest.creditSources.some(
          (entry) =>
            entry.targetPath ===
            "credits/lpc-windows-doors/lpc-windows-doors-v2/CREDITS-windows-doors.txt",
        ),
      ).toBe(true);

      const mutatedAtlas = structuredClone(sourceManifest);
      mutatedAtlas.processedAtlasSources[0]!.sha256 = "0".repeat(64);
      expect(() => verifyRuntimeSourceManifest(mutatedAtlas, checkedAssetCatalog)).toThrow(
        /atlas digest mismatch/,
      );

      const mutatedAtlasGeometry = structuredClone(sourceManifest);
      mutatedAtlasGeometry.processedAtlasSources[0]!.fixtureSubstitute.geometry.width += 1;
      expect(() => verifyRuntimeSourceManifest(mutatedAtlasGeometry, checkedAssetCatalog)).toThrow(
        /atlas substitute differs/,
      );

      const mutatedCreditDigest = structuredClone(sourceManifest);
      mutatedCreditDigest.creditSources[0]!.sha256 = "0".repeat(64);
      expect(() => verifyRuntimeSourceManifest(mutatedCreditDigest, checkedAssetCatalog)).toThrow(
        /credit digest mismatch/,
      );

      const mutatedCreditMetadata = structuredClone(sourceManifest);
      mutatedCreditMetadata.creditSources[0]!.fixtureSubstitute.catalogMetadata.title +=
        " mutation";
      expect(() => verifyRuntimeSourceManifest(mutatedCreditMetadata, checkedAssetCatalog)).toThrow(
        /credit substitute differs/,
      );

      const mutatedCrossFolderTarget = structuredClone(sourceManifest);
      const mutatedCrossFolderCredit = mutatedCrossFolderTarget.creditSources.find(
        (entry) => entry.targetPath === "credits/lpc-revised-upstream/Credits.txt",
      )!;
      mutatedCrossFolderCredit.targetPath = "credits/lpc-revised-exterior-tilesets/Credits.txt";
      expect(() =>
        verifyRuntimeSourceManifest(mutatedCrossFolderTarget, checkedAssetCatalog),
      ).toThrow(/credit source set/);

      const reorderedCredits = structuredClone(sourceManifest);
      reorderedCredits.creditSources.reverse();
      expect(() => verifyRuntimeSourceManifest(reorderedCredits, checkedAssetCatalog)).toThrow(
        /credit source set/,
      );

      const incompleteCredits = structuredClone(sourceManifest);
      expect(incompleteCredits.creditSources.pop()).toBeDefined();
      expect(() => verifyRuntimeSourceManifest(incompleteCredits, checkedAssetCatalog)).toThrow(
        /credit source set/,
      );

      const missingPhysicalCatalogRecord = structuredClone(checkedAssetCatalog);
      missingPhysicalCatalogRecord.records = missingPhysicalCatalogRecord.records.filter(
        (entry) => entry.folder !== "lpc-revised-upstream",
      );
      expect(() =>
        verifyRuntimeSourceManifest(sourceManifest, missingPhysicalCatalogRecord),
      ).toThrow(/exactly one lpc-revised-upstream record/);
    }, 30_000);

    it("binds the TMJ script property to the emitted file and rejects a path escape", () => {
      const candidate = fixtureLobbyScriptCandidate(buildInputs);
      expect(evaluateLobbyScriptBinding(candidate)).toMatchObject({
        matches: true,
        propertyCount: 1,
        propertyValid: true,
        resolvedPath: "lobby/module-lobby.js",
        artifactBound: true,
      });

      const mutated = structuredClone(candidate);
      const scriptProperty = mutated.tmj.properties?.find((property) => property.name === "script");
      if (!scriptProperty) throw new Error("fixture lobby has no script property");
      scriptProperty.value = "../escape.js";
      expect(evaluateLobbyScriptBinding(mutated)).toMatchObject({
        matches: false,
        propertyValid: false,
        resolvedPath: null,
      });
    });

    it("uses one exact checked-module authority with no placeholders", () => {
      const moduleInput = buildInputs.external.moduleInput;
      expect(moduleInput.mode).toBe("checked-fixture");
      if (moduleInput.mode !== "checked-fixture")
        throw new Error("fixture is not checked-module mode");
      const moduleFixtureBytes = readFileSync(join(FIXTURE_ROOT, moduleInput.fixturePath));
      expect(sha256Hex(moduleFixtureBytes)).toBe(moduleInput.fixtureSha256);
      expect(externalModuleRowsSha256(moduleInput.modules)).toBe(moduleInput.rowsSha256);
      expect(moduleInput.modules).toHaveLength(2);

      for (const [name, bytes] of [
        ["build-inputs.json", buildInputsBytes],
        ["artifact-digests.json", expectedArtifactDigestsBytes],
        ["validation-report.json", expectedValidationReportBytes],
        ["build-manifest.json", expectedBuildManifestBytes],
      ] as const) {
        expect(bytes, name).not.toMatch(/\.{3}|<[^>]+>|placeholder|\btodo\b/i);
      }
      expect(buildInputsBytes).not.toContain("externalModuleMode");
      expect(buildInputsBytes).not.toMatch(/deploymentId|capturedAt|timestamp/i);

      const apiOracle = JSON.parse(
        readFileSync(
          join(FIXTURE_ROOT, "inputs/compatibility/api-world-registry-oracle.json"),
          "utf8",
        ),
      ) as { sourceCompiler: unknown };
      expect(buildInputs.compatibilityOracle.compiler).toEqual(apiOracle.sourceCompiler);

      const runtimeToolchain = (
        buildInputs.policies as {
          fixtureHarness: {
            runtimeToolchain: {
              platform: string;
              architecture: string;
              nodeVersion: string;
              zlibVersion: string;
            };
          };
        }
      ).fixtureHarness.runtimeToolchain;
      expect(runtimeToolchain).toMatchObject({
        platform: "linux",
        architecture: process.arch,
        nodeVersion: process.version,
        zlibVersion: process.versions.zlib,
      });
    });

    it("reproduces every normative evidence document byte for byte", () => {
      expect(execution.artifactDigestsBytes).toBe(expectedArtifactDigestsBytes);
      expect(execution.validationReportBytes).toBe(expectedValidationReportBytes);
      expect(execution.buildManifestBytes).toBe(expectedBuildManifestBytes);
      expect(manifest.schemaVersion).toBe("build-manifest@1");
      expect(manifest.fixtureProfile).toBe("hermetic-substitute");
      expect(manifest.publishable).toBe(false);
      expect(artifacts.schemaVersion).toBe("artifact-digests@1");
      expect(report.schemaVersion).toBe("validation-report@1");
    });

    it("locks the lobby pack order, script, collection order, and full physical inventory", () => {
      expect(manifest.compatibilityEvidence.lobby.registeredPackOrder).toEqual([
        ...LOBBY_PACK_ORDER,
        "module-lobby-light",
      ]);
      expect(manifest.compatibilityEvidence.lobby.script).toMatchObject({
        path: "lobby/module-lobby.js",
        generator: "legacy.module-lobby-door-script-v1",
      });
      expect(manifest.compatibilityEvidence.lobby.entityCollections).toEqual(
        currentEntityCollections(
          buildInputs.external.publicRuntime.playBaseUrl,
          buildInputs.external.publicRuntime.mapsBaseUrl,
        ),
      );
      const wamGoldenBytes = readFileSync(
        join(
          FIXTURE_ROOT,
          ...manifest.compatibilityEvidence.lobby.wamOrderingProfileSource.path.split("/"),
        ),
      );
      expect(sha256Hex(wamGoldenBytes)).toBe(
        manifest.compatibilityEvidence.lobby.wamOrderingProfileSource.sha256,
      );
      expect(wamGoldenBytes.byteLength).toBe(
        manifest.compatibilityEvidence.lobby.wamOrderingProfileSource.byteLength,
      );
      expect(manifest.compatibilityEvidence.lobby.goldenWamTopLevelKeyOrder).toEqual(
        Object.keys(JSON.parse(wamGoldenBytes.toString("utf8")) as Record<string, unknown>),
      );
      expect(manifest.compatibilityEvidence.lobby.goldenWamTopLevelKeyOrder).toEqual(
        manifest.compatibilityEvidence.lobby.fullWamTopLevelKeyOrder,
      );
      expect(
        manifest.compatibilityEvidence.lobby.fullWamTopLevelKeyOrder.indexOf("vendor"),
      ).toBeLessThan(
        manifest.compatibilityEvidence.lobby.fullWamTopLevelKeyOrder.indexOf("metadata"),
      );
      expect(manifest.compatibilityEvidence.lobby.observedWamTopLevelKeyOrder).toEqual(
        manifest.compatibilityEvidence.lobby.presentWamTopLevelKeyOrder,
      );

      const expectedLobbyTilesets = [
        "lobby/tilesets/synthetic.png",
        "lobby/tilesets/module-lobby-light.png",
        ...SHIPPED_PACKS.map((entry) => `lobby/tilesets/${entry.pack.name}.png`),
      ].sort();
      expect(manifest.compatibilityEvidence.lobby.physicallyEmittedTilesetArtifacts).toEqual(
        expectedLobbyTilesets,
      );
      const runtimePaths = new Set(manifest.runtimeArtifacts.map((artifact) => artifact.path));
      for (const required of [
        "lobby/module-lobby.tmj",
        "lobby/module-lobby.wam",
        "lobby/module-lobby.js",
        ...expectedLobbyTilesets,
      ]) {
        expect(runtimePaths.has(required), required).toBe(true);
      }
    });

    it("records actual nested credit paths and catalog-derived license closure", () => {
      const runtimePaths = new Set(manifest.runtimeArtifacts.map((artifact) => artifact.path));
      for (const path of [
        "ATTRIBUTION.md",
        "credits/lpc-bricks/lpc-bricks-v6/CREDITS-bricks.txt",
        "credits/lpc-floors/lpc-floors/CREDITS-floors.txt",
        "credits/lpc-containers/container-v4_1/CREDITS-container.txt",
        "credits/lpc-revised-upstream/Credits.txt",
        "credits/lpc-windows-doors/SOURCE.txt",
        "credits/lpc-windows-doors/lpc-windows-doors-v2/CREDITS-windows-doors.txt",
        "credits/universal-lpc-generator/CREDITS.csv",
        "credits/universal-lpc-generator/LICENSE",
      ]) {
        expect(runtimePaths.has(path), path).toBe(true);
      }

      for (const id of [
        "pack.lpcr-terrain",
        "pack.lpcu-props",
        "pack.props-doors",
        "pack.props-windows",
      ]) {
        const dependency = manifest.dependencies.find((entry) => entry.id === id);
        expect(dependency, id).toBeDefined();
        expect(dependency?.catalogRecords.length, id).toBeGreaterThan(0);
        expect(
          dependency?.catalogRecords.every((record) => Boolean(record.electedLicense)),
          id,
        ).toBe(true);
        expect(
          dependency?.catalogRecords.every((record) => record.sourceMode === "catalog-proxy"),
          id,
        ).toBe(true);
        expect(dependency?.attributionPaths).toContain("ATTRIBUTION.md");
        expect(dependency?.sourceInputKind).toBe("deterministic-fixture-atlas");
        expect(dependency?.sourceInputSha256).toHaveLength(1);
      }

      for (const dependency of manifest.dependencies.filter(
        (entry) => entry.kind === "asset-pack" || entry.kind === "pipeline-asset",
      )) {
        const exactAttributionPaths = Array.from(
          new Set([
            "ATTRIBUTION.md",
            ...dependency.catalogRecords.flatMap((record) =>
              record.creditFiles.map((ref) => `credits/${ref.folder}/${ref.path}`),
            ),
          ]),
        ).sort();
        expect(dependency.attributionPaths, dependency.id).toEqual(exactAttributionPaths);
      }

      const terrainDependency = manifest.dependencies.find(
        (entry) => entry.id === "pack.lpcr-terrain",
      )!;
      expect(
        terrainDependency.catalogRecords.find(
          (record) => record.folder === "lpc-revised-exterior-tilesets",
        )?.creditFiles,
      ).toEqual([{ folder: "lpc-revised-upstream", path: "Credits.txt" }]);
      expect(terrainDependency.catalogEntryIds).toContain("lpc-revised-upstream");
      expect(terrainDependency.attributionPaths).toContain(
        "credits/lpc-revised-upstream/Credits.txt",
      );

      const doorsDependency = manifest.dependencies.find(
        (entry) => entry.id === "pack.props-doors",
      )!;
      expect(
        doorsDependency.catalogRecords.find((record) => record.folder === "lpc-windows-doors")
          ?.creditFiles,
      ).toEqual([
        { folder: "lpc-windows-doors", path: "SOURCE.txt" },
        {
          folder: "lpc-windows-doors",
          path: "lpc-windows-doors-v2/CREDITS-windows-doors.txt",
        },
      ]);
      expect(doorsDependency.attributionPaths).toEqual(
        expect.arrayContaining([
          "credits/lpc-windows-doors/SOURCE.txt",
          "credits/lpc-windows-doors/lpc-windows-doors-v2/CREDITS-windows-doors.txt",
        ]),
      );

      const scriptDependency = manifest.dependencies.find((entry) =>
        entry.id.startsWith("script."),
      );
      expect(scriptDependency?.sourceInputKind).toBe("project-source");
      expect(scriptDependency?.sourceInputSha256).toHaveLength(1);
      const characterPipeline = manifest.dependencies.find(
        (entry) => entry.id === "pipeline.character-woka",
      );
      expect(characterPipeline).toMatchObject({
        kind: "pipeline-asset",
        sourceInputKind: "captured-catalog-pipeline",
        catalogEntryIds: ["universal-lpc-generator"],
        emittedArtifactPaths: [],
        outputMode: "excluded-from-map-runtime-writer",
      });
      expect(characterPipeline?.catalogRecords).toEqual([
        expect.objectContaining({
          folder: "universal-lpc-generator",
          sourceMode: "catalog-proxy",
        }),
      ]);
      const markerPipeline = manifest.dependencies.find(
        (entry) => entry.id === "pipeline.character-undead-marker-preprocessing",
      );
      expect(markerPipeline).toMatchObject({
        kind: "pipeline-asset",
        sourceInputKind: "captured-catalog-pipeline",
        catalogEntryIds: ["undead lpc pack"],
        emittedArtifactPaths: [],
        outputMode: "preprocessed-into-character-woka-source",
        attributionPaths: [
          "ATTRIBUTION.md",
          "credits/universal-lpc-generator/CREDITS.csv",
          "credits/universal-lpc-generator/LICENSE",
        ],
      });
      expect(markerPipeline?.catalogRecords).toEqual([
        expect.objectContaining({
          folder: "undead lpc pack",
          creditFiles: [
            { folder: "universal-lpc-generator", path: "CREDITS.csv" },
            { folder: "universal-lpc-generator", path: "LICENSE" },
          ],
          sourceMode: "catalog-proxy",
        }),
      ]);
      const characterPipelineFolders = manifest.dependencies
        .filter((entry) => entry.kind === "pipeline-asset")
        .flatMap((entry) => entry.catalogEntryIds)
        .sort();
      expect(characterPipelineFolders).toEqual([...CHARACTER_SOURCE_FOLDERS].sort());
      expect(buildInputs.catalogs.assetCatalog.selectedEntryIds).toContain("undead-lpc-pack");
      expect(checkedAssetCatalog.records.some((entry) => entry.folder === "undead lpc pack")).toBe(
        true,
      );
      expect(manifest.attribution).toMatchObject({
        creditSourceMode: "catalog-proxy",
        literalElectedCreditFileByteParity: "open",
      });
      expect(manifest.attribution.proxyCreditFiles.length).toBe(
        checkedRuntimeSourceManifest.creditSources.length,
      );
      expect(manifest.attribution.proxyCreditFiles).toEqual(
        checkedRuntimeSourceManifest.creditSources
          .map((source) => ({
            path: source.targetPath,
            role: "attribution",
            sha256: source.sha256,
            byteLength: source.byteLength,
          }))
          .sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path))),
      );
      expect(manifest.attribution.mainSha256).toBe(
        sha256Hex(
          Buffer.from(renderShippedAttributionEntries(checkedAssetCatalog.records), "utf8"),
        ),
      );

      const assetDependencies = manifest.dependencies.filter(
        (entry) => entry.kind === "asset-pack",
      );
      expect(assetDependencies).toHaveLength(SHIPPED_PACKS.length + 1);
      expect(assetDependencies.map((entry) => entry.id).sort()).toEqual(
        [...SHIPPED_PACKS.map((entry) => `pack.${entry.pack.name}`), "pack.synthetic-test"].sort(),
      );
      const distributedAtlasPaths = manifest.runtimeArtifacts
        .map((artifact) => artifact.path)
        // Each room's light is worked out from its own map; no pack owns it.
        .filter(
          (path) =>
            /\/tilesets\/[^/]+\.png$/.test(path) &&
            !/\/(?:module-lobby|wave[12]-[a-z-]+)-light\.png$/.test(path),
        )
        .sort();
      const ownedAtlasPaths = assetDependencies
        .flatMap((dependency) => dependency.emittedArtifactPaths)
        .sort();
      expect(ownedAtlasPaths).toEqual(distributedAtlasPaths);
      expect(new Set(ownedAtlasPaths).size).toBe(ownedAtlasPaths.length);

      for (const source of checkedRuntimeSourceManifest.processedAtlasSources) {
        const dependency = assetDependencies.find(
          (entry) => entry.id === `pack.${source.packName}`,
        );
        expect(dependency?.sourceInputKind, source.packName).toBe("deterministic-fixture-atlas");
        expect(dependency?.sourceInputSha256, source.packName).toEqual([source.sha256]);
      }
    });

    it("contains individual structured validation and digest evidence", () => {
      expect(report.status).toBe("pass");
      expect(report.summary).toEqual({
        passed: report.checks.length,
        failed: 0,
        warnings: 0,
        exemptedWarnings: 0,
      });
      const checkIds = new Set(report.checks.map((check) => check.checkId));
      for (const required of [
        "room.tmj.schema-and-gids",
        "room.wam.schema",
        "room.spawn-on-exit",
        "room.reachability",
        "room.collision.semantic-equal",
        "room.script.safe-path",
        "room.entity-collections.parity",
        "room.wam.ordering-profile",
        "world.exit.resolve",
        "world.round-trip.current-root",
        "artifact.digest",
        "attribution.proxy-target-closure",
      ]) {
        expect(checkIds.has(required), required).toBe(true);
      }
      expect(report.checks.every((check) => check.status === "pass")).toBe(true);
      expect(new Set(report.checks.map((check) => check.id)).size).toBe(report.checks.length);
      expect(report.checks.map((check) => check.id)).toEqual(
        report.checks.map((_, index) => `validation.${String(index + 1).padStart(4, "0")}`),
      );

      const lobbySpawnChecks = report.checks.filter(
        (check) =>
          check.checkId === "room.spawn-on-exit" && check.scopeId === "room.lobby.module-lobby",
      );
      const lobbyReachabilityChecks = report.checks.filter(
        (check) =>
          check.checkId === "room.reachability" && check.scopeId === "room.lobby.module-lobby",
      );
      expect(lobbySpawnChecks).toHaveLength(2);
      // The doors are prompts, not exits; the one way out leads to town.
      expect(lobbyReachabilityChecks).toHaveLength(2);

      const digestCheckPaths = new Set(
        report.checks
          .filter((check) => check.checkId === "artifact.digest")
          .map((check) => check.location.path),
      );
      for (const artifact of [...artifacts.runtimeArtifacts, ...artifacts.metadataArtifacts]) {
        expect(digestCheckPaths.has(artifact.path), artifact.path).toBe(true);
      }
      expect(digestCheckPaths.has("artifact-digests.json")).toBe(true);
    });
  },
);
