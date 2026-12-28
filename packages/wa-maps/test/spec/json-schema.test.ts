import { describe, expect, it } from "vitest";
import { createCheckedModuleFixtureInput } from "../../src/spec/rollout-flags.ts";
import { assertSemanticSchema, semanticSchemaErrors } from "../../src/spec/json-schema.ts";

const ZERO_SHA = "0".repeat(64);
const COMMIT_SHA = "1".repeat(40);

function compiler(gitState: "clean" | "dirty" = "clean") {
  return {
    schemaVersion: "compiler-fingerprint@1",
    packageVersion: "0.0.1",
    gitCommitSha: COMMIT_SHA,
    gitState,
    sourceTreeSha256: ZERO_SHA,
    dirtySourceManifestSha256: gitState === "dirty" ? ZERO_SHA : null,
    generatorVersion:
      gitState === "dirty"
        ? `0.0.1+git.${COMMIT_SHA.slice(0, 12)}.dirty.${ZERO_SHA.slice(0, 12)}`
        : `0.0.1+git.${COMMIT_SHA.slice(0, 12)}`,
    mapSchemaVersion: "map-ir@1",
    worldSchemaVersion: "world-spec@1",
    roomSchemaVersion: "room-spec@1",
    prefabSchemaVersion: "structural-prefab@1",
    canonicalizationVersion: "dystopia-cjson-v1",
    cellMaskVersion: "row-spans-v1",
    prngVersion: "xoshiro256ss-sha256-v1",
    backendVariantHashVersion: "cell-hash-v1",
    workAdventureVersion: "1.32.5",
    authorTilePx: 32,
    worldTilePx: 32,
  };
}

function inputBlob(path: string) {
  return {
    path,
    mediaType: "application/json",
    sha256: ZERO_SHA,
    byteLength: 2,
  };
}

function catalog(catalogId: string) {
  return {
    ...inputBlob(`inputs/${catalogId}.json`),
    catalogId,
    schemaVersion: `${catalogId}@1`,
    catalogVersion: "1",
    selectedEntryIds: [],
  };
}

function buildInputs() {
  return {
    schemaVersion: "build-inputs@1",
    seed: "shelter-001",
    world: { schemaVersion: "world-spec@1", id: "manytowns" },
    roomSpecs: [],
    catalogs: {
      schemaVersion: "catalog-input-set@1",
      assetCatalog: catalog("asset-catalog"),
      materialBindings: catalog("material-bindings"),
      spritePrefabs: catalog("sprite-prefabs"),
      structuralPrefabs: catalog("structural-prefabs"),
      masterPalette: inputBlob("inputs/master-palette.json"),
      liberatedPaletteLut: inputBlob("inputs/liberated-palette-lut.json"),
    },
    external: {
      schemaVersion: "external-inputs@1",
      moduleInput: createCheckedModuleFixtureInput({
        fixturePath: "test/fixtures/modules.json",
        fixtureSha256: ZERO_SHA,
        modules: [],
      }),
      publicRuntime: {
        playBaseUrl: "https://play.example.test",
        viewerCharactersUrl: "https://app.example.test/characters",
        mapsBaseUrl: "https://maps.example.test",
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
      },
      developmentBlockout: null,
    },
    policies: { schemaVersion: "build-policies@1" },
    rollout: {
      schemaVersion: "rollout-flags@1",
      includeLegacyRooms: false,
      includeDevelopmentBlockout: false,
      shelterProvider: "legacy-oracle",
      registryAuthority: "legacy-build-all-rooms",
      publicationStrategy: "legacy-direct-upload",
    },
    compatibilityOracle: {
      schemaVersion: "live-compatibility-oracle@1",
      compiler: compiler(),
      registry: {
        path: "test/fixtures/world-registry/current/registry.json",
        sha256: ZERO_SHA,
        byteLength: 2,
      },
      sameWorldCases: [],
      wamProfile: {
        schemaVersion: "wam-compatibility-profile@1",
        topLevelKeyOrder: [
          "version",
          "mapUrl",
          "entities",
          "entityCollections",
          "areas",
          "vendor",
          "metadata",
        ],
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
        vendorBeforeMetadata: true,
        goldenSource: {
          path: "test/fixtures/shelter/current/shelter.wam",
          sha256: ZERO_SHA,
          byteLength: 2,
        },
      },
    },
    compiler: compiler(),
  };
}

describe("semantic JSON schemas", () => {
  it("accepts the complete closed BuildInputs wire shape", () => {
    expect(semanticSchemaErrors("build-inputs", buildInputs())).toEqual([]);
  });

  it.each([
    ["top-level token", (input: ReturnType<typeof buildInputs>) => ({ ...input, token: "secret" })],
    [
      "external database URL",
      (input: ReturnType<typeof buildInputs>) => ({
        ...input,
        external: { ...input.external, databaseUrl: "postgres://secret" },
      }),
    ],
    [
      "catalog credential",
      (input: ReturnType<typeof buildInputs>) => ({
        ...input,
        catalogs: {
          ...input.catalogs,
          assetCatalog: { ...input.catalogs.assetCatalog, credential: "secret" },
        },
      }),
    ],
    [
      "compiler CI token",
      (input: ReturnType<typeof buildInputs>) => ({
        ...input,
        compiler: { ...input.compiler, ciToken: "secret" },
      }),
    ],
    [
      "oracle deployment ID",
      (input: ReturnType<typeof buildInputs>) => ({
        ...input,
        compatibilityOracle: { ...input.compatibilityOracle, deploymentId: "not-an-input" },
      }),
    ],
  ])("rejects a secrets-shaped or deployment-only extra at %s", (_label, mutate) => {
    expect(semanticSchemaErrors("build-inputs", mutate(buildInputs()))).toContainEqual(
      expect.stringMatching(/unknown property/),
    );
  });

  it("closes nested compiler state and version literals", () => {
    const cleanWithDirtyManifest = buildInputs();
    cleanWithDirtyManifest.compiler.dirtySourceManifestSha256 = ZERO_SHA;
    expect(semanticSchemaErrors("build-inputs", cleanWithDirtyManifest)).toContainEqual(
      expect.stringMatching(/dirtySourceManifestSha256.*must be null/),
    );

    const unknownCompilerField = buildInputs();
    unknownCompilerField.compatibilityOracle.compiler = {
      ...unknownCompilerField.compatibilityOracle.compiler,
      mapSchemaVersion: "map-ir@2",
    };
    expect(semanticSchemaErrors("build-inputs", unknownCompilerField)).toContainEqual(
      expect.stringMatching(/mapSchemaVersion.*equal to constant/),
    );
  });

  it("rejects non-canonical numeric values in opaque WorldSpec and policy slots", () => {
    const input = buildInputs();
    (input as { world: unknown }).world = { density: 0.5 };
    expect(semanticSchemaErrors("build-inputs", input)).toContainEqual(
      expect.stringMatching(/density/),
    );
  });

  it("accepts strict rollout flags and rejects a second module authority", () => {
    const rollout = {
      schemaVersion: "rollout-flags@1",
      includeLegacyRooms: false,
      includeDevelopmentBlockout: false,
      shelterProvider: "legacy-oracle",
      registryAuthority: "legacy-build-all-rooms",
      publicationStrategy: "legacy-direct-upload",
    };
    expect(semanticSchemaErrors("rollout-flags", rollout)).toEqual([]);
    expect(
      semanticSchemaErrors("rollout-flags", { ...rollout, externalModuleMode: "checked-fixture" }),
    ).toContainEqual(expect.stringMatching(/unknown property.*externalModuleMode/));
  });

  it("accepts the sole discriminated checked-fixture module source", () => {
    const input = createCheckedModuleFixtureInput({
      fixturePath: "test/fixtures/modules.json",
      fixtureSha256: ZERO_SHA,
      modules: [],
    });
    expect(() => assertSemanticSchema("external-module-input", input)).not.toThrow();
    expect(() =>
      assertSemanticSchema("external-module-input", {
        ...input,
        source: { mode: "production-db" },
      }),
    ).toThrow(/unknown property/);
  });

  it("distinguishes successful and expected-failure build fixtures", () => {
    const failure = {
      id: "registry/legacy-empty-modules",
      purpose: "Current legacy construction failure",
      rollout: {
        schemaVersion: "rollout-flags@1",
        includeLegacyRooms: true,
        includeDevelopmentBlockout: false,
        shelterProvider: "legacy-oracle",
        registryAuthority: "legacy-build-all-rooms",
        publicationStrategy: "legacy-direct-upload",
      },
      modules: [],
      developmentBlockout: null,
      expectedBuildOutcome: {
        kind: "expected-failure",
        stage: "room-construction",
        roomId: "hub/settlement",
        code: "legacy.room-placement-conflict",
        exactFailureGolden: {
          path: "test/fixtures/legacy/current-failure.json",
          sha256: ZERO_SHA,
          byteLength: 100,
        },
      },
    };
    expect(semanticSchemaErrors("mapgen-fixture", failure)).toEqual([]);
    expect(
      semanticSchemaErrors("mapgen-fixture", {
        ...failure,
        expectedRoomOrder: ["hub/settlement"],
      }),
    ).toContainEqual(expect.stringMatching(/unknown property/));
    expect(
      semanticSchemaErrors("mapgen-fixture-manifest", {
        schemaVersion: "mapgen-fixture-manifest@1",
        sourceCommitSha: COMMIT_SHA,
        fixtures: [failure],
      }),
    ).toEqual([]);
  });

  it("accepts a framed empty room mask and rejects unknown mask fields", () => {
    const mask = {
      encoding: "row-spans-v1",
      frame: {
        coordinateSpace: "room",
        frameId: "room/interiors/shelter",
        x: 0,
        y: 0,
        width: 16,
        height: 12,
      },
      spans: [],
    };
    expect(semanticSchemaErrors("cell-mask", mask)).toEqual([]);
    expect(semanticSchemaErrors("cell-mask", { ...mask, bounds: {} })).toContainEqual(
      expect.stringMatching(/unknown property.*bounds/),
    );
  });
});
