import { describe, expect, it } from "vitest";
import type {
  MapgenFixtureV1,
  MaterializedInteractionV1,
  RectRoomShellStructuralPrefabV1,
  WamCompatibilityProfileV1,
} from "../../src/spec/schema-types.ts";
import {
  assertMapStorageWamPath,
  assertSafeRelativePath,
  assertStableId,
  currentEntityCollections,
  currentPublicRuntimeSnapshot,
  intersectTransformCapabilities,
  resolvePrefabBindings,
  validateCapacityResult,
  validateCornerVertexMask,
  validateMaterializedInteraction,
  validateOrderedJsonObject,
  validateMapgenFixture,
  validatePlacementRequest,
  validateStructuralPrefab,
  validateWamCompatibilityProfile,
} from "../../src/spec/validate-inputs.ts";
import {
  cellMaskCellCount,
  cellMaskContains,
  createCellMask,
  emptyCellMask,
} from "../../src/spec/cell-mask.ts";
import {
  materializeRectShell,
  prefabProgramSemanticSha256,
  resolvedRectShellSemanticSha256,
} from "../../src/spec/rect-shell.ts";
import { selectedStructuralVariant } from "../../src/spec/planning-identity.ts";

const ZERO_SHA = "0".repeat(64);
const TEST_PLAY_BASE_URL = "https://play.example.test";
const TEST_MAPS_BASE_URL = "https://maps.example.test";
const CURRENT_ENTITY_COLLECTIONS = currentEntityCollections(TEST_PLAY_BASE_URL, TEST_MAPS_BASE_URL);

function shellPrefab(): RectRoomShellStructuralPrefabV1 {
  return {
    schemaVersion: "structural-prefab@1",
    id: "structure.room-shell.rect",
    kind: "rect-room-shell-v1",
    semanticRoles: ["room-shell"],
    tags: [],
    origin: { x: 0, y: 0 },
    allowedTransforms: ["identity"],
    parameterSlots: [
      {
        id: "floor",
        kind: "material-family",
        required: true,
        semantic: false,
        allowedIds: [],
      },
      {
        id: "height",
        kind: "integer",
        required: true,
        semantic: true,
        minimum: 5,
        maximum: 64,
        step: 1,
      },
      {
        id: "north-wall-depth",
        kind: "integer",
        required: false,
        semantic: true,
        minimum: 1,
        maximum: 16,
        step: 1,
        defaultValue: 1,
      },
      {
        id: "openings",
        kind: "rect-shell-openings",
        required: true,
        semantic: true,
        minimumItems: 0,
        maximumItems: 16,
      },
      {
        id: "partitions",
        kind: "rect-shell-partitions",
        required: false,
        semantic: true,
        maximumDoorways: 16,
      },
      {
        id: "wall",
        kind: "material-family",
        required: true,
        semantic: false,
        allowedIds: [],
      },
      {
        id: "width",
        kind: "integer",
        required: true,
        semantic: true,
        minimum: 5,
        maximum: 64,
        step: 1,
      },
    ],
    parameterization: {
      kind: "rect-shell-v1",
      widthSlotId: "width",
      heightSlotId: "height",
      northWallDepthSlotId: "north-wall-depth",
      openingsSlotId: "openings",
      partitionsSlotId: "partitions",
      floorResourceSlotId: "floor",
      wallResourceSlotId: "wall",
      sizing: {
        minimumWidth: 5,
        maximumWidth: 64,
        widthStep: 1,
        minimumHeight: 5,
        maximumHeight: 64,
        heightStep: 1,
      },
      shell: {
        wallThicknessTiles: 1,
        forbidCornerOpenings: true,
        forbidOverlappingOpenings: true,
      },
    },
    placementRules: {
      allowedZoneTags: [],
      forbiddenZoneTags: [],
      allowedTerrainTags: [],
      forbiddenTerrainTags: [],
      minimumSpacingTiles: 0,
      uniquePerRoom: false,
      defaultWeight: 1,
    },
    visualComponents: [
      {
        id: "floor",
        componentOrder: 0,
        band: "ground",
        depthAnchor: { kind: "static" },
        resource: { kind: "parameter-slot", slotId: "floor", resourceKind: "material-family" },
        geometry: { kind: "shell-floor" },
      },
      {
        id: "wall",
        componentOrder: 1,
        band: "structures",
        depthAnchor: { kind: "static" },
        resource: { kind: "parameter-slot", slotId: "wall", resourceKind: "material-family" },
        geometry: { kind: "shell-wall-ring" },
      },
      {
        id: "shell-partitions",
        componentOrder: 2,
        band: "structures",
        depthAnchor: { kind: "static" },
        resource: { kind: "parameter-slot", slotId: "wall", resourceKind: "material-family" },
        geometry: { kind: "shell-partitions" },
      },
    ],
    interactionAnchors: [],
    variantFamilies: [],
    sourceRefs: [],
  };
}

describe("normalized contract primitives", () => {
  it("accepts the stable ID grammar and rejects traversal-like IDs", () => {
    expect(() => assertStableId("interiors/shelter")).not.toThrow();
    expect(() => assertStableId("interiors/../shelter")).toThrow(/must match|\.\./);
    expect(() => assertStableId("Interiors/Shelter")).toThrow(/must match/);
  });

  it("keeps host paths and map-storage paths separate", () => {
    expect(() => assertSafeRelativePath("fixtures/shelter/current.wam")).not.toThrow();
    expect(() => assertSafeRelativePath("../current.wam")).toThrow(/\.\./);
    expect(() => assertMapStorageWamPath("maps/interiors/shelter.wam")).not.toThrow();
    expect(() => assertMapStorageWamPath("interiors/shelter.wam")).toThrow(/maps/);
  });

  it("derives ordered absolute collection URLs from the normalized play base", () => {
    const snapshot = currentPublicRuntimeSnapshot(
      " https://PLAY.example.test:443/path/ ",
      " https://APP.example.test:443/characters ",
      " https://MAPS.example.test:443/ ",
    );
    expect(snapshot.playBaseUrl).toBe("https://play.example.test/path");
    expect(snapshot.viewerCharactersUrl).toBe("https://app.example.test/characters");
    expect(snapshot.mapsBaseUrl).toBe("https://maps.example.test");
    expect(snapshot.entityCollections).toEqual([
      {
        url: "https://play.example.test/path/collections/FurnitureCollection.json",
        type: "file",
      },
      {
        url: "https://play.example.test/path/collections/OfficeCollection.json",
        type: "file",
      },
      {
        url: "https://maps.example.test/maps/collections/props/PropCollection.json",
        type: "file",
      },
    ]);
    expect(
      new URL("Furniture/Chair/ChairGreyDown.png", snapshot.entityCollections[0].url).href,
    ).toBe("https://play.example.test/path/collections/Furniture/Chair/ChairGreyDown.png");
    expect(new URL("Office/Plant/Plant.png", snapshot.entityCollections[1].url).href).toBe(
      "https://play.example.test/path/collections/Office/Plant/Plant.png",
    );
    expect(new URL("props/rocks/BONE_PILE.png", snapshot.entityCollections[2].url).href).toBe(
      "https://maps.example.test/maps/collections/props/props/rocks/BONE_PILE.png",
    );
    expect(() =>
      currentPublicRuntimeSnapshot(
        "https://play.example.test/base/?asset=/",
        "https://app.example.test/characters",
        "https://maps.example.test",
      ),
    ).toThrow(/query string or fragment/);
  });
});

describe("rect-shell contract closure", () => {
  it("accepts one parameterization authority whose bounds equal its slots", () => {
    expect(() => validateStructuralPrefab(shellPrefab())).not.toThrow();
  });

  it("rejects a duplicate sizing authority that disagrees with its slot", () => {
    const prefab = shellPrefab();
    prefab.parameterization.sizing.maximumWidth = 63;
    expect(() => validateStructuralPrefab(prefab)).toThrow(/maximumWidth.*64/);
  });

  it("rejects deleted top-level shell authorities at the runtime boundary", () => {
    const prefab = shellPrefab() as RectRoomShellStructuralPrefabV1 & {
      sizing?: unknown;
      maskRule?: unknown;
      portRule?: unknown;
    };
    prefab.sizing = { minimumWidth: 5 };
    prefab.maskRule = { kind: "one-tile-ring-with-openings" };
    prefab.portRule = { allowedTypes: ["door"] };
    expect(() => validateStructuralPrefab(prefab)).toThrow(/prefab\.sizing.*unknown field/);
  });

  it("rejects altered rectangular-shell literal semantics", () => {
    const prefab = shellPrefab();
    prefab.parameterization.shell.wallThicknessTiles = 2 as 1;
    expect(() => validateStructuralPrefab(prefab)).toThrow(/wallThicknessTiles=1/);
  });

  it("resolves and records all authored bindings in canonical slot order", () => {
    const resolved = resolvePrefabBindings(shellPrefab(), [
      { slotId: "floor", value: { kind: "resource-id", value: "floor.square-brick-grey" } },
      { slotId: "height", value: { kind: "integer", value: 12 } },
      {
        slotId: "openings",
        value: {
          kind: "rect-shell-openings",
          value: [
            {
              id: "south-door",
              side: "south",
              offsetTiles: 7,
              widthTiles: 2,
              portType: "door",
              approachDepthTiles: 1,
              requiredConnection: true,
            },
          ],
        },
      },
      { slotId: "wall", value: { kind: "resource-id", value: "wall.brick-edging.grey" } },
      { slotId: "width", value: { kind: "integer", value: 16 } },
    ]);
    expect(resolved.map(({ slotId, source }) => [slotId, source])).toEqual([
      ["floor", "authored"],
      ["height", "authored"],
      ["north-wall-depth", "default"],
      ["openings", "authored"],
      ["wall", "authored"],
      ["width", "authored"],
    ]);
  });

  it("derives the complete Shelter shell from the resolved parameters once", () => {
    const prefab = shellPrefab();
    const shell = materializeRectShell(prefab, [
      { slotId: "floor", value: { kind: "resource-id", value: "floor.square-brick-grey" } },
      { slotId: "height", value: { kind: "integer", value: 12 } },
      {
        slotId: "openings",
        value: {
          kind: "rect-shell-openings",
          value: [
            {
              id: "south-door",
              side: "south",
              offsetTiles: 7,
              widthTiles: 2,
              portType: "door",
              approachDepthTiles: 1,
              requiredConnection: true,
            },
          ],
        },
      },
      { slotId: "wall", value: { kind: "resource-id", value: "wall.brick-edging.grey" } },
      { slotId: "width", value: { kind: "integer", value: 16 } },
    ]);

    expect(shell.width).toBe(16);
    expect(shell.height).toBe(12);
    expect(cellMaskCellCount(shell.floorVisualMask)).toBe(192);
    expect(cellMaskCellCount(shell.masks.occupancy)).toBe(50);
    expect(cellMaskCellCount(shell.masks.collision)).toBe(50);
    expect(cellMaskCellCount(shell.masks.clearance)).toBe(4);
    expect(cellMaskContains(shell.masks.occupancy, { x: 7, y: 11 })).toBe(false);
    expect(cellMaskContains(shell.masks.clearance, { x: 7, y: 10 })).toBe(true);
    expect(shell.ports.map((port) => [port.id, port.direction, port.widthTiles])).toEqual([
      ["south-door", "south", 2],
    ]);

    expect(prefabProgramSemanticSha256(prefab)).toBe(
      "c9e42d32b332da3dbedbc22647c6e4591ee56137ebe3cf1db774e4a837d54a39",
    );
    expect(resolvedRectShellSemanticSha256(prefab, shell)).toBe(
      "965aaaa349f029e9ad473911d343fd5434f96717f8303829e7d14364fc9f2665",
    );
  });

  it("uses one variant-family program signature across multiple resolved shell sizes", () => {
    const prefab = shellPrefab();
    prefab.variantFamilies = [
      {
        id: "surface",
        programSemanticSignatureSha256: ZERO_SHA,
        members: [{ id: "default", weight: 1, resourceOverrides: [] }],
      },
    ];
    prefab.variantFamilies[0]!.programSemanticSignatureSha256 = prefabProgramSemanticSha256(prefab);
    const bindings = (width: number) => [
      { slotId: "floor", value: { kind: "resource-id" as const, value: "floor.grey" } },
      { slotId: "height", value: { kind: "integer" as const, value: 12 } },
      {
        slotId: "openings",
        value: { kind: "rect-shell-openings" as const, value: [] },
      },
      { slotId: "wall", value: { kind: "resource-id" as const, value: "wall.grey" } },
      { slotId: "width", value: { kind: "integer" as const, value: width } },
    ];
    const narrow = materializeRectShell(prefab, bindings(16));
    const wide = materializeRectShell(prefab, bindings(20));
    const select = (shell: typeof narrow) =>
      selectedStructuralVariant({
        prefab,
        semanticFrame: shell.frame,
        masks: shell.masks,
        ports: shell.ports,
        placementInstanceKey: "main",
        familyId: "surface",
        memberId: "default",
        resolvedBindings: shell.resolvedBindings,
      });
    const narrowSelection = select(narrow);
    const wideSelection = select(wide);

    expect(narrowSelection.familyId).toBe(wideSelection.familyId);
    expect(narrowSelection.semanticSignatureSha256).toBe(
      resolvedRectShellSemanticSha256(prefab, narrow),
    );
    expect(wideSelection.semanticSignatureSha256).toBe(
      resolvedRectShellSemanticSha256(prefab, wide),
    );
    expect(narrowSelection.semanticSignatureSha256).not.toBe(wideSelection.semanticSignatureSha256);
  });

  it("rejects a planned count domain larger than the authored key domain", () => {
    expect(() =>
      validatePlacementRequest({
        id: "benches",
        prefabId: "structure.bench",
        roleIds: [],
        instanceKeys: ["a"],
        variantSelection: { kind: "none" },
        bindings: [],
        mode: "planned",
        count: { min: 0, preferred: 1, max: 2 },
        priority: 0,
        allowedZoneIds: [],
        allowedTransforms: ["identity"],
        preferredZoneTags: [],
      }),
    ).toThrow(/instanceKeys.length/);
  });

  it("rejects malformed fixed origins and transforms", () => {
    const fixed = {
      id: "shelter",
      prefabId: "structure.room-shell.rect",
      roleIds: [],
      instanceKeys: ["main"],
      variantSelection: { kind: "none" },
      bindings: [],
      mode: "fixed",
      origin: { x: 1.5, y: Number.NaN },
      transform: "teleport",
    } as never;
    expect(() => validatePlacementRequest(fixed)).toThrow(/request\.origin\.x/);

    (fixed as { origin: { x: number; y: number }; transform: string }).origin = { x: 1, y: 2 };
    expect(() => validatePlacementRequest(fixed)).toThrow(/supported transform/);
  });
});

describe("compatibility and fixture contracts", () => {
  it("binds the WAM profile to the separately captured play base", () => {
    const profile: WamCompatibilityProfileV1 = {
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
      goldenSource: { path: "test/fixtures/wam-profile.json", sha256: ZERO_SHA, byteLength: 1 },
    };
    expect(() => validateWamCompatibilityProfile(profile, TEST_PLAY_BASE_URL)).not.toThrow();
    expect(() =>
      validateWamCompatibilityProfile(profile, "https://different-play.example.test"),
    ).toThrow(/Furniture, Office, then prop/);
    profile.entityCollections[0]!.url = "/collections/FurnitureCollection.json";
    expect(() => validateWamCompatibilityProfile(profile, TEST_PLAY_BASE_URL)).toThrow(
      /absolute.*Furniture, Office, then prop/,
    );
  });

  it("anchors the prop collection host to the supplied maps base, not itself", () => {
    const profile: WamCompatibilityProfileV1 = {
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
      goldenSource: { path: "test/fixtures/wam-profile.json", sha256: ZERO_SHA, byteLength: 1 },
    };
    // Intact triple validates against the correct play + maps bases.
    expect(() =>
      validateWamCompatibilityProfile(profile, TEST_PLAY_BASE_URL, TEST_MAPS_BASE_URL),
    ).not.toThrow();
    // A divergent props host is rejected once the trusted maps base is supplied —
    // symmetric with the wrong-play-host rejection above (regression-locks that
    // the third entry is not validated against itself).
    profile.entityCollections[2]!.url =
      "https://evil.example.test/maps/collections/props/PropCollection.json";
    expect(() =>
      validateWamCompatibilityProfile(profile, TEST_PLAY_BASE_URL, TEST_MAPS_BASE_URL),
    ).toThrow(/Furniture, Office, then prop/);
  });

  it("rejects malformed WAM profile literals and artifact lengths", () => {
    const profile = {
      schemaVersion: "wrong",
      topLevelKeyOrder: ["bogus"],
      entityCollections: CURRENT_ENTITY_COLLECTIONS,
      vendorBeforeMetadata: false,
      goldenSource: { path: "fixtures/shelter.wam", sha256: ZERO_SHA, byteLength: -99 },
    } as never;
    expect(() => validateWamCompatibilityProfile(profile)).toThrow(/schemaVersion/);

    (profile as { schemaVersion: string }).schemaVersion = "wam-compatibility-profile@1";
    expect(() => validateWamCompatibilityProfile(profile)).toThrow(/unsupported/);
  });

  it("models the legacy build as a failure rather than a partial success", () => {
    const fixture: MapgenFixtureV1 = {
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
    expect(() => validateMapgenFixture(fixture)).not.toThrow();
  });

  it("preserves semantic build order in successful fixture inventory", () => {
    const fixture: MapgenFixtureV1 = {
      id: "registry/default-empty-modules",
      purpose: "Current build order",
      rollout: {
        schemaVersion: "rollout-flags@1",
        includeLegacyRooms: false,
        includeDevelopmentBlockout: false,
        shelterProvider: "legacy-oracle",
        registryAuthority: "legacy-build-all-rooms",
        publicationStrategy: "legacy-direct-upload",
      },
      modules: [],
      developmentBlockout: null,
      expectedEntryPath: "/~/maps/demo/mainstreet.wam",
      shelterOracle: {
        roomPath: "interiors/shelter",
        tmjPath: "interiors/shelter.tmj",
        wamPath: "interiors/shelter.wam",
        packNamesInOrder: ["lpcr-brick-edging", "lpct-bricks", "synthetic-test"],
        layerNamesInOrder: ["ground", "structures", "collisions", "start", "floorLayer"],
        layerIdsInOrder: [1, 2, 3, 4, 5],
        nextLayerId: 6,
        nextObjectId: 1,
        floorLayerObjectCount: 0,
        tmjAreaObjectCount: 0,
        startMarkers: [
          { x: 7, y: 2 },
          { x: 8, y: 2 },
        ],
        collisionCellCount: 50,
        wamAreaNames: ["door-to-lobby"],
        exactAreaUuid: "22f1582a-9baa-5859-a0ac-f492e0c05e96",
        exactExitPropertyUuid: "9cfd3aac-f694-564d-9234-6c243b0555ea",
      },
      expectedBuildOutcome: {
        kind: "success",
        expectedRoomOrder: ["test/generator-test", "demo/mainstreet"],
        graphValidation: { exitResolution: { status: "pass" }, roundTrips: [] },
      },
    };
    expect(() => validateMapgenFixture(fixture)).not.toThrow();
    for (const unsafe of [
      "/~/maps/../evil.wam",
      "/~/maps/demo//evil.wam",
      "/~/maps/demo/evil.wam?token=x",
      "/~/maps/demo/%2e%2e/evil.wam",
    ]) {
      fixture.expectedEntryPath = unsafe;
      expect(() => validateMapgenFixture(fixture)).toThrow(/expectedEntryPath/);
    }
  });
});

describe("resource transform closure", () => {
  it("intersects every authority and rejects non-square quarter turns when forbidden", () => {
    const resource = {
      schemaVersion: "resource-transform-capabilities@1" as const,
      allowed: ["identity", "rotate-90"] as const,
      directionalLighting: "invariant" as const,
      rectangularQuarterTurns: "forbidden" as const,
    };
    expect(
      intersectTransformCapabilities({
        prefabAllowed: ["identity", "rotate-90", "rotate-180"],
        requestAllowed: ["identity", "rotate-90"],
        resources: [{ capabilities: resource, nonSquareVisualBinding: true }],
      }),
    ).toEqual(["identity"]);
    expect(() =>
      intersectTransformCapabilities({
        prefabAllowed: ["rotate-90"],
        requestAllowed: ["rotate-90"],
        resources: [{ capabilities: resource, nonSquareVisualBinding: true }],
      }),
    ).toThrow(/intersection is empty/);
  });

  it("rejects unknown transform capability enum values", () => {
    expect(() =>
      intersectTransformCapabilities({
        prefabAllowed: ["rotate-90"],
        requestAllowed: ["rotate-90"],
        resources: [
          {
            capabilities: {
              schemaVersion: "resource-transform-capabilities@1",
              allowed: ["rotate-90"],
              directionalLighting: "invariant",
              rectangularQuarterTurns: "banana",
            } as never,
            nonSquareVisualBinding: true,
          },
        ],
      }),
    ).toThrow(/rectangularQuarterTurns/);
  });

  it("applies rectangular quarter-turn policy only to each non-square binding", () => {
    const capabilities = (rectangularQuarterTurns: "allowed" | "forbidden") => ({
      schemaVersion: "resource-transform-capabilities@1" as const,
      allowed: ["rotate-90"] as const,
      directionalLighting: "invariant" as const,
      rectangularQuarterTurns,
    });
    expect(
      intersectTransformCapabilities({
        prefabAllowed: ["rotate-90"],
        requestAllowed: ["rotate-90"],
        resources: [
          { capabilities: capabilities("allowed"), nonSquareVisualBinding: true },
          { capabilities: capabilities("forbidden"), nonSquareVisualBinding: false },
        ],
      }),
    ).toEqual(["rotate-90"]);
    expect(() =>
      intersectTransformCapabilities({
        prefabAllowed: ["rotate-90"],
        requestAllowed: ["rotate-90"],
        resources: [
          { capabilities: capabilities("forbidden"), nonSquareVisualBinding: true },
          { capabilities: capabilities("allowed"), nonSquareVisualBinding: false },
        ],
      }),
    ).toThrow(/intersection is empty/);
  });
});

describe("host-room patch geometry", () => {
  it("treats rug corners as sorted room vertices, including the outer boundary", () => {
    expect(() =>
      validateCornerVertexMask({
        frameId: "room/lobby/module-lobby",
        roomWidth: 10,
        roomHeight: 8,
        points: [
          { x: 9, y: 7 },
          { x: 10, y: 7 },
          { x: 9, y: 8 },
          { x: 10, y: 8 },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      validateCornerVertexMask({
        frameId: "room/lobby/module-lobby",
        roomWidth: 10,
        roomHeight: 8,
        points: [
          { x: 10, y: 8 },
          { x: 9, y: 7 },
        ],
      }),
    ).toThrow(/sorted by \(y,x\)/);
  });
});

describe("closed materialized interaction and capacity evidence", () => {
  const frame = {
    coordinateSpace: "room" as const,
    frameId: "room/demo/spatial-audio",
    x: 0,
    y: 0,
    width: 32,
    height: 16,
  };

  it("validates ordered spatial-audio values in exact world-pixel units", () => {
    const interaction: MaterializedInteractionV1 = {
      id: "east-radio",
      triggerName: "east-radio",
      emissionOrder: 0,
      triggerMask: createCellMask(frame, [{ rowOffset: 6, startOffset: 27, endOffset: 28 }]),
      approachMask: createCellMask(frame, [{ rowOffset: 6, startOffset: 26, endOffset: 27 }]),
      emissionTargets: {
        wam: { kind: "wam-area", rectanglePolicy: "single", visible: true },
        tmj: null,
      },
      wamProperties: [
        {
          kind: "spatial-audio-point",
          audioUrl: "https://media.example.test/radio.mp3",
          volumeMilli: 500,
          loop: false,
          nearRadiusPx: 32,
          farRadiusPx: 128,
          minGainMilli: 0,
          sourcePointWorldPx: { x: 440, y: 104 },
        },
      ],
      mandatory: true,
      sourcePlacementId: null,
      sourceAnchorInstanceId: null,
    };
    expect(() => validateMaterializedInteraction(interaction)).not.toThrow();
    const invalid = structuredClone(interaction);
    (invalid.wamProperties[0] as { farRadiusPx: number }).farRadiusPx = 16;
    expect(() => validateMaterializedInteraction(invalid)).toThrow(/>= nearRadiusPx/);
    expect(() =>
      validateMaterializedInteraction({ ...interaction, behavior: { kind: "silent" } } as never),
    ).toThrow(/deleted single behavior/);
  });

  it("ties capacity counts to the exact per-requirement usable mask", () => {
    const result = {
      requirementId: "shelter-capacity",
      targetMask: createCellMask(frame, [{ rowOffset: 4, startOffset: 4, endOffset: 8 }]),
      blockingOccupancyMask: emptyCellMask(frame),
      routeReservationMask: emptyCellMask(frame),
      approachReservationMask: emptyCellMask(frame),
      usableWalkableMask: createCellMask(frame, [{ rowOffset: 4, startOffset: 4, endOffset: 6 }]),
      usableWalkableTileCount: 2,
      usableWalkableTilesPerPerson: 1,
      computedPersons: 2,
      minimumPersons: 2,
      status: "pass" as const,
    };
    expect(() => validateCapacityResult(result)).not.toThrow();
    expect(() => validateCapacityResult({ ...result, usableWalkableTileCount: 3 })).toThrow(
      /usableWalkableMask cell count/,
    );
  });
});

describe("ordered compatibility JSON", () => {
  it("rejects JavaScript-only values instead of silently accepting them", () => {
    expect(() =>
      validateOrderedJsonObject({ members: [{ key: "bad", value: undefined }] } as never),
    ).toThrow(/supported ordered JSON value/);
  });
});
