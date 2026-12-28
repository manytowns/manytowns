import { posix } from "node:path";
import { GID_MASK } from "../tmj.ts";
import {
  ContractValidationError,
  assertSafeRelativePath,
  assertSha256Hex,
  assertStableId,
  compareUtf8,
} from "../spec/validate-inputs.ts";
import type { Sha256HexV1 } from "../spec/schema-types.ts";
import type { PixelDimensionsV1 } from "./contracts.ts";

export interface AssetAuditRoomV1 {
  path: string;
  tmj: unknown;
}

export interface PhysicalAtlasArtifactV1 {
  directory: string;
  packName: string;
  targetPath: string;
  sha256: Sha256HexV1;
  byteLength: number;
  pixelDimensions: PixelDimensionsV1;
}

/** Independent checked authority for one compiled atlas identity. */
export interface ExpectedCompiledAtlasV1 {
  packName: string;
  relativeTargetPath: string;
  sha256: Sha256HexV1;
  byteLength: number;
  pixelDimensions: PixelDimensionsV1;
}

export interface RoomPackUsageV1 {
  roomPath: string;
  outputDirectory: string;
  registeredPacks: string[];
  gidUsedPacks: string[];
  unusedRegisteredPacks: string[];
}

export interface RegisteredAtlasTargetV1 {
  packName: string;
  targetPath: string;
}

export interface EmittedAtlasTargetV1 extends RegisteredAtlasTargetV1 {
  sha256: Sha256HexV1;
  byteLength: number;
  pixelDimensions: PixelDimensionsV1;
}

export interface OutputDirectoryPackClosureV1 {
  directory: string;
  registeredPacks: string[];
  gidUsedPacks: string[];
  physicallyEmittedPacks: string[];
  registeredArtifacts: RegisteredAtlasTargetV1[];
  physicalArtifacts: EmittedAtlasTargetV1[];
  missingRegisteredArtifacts: RegisteredAtlasTargetV1[];
  extraPhysicalArtifacts: EmittedAtlasTargetV1[];
}

export interface AssetUsageAuditReportV1 {
  schemaVersion: "asset-usage-audit@1";
  availablePacks: string[];
  expectedCompiledAtlases: ExpectedCompiledAtlasV1[];
  rooms: RoomPackUsageV1[];
  outputDirectories: OutputDirectoryPackClosureV1[];
  neverRegisteredPacks: string[];
  neverGidUsedPacks: string[];
  registeredButNeverGidUsedPacks: string[];
}

interface EmbeddedTileset {
  firstgid: number;
  tilecount: number;
  name: string;
  image: string;
}

function objectAt(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ContractValidationError(path, "must be an object");
  }
  return value as Record<string, unknown>;
}

function arrayAt(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new ContractValidationError(path, "must be an array");
  return value;
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ContractValidationError(path, "must be a non-empty string");
  }
  return value;
}

function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new ContractValidationError(path, "must be a positive safe integer");
  }
  return value as number;
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareUtf8);
}

function outputDirectory(roomPath: string): string {
  assertSafeRelativePath(roomPath, "room.path");
  return posix.dirname(roomPath);
}

function runtimeAssetPath(image: string, path: string): string {
  const assetPath = image.split(/[?#]/, 1)[0]!;
  assertSafeRelativePath(assetPath, path);
  return assetPath;
}

function normalizedAtlasTarget(directory: string, image: string): string {
  const assetPath = runtimeAssetPath(image, "tileset.image");
  if (posix.dirname(assetPath) !== "tilesets" || posix.extname(assetPath) !== ".png") {
    throw new ContractValidationError("tileset.image", 'must have the form "tilesets/<name>.png"');
  }
  const target = directory === "." ? assetPath : posix.join(directory, assetPath);
  assertSafeRelativePath(target, "tileset.targetPath");
  return target;
}

function compareTarget(
  left: { packName: string; targetPath: string },
  right: { packName: string; targetPath: string },
): number {
  return (
    compareUtf8(left.targetPath, right.targetPath) || compareUtf8(left.packName, right.packName)
  );
}

function embeddedTilesets(tmj: Record<string, unknown>, roomPath: string): EmbeddedTileset[] {
  const tilesets = arrayAt(tmj.tilesets, `${roomPath}.tilesets`).map((value, index) => {
    const path = `${roomPath}.tilesets[${index}]`;
    const tileset = objectAt(value, path);
    const image = runtimeAssetPath(nonEmptyString(tileset.image, `${path}.image`), `${path}.image`);
    const name = nonEmptyString(tileset.name, `${path}.name`);
    assertStableId(name, `${path}.name`);
    if (posix.dirname(image) !== "tilesets" || posix.extname(image) !== ".png") {
      throw new ContractValidationError(
        `${path}.image`,
        'must have the form "tilesets/<name>.png"',
      );
    }
    return {
      firstgid: positiveInteger(tileset.firstgid, `${path}.firstgid`),
      tilecount: positiveInteger(tileset.tilecount, `${path}.tilecount`),
      name,
      image,
    };
  });
  for (let index = 1; index < tilesets.length; index += 1) {
    const previous = tilesets[index - 1]!;
    const current = tilesets[index]!;
    if (current.firstgid <= previous.firstgid) {
      throw new ContractValidationError(
        `${roomPath}.tilesets[${index}].firstgid`,
        "must be strictly increasing",
      );
    }
    if (current.firstgid < previous.firstgid + previous.tilecount) {
      throw new ContractValidationError(
        `${roomPath}.tilesets[${index}].firstgid`,
        `overlaps tileset ${JSON.stringify(previous.name)}`,
      );
    }
  }
  if (new Set(tilesets.map((tileset) => tileset.name)).size !== tilesets.length) {
    throw new ContractValidationError(`${roomPath}.tilesets`, "contains a duplicate pack name");
  }
  return tilesets;
}

function collectLayerGids(value: unknown, path: string, output: Set<number>): void {
  for (const [index, item] of arrayAt(value, path).entries()) {
    const layerPath = `${path}[${index}]`;
    const layer = objectAt(item, layerPath);
    const type = nonEmptyString(layer.type, `${layerPath}.type`);
    if (type === "tilelayer") {
      for (const [gidIndex, raw] of arrayAt(layer.data, `${layerPath}.data`).entries()) {
        if (!Number.isSafeInteger(raw) || (raw as number) < 0 || (raw as number) > 0xffffffff) {
          throw new ContractValidationError(
            `${layerPath}.data[${gidIndex}]`,
            "must be an unsigned 32-bit GID",
          );
        }
        const gid = ((raw as number) >>> 0) & GID_MASK;
        if (gid > 0) output.add(gid);
      }
      continue;
    }
    if (type === "objectgroup") {
      for (const [objectIndex, objectValue] of arrayAt(
        layer.objects,
        `${layerPath}.objects`,
      ).entries()) {
        const object = objectAt(objectValue, `${layerPath}.objects[${objectIndex}]`);
        if (object.gid === undefined) continue;
        if (
          !Number.isSafeInteger(object.gid) ||
          (object.gid as number) < 0 ||
          (object.gid as number) > 0xffffffff
        ) {
          throw new ContractValidationError(
            `${layerPath}.objects[${objectIndex}].gid`,
            "must be an unsigned 32-bit GID",
          );
        }
        const gid = ((object.gid as number) >>> 0) & GID_MASK;
        if (gid > 0) output.add(gid);
      }
      continue;
    }
    if (type === "group") {
      collectLayerGids(layer.layers, `${layerPath}.layers`, output);
      continue;
    }
    throw new ContractValidationError(`${layerPath}.type`, `unsupported layer type ${type}`);
  }
}

function resolvePack(gid: number, tilesets: readonly EmbeddedTileset[], path: string): string {
  for (let index = tilesets.length - 1; index >= 0; index -= 1) {
    const tileset = tilesets[index]!;
    if (gid >= tileset.firstgid && gid < tileset.firstgid + tileset.tilecount) {
      return tileset.name;
    }
  }
  throw new ContractValidationError(path, `GID ${gid} resolves to no embedded tileset`);
}

/**
 * Produce deterministic evidence only. This function never mutates a TMJ or
 * decides publication; those are separately reviewed migration steps.
 */
export function buildAssetUsageAuditV1(args: {
  expectedCompiledAtlases: readonly ExpectedCompiledAtlasV1[];
  rooms: readonly AssetAuditRoomV1[];
  physicalArtifacts: readonly PhysicalAtlasArtifactV1[];
}): AssetUsageAuditReportV1 {
  const authorityByPack = new Map<string, ExpectedCompiledAtlasV1>();
  const authorityByTarget = new Map<string, string>();
  for (const [index, atlas] of args.expectedCompiledAtlases.entries()) {
    assertStableId(atlas.packName, `expectedCompiledAtlases[${index}].packName`);
    if (authorityByPack.has(atlas.packName)) {
      throw new ContractValidationError(
        `expectedCompiledAtlases[${index}].packName`,
        "duplicates a compiled-atlas authority",
      );
    }
    assertSafeRelativePath(
      atlas.relativeTargetPath,
      `expectedCompiledAtlases[${index}].relativeTargetPath`,
    );
    if (
      posix.dirname(atlas.relativeTargetPath) !== "tilesets" ||
      posix.extname(atlas.relativeTargetPath) !== ".png"
    ) {
      throw new ContractValidationError(
        `expectedCompiledAtlases[${index}].relativeTargetPath`,
        'must have the form "tilesets/<name>.png"',
      );
    }
    const targetOwner = authorityByTarget.get(atlas.relativeTargetPath);
    if (targetOwner) {
      throw new ContractValidationError(
        `expectedCompiledAtlases[${index}].relativeTargetPath`,
        `is already authorized for pack ${JSON.stringify(targetOwner)}`,
      );
    }
    assertSha256Hex(atlas.sha256, `expectedCompiledAtlases[${index}].sha256`);
    if (!Number.isSafeInteger(atlas.byteLength) || atlas.byteLength < 0) {
      throw new ContractValidationError(
        `expectedCompiledAtlases[${index}].byteLength`,
        "must be a non-negative safe integer",
      );
    }
    for (const dimension of ["width", "height"] as const) {
      if (
        !Number.isSafeInteger(atlas.pixelDimensions[dimension]) ||
        atlas.pixelDimensions[dimension] < 1
      ) {
        throw new ContractValidationError(
          `expectedCompiledAtlases[${index}].pixelDimensions.${dimension}`,
          "must be a positive safe integer",
        );
      }
    }
    authorityByPack.set(atlas.packName, atlas);
    authorityByTarget.set(atlas.relativeTargetPath, atlas.packName);
  }
  const availablePacks = [...authorityByPack.keys()].sort(compareUtf8);
  const availableSet = new Set(availablePacks);

  const registeredAll = new Set<string>();
  const usedAll = new Set<string>();
  const directoryRegistered = new Map<string, Set<string>>();
  const directoryUsed = new Map<string, Set<string>>();
  const directoryTargets = new Map<string, Map<string, string>>();
  const packRelativeTargets = new Map<string, string>();
  const seenRoomPaths = new Set<string>();
  const rooms: RoomPackUsageV1[] = [];

  for (const room of [...args.rooms].sort((a, b) => compareUtf8(a.path, b.path))) {
    assertSafeRelativePath(room.path, "room.path");
    if (seenRoomPaths.has(room.path)) {
      throw new ContractValidationError(
        "rooms",
        `duplicate room path ${JSON.stringify(room.path)}`,
      );
    }
    seenRoomPaths.add(room.path);
    const tmj = objectAt(room.tmj, `${room.path}.tmj`);
    const tilesets = embeddedTilesets(tmj, room.path);
    const registeredPacks = tilesets.map((tileset) => tileset.name);
    const gids = new Set<number>();
    collectLayerGids(tmj.layers, `${room.path}.layers`, gids);
    const usedSet = new Set(
      [...gids].map((gid) => resolvePack(gid, tilesets, `${room.path}.layers`)),
    );
    const gidUsedPacks = registeredPacks.filter((name) => usedSet.has(name));
    const directory = outputDirectory(room.path);
    const registeredForDirectory = directoryRegistered.get(directory) ?? new Set<string>();
    const usedForDirectory = directoryUsed.get(directory) ?? new Set<string>();
    const targetsForDirectory = directoryTargets.get(directory) ?? new Map<string, string>();
    for (const tileset of tilesets) {
      if (!availableSet.has(tileset.name)) {
        throw new ContractValidationError(
          `${room.path}.tilesets`,
          `registers pack ${JSON.stringify(tileset.name)} outside expectedCompiledAtlases`,
        );
      }
      registeredAll.add(tileset.name);
      registeredForDirectory.add(tileset.name);
      const targetPath = normalizedAtlasTarget(directory, tileset.image);
      const authority = authorityByPack.get(tileset.name)!;
      if (tileset.image !== authority.relativeTargetPath) {
        throw new ContractValidationError(
          `${room.path}.tilesets`,
          `pack ${JSON.stringify(tileset.name)} registers target ${JSON.stringify(tileset.image)}; ` +
            `compiled authority requires ${JSON.stringify(authority.relativeTargetPath)}`,
        );
      }
      const previousPack = targetsForDirectory.get(targetPath);
      if (previousPack !== undefined && previousPack !== tileset.name) {
        throw new ContractValidationError(
          `${directory}/tilesets`,
          `image target ${JSON.stringify(targetPath)} is claimed by both ` +
            `${JSON.stringify(previousPack)} and ${JSON.stringify(tileset.name)}`,
        );
      }
      targetsForDirectory.set(targetPath, tileset.name);
      const priorTarget = packRelativeTargets.get(tileset.name);
      if (priorTarget !== undefined && priorTarget !== tileset.image) {
        throw new ContractValidationError(
          `${room.path}.tilesets`,
          `pack ${JSON.stringify(tileset.name)} uses inconsistent targets ` +
            `${JSON.stringify(priorTarget)} and ${JSON.stringify(tileset.image)}`,
        );
      }
      packRelativeTargets.set(tileset.name, tileset.image);
    }
    for (const pack of gidUsedPacks) {
      usedAll.add(pack);
      usedForDirectory.add(pack);
    }
    directoryRegistered.set(directory, registeredForDirectory);
    directoryUsed.set(directory, usedForDirectory);
    directoryTargets.set(directory, targetsForDirectory);
    rooms.push({
      roomPath: room.path,
      outputDirectory: directory,
      registeredPacks,
      gidUsedPacks,
      unusedRegisteredPacks: registeredPacks.filter((name) => !usedSet.has(name)),
    });
  }

  const physicalByDirectory = new Map<string, Map<string, EmittedAtlasTargetV1>>();
  const targetDigests = new Map<string, { packName: string; sha256: string }>();
  const packDigests = new Map<string, string>();
  for (const [index, artifact] of args.physicalArtifacts.entries()) {
    assertStableId(artifact.packName, `physicalArtifacts[${index}].packName`);
    if (!availableSet.has(artifact.packName)) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].packName`,
        "is not listed in expectedCompiledAtlases",
      );
    }
    assertSafeRelativePath(artifact.targetPath, `physicalArtifacts[${index}].targetPath`);
    assertSha256Hex(artifact.sha256, `physicalArtifacts[${index}].sha256`);
    if (!Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 0) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].byteLength`,
        "must be a non-negative safe integer",
      );
    }
    for (const dimension of ["width", "height"] as const) {
      if (
        !Number.isSafeInteger(artifact.pixelDimensions[dimension]) ||
        artifact.pixelDimensions[dimension] < 1
      ) {
        throw new ContractValidationError(
          `physicalArtifacts[${index}].pixelDimensions.${dimension}`,
          "must be a positive safe integer",
        );
      }
    }
    const targetDirectory = posix.dirname(artifact.targetPath);
    if (
      posix.basename(targetDirectory) !== "tilesets" ||
      posix.extname(artifact.targetPath) !== ".png"
    ) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].targetPath`,
        'must have the form "<directory>/tilesets/<name>.png"',
      );
    }
    const expectedDirectory = posix.dirname(targetDirectory);
    if (artifact.directory !== expectedDirectory) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].directory`,
        `must equal target directory ${JSON.stringify(expectedDirectory)}`,
      );
    }
    const expectedPack = directoryTargets.get(artifact.directory)?.get(artifact.targetPath);
    if (expectedPack !== undefined && expectedPack !== artifact.packName) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].packName`,
        `target is registered to pack ${JSON.stringify(expectedPack)}`,
      );
    }
    const prior = targetDigests.get(artifact.targetPath);
    if (prior) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].targetPath`,
        `duplicates physical target already owned by pack ${JSON.stringify(prior.packName)}`,
      );
    }
    targetDigests.set(artifact.targetPath, {
      packName: artifact.packName,
      sha256: artifact.sha256,
    });
    const relativeTarget =
      artifact.directory === "."
        ? artifact.targetPath
        : posix.relative(artifact.directory, artifact.targetPath);
    const authority = authorityByPack.get(artifact.packName)!;
    if (relativeTarget !== authority.relativeTargetPath) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].targetPath`,
        `compiled target mismatch for pack ${JSON.stringify(artifact.packName)}: ` +
          `expected ${JSON.stringify(authority.relativeTargetPath)}, received ${JSON.stringify(relativeTarget)}`,
      );
    }
    if (artifact.sha256 !== authority.sha256) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].sha256`,
        `compiled digest mismatch for pack ${JSON.stringify(artifact.packName)}: ` +
          `expected ${authority.sha256}, received ${artifact.sha256}`,
      );
    }
    if (artifact.byteLength !== authority.byteLength) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].byteLength`,
        `compiled byte length mismatch for pack ${JSON.stringify(artifact.packName)}: ` +
          `expected ${authority.byteLength}, received ${artifact.byteLength}`,
      );
    }
    if (
      artifact.pixelDimensions.width !== authority.pixelDimensions.width ||
      artifact.pixelDimensions.height !== authority.pixelDimensions.height
    ) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].pixelDimensions`,
        `compiled dimensions mismatch for pack ${JSON.stringify(artifact.packName)}: ` +
          `expected ${authority.pixelDimensions.width}x${authority.pixelDimensions.height}, ` +
          `received ${artifact.pixelDimensions.width}x${artifact.pixelDimensions.height}`,
      );
    }
    const priorTarget = packRelativeTargets.get(artifact.packName);
    if (priorTarget !== undefined && priorTarget !== relativeTarget) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].targetPath`,
        `pack ${JSON.stringify(artifact.packName)} uses inconsistent target ` +
          `${JSON.stringify(relativeTarget)}; expected ${JSON.stringify(priorTarget)}`,
      );
    }
    packRelativeTargets.set(artifact.packName, relativeTarget);
    const priorDigest = packDigests.get(artifact.packName);
    if (priorDigest !== undefined && priorDigest !== artifact.sha256) {
      throw new ContractValidationError(
        `physicalArtifacts[${index}].sha256`,
        `pack ${JSON.stringify(artifact.packName)} differs across output directories`,
      );
    }
    packDigests.set(artifact.packName, artifact.sha256);
    const emitted = physicalByDirectory.get(artifact.directory) ?? new Map();
    emitted.set(artifact.targetPath, {
      packName: artifact.packName,
      targetPath: artifact.targetPath,
      sha256: artifact.sha256,
      byteLength: artifact.byteLength,
      pixelDimensions: artifact.pixelDimensions,
    });
    physicalByDirectory.set(artifact.directory, emitted);
  }

  const directories = sorted(
    new Set([...directoryRegistered.keys(), ...physicalByDirectory.keys()]),
  );
  const outputDirectories = directories.map((directory) => {
    const registered = directoryRegistered.get(directory) ?? new Set<string>();
    const used = directoryUsed.get(directory) ?? new Set<string>();
    const expectedTargets = directoryTargets.get(directory) ?? new Map<string, string>();
    const physicalTargets =
      physicalByDirectory.get(directory) ?? new Map<string, EmittedAtlasTargetV1>();
    const registeredArtifacts = [...expectedTargets]
      .map(([targetPath, packName]) => ({
        packName,
        targetPath,
      }))
      .sort(compareTarget);
    const physicalArtifacts = [...physicalTargets.values()].sort(compareTarget);
    const missingRegisteredArtifacts = registeredArtifacts.filter(
      (artifact) => !physicalTargets.has(artifact.targetPath),
    );
    const extraPhysicalArtifacts = physicalArtifacts.filter(
      (artifact) => !expectedTargets.has(artifact.targetPath),
    );
    return {
      directory,
      registeredPacks: sorted(registered),
      gidUsedPacks: sorted(used),
      physicallyEmittedPacks: sorted(physicalArtifacts.map((artifact) => artifact.packName)),
      registeredArtifacts,
      physicalArtifacts,
      missingRegisteredArtifacts,
      extraPhysicalArtifacts,
    };
  });

  return {
    schemaVersion: "asset-usage-audit@1",
    availablePacks,
    expectedCompiledAtlases: availablePacks.map((packName) => authorityByPack.get(packName)!),
    rooms,
    outputDirectories,
    neverRegisteredPacks: sorted(availablePacks.filter((pack) => !registeredAll.has(pack))),
    neverGidUsedPacks: sorted(availablePacks.filter((pack) => !usedAll.has(pack))),
    registeredButNeverGidUsedPacks: sorted([...registeredAll].filter((pack) => !usedAll.has(pack))),
  };
}
