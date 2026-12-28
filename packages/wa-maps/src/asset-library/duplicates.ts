import { createHash } from "node:crypto";
import type { Sha256HexV1, TileTransformV1 } from "../spec/schema-types.ts";
import { TILE_TRANSFORMS_V1 } from "../spec/schema-types.ts";
import { ContractValidationError, compareUtf8 } from "../spec/validate-inputs.ts";

export interface RgbaResourceV1 {
  id: string;
  width: number;
  height: number;
  rgba: Uint8Array;
  allowedTransforms: readonly TileTransformV1[];
}

export type DuplicateKindV1 =
  "exact-rgba" | "transparent-rgb-normalized" | "declared-safe-transform";

export interface DuplicatePairV1 {
  leftId: string;
  rightId: string;
  kind: DuplicateKindV1;
  leftTransform: TileTransformV1;
  rightTransform: TileTransformV1;
  normalizedSha256: Sha256HexV1;
}

export interface DuplicateGroupV1 {
  kind: "exact-rgba" | "transparent-rgb-normalized";
  normalizedSha256: Sha256HexV1;
  resourceIds: string[];
}

export interface RgbaDuplicateReportV1 {
  groups: DuplicateGroupV1[];
  transformPairs: DuplicatePairV1[];
}

interface ImageBytes {
  width: number;
  height: number;
  rgba: Uint8Array;
}

interface DuplicateIndex {
  ordered: RgbaResourceV1[];
  normalized: Map<string, Uint8Array>;
  rawHashes: Map<string, Sha256HexV1>;
  normalizedHashes: Map<string, Sha256HexV1>;
  rawGroups: Map<Sha256HexV1, RgbaResourceV1[]>;
  normalizedGroups: Map<Sha256HexV1, RgbaResourceV1[]>;
}

interface TransformWitness {
  resource: RgbaResourceV1;
  transform: TileTransformV1;
}

const transformRank = new Map(TILE_TRANSFORMS_V1.map((transform, index) => [transform, index]));

function assertResource(resource: RgbaResourceV1, index: number): void {
  const path = `resources[${index}]`;
  if (!resource.id) throw new ContractValidationError(`${path}.id`, "must not be empty");
  if (!Number.isSafeInteger(resource.width) || resource.width < 1) {
    throw new ContractValidationError(`${path}.width`, "must be a positive safe integer");
  }
  if (!Number.isSafeInteger(resource.height) || resource.height < 1) {
    throw new ContractValidationError(`${path}.height`, "must be a positive safe integer");
  }
  if (resource.rgba.length !== resource.width * resource.height * 4) {
    throw new ContractValidationError(
      `${path}.rgba`,
      `has ${resource.rgba.length} bytes, expected ${resource.width * resource.height * 4}`,
    );
  }
  const allowed = new Set(TILE_TRANSFORMS_V1);
  if (resource.allowedTransforms.some((transform) => !allowed.has(transform))) {
    throw new ContractValidationError(`${path}.allowedTransforms`, "contains an unknown transform");
  }
  if (new Set(resource.allowedTransforms).size !== resource.allowedTransforms.length) {
    throw new ContractValidationError(
      `${path}.allowedTransforms`,
      "contains a duplicate transform",
    );
  }
}

function normalizedTransparentRgb(resource: RgbaResourceV1): Uint8Array {
  const bytes = Uint8Array.from(resource.rgba);
  for (let offset = 0; offset < bytes.length; offset += 4) {
    if (bytes[offset + 3] === 0) {
      bytes[offset] = 0;
      bytes[offset + 1] = 0;
      bytes[offset + 2] = 0;
    }
  }
  return bytes;
}

function framedSha256(image: ImageBytes): Sha256HexV1 {
  const dimensions = Buffer.allocUnsafe(8);
  dimensions.writeUInt32BE(image.width, 0);
  dimensions.writeUInt32BE(image.height, 4);
  return createHash("sha256")
    .update("dystopia-rgba-v1\0", "utf8")
    .update(dimensions)
    .update(image.rgba)
    .digest("hex");
}

function transformedDimensions(
  width: number,
  height: number,
  transform: TileTransformV1,
): [number, number] {
  return transform === "rotate-90" ||
    transform === "rotate-270" ||
    transform === "flip-diagonal" ||
    transform === "flip-antidiagonal"
    ? [height, width]
    : [width, height];
}

function transformImage(image: ImageBytes, transform: TileTransformV1): ImageBytes {
  const [width, height] = transformedDimensions(image.width, image.height, transform);
  const output = new Uint8Array(width * height * 4);
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      let targetX: number;
      let targetY: number;
      switch (transform) {
        case "identity":
          targetX = x;
          targetY = y;
          break;
        case "rotate-90":
          targetX = image.height - 1 - y;
          targetY = x;
          break;
        case "rotate-180":
          targetX = image.width - 1 - x;
          targetY = image.height - 1 - y;
          break;
        case "rotate-270":
          targetX = y;
          targetY = image.width - 1 - x;
          break;
        case "flip-x":
          targetX = image.width - 1 - x;
          targetY = y;
          break;
        case "flip-y":
          targetX = x;
          targetY = image.height - 1 - y;
          break;
        case "flip-diagonal":
          targetX = y;
          targetY = x;
          break;
        case "flip-antidiagonal":
          targetX = image.height - 1 - y;
          targetY = image.width - 1 - x;
          break;
      }
      const sourceOffset = (y * image.width + x) * 4;
      const targetOffset = (targetY * width + targetX) * 4;
      output.set(image.rgba.subarray(sourceOffset, sourceOffset + 4), targetOffset);
    }
  }
  return { width, height, rgba: output };
}

function indexResources(resources: readonly RgbaResourceV1[]): DuplicateIndex {
  resources.forEach(assertResource);
  if (new Set(resources.map((resource) => resource.id)).size !== resources.length) {
    throw new ContractValidationError("resources", "contains a duplicate resource id");
  }
  const ordered = [...resources].sort((a, b) => compareUtf8(a.id, b.id));
  const normalized = new Map<string, Uint8Array>();
  const rawHashes = new Map<string, Sha256HexV1>();
  const normalizedHashes = new Map<string, Sha256HexV1>();
  const rawGroups = new Map<Sha256HexV1, RgbaResourceV1[]>();
  const normalizedGroups = new Map<Sha256HexV1, RgbaResourceV1[]>();
  for (const resource of ordered) {
    const normalizedRgba = normalizedTransparentRgb(resource);
    const rawHash = framedSha256({
      width: resource.width,
      height: resource.height,
      rgba: resource.rgba,
    });
    const normalizedHash = framedSha256({
      width: resource.width,
      height: resource.height,
      rgba: normalizedRgba,
    });
    normalized.set(resource.id, normalizedRgba);
    rawHashes.set(resource.id, rawHash);
    normalizedHashes.set(resource.id, normalizedHash);
    const rawGroup = rawGroups.get(rawHash) ?? [];
    rawGroup.push(resource);
    rawGroups.set(rawHash, rawGroup);
    const normalizedGroup = normalizedGroups.get(normalizedHash) ?? [];
    normalizedGroup.push(resource);
    normalizedGroups.set(normalizedHash, normalizedGroup);
  }
  return {
    ordered,
    normalized,
    rawHashes,
    normalizedHashes,
    rawGroups,
    normalizedGroups,
  };
}

function compareTransformWitnesses(left: TransformWitness, right: TransformWitness): number {
  return (
    (transformRank.get(left.transform) ?? Number.MAX_SAFE_INTEGER) -
      (transformRank.get(right.transform) ?? Number.MAX_SAFE_INTEGER) ||
    compareUtf8(left.resource.id, right.resource.id)
  );
}

function comparePairWitnesses(left: DuplicatePairV1, right: DuplicatePairV1): number {
  return (
    compareUtf8(left.normalizedSha256, right.normalizedSha256) ||
    transformRank.get(left.leftTransform)! - transformRank.get(right.leftTransform)! ||
    transformRank.get(left.rightTransform)! - transformRank.get(right.rightTransform)!
  );
}

/**
 * Index each independently allowed non-identity transform by its framed output.
 * Identity witnesses are added only for hashes reached by a declared transform,
 * so an identity-only exact group never expands into pair candidates.
 */
function findDeclaredSafeTransformPairs(index: DuplicateIndex): DuplicatePairV1[] {
  if (
    !index.ordered.some((resource) =>
      resource.allowedTransforms.some((transform) => transform !== "identity"),
    )
  ) {
    return [];
  }

  const orbitBuckets = new Map<Sha256HexV1, Map<Sha256HexV1, Map<string, TransformWitness>>>();
  const appendWitness = (
    outputHash: Sha256HexV1,
    sourceHash: Sha256HexV1,
    witness: TransformWitness,
  ) => {
    const sourceGroups = orbitBuckets.get(outputHash) ?? new Map();
    const witnesses = sourceGroups.get(sourceHash) ?? new Map();
    const previous = witnesses.get(witness.resource.id);
    if (previous === undefined || compareTransformWitnesses(witness, previous) < 0) {
      witnesses.set(witness.resource.id, witness);
    }
    sourceGroups.set(sourceHash, witnesses);
    orbitBuckets.set(outputHash, sourceGroups);
  };

  for (const resource of index.ordered) {
    const sourceHash = index.normalizedHashes.get(resource.id)!;
    const normalized = index.normalized.get(resource.id)!;
    const transforms = resource.allowedTransforms
      .filter((transform) => transform !== "identity")
      .sort((left, right) => transformRank.get(left)! - transformRank.get(right)!);
    for (const transform of transforms) {
      const candidate = transformImage(
        { width: resource.width, height: resource.height, rgba: normalized },
        transform,
      );
      appendWitness(framedSha256(candidate), sourceHash, { resource, transform });
    }
  }

  for (const [outputHash, sourceGroups] of orbitBuckets) {
    for (const resource of index.normalizedGroups.get(outputHash) ?? []) {
      if (!resource.allowedTransforms.includes("identity")) continue;
      appendWitness(outputHash, outputHash, { resource, transform: "identity" });
    }
    orbitBuckets.set(outputHash, sourceGroups);
  }

  const pairs = new Map<string, DuplicatePairV1>();
  for (const [outputHash, sourceGroups] of orbitBuckets) {
    // A shared source hash is already an exact or transparent-RGB-normalized
    // duplicate. Only cross-source groups are transform evidence.
    const groups = [...sourceGroups.entries()].sort(([left], [right]) => compareUtf8(left, right));
    for (let leftGroupIndex = 0; leftGroupIndex < groups.length; leftGroupIndex += 1) {
      const leftWitnesses = [...groups[leftGroupIndex]![1].values()].sort(
        compareTransformWitnesses,
      );
      for (
        let rightGroupIndex = leftGroupIndex + 1;
        rightGroupIndex < groups.length;
        rightGroupIndex += 1
      ) {
        const rightWitnesses = [...groups[rightGroupIndex]![1].values()].sort(
          compareTransformWitnesses,
        );
        for (const first of leftWitnesses) {
          for (const second of rightWitnesses) {
            const firstIsLeft = compareUtf8(first.resource.id, second.resource.id) < 0;
            const left = firstIsLeft ? first : second;
            const right = firstIsLeft ? second : first;
            const pairKey = `${left.resource.id}\0${right.resource.id}`;
            const candidate: DuplicatePairV1 = {
              leftId: left.resource.id,
              rightId: right.resource.id,
              kind: "declared-safe-transform",
              leftTransform: left.transform,
              rightTransform: right.transform,
              normalizedSha256: outputHash,
            };
            const previous = pairs.get(pairKey);
            if (previous === undefined || comparePairWitnesses(candidate, previous) < 0) {
              pairs.set(pairKey, candidate);
            }
          }
        }
      }
    }
  }

  return [...pairs.values()].sort(
    (left, right) =>
      compareUtf8(left.leftId, right.leftId) || compareUtf8(left.rightId, right.rightId),
  );
}

/** Report exact evidence only; visually similar images remain a human-review concern. */
export function findRgbaDuplicatesV1(resources: readonly RgbaResourceV1[]): DuplicatePairV1[] {
  const index = indexResources(resources);
  const duplicates: DuplicatePairV1[] = [];
  const duplicatePairs = new Set<string>();
  const appendGroupPairs = (group: readonly RgbaResourceV1[], kind: DuplicateKindV1) => {
    for (let leftIndex = 0; leftIndex < group.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < group.length; rightIndex += 1) {
        const left = group[leftIndex]!;
        const right = group[rightIndex]!;
        const key = `${left.id}\0${right.id}`;
        if (duplicatePairs.has(key)) continue;
        duplicatePairs.add(key);
        duplicates.push({
          leftId: left.id,
          rightId: right.id,
          kind,
          leftTransform: "identity",
          rightTransform: "identity",
          normalizedSha256: index.normalizedHashes.get(left.id)!,
        });
      }
    }
  };
  for (const group of index.rawGroups.values()) appendGroupPairs(group, "exact-rgba");
  for (const group of index.normalizedGroups.values())
    appendGroupPairs(group, "transparent-rgb-normalized");
  duplicates.push(...findDeclaredSafeTransformPairs(index));
  return duplicates.sort(
    (left, right) =>
      compareUtf8(left.leftId, right.leftId) ||
      compareUtf8(left.rightId, right.rightId) ||
      compareUtf8(left.kind, right.kind),
  );
}

/** Compact grouping for large compiled tile libraries; avoids quadratic blank-tile reports. */
export function buildRgbaDuplicateReportV1(
  resources: readonly RgbaResourceV1[],
): RgbaDuplicateReportV1 {
  const index = indexResources(resources);
  const groups: DuplicateGroupV1[] = [];
  for (const resourcesInGroup of index.rawGroups.values()) {
    if (resourcesInGroup.length < 2) continue;
    groups.push({
      kind: "exact-rgba",
      normalizedSha256: index.normalizedHashes.get(resourcesInGroup[0]!.id)!,
      resourceIds: resourcesInGroup.map((resource) => resource.id),
    });
  }
  for (const [normalizedHash, resourcesInGroup] of index.normalizedGroups) {
    if (resourcesInGroup.length < 2) continue;
    if (new Set(resourcesInGroup.map((resource) => index.rawHashes.get(resource.id))).size < 2) {
      continue;
    }
    groups.push({
      kind: "transparent-rgb-normalized",
      normalizedSha256: normalizedHash,
      resourceIds: resourcesInGroup.map((resource) => resource.id),
    });
  }
  groups.sort(
    (left, right) =>
      compareUtf8(left.kind, right.kind) ||
      compareUtf8(left.resourceIds[0]!, right.resourceIds[0]!),
  );
  return {
    groups,
    transformPairs: findDeclaredSafeTransformPairs(index),
  };
}
