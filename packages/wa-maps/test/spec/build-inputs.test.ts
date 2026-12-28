import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  inputSnapshotHash,
  inputSnapshotProjection,
  normalizeBuildInputs,
  validateBuildInputs,
  verifyCheckedModuleFixture,
  verifyGoldenArtifact,
  verifyWamCompatibilityGolden,
  type BuildInputsV1,
  type CatalogInputRefV1,
} from "../../src/spec/build-inputs.ts";
import type { CompilerFingerprintV1 } from "../../src/spec/compiler-fingerprint.ts";
import {
  createCheckedModuleFixtureInput,
  createProductionModuleInput,
  type RolloutFlagsV1,
} from "../../src/spec/rollout-flags.ts";
import { currentEntityCollections } from "../../src/spec/validate-inputs.ts";

const ZERO_SHA = "0".repeat(64);
const TEST_PLAY_BASE_URL = "https://play.example.test";
const TEST_MAPS_BASE_URL = "https://maps.example.test";
const CURRENT_ENTITY_COLLECTIONS = currentEntityCollections(TEST_PLAY_BASE_URL, TEST_MAPS_BASE_URL);
const catalog = (catalogId: CatalogInputRefV1["catalogId"]): CatalogInputRefV1 => ({
  path: `inputs/${catalogId}.json`,
  mediaType: "application/json",
  sha256: ZERO_SHA,
  byteLength: 2,
  catalogId,
  schemaVersion: `${catalogId}@1`,
  catalogVersion: "1",
  selectedEntryIds: [],
});

const compiler = (generatorVersion: string): CompilerFingerprintV1 => {
  const shortCommit = generatorVersion.match(/\+git\.([0-9a-f]{12})$/)?.[1];
  if (!shortCommit) throw new Error("test compiler version must contain a 12-hex clean commit");
  return {
    schemaVersion: "compiler-fingerprint@1",
    packageVersion: "0.0.1",
    gitCommitSha: shortCommit.padEnd(40, shortCommit.at(-1)!),
    gitState: "clean",
    sourceTreeSha256: ZERO_SHA,
    dirtySourceManifestSha256: null,
    generatorVersion,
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
};

const rollout: RolloutFlagsV1 = {
  schemaVersion: "rollout-flags@1",
  includeLegacyRooms: false,
  includeDevelopmentBlockout: false,
  shelterProvider: "legacy-oracle",
  registryAuthority: "legacy-build-all-rooms",
  publicationStrategy: "legacy-direct-upload",
};

function fixture(generatorVersion = "0.0.1+git.111111111111"): BuildInputsV1 {
  return {
    schemaVersion: "build-inputs@1",
    seed: "shelter-001",
    world: { schemaVersion: "world-spec@1", id: "example-world" },
    roomSpecs: [],
    catalogs: {
      schemaVersion: "catalog-input-set@1",
      assetCatalog: catalog("asset-catalog"),
      materialBindings: catalog("material-bindings"),
      spritePrefabs: catalog("sprite-prefabs"),
      structuralPrefabs: catalog("structural-prefabs"),
      masterPalette: {
        path: "inputs/master-palette.json",
        mediaType: "application/json",
        sha256: ZERO_SHA,
        byteLength: 2,
      },
      liberatedPaletteLut: {
        path: "inputs/liberated-lut.json",
        mediaType: "application/json",
        sha256: ZERO_SHA,
        byteLength: 2,
      },
    },
    external: {
      schemaVersion: "external-inputs@1",
      moduleInput: createCheckedModuleFixtureInput({
        fixturePath: "test/fixtures/modules-empty.json",
        fixtureSha256: ZERO_SHA,
        modules: [],
      }),
      publicRuntime: {
        playBaseUrl: "https://play.example.test",
        viewerCharactersUrl: "https://app.example.test/characters",
        mapsBaseUrl: "https://maps.example.test",
        entityCollections: CURRENT_ENTITY_COLLECTIONS.map((entry) => ({ ...entry })) as [
          { url: string; type: "file" },
          { url: string; type: "file" },
          { url: string; type: "file" },
        ],
      },
      developmentBlockout: null,
    },
    policies: { schemaVersion: "build-policies@1" },
    rollout,
    compatibilityOracle: {
      schemaVersion: "live-compatibility-oracle@1",
      compiler: compiler(generatorVersion),
      registry: { path: "test/fixtures/registry.json", sha256: ZERO_SHA, byteLength: 2 },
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
        entityCollections: CURRENT_ENTITY_COLLECTIONS.map((entry) => ({ ...entry })),
        vendorBeforeMetadata: true,
        goldenSource: {
          path: "test/fixtures/shelter.wam",
          sha256: ZERO_SHA,
          byteLength: 2,
        },
      },
    },
    compiler: compiler(generatorVersion),
  };
}

describe("BuildInputs identity", () => {
  it("excludes the compiler only from inputSnapshotHash", () => {
    const first = fixture("0.0.1+git.111111111111");
    const second = fixture("0.0.1+git.222222222222");
    second.compiler = compiler("0.0.1+git.222222222222");
    // Compatibility goldens retain their own source compiler, so keep that
    // evidence fixed while changing only the executing compiler.
    second.compatibilityOracle.compiler = first.compatibilityOracle.compiler;
    expect(inputSnapshotHash(first)).toBe(inputSnapshotHash(second));
    expect(inputSnapshotHash(first)).toBe(
      "78a14d16f7212372f19d1e100403d3c7657bd81c4e7e3faedb6041af1d151ec5",
    );
    expect(inputSnapshotProjection(first)).not.toHaveProperty("compiler");
  });

  it("changes identity when a captured rollout flag changes", () => {
    const first = fixture();
    const second = fixture();
    second.rollout = { ...second.rollout, shelterProvider: "semantic-dual-run" };
    expect(inputSnapshotHash(first)).not.toBe(inputSnapshotHash(second));
  });

  it("hashes the normalized module order rather than caller source order", () => {
    const input = fixture();
    input.external.moduleInput = createCheckedModuleFixtureInput({
      fixturePath: "test/fixtures/modules-two.json",
      fixtureSha256: ZERO_SHA,
      modules: [
        {
          schemaVersion: "external-module@1",
          moduleId: "00000000-0000-4000-8000-000000000002",
          eventId: "00000000-0000-4000-8000-000000000010",
          name: "Zeta",
          description: null,
          wave: null,
          capacity: 6,
          waRoomSlug: "maps/modules/zeta.wam",
          moduleLaunchUrl: null,
        },
        {
          schemaVersion: "external-module@1",
          moduleId: "00000000-0000-4000-8000-000000000001",
          eventId: "00000000-0000-4000-8000-000000000010",
          name: "Alpha",
          description: null,
          wave: null,
          capacity: 6,
          waRoomSlug: "maps/modules/alpha.wam",
          moduleLaunchUrl: null,
        },
      ],
    });
    const reversed = structuredClone(input);
    reversed.external.moduleInput.modules.reverse();

    expect(
      normalizeBuildInputs(reversed).external.moduleInput.modules.map((row) => row.name),
    ).toEqual(["Alpha", "Zeta"]);
    expect(inputSnapshotHash(reversed)).toBe(inputSnapshotHash(input));
  });

  it("materializes opaque canonical JSON so equal hashes cannot drive different values", () => {
    const composed = fixture();
    const decomposed = fixture();
    composed.world = { schemaVersion: "world-spec@1", label: "é" };
    decomposed.world = { schemaVersion: "world-spec@1", label: "e\u0301" };

    expect(inputSnapshotHash(decomposed)).toBe(inputSnapshotHash(composed));
    expect(normalizeBuildInputs(decomposed).world).toEqual(normalizeBuildInputs(composed).world);
    expect(normalizeBuildInputs(decomposed).world).toEqual({
      label: "é",
      schemaVersion: "world-spec@1",
    });
  });

  it("normalizes equivalent public runtime URLs before identity and consumption", () => {
    const canonical = fixture();
    canonical.external.publicRuntime.playBaseUrl = "https://example.test/path";
    canonical.external.publicRuntime.viewerCharactersUrl = "https://app.example.test/characters";
    canonical.external.publicRuntime.entityCollections = currentEntityCollections(
      canonical.external.publicRuntime.playBaseUrl,
      canonical.external.publicRuntime.mapsBaseUrl,
    );
    canonical.compatibilityOracle.wamProfile.entityCollections = currentEntityCollections(
      canonical.external.publicRuntime.playBaseUrl,
      canonical.external.publicRuntime.mapsBaseUrl,
    );
    const alternate = fixture();
    alternate.external.publicRuntime.playBaseUrl = " https://EXAMPLE.test:443/path/ ";
    alternate.external.publicRuntime.viewerCharactersUrl =
      " https://APP.example.test:443/characters ";
    alternate.external.publicRuntime.entityCollections = currentEntityCollections(
      alternate.external.publicRuntime.playBaseUrl,
      alternate.external.publicRuntime.mapsBaseUrl,
    );
    alternate.compatibilityOracle.wamProfile.entityCollections = currentEntityCollections(
      alternate.external.publicRuntime.playBaseUrl,
      alternate.external.publicRuntime.mapsBaseUrl,
    );

    expect(inputSnapshotHash(alternate)).toBe(inputSnapshotHash(canonical));
    expect(normalizeBuildInputs(alternate).external.publicRuntime).toEqual(
      normalizeBuildInputs(canonical).external.publicRuntime,
    );
  });

  it("changes input identity when the captured play base and derived collection strings change", () => {
    const first = fixture();
    const second = fixture();
    second.external.publicRuntime.playBaseUrl = "https://alternate-play.example.test";
    second.external.publicRuntime.entityCollections = currentEntityCollections(
      second.external.publicRuntime.playBaseUrl,
      second.external.publicRuntime.mapsBaseUrl,
    );
    second.compatibilityOracle.wamProfile.entityCollections = currentEntityCollections(
      second.external.publicRuntime.playBaseUrl,
      second.external.publicRuntime.mapsBaseUrl,
    );

    expect(inputSnapshotHash(second)).not.toBe(inputSnapshotHash(first));
  });

  it("rejects non-NFC free-form catalog versions", () => {
    const input = fixture();
    input.catalogs.assetCatalog.catalogVersion = "e\u0301";
    expect(() => normalizeBuildInputs(input)).toThrow(/catalogVersion.*Unicode NFC/);
  });

  it("requires blockout capture to agree with its rollout flag", () => {
    const input = fixture();
    input.rollout = { ...input.rollout, includeDevelopmentBlockout: true };
    expect(() => validateBuildInputs(input)).toThrow(/developmentBlockout/);
  });

  it("rejects unpaired Unicode surrogates at the BuildInputs root", () => {
    const input = fixture();
    input.seed = "bad\ud800";
    expect(() => validateBuildInputs(input)).toThrow(/unpaired high surrogate/);
  });

  it("fails closed inside hashing for unknown or credential-like fields", () => {
    const input = fixture() as BuildInputsV1 & { token?: string };
    input.token = "must-not-enter-identity";
    expect(() => inputSnapshotHash(input)).toThrow(/unknown property.*token/);

    const nested = fixture();
    nested.world = {
      schemaVersion: "world-spec@1",
      id: "example-world",
      databaseUrl: "postgres://must-not-enter-identity",
    };
    expect(() => inputSnapshotHash(nested)).toThrow(/buildInputs\.world\.databaseUrl/);
  });

  it.each(["apiKey", "client_secret", "dbPassword", "DATABASE_URL", "sourceTimestamp"])(
    "rejects nested opaque secret/host field %s",
    (field) => {
      const input = fixture();
      input.policies = {
        schemaVersion: "build-policies@1",
        nested: { [field]: "must-not-enter-identity" },
      };
      expect(() => inputSnapshotHash(input)).toThrow(/credentials, deployment metadata/);
    },
  );

  it("rejects collection URLs that are not derived from the captured play base", () => {
    const input = fixture();
    input.external.publicRuntime.entityCollections[0]!.url =
      "https://other.example.test/collections/FurnitureCollection.json";
    expect(() => validateBuildInputs(input)).toThrow(/Furniture, Office \(from playBaseUrl\)/);
  });

  it("rejects a correctly spelled collection pair in the wrong order", () => {
    const input = fixture();
    input.external.publicRuntime.entityCollections.reverse();
    expect(() => validateBuildInputs(input)).toThrow(/Furniture, Office.*then prop/);
  });

  it("rejects URL userinfo in captured public runtime values", () => {
    const input = fixture();
    input.external.publicRuntime.playBaseUrl = "https://secret@example.test";
    expect(() => validateBuildInputs(input)).toThrow(/URL credentials/);
  });

  it("rejects a dirty serialized compiler root in production mode", () => {
    const input = fixture();
    input.external.moduleInput = createProductionModuleInput([]);
    input.compiler = {
      ...input.compiler,
      gitState: "dirty",
      dirtySourceManifestSha256: ZERO_SHA,
      generatorVersion: `${input.compiler.packageVersion}+git.${input.compiler.gitCommitSha.slice(0, 12)}.dirty.${ZERO_SHA.slice(0, 12)}`,
    };
    expect(() => validateBuildInputs(input, { executionMode: "production" })).toThrow(
      /production requires a clean compiler source closure/,
    );
  });

  it("does not accept a forged clean compiler in production mode", () => {
    const input = fixture();
    input.external.moduleInput = createProductionModuleInput([]);
    expect(() => validateBuildInputs(input, { executionMode: "production" })).toThrow(
      /clean compiler source closure|live production compiler source closure/,
    );
  });

  it("binds checked fixture rows to the embedded normalized module snapshot", () => {
    const root = mkdtempSync(join(tmpdir(), "mapgen-module-fixture-"));
    try {
      mkdirSync(join(root, "inputs"));
      const embedded = [
        {
          schemaVersion: "external-module@1" as const,
          moduleId: "00000000-0000-4000-8000-000000000001",
          eventId: "00000000-0000-4000-8000-000000000010",
          name: "Embedded",
          description: null,
          wave: 1,
          capacity: 6,
          waRoomSlug: "maps/modules/embedded.wam",
          moduleLaunchUrl: null,
        },
      ];
      const checkedBytes = Buffer.from(
        JSON.stringify({
          schemaVersion: "external-module-fixture@1",
          modules: [{ ...embedded[0], name: "Different checked row" }],
        }),
        "utf8",
      );
      writeFileSync(join(root, "inputs", "modules.json"), checkedBytes);
      const moduleInput = createCheckedModuleFixtureInput({
        fixturePath: "inputs/modules.json",
        fixtureSha256: createHash("sha256").update(checkedBytes).digest("hex"),
        modules: embedded,
      });
      expect(() => verifyCheckedModuleFixture(root, moduleInput)).toThrow(
        /checked fixture rows do not match embedded modules/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("verifies captured artifact length and digest without following path aliases", () => {
    const root = mkdtempSync(join(tmpdir(), "mapgen-inputs-"));
    try {
      mkdirSync(join(root, "fixtures"));
      const bytes = Buffer.from("oracle\n", "utf8");
      writeFileSync(join(root, "fixtures", "oracle.json"), bytes);
      expect(() =>
        verifyGoldenArtifact(root, {
          path: "fixtures/oracle.json",
          sha256: createHash("sha256").update(bytes).digest("hex"),
          byteLength: bytes.byteLength,
        }),
      ).not.toThrow();
      expect(() =>
        verifyGoldenArtifact(root, {
          path: "fixtures/oracle.json",
          sha256: ZERO_SHA,
          byteLength: bytes.byteLength,
        }),
      ).toThrow(/artifact\.sha256/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("binds WAM key and collection ordering to the checked golden", () => {
    const root = mkdtempSync(join(tmpdir(), "mapgen-wam-profile-"));
    try {
      mkdirSync(join(root, "fixtures"));
      const value = {
        version: "1.0",
        mapUrl: "./shelter.tmj",
        entities: {},
        entityCollections: CURRENT_ENTITY_COLLECTIONS,
        areas: [],
        vendor: {},
        metadata: {},
      };
      const bytes = Buffer.from(JSON.stringify(value), "utf8");
      writeFileSync(join(root, "fixtures", "shelter.wam"), bytes);
      const profile = fixture().compatibilityOracle.wamProfile;
      profile.goldenSource = {
        path: "fixtures/shelter.wam",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        byteLength: bytes.byteLength,
      };
      expect(() => verifyWamCompatibilityGolden(root, profile)).not.toThrow();
      profile.topLevelKeyOrder = [...profile.topLevelKeyOrder].reverse();
      expect(() => verifyWamCompatibilityGolden(root, profile)).toThrow(/does not match golden/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
