#!/usr/bin/env tsx
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, extname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import {
  buildAssetUsageAuditV1,
  type AssetAuditRoomV1,
  type ExpectedCompiledAtlasV1,
} from "../src/asset-library/audit.ts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function filesBelow(root: string): string[] {
  const rootStat = lstatSync(root);
  if (rootStat.isSymbolicLink()) throw new Error(`asset audit refuses symbolic-link root ${root}`);
  if (!rootStat.isDirectory()) throw new Error(`asset audit root is not a directory: ${root}`);
  const output: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`asset audit refuses symbolic link ${path}`);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) output.push(path);
    }
  };
  visit(root);
  return output.sort();
}

export function isPhysicalTilesetAtlasPath(path: string): boolean {
  return basename(dirname(path)) === "tilesets" && extname(path) === ".png";
}

export function readCompiledAtlasAuthority(path: string): ExpectedCompiledAtlasV1[] {
  const entry = lstatSync(path);
  if (entry.isSymbolicLink())
    throw new Error(`asset audit refuses symbolic-link authority ${path}`);
  if (!entry.isFile()) throw new Error(`compiled-atlas authority is not a regular file: ${path}`);
  const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("compiled-atlas authority must be an object");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.join(",") !== "atlases,schemaVersion") {
    throw new Error("compiled-atlas authority must contain only schemaVersion and atlases");
  }
  if (record.schemaVersion !== "compiled-atlas-authority@1" || !Array.isArray(record.atlases)) {
    throw new Error("compiled-atlas authority must use compiled-atlas-authority@1 with atlases[]");
  }
  for (const [index, atlas] of record.atlases.entries()) {
    if (typeof atlas !== "object" || atlas === null || Array.isArray(atlas)) {
      throw new Error(`compiled-atlas authority atlases[${index}] must be an object`);
    }
    const atlasKeys = Object.keys(atlas as Record<string, unknown>).sort();
    if (atlasKeys.join(",") !== "byteLength,packName,pixelDimensions,relativeTargetPath,sha256") {
      throw new Error(
        `compiled-atlas authority atlases[${index}] must contain only the closed v1 fields`,
      );
    }
    const dimensions = (atlas as Record<string, unknown>).pixelDimensions;
    if (
      typeof dimensions !== "object" ||
      dimensions === null ||
      Array.isArray(dimensions) ||
      Object.keys(dimensions).sort().join(",") !== "height,width"
    ) {
      throw new Error(
        `compiled-atlas authority atlases[${index}].pixelDimensions must contain only width and height`,
      );
    }
  }
  const atlases = record.atlases as ExpectedCompiledAtlasV1[];
  buildAssetUsageAuditV1({ expectedCompiledAtlases: atlases, rooms: [], physicalArtifacts: [] });
  return atlases;
}

function main(): void {
  const requestedDist = process.argv[2] ?? join(packageRoot, "dist");
  const dist = resolve(requestedDist);
  const authorityPath = resolve(
    process.argv[3] ?? join(packageRoot, "src/asset-library/compiled-atlas-authority.v1.json"),
  );
  const authorityRelativeToDist = relative(dist, authorityPath);
  if (
    authorityRelativeToDist === "" ||
    (!authorityRelativeToDist.startsWith("..") && !posix.isAbsolute(authorityRelativeToDist))
  ) {
    throw new Error("compiled-atlas authority must be outside the audited dist tree");
  }
  const expectedCompiledAtlases = readCompiledAtlasAuthority(authorityPath);
  const localPath = (path: string): string => relative(dist, path).split("\\").join("/");

  const files = filesBelow(dist);
  const rooms: AssetAuditRoomV1[] = files
    .filter((path) => extname(path) === ".tmj")
    .map((path) => ({
      path: localPath(path).slice(0, -4),
      tmj: JSON.parse(readFileSync(path, "utf8")) as unknown,
    }));

  const targetToPack = new Map<string, string>();
  for (const room of rooms) {
    const map = room.tmj as { tilesets?: Array<{ image?: unknown; name?: unknown }> };
    for (const tileset of map.tilesets ?? []) {
      if (typeof tileset.image !== "string" || typeof tileset.name !== "string") continue;
      const imagePath = tileset.image.split(/[?#]/, 1)[0]!;
      const target = posix.normalize(posix.join(posix.dirname(room.path), imagePath));
      const prior = targetToPack.get(target);
      if (prior !== undefined && prior !== tileset.name) {
        throw new Error(`${target} is claimed by both ${prior} and ${tileset.name}`);
      }
      targetToPack.set(target, tileset.name);
    }
  }
  const authorityTargetToPack = new Map(
    expectedCompiledAtlases.map((atlas) => [atlas.relativeTargetPath, atlas.packName]),
  );

  const physicalArtifacts = files.filter(isPhysicalTilesetAtlasPath).map((path) => {
    const targetPath = localPath(path);
    const directory = posix.dirname(posix.dirname(targetPath));
    const fallback = posix.basename(targetPath, ".png");
    const relativeTarget = directory === "." ? targetPath : posix.relative(directory, targetPath);
    const bytes = readFileSync(path);
    const png = PNG.sync.read(bytes);
    return {
      directory,
      packName:
        targetToPack.get(targetPath) ?? authorityTargetToPack.get(relativeTarget) ?? fallback,
      targetPath,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.byteLength,
      pixelDimensions: { width: png.width, height: png.height },
    };
  });

  const report = buildAssetUsageAuditV1({
    expectedCompiledAtlases,
    rooms,
    physicalArtifacts,
  });

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
