import { assertCellMaskV1, type CellMaskFrameV1 } from "./cell-mask.ts";
import {
  canonicalJsonSha256,
  canonicalJsonString,
  compareUtf8,
  framedSha256,
} from "./canonical-json.ts";
import type {
  PrefabInteractionAnchorV1,
  ResolvedPrefabBindingV1,
  PrefabParameterSlotV1,
  StructuralVisualComponentV1,
  SelectedStructuralVariantV1,
  StructuralPortV1,
  StructuralPrefabMasksV1,
  StructuralPrefabPlacementRulesV1,
  StructuralPrefabV1,
  StructuralVariantMemberV1,
  TileTransformV1,
} from "./schema-types.ts";
import {
  ContractValidationError,
  assertNfc,
  assertSortedUniqueStrings,
  assertStableId,
  resolvePrefabBindings,
  validateStructuralPrefab,
} from "./validate-inputs.ts";

function framedString(value: string, path: string): Buffer {
  assertNfc(value, path);
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength > 0xffff_ffff) {
    throw new ContractValidationError(path, "exceeds U32 framing length");
  }
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.byteLength);
  return Buffer.concat([length, bytes]);
}

export interface PlannedCountDomainV1 {
  min: number;
  preferred: number;
  max: number;
}

export interface RankedInstanceKeyV1 {
  instanceKey: string;
  rank64: bigint;
  digest: string;
}

export function plannedCountOrder(domain: PlannedCountDomainV1): number[] {
  for (const [name, value] of Object.entries(domain)) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 1024) {
      throw new ContractValidationError(`count.${name}`, "must be an integer in 0..1024");
    }
  }
  if (!(domain.min <= domain.preferred && domain.preferred <= domain.max)) {
    throw new ContractValidationError("count", "must satisfy min <= preferred <= max");
  }
  const order = [domain.preferred];
  for (let value = domain.preferred - 1; value >= domain.min; value--) order.push(value);
  for (let value = domain.preferred + 1; value <= domain.max; value++) order.push(value);
  return order;
}

export function rankPlannedInstanceKeys(input: {
  roomSeed: string;
  requestId: string;
  instanceKeys: readonly string[];
}): RankedInstanceKeyV1[] {
  assertNfc(input.roomSeed, "roomSeed");
  assertStableId(input.requestId, "requestId");
  assertSortedUniqueStrings(input.instanceKeys, "instanceKeys");
  const ranked = input.instanceKeys.map((instanceKey) => {
    const payload = Buffer.concat([
      framedString(input.roomSeed, "roomSeed"),
      framedString(input.requestId, "requestId"),
      framedString(instanceKey, "instanceKey"),
    ]);
    const digest = framedSha256("dystopia/planned-instance-key-rank/v1", payload);
    return {
      instanceKey,
      rank64: Buffer.from(digest, "hex").readBigUInt64BE(0),
      digest,
    };
  });
  ranked.sort(
    (left, right) =>
      (left.rank64 < right.rank64 ? -1 : left.rank64 > right.rank64 ? 1 : 0) ||
      Buffer.compare(Buffer.from(left.instanceKey, "utf8"), Buffer.from(right.instanceKey, "utf8")),
  );
  return ranked;
}

export function selectedPlannedInstanceKeys(
  ranked: readonly RankedInstanceKeyV1[],
  count: number,
): string[] {
  if (!Number.isSafeInteger(count) || count < 0 || count > ranked.length) {
    throw new ContractValidationError("count", "must be in 0..ranked.length");
  }
  return ranked.slice(0, count).map(({ instanceKey }) => instanceKey);
}

/** Exact normalized member identity from Rev 2.1.1 section 3.4. */
export function structuralVariantMemberSignature(
  familyId: string,
  member: StructuralVariantMemberV1,
): string {
  assertStableId(familyId, "familyId");
  assertStableId(member.id, "member.id");
  if (!Number.isSafeInteger(member.weight) || member.weight <= 0) {
    throw new ContractValidationError("member.weight", "must be a positive safe integer");
  }
  for (const [index, override] of member.resourceOverrides.entries()) {
    assertStableId(override.componentId, `member.resourceOverrides[${index}].componentId`);
    assertStableId(
      override.replacementFamilyId,
      `member.resourceOverrides[${index}].replacementFamilyId`,
    );
    if (
      index > 0 &&
      compareUtf8(member.resourceOverrides[index - 1]!.componentId, override.componentId) >= 0
    ) {
      throw new ContractValidationError(
        "member.resourceOverrides",
        "must be unique and sorted by componentId",
      );
    }
  }
  return canonicalJsonSha256("dystopia/structural-variant-member/v1", {
    familyId,
    memberId: member.id,
    weight: member.weight,
    resourceOverrides: member.resourceOverrides,
  });
}

export interface StructuralVariantSemanticInputV1 {
  prefabId: string;
  parameterSlots: readonly PrefabParameterSlotV1[];
  resolvedSemanticBindings: readonly ResolvedPrefabBindingV1[];
  semanticFrame: CellMaskFrameV1;
  masks: StructuralPrefabMasksV1;
  ports: readonly StructuralPortV1[];
  interactionAnchors: readonly PrefabInteractionAnchorV1[];
  placementRules: StructuralPrefabPlacementRulesV1;
  allowedTransforms: readonly TileTransformV1[];
  visualComponents: readonly Pick<
    StructuralVisualComponentV1,
    "id" | "band" | "depthAnchor" | "geometry"
  >[];
}

/** The normative first of the three structural-variant signatures. */
export function structuralVariantSemanticSignature(
  input: StructuralVariantSemanticInputV1,
): string {
  assertStableId(input.prefabId, "prefabId");
  const semanticSlotIds = new Set(
    input.parameterSlots.filter((slot) => slot.semantic).map((slot) => slot.id),
  );
  for (const [index, binding] of input.resolvedSemanticBindings.entries()) {
    if (!semanticSlotIds.has(binding.slotId)) {
      throw new ContractValidationError(
        `resolvedSemanticBindings[${index}].slotId`,
        "must name a semantic prefab parameter slot",
      );
    }
    if (
      index > 0 &&
      compareUtf8(input.resolvedSemanticBindings[index - 1]!.slotId, binding.slotId) >= 0
    ) {
      throw new ContractValidationError(
        "resolvedSemanticBindings",
        "must be unique and sorted by slotId",
      );
    }
  }
  for (const [name, mask] of Object.entries(input.masks)) {
    if (name === "collisionOnlyReason") continue;
    assertCellMaskV1(mask);
    if (
      canonicalJsonSha256("dystopia/frame-equality/v1", mask.frame) !==
      canonicalJsonSha256("dystopia/frame-equality/v1", input.semanticFrame)
    ) {
      throw new ContractValidationError(`masks.${name}.frame`, "must equal semanticFrame");
    }
  }
  for (const [index, port] of input.ports.entries()) {
    assertStableId(port.id, `ports[${index}].id`);
    assertCellMaskV1(port.thresholdMask);
    assertCellMaskV1(port.approachMask);
  }
  return canonicalJsonSha256("dystopia/structural-variant-semantic-signature/v1", {
    prefabId: input.prefabId,
    parameterSlots: input.parameterSlots.filter((slot) => slot.semantic),
    resolvedSemanticBindings: input.resolvedSemanticBindings,
    semanticFrame: input.semanticFrame,
    masks: input.masks,
    ports: input.ports,
    interactionAnchors: input.interactionAnchors,
    placementRules: input.placementRules,
    allowedTransforms: input.allowedTransforms,
    visualGeometry: input.visualComponents.map(({ id, band, depthAnchor, geometry }) => ({
      id,
      band,
      depthAnchor,
      geometry,
    })),
  });
}

/** Signature of a prefab's normalized semantic program before placement. */
export function prefabProgramSemanticSha256(prefab: StructuralPrefabV1): string {
  validateStructuralPrefab(prefab);
  return canonicalJsonSha256("dystopia/structural-prefab-program/v1", {
    prefabId: prefab.id,
    prefabKind: prefab.kind,
    semanticRoles: prefab.semanticRoles,
    tags: prefab.tags,
    origin: prefab.origin,
    parameterSlots: prefab.parameterSlots.filter((slot) => slot.semantic),
    semanticGeometry:
      prefab.kind === "static"
        ? { size: prefab.size, masks: prefab.masks, ports: prefab.ports }
        : { parameterization: prefab.parameterization },
    placementRules: prefab.placementRules,
    allowedTransforms: prefab.allowedTransforms,
    visualGeometry: prefab.visualComponents.map(({ id, band, depthAnchor, geometry }) => ({
      id,
      band,
      depthAnchor,
      geometry,
    })),
    interactionAnchors: prefab.interactionAnchors,
  });
}

/**
 * Bind a selected visual member to one resolved semantic placement without
 * allowing downstream code to reinterpret authored defaults.
 */
export function selectedStructuralVariant(input: {
  prefab: StructuralPrefabV1;
  semanticFrame: CellMaskFrameV1;
  masks: StructuralPrefabMasksV1;
  ports: readonly StructuralPortV1[];
  placementInstanceKey: string;
  familyId: string;
  memberId: string;
  resolvedBindings: readonly ResolvedPrefabBindingV1[];
}): SelectedStructuralVariantV1 {
  validateStructuralPrefab(input.prefab);
  assertStableId(input.placementInstanceKey, "placementInstanceKey");
  const authoredBindings = input.resolvedBindings
    .filter((binding) => binding.source === "authored")
    .map(({ slotId, value }) => ({ slotId, value }));
  const expectedResolvedBindings = resolvePrefabBindings(input.prefab, authoredBindings);
  if (
    canonicalJsonString(expectedResolvedBindings) !== canonicalJsonString(input.resolvedBindings)
  ) {
    throw new ContractValidationError(
      "resolvedBindings",
      "must contain the complete, ordered authored/default resolution for every prefab slot",
    );
  }
  const slots = new Map(input.prefab.parameterSlots.map((slot) => [slot.id, slot]));
  const resolvedSemanticBindings = input.resolvedBindings.filter(
    (binding) => slots.get(binding.slotId)!.semantic,
  );
  const semanticSignatureSha256 = structuralVariantSemanticSignature({
    prefabId: input.prefab.id,
    parameterSlots: input.prefab.parameterSlots,
    resolvedSemanticBindings,
    semanticFrame: input.semanticFrame,
    masks: input.masks,
    ports: input.ports,
    interactionAnchors: input.prefab.interactionAnchors,
    placementRules: input.prefab.placementRules,
    allowedTransforms: input.prefab.allowedTransforms,
    visualComponents: input.prefab.visualComponents,
  });
  assertStableId(input.familyId, "familyId");
  assertStableId(input.memberId, "memberId");
  const matchingFamilies = input.prefab.variantFamilies.filter(
    (family) => family.id === input.familyId,
  );
  if (matchingFamilies.length !== 1) {
    throw new ContractValidationError(
      "familyId",
      "must name exactly one variant family in the selected prefab",
    );
  }
  const family = matchingFamilies[0]!;
  const programSemanticSignatureSha256 = prefabProgramSemanticSha256(input.prefab);
  if (family.programSemanticSignatureSha256 !== programSemanticSignatureSha256) {
    throw new ContractValidationError(
      "prefab.variantFamilies.programSemanticSignatureSha256",
      "does not match the selected prefab parameterization program",
    );
  }
  const matchingMembers = family.members.filter((member) => member.id === input.memberId);
  if (matchingMembers.length !== 1) {
    throw new ContractValidationError(
      "memberId",
      "must name exactly one member in the selected prefab variant family",
    );
  }
  const member = matchingMembers[0]!;
  for (const [index, binding] of input.resolvedBindings.entries()) {
    assertStableId(binding.slotId, `resolvedBindings[${index}].slotId`);
    if (!slots.has(binding.slotId)) {
      throw new ContractValidationError(
        `resolvedBindings[${index}].slotId`,
        "does not name a prefab parameter slot",
      );
    }
    if (index > 0 && compareUtf8(input.resolvedBindings[index - 1]!.slotId, binding.slotId) >= 0) {
      throw new ContractValidationError("resolvedBindings", "must be unique and sorted by slotId");
    }
    if (binding.source !== "authored" && binding.source !== "default") {
      throw new ContractValidationError(
        `resolvedBindings[${index}].source`,
        'must be "authored" or "default"',
      );
    }
  }
  const resolvedNonSemanticBindings = input.resolvedBindings.filter(
    (binding) => slots.get(binding.slotId)!.semantic === false,
  );
  const memberSignatureSha256 = structuralVariantMemberSignature(input.familyId, member);
  const components = new Map(
    input.prefab.visualComponents.map((component) => [component.id, component]),
  );
  for (const [index, override] of member.resourceOverrides.entries()) {
    const component = components.get(override.componentId);
    if (!component) {
      throw new ContractValidationError(
        `member.resourceOverrides[${index}].componentId`,
        "does not name a prefab component",
      );
    }
    if (
      component.resource.kind === "parameter-slot" &&
      slots.get(component.resource.slotId)?.semantic === true
    ) {
      throw new ContractValidationError(
        `member.resourceOverrides[${index}].componentId`,
        "cannot override a component bound through a semantic slot",
      );
    }
  }
  const selectedBindingSignatureSha256 = canonicalJsonSha256(
    "dystopia/structural-variant-selection/v1",
    {
      prefabId: input.prefab.id,
      placementInstanceKey: input.placementInstanceKey,
      semanticSignatureSha256,
      memberSignatureSha256,
      resolvedNonSemanticBindings,
    },
  );
  return {
    familyId: input.familyId,
    memberId: member.id,
    semanticSignatureSha256,
    memberSignatureSha256,
    selectedBindingSignatureSha256,
  };
}
