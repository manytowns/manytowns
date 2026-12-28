import { Buffer } from "node:buffer";
import { assertCellMaskV1, cellMaskCellCount } from "./cell-mask.ts";
import { canonicalJsonString } from "./canonical-json.ts";
import { normalizeExternalModules, normalizeRolloutFlags } from "./rollout-flags.ts";
import {
  TILE_TRANSFORMS_V1,
  type LiveCompatibilityOracleV1,
  type CornerVertexMaskV1,
  type MapStorageWamPathV1,
  type MapgenFixtureV1,
  type MaterializedCapacityResultV1,
  type MaterializedInteractionV1,
  type MaterializedHostRoomPatchV1,
  type OrderedJsonObjectV1,
  type OrderedJsonValueV1,
  type PrefabParameterBindingV1,
  type PrefabParameterSlotV1,
  type PublicRuntimeSnapshotV1,
  type RectRoomShellStructuralPrefabV1,
  type ResolvedPrefabBindingV1,
  type ResourceTransformCapabilitiesV1,
  type Sha256HexV1,
  type StableIdV1,
  type StructuralPrefabV1,
  type StructuralPlacementRequestV1,
  type TileTransformV1,
  type WamAreaPropertyTemplateV1,
  type WamCompatibilityProfileV1,
} from "./schema-types.ts";

const STABLE_ID_RE = /^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const encoder = new TextEncoder();
const PORT_TYPES = new Set(["door", "path", "corridor", "portal", "bridge", "water", "stairs"]);
const CARDINAL_DIRECTIONS = new Set(["north", "east", "south", "west"]);
const RENDER_BANDS = new Set([
  "ground",
  "water",
  "paths",
  "decals",
  "structures",
  "flora",
  "props",
  "deco",
  "above-props",
  "above-flora",
]);

const FURNITURE_COLLECTION_PATH = "/collections/FurnitureCollection.json";
const OFFICE_COLLECTION_PATH = "/collections/OfficeCollection.json";
// The prop collection is served by map-storage (the maps domain), not play.
// "maps" is the upload directory (UPLOAD_DIRECTORY, CI-owned as the atomic deploy
// unit); the slice tool emits PropCollection.json + props/ under dist/collections/props/.
const MT_COLLECTION_PATH = "/maps/collections/props/PropCollection.json";

export class ContractValidationError extends Error {
  constructor(
    readonly path: string,
    detail: string,
  ) {
    super(`${path}: ${detail}`);
    this.name = "ContractValidationError";
  }
}

export function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function assertNfc(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string") {
    throw new ContractValidationError(path, "must be a string");
  }
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) {
        throw new ContractValidationError(path, "must not contain an unpaired high surrogate");
      }
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new ContractValidationError(path, "must not contain an unpaired low surrogate");
    }
  }
  if (value !== value.normalize("NFC")) {
    throw new ContractValidationError(path, "must already be Unicode NFC");
  }
}

export function assertStableId(value: unknown, path = "id"): asserts value is StableIdV1 {
  if (typeof value !== "string") throw new ContractValidationError(path, "must be a string");
  assertNfc(value, path);
  const byteLength = encoder.encode(value).byteLength;
  if (byteLength < 1 || byteLength > 160) {
    throw new ContractValidationError(path, "must contain 1..160 UTF-8 bytes");
  }
  if (!STABLE_ID_RE.test(value)) {
    throw new ContractValidationError(path, "must match ^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$");
  }
  if (value.split("/").some((segment) => segment === "..") || value.includes("//")) {
    throw new ContractValidationError(path, "must not contain // or a .. path segment");
  }
}

export function assertSha256Hex(value: unknown, path = "sha256"): asserts value is Sha256HexV1 {
  if (typeof value !== "string" || !SHA256_RE.test(value)) {
    throw new ContractValidationError(path, "must be exactly 64 lowercase hexadecimal characters");
  }
}

export function assertCanonicalUuid(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new ContractValidationError(path, "must be a canonical lowercase UUID");
  }
}

export function assertSafeInteger(value: unknown, path: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new ContractValidationError(path, "must be a JavaScript safe integer");
  }
}

export function assertIntegerRange(
  value: unknown,
  minimum: number,
  maximum: number,
  path: string,
): asserts value is number {
  assertSafeInteger(value, path);
  if (value < minimum || value > maximum) {
    throw new ContractValidationError(
      path,
      `must be in the inclusive range ${minimum}..${maximum}`,
    );
  }
}

export function assertSafeRelativePath(value: unknown, path = "path"): asserts value is string {
  if (typeof value !== "string") throw new ContractValidationError(path, "must be a string");
  assertNfc(value, path);
  if (encoder.encode(value).byteLength < 1 || encoder.encode(value).byteLength > 512) {
    throw new ContractValidationError(path, "must contain 1..512 UTF-8 bytes");
  }
  if (value.startsWith("/") || value.includes("\\")) {
    throw new ContractValidationError(path, "must be a relative POSIX path");
  }
  if (value.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    throw new ContractValidationError(path, "must not contain empty, . or .. segments");
  }
}

export function assertMapStorageWamPath(
  value: unknown,
  path = "mapStoragePath",
): asserts value is MapStorageWamPathV1 {
  assertSafeRelativePath(value, path);
  if (!value.startsWith("maps/") || !value.endsWith(".wam")) {
    throw new ContractValidationError(path, 'must have the form "maps/<path>.wam"');
  }
}

export function assertAbsoluteHttpUrl(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string") throw new ContractValidationError(path, "must be a string");
  assertNfc(value, path);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ContractValidationError(path, "must be an absolute URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ContractValidationError(path, "must use HTTP or HTTPS");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ContractValidationError(path, "must not contain URL credentials");
  }
  if (encoder.encode(value).byteLength > 2048) {
    throw new ContractValidationError(path, "must contain at most 2048 UTF-8 bytes");
  }
}

/** Closed URL grammar for byte-emitted spatial-audio links. */
export function assertSpatialAudioUrl(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string") throw new ContractValidationError(path, "must be a string");
  assertNfcByteLength(value, path, 1, 2048);
  if (/[\u0000-\u001f\u007f\\%?#]/u.test(value)) {
    throw new ContractValidationError(
      path,
      "must not contain controls, backslashes, percent escapes, query, or fragment delimiters",
    );
  }
  let absolute: URL | null = null;
  try {
    absolute = new URL(value);
  } catch {
    // Reviewed relative media links are handled below.
  }
  if (absolute !== null) {
    if (absolute.protocol !== "http:" && absolute.protocol !== "https:") {
      throw new ContractValidationError(path, "must use HTTP or HTTPS");
    }
    if (absolute.username !== "" || absolute.password !== "") {
      throw new ContractValidationError(path, "must not contain URL credentials");
    }
    if (absolute.href !== value) {
      throw new ContractValidationError(path, "absolute URL must use canonical WHATWG spelling");
    }
    return;
  }
  if (!value.startsWith("./")) {
    throw new ContractValidationError(path, 'relative audio URL must begin with "./"');
  }
  assertSafeRelativePath(value.slice(2), path);
}

export function assertSortedUniqueStrings(
  values: readonly string[],
  path: string,
  validate: (value: unknown, path: string) => void = assertStableId,
): void {
  for (let index = 0; index < values.length; index++) {
    validate(values[index], `${path}[${index}]`);
    if (index > 0 && compareUtf8(values[index - 1]!, values[index]!) >= 0) {
      throw new ContractValidationError(path, "must be unique and sorted by unsigned UTF-8 bytes");
    }
  }
}

export function assertCanonicalTransformSet(
  transforms: readonly TileTransformV1[],
  path: string,
): void {
  const rank = new Map(TILE_TRANSFORMS_V1.map((transform, index) => [transform, index]));
  for (let index = 0; index < transforms.length; index++) {
    const currentRank = rank.get(transforms[index]!);
    if (currentRank === undefined) {
      throw new ContractValidationError(`${path}[${index}]`, "is not a supported transform");
    }
    if (index > 0 && rank.get(transforms[index - 1]!)! >= currentRank) {
      throw new ContractValidationError(path, "must be unique and in canonical transform order");
    }
  }
}

function validateParameterSlot(slot: PrefabParameterSlotV1, path: string): void {
  const slotRecord = plainDataObject(slot, path);
  const common = ["id", "kind", "required", "semantic"] as const;
  switch (slot.kind) {
    case "material-family":
    case "sprite-family":
    case "feature-family":
      assertExactObjectKeys(slotRecord, path, [...common, "allowedIds"], ["defaultValue"]);
      break;
    case "integer":
      assertExactObjectKeys(
        slotRecord,
        path,
        [...common, "minimum", "maximum", "step"],
        ["defaultValue"],
      );
      break;
    case "boolean":
      assertExactObjectKeys(slotRecord, path, common, ["defaultValue"]);
      break;
    case "stable-id":
    case "display-string":
      assertExactObjectKeys(slotRecord, path, [...common, "maximumUtf8Bytes"], ["defaultValue"]);
      break;
    case "rect-shell-openings":
      assertExactObjectKeys(slotRecord, path, [...common, "minimumItems", "maximumItems"]);
      break;
    case "rect-shell-partitions":
      assertExactObjectKeys(slotRecord, path, [...common, "maximumDoorways"]);
      break;
    default:
      throw new ContractValidationError(`${path}.kind`, "is unsupported");
  }
  assertStableId(slot.id, `${path}.id`);
  if (typeof slot.required !== "boolean" || typeof slot.semantic !== "boolean") {
    throw new ContractValidationError(path, "required and semantic must be booleans");
  }
  switch (slot.kind) {
    case "material-family":
    case "sprite-family":
    case "feature-family":
      assertSortedUniqueStrings(slot.allowedIds, `${path}.allowedIds`);
      if (slot.defaultValue !== undefined)
        assertStableId(slot.defaultValue, `${path}.defaultValue`);
      if (
        slot.defaultValue !== undefined &&
        slot.allowedIds.length > 0 &&
        !slot.allowedIds.includes(slot.defaultValue)
      ) {
        throw new ContractValidationError(`${path}.defaultValue`, "must occur in allowedIds");
      }
      return;
    case "integer":
      assertSafeInteger(slot.minimum, `${path}.minimum`);
      assertSafeInteger(slot.maximum, `${path}.maximum`);
      assertIntegerRange(slot.step, 1, Number.MAX_SAFE_INTEGER, `${path}.step`);
      if (slot.minimum > slot.maximum) {
        throw new ContractValidationError(path, "minimum must not exceed maximum");
      }
      if (slot.defaultValue !== undefined) {
        assertSafeInteger(slot.defaultValue, `${path}.defaultValue`);
        if (
          slot.defaultValue < slot.minimum ||
          slot.defaultValue > slot.maximum ||
          (slot.defaultValue - slot.minimum) % slot.step !== 0
        ) {
          throw new ContractValidationError(`${path}.defaultValue`, "does not satisfy range/step");
        }
      }
      return;
    case "boolean":
      if (slot.defaultValue !== undefined && typeof slot.defaultValue !== "boolean") {
        throw new ContractValidationError(`${path}.defaultValue`, "must be boolean");
      }
      return;
    case "stable-id":
    case "display-string":
      assertIntegerRange(slot.maximumUtf8Bytes, 1, 4096, `${path}.maximumUtf8Bytes`);
      if (slot.defaultValue !== undefined) {
        if (slot.kind === "stable-id") assertStableId(slot.defaultValue, `${path}.defaultValue`);
        else assertNfc(slot.defaultValue, `${path}.defaultValue`);
        if (encoder.encode(slot.defaultValue).byteLength > slot.maximumUtf8Bytes) {
          throw new ContractValidationError(`${path}.defaultValue`, "exceeds maximumUtf8Bytes");
        }
      }
      return;
    case "rect-shell-openings":
      assertIntegerRange(slot.minimumItems, 0, 1024, `${path}.minimumItems`);
      assertIntegerRange(slot.maximumItems, slot.minimumItems, 1024, `${path}.maximumItems`);
      return;
    case "rect-shell-partitions":
      assertIntegerRange(slot.maximumDoorways, 0, 1024, `${path}.maximumDoorways`);
      return;
  }
}

function slotMap(prefab: StructuralPrefabV1): Map<string, PrefabParameterSlotV1> {
  return new Map(prefab.parameterSlots.map((slot) => [slot.id, slot]));
}

function requireRectSlot(
  prefab: RectRoomShellStructuralPrefabV1,
  id: string,
  expectedKind: PrefabParameterSlotV1["kind"],
  semantic: boolean | undefined,
  path: string,
): PrefabParameterSlotV1 {
  const slot = slotMap(prefab).get(id);
  if (!slot)
    throw new ContractValidationError(path, `references undeclared slot ${JSON.stringify(id)}`);
  if (slot.kind !== expectedKind) {
    throw new ContractValidationError(path, `must reference a ${expectedKind} slot`);
  }
  if (semantic !== undefined && slot.semantic !== semantic) {
    throw new ContractValidationError(path, `must reference a semantic=${semantic} slot`);
  }
  return slot;
}

export function validateStructuralPrefab(prefab: StructuralPrefabV1): void {
  const prefabRecord = plainDataObject(prefab, "prefab");
  const commonKeys = [
    "schemaVersion",
    "id",
    "kind",
    "semanticRoles",
    "tags",
    "origin",
    "allowedTransforms",
    "parameterSlots",
    "parameterization",
    "placementRules",
    "visualComponents",
    "interactionAnchors",
    "variantFamilies",
    "sourceRefs",
  ] as const;
  if (prefab.kind === "static") {
    assertExactObjectKeys(prefabRecord, "prefab", [...commonKeys, "size", "masks", "ports"]);
  } else if (prefab.kind === "rect-room-shell-v1") {
    assertExactObjectKeys(prefabRecord, "prefab", commonKeys);
  } else {
    throw new ContractValidationError("prefab.kind", "is unsupported");
  }
  if (prefab.schemaVersion !== "structural-prefab@1") {
    throw new ContractValidationError("prefab.schemaVersion", "unsupported version");
  }
  assertStableId(prefab.id, "prefab.id");
  assertSortedUniqueStrings(prefab.semanticRoles, "prefab.semanticRoles");
  assertSortedUniqueStrings(prefab.tags, "prefab.tags");
  assertCanonicalTransformSet(prefab.allowedTransforms, "prefab.allowedTransforms");
  if (prefab.allowedTransforms.length === 0) {
    throw new ContractValidationError("prefab.allowedTransforms", "must not be empty");
  }
  assertSafeInteger(prefab.origin.x, "prefab.origin.x");
  assertSafeInteger(prefab.origin.y, "prefab.origin.y");
  assertExactObjectKeys(plainDataObject(prefab.origin, "prefab.origin"), "prefab.origin", [
    "x",
    "y",
  ]);
  assertExactObjectKeys(
    plainDataObject(prefab.placementRules, "prefab.placementRules"),
    "prefab.placementRules",
    [
      "allowedZoneTags",
      "forbiddenZoneTags",
      "allowedTerrainTags",
      "forbiddenTerrainTags",
      "minimumSpacingTiles",
      "uniquePerRoom",
      "defaultWeight",
    ],
  );
  for (const field of [
    "allowedZoneTags",
    "forbiddenZoneTags",
    "allowedTerrainTags",
    "forbiddenTerrainTags",
  ] as const) {
    assertSortedUniqueStrings(prefab.placementRules[field], `prefab.placementRules.${field}`);
  }
  assertIntegerRange(
    prefab.placementRules.minimumSpacingTiles,
    0,
    256,
    "prefab.placementRules.minimumSpacingTiles",
  );
  if (typeof prefab.placementRules.uniquePerRoom !== "boolean") {
    throw new ContractValidationError("prefab.placementRules.uniquePerRoom", "must be a boolean");
  }
  assertIntegerRange(
    prefab.placementRules.defaultWeight,
    1,
    Number.MAX_SAFE_INTEGER,
    "prefab.placementRules.defaultWeight",
  );
  for (let index = 0; index < prefab.parameterSlots.length; index++) {
    validateParameterSlot(prefab.parameterSlots[index]!, `prefab.parameterSlots[${index}]`);
    if (
      index > 0 &&
      compareUtf8(prefab.parameterSlots[index - 1]!.id, prefab.parameterSlots[index]!.id) >= 0
    ) {
      throw new ContractValidationError(
        "prefab.parameterSlots",
        "must be unique and sorted by slot id",
      );
    }
  }

  const slots = slotMap(prefab);
  const componentIds = new Set<string>();
  for (const [index, component] of prefab.visualComponents.entries()) {
    assertStableId(component.id, `prefab.visualComponents[${index}].id`);
    if (componentIds.has(component.id)) {
      throw new ContractValidationError(`prefab.visualComponents[${index}].id`, "must be unique");
    }
    componentIds.add(component.id);
    assertIntegerRange(
      component.componentOrder,
      0,
      1_000_000,
      `prefab.visualComponents[${index}].componentOrder`,
    );
    const previous = prefab.visualComponents[index - 1];
    if (
      previous &&
      (previous.componentOrder > component.componentOrder ||
        (previous.componentOrder === component.componentOrder &&
          compareUtf8(previous.id, component.id) >= 0))
    ) {
      throw new ContractValidationError(
        "prefab.visualComponents",
        "must be unique and sorted by componentOrder then id",
      );
    }
    if (!RENDER_BANDS.has(component.band)) {
      throw new ContractValidationError(`prefab.visualComponents[${index}].band`, "is unsupported");
    }
    if (component.depthAnchor.kind === "placement-row") {
      assertSafeInteger(
        component.depthAnchor.rowOffset,
        `prefab.visualComponents[${index}].depthAnchor.rowOffset`,
      );
    } else if (
      component.depthAnchor.kind !== "static" &&
      component.depthAnchor.kind !== "each-cell-row"
    ) {
      throw new ContractValidationError(
        `prefab.visualComponents[${index}].depthAnchor.kind`,
        "is unsupported",
      );
    }
    if (component.resource.kind === "parameter-slot") {
      const slot = slots.get(component.resource.slotId);
      if (!slot) {
        throw new ContractValidationError(
          `prefab.visualComponents[${index}].resource.slotId`,
          "references an undeclared slot",
        );
      }
      if (slot.kind !== component.resource.resourceKind) {
        throw new ContractValidationError(
          `prefab.visualComponents[${index}].resource.resourceKind`,
          "does not match the referenced slot kind",
        );
      }
    } else if (component.resource.kind === "catalog-resource") {
      assertStableId(
        component.resource.resourceId,
        `prefab.visualComponents[${index}].resource.resourceId`,
      );
    } else {
      throw new ContractValidationError(
        `prefab.visualComponents[${index}].resource.kind`,
        "is unsupported",
      );
    }
    if (component.geometry.kind === "local-mask") {
      assertCellMaskV1(component.geometry.mask);
    } else if (component.geometry.kind === "sprite-origin") {
      assertSafeInteger(
        component.geometry.offset.x,
        `prefab.visualComponents[${index}].geometry.offset.x`,
      );
      assertSafeInteger(
        component.geometry.offset.y,
        `prefab.visualComponents[${index}].geometry.offset.y`,
      );
    } else if (
      component.geometry.kind !== "shell-floor" &&
      component.geometry.kind !== "shell-wall-ring" &&
      component.geometry.kind !== "shell-partitions"
    ) {
      throw new ContractValidationError(
        `prefab.visualComponents[${index}].geometry.kind`,
        "is unsupported",
      );
    }
  }

  let previousAnchorId: string | undefined;
  for (const [index, anchor] of prefab.interactionAnchors.entries()) {
    assertStableId(anchor.id, `prefab.interactionAnchors[${index}].id`);
    if (previousAnchorId !== undefined && compareUtf8(previousAnchorId, anchor.id) >= 0) {
      throw new ContractValidationError(
        "prefab.interactionAnchors",
        "must be unique and sorted by id",
      );
    }
    previousAnchorId = anchor.id;
    assertCellMaskV1(anchor.triggerMask);
    assertCellMaskV1(anchor.approachMask);
    assertNfc(anchor.defaultTriggerName, `prefab.interactionAnchors[${index}].defaultTriggerName`);
    if (
      anchor.defaultTriggerName.length === 0 ||
      encoder.encode(anchor.defaultTriggerName).byteLength > 400
    ) {
      throw new ContractValidationError(
        `prefab.interactionAnchors[${index}].defaultTriggerName`,
        "must contain 1..400 UTF-8 bytes",
      );
    }
  }

  let previousFamilyId: string | undefined;
  for (const [familyIndex, family] of prefab.variantFamilies.entries()) {
    assertStableId(family.id, `prefab.variantFamilies[${familyIndex}].id`);
    if (previousFamilyId !== undefined && compareUtf8(previousFamilyId, family.id) >= 0) {
      throw new ContractValidationError(
        "prefab.variantFamilies",
        "must be unique and sorted by id",
      );
    }
    previousFamilyId = family.id;
    assertSha256Hex(
      family.programSemanticSignatureSha256,
      `prefab.variantFamilies[${familyIndex}].programSemanticSignatureSha256`,
    );
    let previousMemberId: string | undefined;
    for (const [memberIndex, member] of family.members.entries()) {
      const memberPath = `prefab.variantFamilies[${familyIndex}].members[${memberIndex}]`;
      assertStableId(member.id, `${memberPath}.id`);
      if (previousMemberId !== undefined && compareUtf8(previousMemberId, member.id) >= 0) {
        throw new ContractValidationError(
          `prefab.variantFamilies[${familyIndex}].members`,
          "must be unique and sorted by id",
        );
      }
      previousMemberId = member.id;
      assertIntegerRange(member.weight, 1, Number.MAX_SAFE_INTEGER, `${memberPath}.weight`);
      let previousComponentId: string | undefined;
      for (const [overrideIndex, override] of member.resourceOverrides.entries()) {
        const overridePath = `${memberPath}.resourceOverrides[${overrideIndex}]`;
        assertStableId(override.componentId, `${overridePath}.componentId`);
        assertStableId(override.replacementFamilyId, `${overridePath}.replacementFamilyId`);
        if (!componentIds.has(override.componentId)) {
          throw new ContractValidationError(
            `${overridePath}.componentId`,
            "does not name a component",
          );
        }
        if (
          previousComponentId !== undefined &&
          compareUtf8(previousComponentId, override.componentId) >= 0
        ) {
          throw new ContractValidationError(
            `${memberPath}.resourceOverrides`,
            "must be unique and sorted by componentId",
          );
        }
        previousComponentId = override.componentId;
      }
    }
  }

  let previousSourceCatalogId: string | undefined;
  for (const [index, sourceRef] of prefab.sourceRefs.entries()) {
    const path = `prefab.sourceRefs[${index}]`;
    assertStableId(sourceRef.catalogEntryId, `${path}.catalogEntryId`);
    if (
      previousSourceCatalogId !== undefined &&
      compareUtf8(previousSourceCatalogId, sourceRef.catalogEntryId) >= 0
    ) {
      throw new ContractValidationError(
        "prefab.sourceRefs",
        "must be unique and sorted by catalogEntryId",
      );
    }
    previousSourceCatalogId = sourceRef.catalogEntryId;
    if (sourceRef.sourceAssetId !== null) {
      assertStableId(sourceRef.sourceAssetId, `${path}.sourceAssetId`);
    }
    assertNfc(sourceRef.electedLicenseId, `${path}.electedLicenseId`);
    if (sourceRef.electedLicenseId.length === 0) {
      throw new ContractValidationError(`${path}.electedLicenseId`, "must not be empty");
    }
    if (!["visual", "logic", "derivative"].includes(sourceRef.role)) {
      throw new ContractValidationError(`${path}.role`, "is unsupported");
    }
  }

  if (prefab.kind === "static") {
    assertExactObjectKeys(
      plainDataObject(prefab.parameterization, "prefab.parameterization"),
      "prefab.parameterization",
      ["kind"],
    );
    if (prefab.parameterization.kind !== "fixed") {
      throw new ContractValidationError("prefab.parameterization.kind", 'must be "fixed"');
    }
    assertIntegerRange(prefab.size.width, 1, 4096, "prefab.size.width");
    assertIntegerRange(prefab.size.height, 1, 4096, "prefab.size.height");
    for (const [name, mask] of Object.entries(prefab.masks)) {
      if (name === "collisionOnlyReason") continue;
      assertCellMaskV1(mask);
      if (
        mask.frame.coordinateSpace !== "prefab-local" ||
        mask.frame.frameId !== `prefab/${prefab.id}` ||
        mask.frame.width !== prefab.size.width ||
        mask.frame.height !== prefab.size.height
      ) {
        throw new ContractValidationError(
          `prefab.masks.${name}.frame`,
          "must use the complete static prefab-local frame",
        );
      }
    }
    for (const [index, component] of prefab.visualComponents.entries()) {
      if (component.geometry.kind !== "local-mask") continue;
      const frame = component.geometry.mask.frame;
      if (
        frame.coordinateSpace !== "prefab-local" ||
        frame.frameId !== `prefab/${prefab.id}` ||
        frame.width !== prefab.size.width ||
        frame.height !== prefab.size.height
      ) {
        throw new ContractValidationError(
          `prefab.visualComponents[${index}].geometry.mask.frame`,
          "must use the complete static prefab-local frame",
        );
      }
    }
    if (
      cellMaskCellCount(prefab.masks.collisionOnly) > 0 &&
      (!prefab.masks.collisionOnlyReason || prefab.masks.collisionOnlyReason.length === 0)
    ) {
      throw new ContractValidationError(
        "prefab.masks.collisionOnlyReason",
        "is required for collision-only cells",
      );
    }
    let previousPortId: string | undefined;
    for (const [index, port] of prefab.ports.entries()) {
      const path = `prefab.ports[${index}]`;
      assertStableId(port.id, `${path}.id`);
      if (previousPortId !== undefined && compareUtf8(previousPortId, port.id) >= 0) {
        throw new ContractValidationError("prefab.ports", "must be unique and sorted by id");
      }
      previousPortId = port.id;
      if (!PORT_TYPES.has(port.type))
        throw new ContractValidationError(`${path}.type`, "is unsupported");
      if (!CARDINAL_DIRECTIONS.has(port.direction)) {
        throw new ContractValidationError(`${path}.direction`, "must be cardinal");
      }
      assertIntegerRange(port.widthTiles, 1, 16, `${path}.widthTiles`);
      assertIntegerRange(port.connectionCapacity, 1, 16, `${path}.connectionCapacity`);
      if (typeof port.required !== "boolean") {
        throw new ContractValidationError(`${path}.required`, "must be a boolean");
      }
      assertSortedUniqueStrings(port.providesTags, `${path}.providesTags`);
      assertSortedUniqueStrings(port.requiresTags, `${path}.requiresTags`);
      assertCellMaskV1(port.thresholdMask);
      assertCellMaskV1(port.passageMask);
      assertCellMaskV1(port.approachMask);
      for (const [maskName, mask] of [
        ["thresholdMask", port.thresholdMask],
        ["passageMask", port.passageMask],
        ["approachMask", port.approachMask],
      ] as const) {
        if (
          mask.frame.coordinateSpace !== "prefab-local" ||
          mask.frame.frameId !== `prefab/${prefab.id}` ||
          mask.frame.width !== prefab.size.width ||
          mask.frame.height !== prefab.size.height
        ) {
          throw new ContractValidationError(
            `${path}.${maskName}.frame`,
            "must use the complete static prefab-local frame",
          );
        }
      }
    }
    return;
  }

  if (prefab.parameterization.kind !== "rect-shell-v1") {
    throw new ContractValidationError(
      "prefab.parameterization.kind",
      'rect-room-shell-v1 requires "rect-shell-v1"',
    );
  }
  const p = prefab.parameterization;
  assertExactObjectKeys(plainDataObject(p, "prefab.parameterization"), "prefab.parameterization", [
    "kind",
    "widthSlotId",
    "heightSlotId",
    "northWallDepthSlotId",
    "openingsSlotId",
    "partitionsSlotId",
    "floorResourceSlotId",
    "wallResourceSlotId",
    "sizing",
    "shell",
  ]);
  assertExactObjectKeys(
    plainDataObject(p.sizing, "prefab.parameterization.sizing"),
    "prefab.parameterization.sizing",
    ["minimumWidth", "maximumWidth", "widthStep", "minimumHeight", "maximumHeight", "heightStep"],
  );
  assertExactObjectKeys(
    plainDataObject(p.shell, "prefab.parameterization.shell"),
    "prefab.parameterization.shell",
    ["wallThicknessTiles", "forbidCornerOpenings", "forbidOverlappingOpenings"],
  );
  if (prefab.origin.x !== 0 || prefab.origin.y !== 0) {
    throw new ContractValidationError("prefab.origin", "rect-shell semantic frames begin at (0,0)");
  }
  if (
    p.shell.wallThicknessTiles !== 1 ||
    p.shell.forbidCornerOpenings !== true ||
    p.shell.forbidOverlappingOpenings !== true
  ) {
    throw new ContractValidationError(
      "prefab.parameterization.shell",
      "must use wallThicknessTiles=1 and forbid corner/overlapping openings",
    );
  }
  const width = requireRectSlot(prefab, p.widthSlotId, "integer", true, "widthSlotId");
  const height = requireRectSlot(prefab, p.heightSlotId, "integer", true, "heightSlotId");
  const northWallDepth = requireRectSlot(
    prefab,
    p.northWallDepthSlotId,
    "integer",
    true,
    "northWallDepthSlotId",
  );
  if (
    northWallDepth.kind !== "integer" ||
    northWallDepth.required ||
    northWallDepth.defaultValue !== 1
  ) {
    throw new ContractValidationError(
      "prefab.parameterization.northWallDepthSlotId",
      "must reference an optional semantic integer slot with defaultValue 1",
    );
  }
  requireRectSlot(prefab, p.openingsSlotId, "rect-shell-openings", true, "openingsSlotId");
  const partitions = requireRectSlot(
    prefab,
    p.partitionsSlotId,
    "rect-shell-partitions",
    true,
    "partitionsSlotId",
  );
  if (partitions.kind !== "rect-shell-partitions" || partitions.required) {
    throw new ContractValidationError(
      "prefab.parameterization.partitionsSlotId",
      "must reference an optional semantic rect-shell-partitions slot",
    );
  }
  requireRectSlot(prefab, p.floorResourceSlotId, "material-family", false, "floorResourceSlotId");
  requireRectSlot(prefab, p.wallResourceSlotId, "material-family", false, "wallResourceSlotId");
  const floorComponents = prefab.visualComponents.filter(
    (component) => component.geometry.kind === "shell-floor",
  );
  const wallComponents = prefab.visualComponents.filter(
    (component) => component.geometry.kind === "shell-wall-ring",
  );
  const partitionComponents = prefab.visualComponents.filter(
    (component) => component.geometry.kind === "shell-partitions",
  );
  if (
    floorComponents.length !== 1 ||
    floorComponents[0]!.resource.kind !== "parameter-slot" ||
    floorComponents[0]!.resource.slotId !== p.floorResourceSlotId
  ) {
    throw new ContractValidationError(
      "prefab.visualComponents",
      "must contain exactly one shell-floor linked to floorResourceSlotId",
    );
  }
  if (
    wallComponents.length !== 1 ||
    wallComponents[0]!.resource.kind !== "parameter-slot" ||
    wallComponents[0]!.resource.slotId !== p.wallResourceSlotId
  ) {
    throw new ContractValidationError(
      "prefab.visualComponents",
      "must contain exactly one shell-wall-ring linked to wallResourceSlotId",
    );
  }
  if (
    partitionComponents.length !== 1 ||
    partitionComponents[0]!.id !== "shell-partitions" ||
    partitionComponents[0]!.resource.kind !== "parameter-slot" ||
    partitionComponents[0]!.resource.slotId !== p.wallResourceSlotId
  ) {
    throw new ContractValidationError(
      "prefab.visualComponents",
      'must contain exactly one shell-partitions component named "shell-partitions" linked to wallResourceSlotId',
    );
  }

  if (width.kind !== "integer" || height.kind !== "integer") return;
  const sizingPairs = [
    [p.sizing.minimumWidth, width.minimum, "minimumWidth"],
    [p.sizing.maximumWidth, width.maximum, "maximumWidth"],
    [p.sizing.widthStep, width.step, "widthStep"],
    [p.sizing.minimumHeight, height.minimum, "minimumHeight"],
    [p.sizing.maximumHeight, height.maximum, "maximumHeight"],
    [p.sizing.heightStep, height.step, "heightStep"],
  ] as const;
  for (const [actual, expected, field] of sizingPairs) {
    if (actual !== expected) {
      throw new ContractValidationError(
        `prefab.parameterization.sizing.${field}`,
        `must equal its integer slot constraint (${expected})`,
      );
    }
  }
}

function validateBindingValue(
  slot: PrefabParameterSlotV1,
  binding: PrefabParameterBindingV1,
  path: string,
): void {
  const value = binding.value;
  if (
    (slot.kind === "integer" && value.kind !== "integer") ||
    (slot.kind === "boolean" && value.kind !== "boolean") ||
    ((slot.kind === "stable-id" || slot.kind === "display-string") && value.kind !== "string") ||
    (slot.kind === "rect-shell-openings" && value.kind !== "rect-shell-openings") ||
    (slot.kind === "rect-shell-partitions" && value.kind !== "rect-shell-partitions") ||
    ((slot.kind === "material-family" ||
      slot.kind === "sprite-family" ||
      slot.kind === "feature-family") &&
      value.kind !== "resource-id")
  ) {
    throw new ContractValidationError(path, `value kind does not match ${slot.kind} slot`);
  }
  if (slot.kind === "integer" && value.kind === "integer") {
    assertSafeInteger(value.value, `${path}.value`);
    if (
      value.value < slot.minimum ||
      value.value > slot.maximum ||
      (value.value - slot.minimum) % slot.step !== 0
    ) {
      throw new ContractValidationError(`${path}.value`, "does not satisfy slot range/step");
    }
  }
  if (slot.kind === "boolean" && value.kind === "boolean" && typeof value.value !== "boolean") {
    throw new ContractValidationError(`${path}.value`, "must be a boolean");
  }
  if (
    (slot.kind === "material-family" ||
      slot.kind === "sprite-family" ||
      slot.kind === "feature-family") &&
    value.kind === "resource-id"
  ) {
    assertStableId(value.value, `${path}.value`);
    if (slot.allowedIds.length > 0 && !slot.allowedIds.includes(value.value)) {
      throw new ContractValidationError(`${path}.value`, "is not allowed by the resource slot");
    }
  }
  if (slot.kind === "stable-id" && value.kind === "string") {
    assertStableId(value.value, `${path}.value`);
    if (encoder.encode(value.value).byteLength > slot.maximumUtf8Bytes) {
      throw new ContractValidationError(`${path}.value`, "exceeds maximumUtf8Bytes");
    }
  }
  if (slot.kind === "display-string" && value.kind === "string") {
    assertNfc(value.value, `${path}.value`);
    if (encoder.encode(value.value).byteLength > slot.maximumUtf8Bytes) {
      throw new ContractValidationError(`${path}.value`, "exceeds maximumUtf8Bytes");
    }
  }
  if (slot.kind === "rect-shell-openings" && value.kind === "rect-shell-openings") {
    if (value.value.length < slot.minimumItems || value.value.length > slot.maximumItems) {
      throw new ContractValidationError(`${path}.value`, "violates opening-list item bounds");
    }
    const openingIds = new Set<string>();
    let previousOpeningId: string | undefined;
    for (const [index, opening] of value.value.entries()) {
      assertStableId(opening.id, `${path}.value[${index}].id`);
      if (openingIds.has(opening.id)) {
        throw new ContractValidationError(`${path}.value[${index}].id`, "must be unique");
      }
      openingIds.add(opening.id);
      if (previousOpeningId !== undefined && compareUtf8(previousOpeningId, opening.id) >= 0) {
        throw new ContractValidationError(`${path}.value`, "must be sorted by opening id");
      }
      previousOpeningId = opening.id;
      if (!["north", "east", "south", "west"].includes(opening.side)) {
        throw new ContractValidationError(`${path}.value[${index}].side`, "is not cardinal");
      }
      assertIntegerRange(opening.offsetTiles, 0, 4096, `${path}.value[${index}].offsetTiles`);
      assertIntegerRange(opening.widthTiles, 1, 16, `${path}.value[${index}].widthTiles`);
      if (
        !["door", "path", "corridor", "portal", "bridge", "water", "stairs"].includes(
          opening.portType,
        )
      ) {
        throw new ContractValidationError(`${path}.value[${index}].portType`, "is not supported");
      }
      assertIntegerRange(
        opening.approachDepthTiles,
        1,
        16,
        `${path}.value[${index}].approachDepthTiles`,
      );
      if (typeof opening.requiredConnection !== "boolean") {
        throw new ContractValidationError(
          `${path}.value[${index}].requiredConnection`,
          "must be a boolean",
        );
      }
    }
  }
  if (slot.kind === "rect-shell-partitions" && value.kind === "rect-shell-partitions") {
    const partitionValue = plainDataObject(value.value, `${path}.value`);
    assertExactObjectKeys(partitionValue, `${path}.value`, ["wallMask", "doorways"]);
    try {
      assertCellMaskV1(value.value.wallMask);
    } catch (error) {
      throw new ContractValidationError(
        `${path}.value.wallMask`,
        error instanceof Error ? error.message : String(error),
      );
    }
    if (!Array.isArray(value.value.doorways)) {
      throw new ContractValidationError(`${path}.value.doorways`, "must be an array");
    }
    if (value.value.doorways.length > slot.maximumDoorways) {
      throw new ContractValidationError(
        `${path}.value.doorways`,
        "violates the partition doorway item bound",
      );
    }
    let previousDoorwayId: string | undefined;
    for (const [index, doorway] of value.value.doorways.entries()) {
      const doorwayPath = `${path}.value.doorways[${index}]`;
      assertExactObjectKeys(plainDataObject(doorway, doorwayPath), doorwayPath, [
        "id",
        "passageMask",
        "approachMasks",
      ]);
      assertStableId(doorway.id, `${doorwayPath}.id`);
      if (previousDoorwayId !== undefined && compareUtf8(previousDoorwayId, doorway.id) >= 0) {
        throw new ContractValidationError(
          `${path}.value.doorways`,
          "must be unique and sorted by doorway id",
        );
      }
      previousDoorwayId = doorway.id;
      if (!Array.isArray(doorway.approachMasks) || doorway.approachMasks.length !== 2) {
        throw new ContractValidationError(
          `${doorwayPath}.approachMasks`,
          "must contain exactly two masks",
        );
      }
      for (const [maskName, mask] of [
        ["passageMask", doorway.passageMask],
        ["approachMasks[0]", doorway.approachMasks[0]],
        ["approachMasks[1]", doorway.approachMasks[1]],
      ] as const) {
        try {
          assertCellMaskV1(mask);
        } catch (error) {
          throw new ContractValidationError(
            `${doorwayPath}.${maskName}`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  }
}

export function resolvePrefabBindings(
  prefab: StructuralPrefabV1,
  bindings: readonly PrefabParameterBindingV1[],
): ResolvedPrefabBindingV1[] {
  validateStructuralPrefab(prefab);
  const slots = slotMap(prefab);
  const authored = new Map<string, PrefabParameterBindingV1>();
  for (const [index, binding] of bindings.entries()) {
    assertStableId(binding.slotId, `bindings[${index}].slotId`);
    const slot = slots.get(binding.slotId);
    if (!slot) {
      throw new ContractValidationError(
        `bindings[${index}].slotId`,
        "references an undeclared slot",
      );
    }
    if (authored.has(binding.slotId)) {
      throw new ContractValidationError(`bindings[${index}].slotId`, "is bound more than once");
    }
    validateBindingValue(slot, binding, `bindings[${index}]`);
    authored.set(binding.slotId, binding);
  }

  const resolved: ResolvedPrefabBindingV1[] = [];
  for (const slot of prefab.parameterSlots) {
    const binding = authored.get(slot.id);
    if (binding) {
      resolved.push({ ...binding, source: "authored" });
      continue;
    }
    if (!("defaultValue" in slot) || slot.defaultValue === undefined) {
      if (slot.required) {
        throw new ContractValidationError(
          `bindings.${slot.id}`,
          "required slot has no binding/default",
        );
      }
      continue;
    }
    const value = (() => {
      switch (slot.kind) {
        case "integer":
          return { kind: "integer" as const, value: slot.defaultValue };
        case "boolean":
          return { kind: "boolean" as const, value: slot.defaultValue };
        case "stable-id":
        case "display-string":
          return { kind: "string" as const, value: slot.defaultValue };
        case "material-family":
        case "sprite-family":
        case "feature-family":
          return { kind: "resource-id" as const, value: slot.defaultValue };
      }
    })();
    resolved.push({ slotId: slot.id, value, source: "default" });
  }
  return resolved;
}

export function validatePlacementRequest(request: StructuralPlacementRequestV1): void {
  assertStableId(request.id, "request.id");
  assertStableId(request.prefabId, "request.prefabId");
  assertSortedUniqueStrings(request.roleIds, "request.roleIds");
  assertSortedUniqueStrings(request.instanceKeys, "request.instanceKeys");
  for (const [index, binding] of request.bindings.entries()) {
    assertStableId(binding.slotId, `request.bindings[${index}].slotId`);
    if (index > 0 && compareUtf8(request.bindings[index - 1]!.slotId, binding.slotId) >= 0) {
      throw new ContractValidationError("request.bindings", "must be unique and sorted by slotId");
    }
  }
  switch (request.variantSelection.kind) {
    case "none":
      break;
    case "fixed":
      assertStableId(request.variantSelection.familyId, "request.variantSelection.familyId");
      assertStableId(request.variantSelection.memberId, "request.variantSelection.memberId");
      break;
    case "keyed-weighted":
      assertStableId(request.variantSelection.familyId, "request.variantSelection.familyId");
      assertStableId(request.variantSelection.scopeId, "request.variantSelection.scopeId");
      break;
    default:
      throw new ContractValidationError("request.variantSelection.kind", "is unsupported");
  }
  if (request.mode === "fixed") {
    if (request.instanceKeys.length !== 1) {
      throw new ContractValidationError("request.instanceKeys", "fixed placement requires one key");
    }
    assertSafeInteger(request.origin.x, "request.origin.x");
    assertSafeInteger(request.origin.y, "request.origin.y");
    assertCanonicalTransformSet([request.transform], "request.transform");
    return;
  }
  const { min, preferred, max } = request.count;
  for (const [name, value] of Object.entries({ min, preferred, max })) {
    assertIntegerRange(value, 0, 1024, `request.count.${name}`);
  }
  if (!(min <= preferred && preferred <= max && max <= request.instanceKeys.length)) {
    throw new ContractValidationError(
      "request.count",
      "must satisfy min <= preferred <= max <= instanceKeys.length",
    );
  }
  assertSafeInteger(request.priority, "request.priority");
  assertSortedUniqueStrings(request.allowedZoneIds, "request.allowedZoneIds");
  assertSortedUniqueStrings(request.preferredZoneTags, "request.preferredZoneTags");
  assertCanonicalTransformSet(request.allowedTransforms, "request.allowedTransforms");
  if (request.allowedTransforms.length === 0) {
    throw new ContractValidationError("request.allowedTransforms", "must not be empty");
  }
}

export function validateTransformCapabilities(value: ResourceTransformCapabilitiesV1): void {
  if (value.schemaVersion !== "resource-transform-capabilities@1") {
    throw new ContractValidationError("transformCapabilities.schemaVersion", "unsupported version");
  }
  assertCanonicalTransformSet(value.allowed, "transformCapabilities.allowed");
  if (value.allowed.length === 0) {
    throw new ContractValidationError("transformCapabilities.allowed", "must not be empty");
  }
  if (
    value.directionalLighting !== "invariant" &&
    value.directionalLighting !== "north-west-authored"
  ) {
    throw new ContractValidationError(
      "transformCapabilities.directionalLighting",
      'must be "invariant" or "north-west-authored"',
    );
  }
  if (
    value.rectangularQuarterTurns !== "allowed" &&
    value.rectangularQuarterTurns !== "forbidden"
  ) {
    throw new ContractValidationError(
      "transformCapabilities.rectangularQuarterTurns",
      'must be "allowed" or "forbidden"',
    );
  }
}

export function intersectTransformCapabilities(input: {
  prefabAllowed: readonly TileTransformV1[];
  requestAllowed: readonly TileTransformV1[];
  resources: readonly {
    capabilities: ResourceTransformCapabilitiesV1;
    nonSquareVisualBinding: boolean;
  }[];
}): TileTransformV1[] {
  assertCanonicalTransformSet(input.prefabAllowed, "transform.prefabAllowed");
  assertCanonicalTransformSet(input.requestAllowed, "transform.requestAllowed");
  input.resources.forEach((resource, index) => {
    validateTransformCapabilities(resource.capabilities);
    if (typeof resource.nonSquareVisualBinding !== "boolean") {
      throw new ContractValidationError(
        `transform.resources[${index}].nonSquareVisualBinding`,
        "must be a boolean",
      );
    }
  });
  const request = new Set(input.requestAllowed);
  const resourceSets = input.resources.map((resource) => new Set(resource.capabilities.allowed));
  const admitted = input.prefabAllowed.filter((transform) => {
    if (!request.has(transform) || resourceSets.some((allowed) => !allowed.has(transform))) {
      return false;
    }
    if (
      (transform === "rotate-90" || transform === "rotate-270") &&
      input.resources.some(
        (resource) =>
          resource.nonSquareVisualBinding &&
          resource.capabilities.rectangularQuarterTurns === "forbidden",
      )
    ) {
      return false;
    }
    return true;
  });
  if (admitted.length === 0) {
    throw new ContractValidationError("transform", "prefab/request/resource intersection is empty");
  }
  return admitted;
}

export function validateCornerVertexMask(vertices: CornerVertexMaskV1): void {
  assertStableId(vertices.frameId, "vertices.frameId");
  assertIntegerRange(vertices.roomWidth, 1, 4096, "vertices.roomWidth");
  assertIntegerRange(vertices.roomHeight, 1, 4096, "vertices.roomHeight");
  if (vertices.points.length > 100_000) {
    throw new ContractValidationError("vertices.points", "cannot exceed 100,000 points");
  }
  for (const [index, point] of vertices.points.entries()) {
    assertIntegerRange(point.x, 0, vertices.roomWidth, `vertices.points[${index}].x`);
    assertIntegerRange(point.y, 0, vertices.roomHeight, `vertices.points[${index}].y`);
    const previous = vertices.points[index - 1];
    if (previous && (previous.y > point.y || (previous.y === point.y && previous.x >= point.x))) {
      throw new ContractValidationError("vertices.points", "must be unique and sorted by (y,x)");
    }
  }
}

/** Cross-field closure for module-owned host-room mutations. */
export function validateMaterializedHostRoomPatch(patch: MaterializedHostRoomPatchV1): void {
  assertStableId(patch.id, "hostPatch.id");
  assertStableId(patch.hostRoomId, "hostPatch.hostRoomId");
  assertCanonicalUuid(patch.sourceModuleId, "hostPatch.sourceModuleId");
  validatePlacementRequest(patch.placement);
  for (const [index, surface] of patch.surfacePatches.entries()) {
    const path = `hostPatch.surfacePatches[${index}]`;
    assertStableId(surface.id, `${path}.id`);
    if (index > 0 && compareUtf8(patch.surfacePatches[index - 1]!.id, surface.id) >= 0) {
      throw new ContractValidationError(
        "hostPatch.surfacePatches",
        "must be unique and sorted by id",
      );
    }
    if (!["ground", "water", "paths", "decals"].includes(surface.band)) {
      throw new ContractValidationError(`${path}.band`, "is not a host surface band");
    }
    assertStableId(surface.materialFamilyId, `${path}.materialFamilyId`);
    assertSafeInteger(surface.priority, `${path}.priority`);
    if (surface.geometry.kind === "cell-mask") assertCellMaskV1(surface.geometry.mask);
    else if (surface.geometry.kind === "corner-vertex-mask") {
      validateCornerVertexMask(surface.geometry.vertices);
    } else {
      throw new ContractValidationError(`${path}.geometry.kind`, "is unsupported");
    }
  }
  for (const [index, collision] of patch.collisionPatches.entries()) {
    const path = `hostPatch.collisionPatches[${index}]`;
    assertStableId(collision.id, `${path}.id`);
    if (index > 0 && compareUtf8(patch.collisionPatches[index - 1]!.id, collision.id) >= 0) {
      throw new ContractValidationError(
        "hostPatch.collisionPatches",
        "must be unique and sorted by id",
      );
    }
    if (collision.operation !== "set-blocked" && collision.operation !== "clear-blocked") {
      throw new ContractValidationError(`${path}.operation`, "is unsupported");
    }
    assertCellMaskV1(collision.mask);
    assertStableId(collision.reasonCode, `${path}.reasonCode`);
  }
  assertStableId(patch.endpoint.id, "hostPatch.endpoint.id");
  assertIntegerRange(
    patch.endpoint.minimumWidthTiles,
    1,
    16,
    "hostPatch.endpoint.minimumWidthTiles",
  );
  if (
    (patch.endpoint.role === "entry" &&
      (patch.endpoint.trigger !== null || patch.endpoint.arrival === null)) ||
    (patch.endpoint.role === "exit" &&
      (patch.endpoint.trigger === null || patch.endpoint.arrival !== null)) ||
    (patch.endpoint.role === "bidirectional" &&
      (patch.endpoint.trigger === null || patch.endpoint.arrival === null)) ||
    !["entry", "exit", "bidirectional"].includes(patch.endpoint.role)
  ) {
    throw new ContractValidationError(
      "hostPatch.endpoint",
      "trigger/arrival presence must match endpoint role",
    );
  }
  assertNfc(patch.tmjArea.name, "hostPatch.tmjArea.name");
  assertIntegerRange(patch.tmjArea.emissionOrder, 0, 1_000_000, "hostPatch.tmjArea.emissionOrder");
  assertStableId(patch.runtimeBinding.id, "hostPatch.runtimeBinding.id");
  assertStableId(patch.runtimeBinding.scriptBindingId, "hostPatch.runtimeBinding.scriptBindingId");
  canonicalJsonString(patch.runtimeBinding.data);
}

function plainDataObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ContractValidationError(path, "must be a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new ContractValidationError(path, "must have Object.prototype or a null prototype");
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new ContractValidationError(path, "symbol-keyed fields are not supported");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new ContractValidationError(`${path}.${key}`, "must be an enumerable data field");
    }
  }
  return value as Record<string, unknown>;
}

function assertExactObjectKeys(
  value: Record<string, unknown>,
  path: string,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new ContractValidationError(`${path}.${key}`, "is an unknown field");
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) {
      throw new ContractValidationError(`${path}.${key}`, "is required");
    }
  }
}

function assertNfcByteLength(
  value: unknown,
  path: string,
  minimumBytes: number,
  maximumBytes: number,
): asserts value is string {
  assertNfc(value, path);
  const byteLength = encoder.encode(value).byteLength;
  if (byteLength < minimumBytes || byteLength > maximumBytes) {
    throw new ContractValidationError(
      path,
      `must contain ${minimumBytes}..${maximumBytes} UTF-8 bytes`,
    );
  }
}

function assertNullableBoolean(value: unknown, path: string): void {
  if (value !== null && typeof value !== "boolean") {
    throw new ContractValidationError(path, "must be boolean or null");
  }
}

function assertNullableNfc(value: unknown, path: string, maximumBytes = 4000): void {
  if (value !== null) assertNfcByteLength(value, path, 0, maximumBytes);
}

function assertNullableTrigger(value: unknown, path: string): void {
  if (value !== null && value !== "onaction" && value !== "onicon") {
    throw new ContractValidationError(path, 'must be "onaction", "onicon", or null');
  }
}

/** Validate one closed, ordered WAM property template from Rev 2.1 + Rev 2.1.1. */
export function validateWamAreaPropertyTemplate(
  value: unknown,
  path = "wamProperty",
): asserts value is WamAreaPropertyTemplateV1 {
  const property = plainDataObject(value, path);
  switch (property.kind) {
    case "external-exit":
    case "silent":
      assertExactObjectKeys(property, path, ["kind"]);
      return;
    case "start":
      assertExactObjectKeys(property, path, ["kind", "isDefault"]);
      assertNullableBoolean(property.isDefault, `${path}.isDefault`);
      return;
    case "focusable":
      assertExactObjectKeys(property, path, ["kind", "zoomMarginMilli"]);
      if (property.zoomMarginMilli !== null) {
        assertIntegerRange(property.zoomMarginMilli, 0, 1000, `${path}.zoomMarginMilli`);
      }
      return;
    case "jitsi": {
      assertExactObjectKeys(property, path, [
        "kind",
        "roomName",
        "widthPercent",
        "closable",
        "trigger",
        "triggerMessage",
        "noPrefix",
        "jitsiRoomConfig",
      ]);
      assertNfcByteLength(property.roomName, `${path}.roomName`, 1, 400);
      if (property.widthPercent !== null) {
        assertIntegerRange(property.widthPercent, 1, 100, `${path}.widthPercent`);
      }
      assertNullableBoolean(property.closable, `${path}.closable`);
      assertNullableTrigger(property.trigger, `${path}.trigger`);
      assertNullableNfc(property.triggerMessage, `${path}.triggerMessage`);
      assertNullableBoolean(property.noPrefix, `${path}.noPrefix`);

      const configPath = `${path}.jitsiRoomConfig`;
      const config = plainDataObject(property.jitsiRoomConfig, configPath);
      assertExactObjectKeys(
        config,
        configPath,
        [],
        ["startWithAudioMuted", "startWithVideoMuted", "jitsiRoomAdminTag"],
      );
      if (Object.hasOwn(config, "startWithAudioMuted")) {
        if (typeof config.startWithAudioMuted !== "boolean") {
          throw new ContractValidationError(
            `${configPath}.startWithAudioMuted`,
            "must be a boolean",
          );
        }
      }
      if (Object.hasOwn(config, "startWithVideoMuted")) {
        if (typeof config.startWithVideoMuted !== "boolean") {
          throw new ContractValidationError(
            `${configPath}.startWithVideoMuted`,
            "must be a boolean",
          );
        }
      }
      if (Object.hasOwn(config, "jitsiRoomAdminTag")) {
        assertNullableNfc(config.jitsiRoomAdminTag, `${configPath}.jitsiRoomAdminTag`, 400);
      }
      return;
    }
    case "open-website":
      assertExactObjectKeys(property, path, [
        "kind",
        "url",
        "trigger",
        "triggerMessage",
        "widthPercent",
        "closable",
        "allowAPI",
        "policy",
        "newTab",
        "forceNewTab",
      ]);
      assertAbsoluteHttpUrl(property.url, `${path}.url`);
      assertNullableTrigger(property.trigger, `${path}.trigger`);
      assertNullableNfc(property.triggerMessage, `${path}.triggerMessage`);
      if (property.widthPercent !== null) {
        assertIntegerRange(property.widthPercent, 1, 100, `${path}.widthPercent`);
      }
      if (typeof property.closable !== "boolean") {
        throw new ContractValidationError(`${path}.closable`, "must be a boolean");
      }
      assertNullableBoolean(property.allowAPI, `${path}.allowAPI`);
      assertNullableNfc(property.policy, `${path}.policy`, 2048);
      assertNullableBoolean(property.newTab, `${path}.newTab`);
      assertNullableBoolean(property.forceNewTab, `${path}.forceNewTab`);
      return;
    case "speaker-megaphone":
      assertExactObjectKeys(property, path, ["kind", "name", "chatEnabled"]);
      assertNfcByteLength(property.name, `${path}.name`, 1, 400);
      if (typeof property.chatEnabled !== "boolean") {
        throw new ContractValidationError(`${path}.chatEnabled`, "must be a boolean");
      }
      return;
    case "listener-megaphone":
      assertExactObjectKeys(property, path, ["kind", "speakerZoneName", "chatEnabled"]);
      assertNfcByteLength(property.speakerZoneName, `${path}.speakerZoneName`, 1, 400);
      if (typeof property.chatEnabled !== "boolean") {
        throw new ContractValidationError(`${path}.chatEnabled`, "must be a boolean");
      }
      return;
    case "spatial-audio-point":
    case "spatial-audio-zone":
      assertExactObjectKeys(property, path, [
        "kind",
        "audioUrl",
        "volumeMilli",
        "loop",
        "nearRadiusPx",
        "farRadiusPx",
        "minGainMilli",
        "sourcePointWorldPx",
      ]);
      assertSpatialAudioUrl(property.audioUrl, `${path}.audioUrl`);
      if (property.volumeMilli !== null) {
        assertIntegerRange(property.volumeMilli, 0, 1000, `${path}.volumeMilli`);
      }
      assertNullableBoolean(property.loop, `${path}.loop`);
      if (property.nearRadiusPx !== null) {
        assertIntegerRange(
          property.nearRadiusPx,
          0,
          Number.MAX_SAFE_INTEGER,
          `${path}.nearRadiusPx`,
        );
      }
      if (property.farRadiusPx !== null) {
        assertIntegerRange(property.farRadiusPx, 0, Number.MAX_SAFE_INTEGER, `${path}.farRadiusPx`);
      }
      if (
        property.nearRadiusPx !== null &&
        property.farRadiusPx !== null &&
        property.farRadiusPx < property.nearRadiusPx
      ) {
        throw new ContractValidationError(`${path}.farRadiusPx`, "must be >= nearRadiusPx");
      }
      if (property.minGainMilli !== null) {
        assertIntegerRange(property.minGainMilli, 0, 1000, `${path}.minGainMilli`);
      }
      if (property.sourcePointWorldPx !== null) {
        const source = plainDataObject(property.sourcePointWorldPx, `${path}.sourcePointWorldPx`);
        assertExactObjectKeys(source, `${path}.sourcePointWorldPx`, ["x", "y"]);
        assertSafeInteger(source.x, `${path}.sourcePointWorldPx.x`);
        assertSafeInteger(source.y, `${path}.sourcePointWorldPx.y`);
      }
      if (property.kind === "spatial-audio-zone" && property.sourcePointWorldPx !== null) {
        throw new ContractValidationError(`${path}.sourcePointWorldPx`, "must be null for a zone");
      }
      return;
    case "extension":
      assertExactObjectKeys(property, path, ["kind", "subtype", "data"]);
      assertStableId(property.subtype, `${path}.subtype`);
      canonicalJsonString(property.data);
      return;
    default:
      throw new ContractValidationError(`${path}.kind`, "is unsupported");
  }
}

export function validateMaterializedInteraction(interaction: MaterializedInteractionV1): void {
  if ("behavior" in interaction) {
    throw new ContractValidationError(
      "interaction.behavior",
      "the deleted single behavior is forbidden",
    );
  }
  assertStableId(interaction.id, "interaction.id");
  assertIntegerRange(interaction.emissionOrder, 0, 1_000_000, "interaction.emissionOrder");
  assertCellMaskV1(interaction.triggerMask);
  assertCellMaskV1(interaction.approachMask);
  if (!interaction.emissionTargets.wam && !interaction.emissionTargets.tmj) {
    throw new ContractValidationError("interaction.emissionTargets", "must emit to WAM or TMJ");
  }
  const wamTarget = interaction.emissionTargets.wam;
  if (
    wamTarget &&
    (wamTarget.kind !== "wam-area" ||
      !["single", "decompose"].includes(wamTarget.rectanglePolicy) ||
      typeof wamTarget.visible !== "boolean")
  ) {
    throw new ContractValidationError("interaction.emissionTargets.wam", "is invalid");
  }
  const tmjTarget = interaction.emissionTargets.tmj;
  if (
    tmjTarget &&
    (tmjTarget.kind !== "tmj-object-area" ||
      tmjTarget.layerName !== "floorLayer" ||
      tmjTarget.objectType !== "area" ||
      !["single", "decompose"].includes(tmjTarget.rectanglePolicy))
  ) {
    throw new ContractValidationError("interaction.emissionTargets.tmj", "is invalid");
  }
  assertNfc(interaction.triggerName, "interaction.triggerName");
  if (
    encoder.encode(interaction.triggerName).byteLength < 1 ||
    encoder.encode(interaction.triggerName).byteLength > 200
  ) {
    throw new ContractValidationError("interaction.triggerName", "must contain 1..200 UTF-8 bytes");
  }
  if (typeof interaction.mandatory !== "boolean") {
    throw new ContractValidationError("interaction.mandatory", "must be a boolean");
  }
  if (interaction.sourcePlacementId !== null) {
    assertStableId(interaction.sourcePlacementId, "interaction.sourcePlacementId");
  }
  if (interaction.sourceAnchorInstanceId !== null) {
    assertStableId(interaction.sourceAnchorInstanceId, "interaction.sourceAnchorInstanceId");
  }
  for (const [index, property] of interaction.wamProperties.entries()) {
    validateWamAreaPropertyTemplate(property, `interaction.wamProperties[${index}]`);
  }
}

export function validateCapacityResult(result: MaterializedCapacityResultV1): void {
  assertStableId(result.requirementId, "capacity.requirementId");
  for (const [name, mask] of [
    ["targetMask", result.targetMask],
    ["blockingOccupancyMask", result.blockingOccupancyMask],
    ["routeReservationMask", result.routeReservationMask],
    ["approachReservationMask", result.approachReservationMask],
    ["usableWalkableMask", result.usableWalkableMask],
  ] as const) {
    try {
      assertCellMaskV1(mask);
    } catch (error) {
      throw new ContractValidationError(
        `capacity.${name}`,
        error instanceof Error ? error.message : "is not a canonical mask",
      );
    }
  }
  assertIntegerRange(
    result.usableWalkableTilesPerPerson,
    1,
    Number.MAX_SAFE_INTEGER,
    "capacity.usableWalkableTilesPerPerson",
  );
  assertIntegerRange(
    result.usableWalkableTileCount,
    0,
    Number.MAX_SAFE_INTEGER,
    "capacity.usableWalkableTileCount",
  );
  if (result.usableWalkableTileCount !== cellMaskCellCount(result.usableWalkableMask)) {
    throw new ContractValidationError(
      "capacity.usableWalkableTileCount",
      "must equal the usableWalkableMask cell count",
    );
  }
  assertIntegerRange(
    result.computedPersons,
    0,
    Number.MAX_SAFE_INTEGER,
    "capacity.computedPersons",
  );
  assertIntegerRange(result.minimumPersons, 0, Number.MAX_SAFE_INTEGER, "capacity.minimumPersons");
  const computed = Math.floor(result.usableWalkableTileCount / result.usableWalkableTilesPerPerson);
  if (computed !== result.computedPersons) {
    throw new ContractValidationError("capacity.computedPersons", `must equal ${computed}`);
  }
  const expectedStatus = computed >= result.minimumPersons ? "pass" : "fail";
  if (result.status !== expectedStatus) {
    throw new ContractValidationError("capacity.status", `must be ${expectedStatus}`);
  }
}

function validateOrderedValue(value: OrderedJsonValueV1, path: string): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new ContractValidationError(path, "ordered JSON inputs require safe integers");
    }
    return;
  }
  if (typeof value === "string") {
    assertNfc(value, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateOrderedValue(item, `${path}[${index}]`));
    return;
  }
  if (typeof value === "object" && "members" in value) {
    validateOrderedJsonObject(value as OrderedJsonObjectV1, path);
    return;
  }
  throw new ContractValidationError(path, "must be a supported ordered JSON value");
}

export function validateOrderedJsonObject(value: OrderedJsonObjectV1, path = "ordered"): void {
  const keys = new Set<string>();
  for (const [index, member] of value.members.entries()) {
    if (keys.has(member.key)) {
      throw new ContractValidationError(`${path}.members[${index}].key`, "must be unique");
    }
    assertNfc(member.key, `${path}.members[${index}].key`);
    keys.add(member.key);
    validateOrderedValue(member.value, `${path}.members[${index}].value`);
  }
}

function normalizePlayBaseUrl(playBaseUrl: string, path: string): string {
  assertAbsoluteHttpUrl(playBaseUrl, path);
  const play = new URL(playBaseUrl);
  if (play.search !== "" || play.hash !== "") {
    throw new ContractValidationError(path, "base URL must not contain a query string or fragment");
  }
  play.pathname = play.pathname.replace(/\/+$/u, "") || "/";
  return play.pathname === "/" ? play.origin : play.href;
}

/**
 * The accepted collection triple: Furniture + Office (Rev 2.1.1, served by play)
 * then the prop collection (served by map-storage, the maps domain). Both bases
 * are normalized the same way (absolute http, no query/fragment, trailing slash
 * stripped).
 */
export function currentEntityCollections(
  playBaseUrl: string,
  mapsBaseUrl: string,
): PublicRuntimeSnapshotV1["entityCollections"] {
  const normalizedPlayBaseUrl = normalizePlayBaseUrl(playBaseUrl, "playBaseUrl");
  const normalizedMapsBaseUrl = normalizePlayBaseUrl(mapsBaseUrl, "mapsBaseUrl");
  return [
    {
      url: `${normalizedPlayBaseUrl}${FURNITURE_COLLECTION_PATH}`,
      type: "file",
    },
    {
      url: `${normalizedPlayBaseUrl}${OFFICE_COLLECTION_PATH}`,
      type: "file",
    },
    {
      url: `${normalizedMapsBaseUrl}${MT_COLLECTION_PATH}`,
      type: "file",
    },
  ];
}

export function currentPublicRuntimeSnapshot(
  playBaseUrl: string,
  viewerCharactersUrl: string,
  mapsBaseUrl: string,
): PublicRuntimeSnapshotV1 {
  const normalizedPlayBaseUrl = normalizePlayBaseUrl(playBaseUrl, "playBaseUrl");
  const normalizedMapsBaseUrl = normalizePlayBaseUrl(mapsBaseUrl, "mapsBaseUrl");
  assertAbsoluteHttpUrl(viewerCharactersUrl, "viewerCharactersUrl");
  return {
    playBaseUrl: normalizedPlayBaseUrl,
    viewerCharactersUrl: new URL(viewerCharactersUrl).href,
    mapsBaseUrl: normalizedMapsBaseUrl,
    entityCollections: currentEntityCollections(normalizedPlayBaseUrl, normalizedMapsBaseUrl),
  };
}

export function validateWamCompatibilityProfile(
  profile: WamCompatibilityProfileV1,
  playBaseUrl?: string,
  mapsBaseUrl?: string,
): void {
  if (profile.schemaVersion !== "wam-compatibility-profile@1") {
    throw new ContractValidationError("wamProfile.schemaVersion", "unsupported version");
  }
  const allowedKeys = new Set([
    "version",
    "mapUrl",
    "entities",
    "entityCollections",
    "areas",
    "lastCommandId",
    "settings",
    "vendor",
    "metadata",
  ]);
  for (const [index, key] of profile.topLevelKeyOrder.entries()) {
    if (!allowedKeys.has(key)) {
      throw new ContractValidationError(`wamProfile.topLevelKeyOrder[${index}]`, "is unsupported");
    }
  }
  const keys = new Set(profile.topLevelKeyOrder);
  if (keys.size !== profile.topLevelKeyOrder.length) {
    throw new ContractValidationError("wamProfile.topLevelKeyOrder", "must not contain duplicates");
  }
  const vendor = profile.topLevelKeyOrder.indexOf("vendor");
  const metadata = profile.topLevelKeyOrder.indexOf("metadata");
  if (vendor >= 0 && metadata >= 0 && vendor > metadata) {
    throw new ContractValidationError(
      "wamProfile.topLevelKeyOrder",
      "vendor must precede metadata",
    );
  }
  if (profile.vendorBeforeMetadata !== true) {
    throw new ContractValidationError("wamProfile.vendorBeforeMetadata", "must be true");
  }
  const furnitureUrl = profile.entityCollections[0]?.url;
  const inferredPlayBaseUrl =
    typeof furnitureUrl === "string" && furnitureUrl.endsWith(FURNITURE_COLLECTION_PATH)
      ? furnitureUrl.slice(0, -FURNITURE_COLLECTION_PATH.length)
      : undefined;
  // The prop collection base is the maps domain, not playBaseUrl; infer it from the
  // third entry the same way (its path suffix is fixed by the compiler).
  const mtUrl = profile.entityCollections[2]?.url;
  const inferredMapsBaseUrl =
    typeof mtUrl === "string" && mtUrl.endsWith(MT_COLLECTION_PATH)
      ? mtUrl.slice(0, -MT_COLLECTION_PATH.length)
      : undefined;
  let expectedEntityCollections: PublicRuntimeSnapshotV1["entityCollections"] | undefined;
  try {
    expectedEntityCollections = currentEntityCollections(
      playBaseUrl ?? inferredPlayBaseUrl ?? "",
      mapsBaseUrl ?? inferredMapsBaseUrl ?? "",
    );
  } catch {
    // Report one stable profile-scoped contract error below.
  }
  if (
    expectedEntityCollections === undefined ||
    profile.entityCollections.length !== expectedEntityCollections.length ||
    profile.entityCollections.some(
      (entry, index) =>
        entry.url !== expectedEntityCollections[index]!.url ||
        entry.type !== expectedEntityCollections[index]!.type,
    )
  ) {
    throw new ContractValidationError(
      "wamProfile.entityCollections",
      "must preserve the exact absolute Furniture, Office, then prop collection URLs",
    );
  }
  assertSha256Hex(profile.goldenSource.sha256, "wamProfile.goldenSource.sha256");
  assertSafeRelativePath(profile.goldenSource.path, "wamProfile.goldenSource.path");
  assertIntegerRange(
    profile.goldenSource.byteLength,
    0,
    Number.MAX_SAFE_INTEGER,
    "wamProfile.goldenSource.byteLength",
  );
}

export function validateCompatibilityOracle(
  oracle: LiveCompatibilityOracleV1,
  playBaseUrl?: string,
  mapsBaseUrl?: string,
): void {
  if (oracle.schemaVersion !== "live-compatibility-oracle@1") {
    throw new ContractValidationError("oracle.schemaVersion", "unsupported version");
  }
  assertSafeRelativePath(oracle.registry.path, "oracle.registry.path");
  assertSha256Hex(oracle.registry.sha256, "oracle.registry.sha256");
  assertIntegerRange(
    oracle.registry.byteLength,
    0,
    Number.MAX_SAFE_INTEGER,
    "oracle.registry.byteLength",
  );
  for (const [index, sameWorld] of oracle.sameWorldCases.entries()) {
    assertStableId(sameWorld.id, `oracle.sameWorldCases[${index}].id`);
    if (index > 0 && compareUtf8(oracle.sameWorldCases[index - 1]!.id, sameWorld.id) >= 0) {
      throw new ContractValidationError("oracle.sameWorldCases", "must be unique and sorted by id");
    }
    validateOrderedJsonObject(sameWorld.request, `oracle.sameWorldCases[${index}].request`);
    assertSafeRelativePath(
      sameWorld.response.path,
      `oracle.sameWorldCases[${index}].response.path`,
    );
    assertSha256Hex(sameWorld.response.sha256, `oracle.sameWorldCases[${index}].response.sha256`);
    assertIntegerRange(
      sameWorld.response.byteLength,
      0,
      Number.MAX_SAFE_INTEGER,
      `oracle.sameWorldCases[${index}].response.byteLength`,
    );
  }
  validateWamCompatibilityProfile(oracle.wamProfile, playBaseUrl, mapsBaseUrl);
}

export function validateMapgenFixture(fixture: MapgenFixtureV1): void {
  assertStableId(fixture.id, "fixture.id");
  assertNfc(fixture.purpose, "fixture.purpose");
  if (!fixture.purpose) throw new ContractValidationError("fixture.purpose", "must not be empty");
  const normalizedRollout = normalizeRolloutFlags(fixture.rollout);
  if (JSON.stringify(normalizedRollout) !== JSON.stringify(fixture.rollout)) {
    throw new ContractValidationError("fixture.rollout", "must already be normalized");
  }
  const normalizedModules = normalizeExternalModules(fixture.modules);
  if (JSON.stringify(normalizedModules) !== JSON.stringify(fixture.modules)) {
    throw new ContractValidationError(
      "fixture.modules",
      "must already be normalized and sorted by (waRoomSlug,moduleId)",
    );
  }
  if (normalizedRollout.includeDevelopmentBlockout !== (fixture.developmentBlockout !== null)) {
    throw new ContractValidationError(
      "fixture.developmentBlockout",
      "presence must equal rollout.includeDevelopmentBlockout",
    );
  }
  if (fixture.developmentBlockout !== null) {
    const { spec, sourceImage } = fixture.developmentBlockout;
    for (const [field, value] of Object.entries({
      width: spec.width,
      height: spec.height,
      columns: spec.columns,
      tileCount: spec.tileCount,
      imageWidth: spec.imageWidth,
      imageHeight: spec.imageHeight,
    })) {
      assertIntegerRange(value, 1, 16_777_216, `fixture.developmentBlockout.spec.${field}`);
    }
    if (spec.grid.length !== spec.width * spec.height || spec.grid.length > 100_000) {
      throw new ContractValidationError(
        "fixture.developmentBlockout.spec.grid",
        "length must equal width*height and not exceed 100,000",
      );
    }
    spec.grid.forEach((value, index) =>
      assertIntegerRange(
        value,
        0,
        Number.MAX_SAFE_INTEGER,
        `fixture.developmentBlockout.spec.grid[${index}]`,
      ),
    );
    assertNfc(spec.source, "fixture.developmentBlockout.spec.source");
    if (sourceImage.generator !== "solid-rgba-v1") {
      throw new ContractValidationError(
        "fixture.developmentBlockout.sourceImage.generator",
        "must be solid-rgba-v1",
      );
    }
    assertIntegerRange(
      sourceImage.widthPx,
      1,
      131_072,
      "fixture.developmentBlockout.sourceImage.widthPx",
    );
    assertIntegerRange(
      sourceImage.heightPx,
      1,
      131_072,
      "fixture.developmentBlockout.sourceImage.heightPx",
    );
    if (sourceImage.rgba.length !== 4) {
      throw new ContractValidationError(
        "fixture.developmentBlockout.sourceImage.rgba",
        "must contain four channels",
      );
    }
    sourceImage.rgba.forEach((value, index) =>
      assertIntegerRange(value, 0, 255, `fixture.developmentBlockout.sourceImage.rgba[${index}]`),
    );
  }
  const outcome = fixture.expectedBuildOutcome;
  if (outcome.kind === "success") {
    const roomIds = new Set<string>();
    for (const [index, roomId] of outcome.expectedRoomOrder.entries()) {
      assertStableId(roomId, `fixture.expectedBuildOutcome.expectedRoomOrder[${index}]`);
      if (roomIds.has(roomId)) {
        throw new ContractValidationError(
          `fixture.expectedBuildOutcome.expectedRoomOrder[${index}]`,
          "must be unique while preserving build order",
        );
      }
      roomIds.add(roomId);
    }
    if (!("expectedEntryPath" in fixture) || !("shelterOracle" in fixture)) {
      throw new ContractValidationError(
        "fixture.expectedBuildOutcome",
        "successful fixtures require expectedEntryPath and shelterOracle",
      );
    }
    if (!fixture.expectedEntryPath.startsWith("/~/")) {
      throw new ContractValidationError(
        "fixture.expectedEntryPath",
        "must be a /~/maps/*.wam entry path",
      );
    }
    const mapStoragePath = fixture.expectedEntryPath.slice(3);
    if (/[%?#\u0000-\u001f\u007f]/u.test(mapStoragePath)) {
      throw new ContractValidationError(
        "fixture.expectedEntryPath",
        "must not contain percent escapes, query/fragment delimiters, or controls",
      );
    }
    assertMapStorageWamPath(mapStoragePath, "fixture.expectedEntryPath");
    canonicalJsonString(outcome.graphValidation);
    const validationExpectations = [
      outcome.graphValidation.exitResolution,
      ...outcome.graphValidation.roundTrips.map((entry) => entry.result),
    ];
    for (const [index, expectation] of validationExpectations.entries()) {
      if (expectation.status === "fail") {
        for (const [failureIndex, failure] of expectation.failures.entries()) {
          assertStableId(
            failure.checkId,
            `fixture.graphValidation[${index}].failures[${failureIndex}].checkId`,
          );
          assertStableId(
            failure.scopeId,
            `fixture.graphValidation[${index}].failures[${failureIndex}].scopeId`,
          );
          assertStableId(
            failure.entityId,
            `fixture.graphValidation[${index}].failures[${failureIndex}].entityId`,
          );
        }
      } else if (expectation.status !== "pass") {
        throw new ContractValidationError(
          `fixture.graphValidation[${index}].status`,
          "must be pass or fail",
        );
      }
    }
    for (const [index, roundTrip] of outcome.graphValidation.roundTrips.entries()) {
      assertStableId(
        roundTrip.rootRoomId,
        `fixture.graphValidation.roundTrips[${index}].rootRoomId`,
      );
    }
    return;
  }
  if (outcome.kind !== "expected-failure") {
    throw new ContractValidationError(
      "fixture.expectedBuildOutcome.kind",
      "must be success or expected-failure",
    );
  }
  if (
    outcome.stage !== "room-construction" &&
    outcome.stage !== "room-validation" &&
    outcome.stage !== "world-validation"
  ) {
    throw new ContractValidationError("fixture.expectedBuildOutcome.stage", "is unsupported");
  }
  if ("expectedEntryPath" in fixture || "shelterOracle" in fixture) {
    throw new ContractValidationError(
      "fixture.expectedBuildOutcome",
      "failed fixtures must not assert entry, inventory, graph, or Shelter results",
    );
  }
  assertStableId(outcome.roomId, "fixture.expectedBuildOutcome.roomId");
  assertStableId(outcome.code, "fixture.expectedBuildOutcome.code");
  assertSafeRelativePath(
    outcome.exactFailureGolden.path,
    "fixture.expectedBuildOutcome.exactFailureGolden.path",
  );
  assertSha256Hex(
    outcome.exactFailureGolden.sha256,
    "fixture.expectedBuildOutcome.exactFailureGolden.sha256",
  );
  assertIntegerRange(
    outcome.exactFailureGolden.byteLength,
    0,
    Number.MAX_SAFE_INTEGER,
    "fixture.expectedBuildOutcome.exactFailureGolden.byteLength",
  );
}
