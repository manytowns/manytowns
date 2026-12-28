import { describe, expect, it } from "vitest";
import type { StaticStructuralPrefabV1 } from "../../src/spec/schema-types.ts";
import { emptyCellMask } from "../../src/spec/cell-mask.ts";
import {
  prefabProgramSemanticSha256,
  plannedCountOrder,
  rankPlannedInstanceKeys,
  selectedStructuralVariant,
  selectedPlannedInstanceKeys,
  structuralVariantMemberSignature,
} from "../../src/spec/planning-identity.ts";

const VARIANT_FRAME = {
  coordinateSpace: "prefab-local" as const,
  frameId: "prefab/structure.shelter",
  x: 0,
  y: 0,
  width: 4,
  height: 4,
};

const VARIANT_SEMANTIC_SIGNATURE =
  "b607c83a4054687a9e47495bedc5fbae4f3afd2a6ef0cce4c4a32368ae85bd63";

function weatheredMember() {
  return {
    id: "weathered",
    weight: 3,
    resourceOverrides: [
      { componentId: "roof", replacementFamilyId: "roof.weathered" },
      { componentId: "wall", replacementFamilyId: "wall.weathered" },
    ],
  };
}

function variantEvidence() {
  const empty = emptyCellMask(VARIANT_FRAME);
  const prefab: StaticStructuralPrefabV1 = {
    schemaVersion: "structural-prefab@1",
    kind: "static",
    id: "structure.shelter",
    semanticRoles: [],
    tags: [],
    origin: { x: 0, y: 0 },
    parameterization: { kind: "fixed" },
    size: { width: 4, height: 4 },
    parameterSlots: [
      {
        id: "floor",
        kind: "material-family" as const,
        required: true,
        semantic: false,
        allowedIds: [],
      },
      {
        id: "height",
        kind: "integer" as const,
        required: true,
        semantic: true,
        minimum: 1,
        maximum: 100,
        step: 1,
      },
      {
        id: "wall",
        kind: "material-family" as const,
        required: true,
        semantic: false,
        allowedIds: [],
        defaultValue: "wall.brick-edging.grey",
      },
    ],
    visualComponents: [
      {
        id: "roof",
        componentOrder: 0,
        band: "structures" as const,
        depthAnchor: { kind: "static" as const },
        resource: {
          kind: "catalog-resource" as const,
          resourceKind: "material-family" as const,
          resourceId: "roof.clean",
        },
        geometry: { kind: "sprite-origin" as const, offset: { x: 0, y: 0 } },
      },
      {
        id: "wall",
        componentOrder: 1,
        band: "structures" as const,
        depthAnchor: { kind: "static" as const },
        resource: {
          kind: "parameter-slot" as const,
          resourceKind: "material-family" as const,
          slotId: "wall",
        },
        geometry: { kind: "sprite-origin" as const, offset: { x: 0, y: 0 } },
      },
    ],
    interactionAnchors: [],
    placementRules: {
      allowedZoneTags: [],
      forbiddenZoneTags: [],
      allowedTerrainTags: [],
      forbiddenTerrainTags: [],
      minimumSpacingTiles: 0,
      uniquePerRoom: false,
      defaultWeight: 1,
    },
    allowedTransforms: ["identity" as const],
    variantFamilies: [
      {
        id: "surface",
        programSemanticSignatureSha256: "0".repeat(64),
        members: [weatheredMember()],
      },
    ],
    sourceRefs: [],
    masks: {
      occupancy: empty,
      collision: emptyCellMask(VARIANT_FRAME),
      clearance: emptyCellMask(VARIANT_FRAME),
      collisionOnly: emptyCellMask(VARIANT_FRAME),
    },
    ports: [],
  };
  prefab.variantFamilies[0]!.programSemanticSignatureSha256 = prefabProgramSemanticSha256(prefab);
  return {
    prefab,
    semanticFrame: VARIANT_FRAME,
    masks: prefab.masks,
    ports: prefab.ports,
  };
}

function resolvedVariantBindings(height = 12) {
  return [
    {
      slotId: "floor",
      source: "authored" as const,
      value: { kind: "resource-id" as const, value: "floor.square-brick-grey" },
    },
    {
      slotId: "height",
      source: "authored" as const,
      value: { kind: "integer" as const, value: height },
    },
    {
      slotId: "wall",
      source: "default" as const,
      value: { kind: "resource-id" as const, value: "wall.brick-edging.grey" },
    },
  ];
}

describe("planned instance identity", () => {
  it("uses the corrected preferred/down/up count-domain order", () => {
    expect(plannedCountOrder({ min: 1, preferred: 3, max: 5 })).toEqual([3, 2, 1, 4, 5]);
  });

  it("ranks authored keys independently of geometry or DFS order", () => {
    const ranked = rankPlannedInstanceKeys({
      roomSeed: "campus-001",
      requestId: "benches",
      instanceKeys: ["a", "b", "c"],
    });
    expect(ranked.map(({ instanceKey }) => instanceKey)).toEqual(["c", "b", "a"]);
    expect(ranked.map(({ digest }) => digest)).toEqual([
      "0ef11b13eedafdacc99a76c45c7a8741376656e461c7962f936f557930f5b16f",
      "6f08543652e2c10e3c7f6c4e148c7bd29560b3d493b2e6866351d678e6836cca",
      "92ee59e2848e9ef9d5aba9f31bb8165fd895ee3ce4f8f80f4f8a4bc98d1d89b6",
    ]);
    expect(selectedPlannedInstanceKeys(ranked, 2)).toEqual(["c", "b"]);
  });

  it("rejects noncanonical key sets before ranking", () => {
    expect(() =>
      rankPlannedInstanceKeys({ roomSeed: "seed", requestId: "benches", instanceKeys: ["b", "a"] }),
    ).toThrow(/sorted/);
  });

  it("locks normalized member and resolved-selection signatures", () => {
    const member = weatheredMember();
    const selected = selectedStructuralVariant({
      ...variantEvidence(),
      placementInstanceKey: "main",
      familyId: "surface",
      memberId: member.id,
      resolvedBindings: resolvedVariantBindings(),
    });

    expect(structuralVariantMemberSignature("surface", member)).toBe(
      "8a078c2b18445e730771d4a8554311fd5c0cbbeeee79690050628bb677c45457",
    );
    expect(selected).toEqual({
      familyId: "surface",
      memberId: "weathered",
      semanticSignatureSha256: VARIANT_SEMANTIC_SIGNATURE,
      memberSignatureSha256: "8a078c2b18445e730771d4a8554311fd5c0cbbeeee79690050628bb677c45457",
      selectedBindingSignatureSha256:
        "53dbb8ec80740cdba0e6af732cdc0387a39a7d4750b385b986cd29227c73c141",
    });
  });

  it("requires an authored family/member and a complete resolved binding closure", () => {
    const evidence = variantEvidence();
    expect(() =>
      selectedStructuralVariant({
        ...evidence,
        placementInstanceKey: "main",
        familyId: "surface",
        memberId: "missing",
        resolvedBindings: resolvedVariantBindings(),
      }),
    ).toThrow(/memberId/);
    expect(() =>
      selectedStructuralVariant({
        ...evidence,
        placementInstanceKey: "main",
        familyId: "surface",
        memberId: "weathered",
        resolvedBindings: [],
      }),
    ).toThrow(/required slot|complete, ordered/);
    evidence.prefab.variantFamilies[0]!.programSemanticSignatureSha256 = "f".repeat(64);
    expect(() =>
      selectedStructuralVariant({
        ...evidence,
        placementInstanceKey: "main",
        familyId: "surface",
        memberId: "weathered",
        resolvedBindings: resolvedVariantBindings(),
      }),
    ).toThrow(/parameterization program/);
  });

  it("includes resolved semantic binding values in placement identity", () => {
    const evidence = variantEvidence();
    const select = (height: number) =>
      selectedStructuralVariant({
        ...evidence,
        placementInstanceKey: "main",
        familyId: "surface",
        memberId: "weathered",
        resolvedBindings: resolvedVariantBindings(height),
      });

    expect(select(12).semanticSignatureSha256).not.toBe(select(13).semanticSignatureSha256);
    expect(select(12).selectedBindingSignatureSha256).not.toBe(
      select(13).selectedBindingSignatureSha256,
    );
  });

  it("rejects unstable ordering in variant signature inputs", () => {
    expect(() =>
      structuralVariantMemberSignature("surface", {
        id: "weathered",
        weight: 1,
        resourceOverrides: [
          { componentId: "wall", replacementFamilyId: "wall.weathered" },
          { componentId: "roof", replacementFamilyId: "roof.weathered" },
        ],
      }),
    ).toThrow(/sorted by componentId/);
  });

  it("rejects visual overrides routed through semantic parameter slots", () => {
    const evidence = variantEvidence();
    evidence.prefab.parameterSlots.splice(2, 0, {
      id: "semantic-skin",
      kind: "material-family",
      required: false,
      semantic: true,
      allowedIds: [],
    });
    const invalidMember = {
      id: "invalid",
      weight: 1,
      resourceOverrides: [{ componentId: "height-visual", replacementFamilyId: "wall.invalid" }],
    };
    evidence.prefab.visualComponents = [
      {
        id: "height-visual",
        componentOrder: 0,
        band: "structures" as const,
        depthAnchor: { kind: "static" as const },
        resource: {
          kind: "parameter-slot" as const,
          resourceKind: "material-family" as const,
          slotId: "semantic-skin",
        },
        geometry: { kind: "sprite-origin" as const, offset: { x: 0, y: 0 } },
      },
    ];
    evidence.prefab.variantFamilies = [
      {
        id: "surface",
        programSemanticSignatureSha256: "0".repeat(64),
        members: [invalidMember],
      },
    ];
    evidence.prefab.variantFamilies[0]!.programSemanticSignatureSha256 =
      prefabProgramSemanticSha256(evidence.prefab);
    expect(() =>
      selectedStructuralVariant({
        ...evidence,
        placementInstanceKey: "main",
        familyId: "surface",
        memberId: invalidMember.id,
        resolvedBindings: resolvedVariantBindings(),
      }),
    ).toThrow(/semantic slot/);
  });
});
