#!/usr/bin/env tsx
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { SHIPPED_PACKS } from "../packs/shipped.ts";
import {
  buildRgbaDuplicateReportV1,
  type RgbaResourceV1,
} from "../src/asset-library/duplicates.ts";
import { WORLD_TILE_PX } from "../src/tile-size.ts";
import { readCompiledAtlasAuthority } from "./report-asset-usage.ts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stride = WORLD_TILE_PX + 2;

export function filesBelow(root: string): string[] {
  const rootEntry = lstatSync(root);
  if (rootEntry.isSymbolicLink()) {
    throw new Error(`duplicate audit refuses symbolic link ${root}`);
  }
  if (!rootEntry.isDirectory()) {
    throw new Error(`duplicate audit root is not a directory ${root}`);
  }
  const output: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`duplicate audit refuses symbolic link ${path}`);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) output.push(path);
    }
  };
  visit(root);
  return output.sort();
}

export function isCompiledTilesetAtlasPath(path: string): boolean {
  return basename(dirname(path)) === "tilesets";
}

function main(): void {
  const dist = resolve(process.argv[2] ?? join(packageRoot, "dist"));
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
  const authorityByPack = new Map(
    readCompiledAtlasAuthority(authorityPath).map((atlas) => [atlas.packName, atlas]),
  );
  const files = filesBelow(dist);
  const resources: RgbaResourceV1[] = [];
  const atlasInputs: Array<{
    packName: string;
    compiledSha256: string;
    tileCount: number;
    nonEmptyTileCount: number;
  }> = [];
  let transparentTilesSkipped = 0;

  for (const entry of SHIPPED_PACKS) {
    const filename = `${entry.pack.name}.png`;
    const authority = authorityByPack.get(entry.pack.name);
    if (!authority) throw new Error(`compiled-atlas authority contains no pack ${entry.pack.name}`);
    if (authority.relativeTargetPath !== `tilesets/${filename}`) {
      throw new Error(
        `compiled-atlas authority targets ${entry.pack.name} at ${authority.relativeTargetPath}, ` +
          `expected tilesets/${filename}`,
      );
    }
    const candidates = files.filter(
      (path) => basename(path) === filename && isCompiledTilesetAtlasPath(path),
    );
    if (candidates.length === 0) throw new Error(`dist contains no compiled atlas ${filename}`);
    const candidateBytes = candidates.map((path) => readFileSync(path));
    const digests = candidateBytes.map((bytes) => createHash("sha256").update(bytes).digest("hex"));
    if (new Set(digests).size !== 1) {
      throw new Error(`compiled atlas ${filename} differs across output directories`);
    }
    if (digests[0] !== authority.sha256) {
      throw new Error(
        `compiled atlas ${filename} digest mismatch: expected ${authority.sha256}, received ${digests[0]}`,
      );
    }
    if (candidateBytes[0]!.byteLength !== authority.byteLength) {
      throw new Error(
        `compiled atlas ${filename} byte length mismatch: expected ${authority.byteLength}, ` +
          `received ${candidateBytes[0]!.byteLength}`,
      );
    }
    const png = PNG.sync.read(candidateBytes[0]!);
    if (
      png.width !== authority.pixelDimensions.width ||
      png.height !== authority.pixelDimensions.height
    ) {
      throw new Error(
        `compiled atlas ${filename} authority dimension mismatch: expected ` +
          `${authority.pixelDimensions.width}x${authority.pixelDimensions.height}, ` +
          `received ${png.width}x${png.height}`,
      );
    }
    const rows = entry.pack.tileCount / entry.pack.columns;
    const expectedWidth = entry.pack.columns * stride;
    const expectedHeight = rows * stride;
    if (png.width !== expectedWidth || png.height !== expectedHeight) {
      throw new Error(
        `${filename} is ${png.width}x${png.height}, expected ${expectedWidth}x${expectedHeight}`,
      );
    }
    let nonEmptyTileCount = 0;
    for (let tileId = 0; tileId < entry.pack.tileCount; tileId += 1) {
      const column = tileId % entry.pack.columns;
      const row = Math.floor(tileId / entry.pack.columns);
      const rgba = new Uint8Array(WORLD_TILE_PX * WORLD_TILE_PX * 4);
      let hasVisiblePixel = false;
      for (let y = 0; y < WORLD_TILE_PX; y += 1) {
        for (let x = 0; x < WORLD_TILE_PX; x += 1) {
          const sourceOffset = ((row * stride + 1 + y) * png.width + column * stride + 1 + x) * 4;
          const targetOffset = (y * WORLD_TILE_PX + x) * 4;
          rgba.set(png.data.subarray(sourceOffset, sourceOffset + 4), targetOffset);
          if (png.data[sourceOffset + 3] !== 0) hasVisiblePixel = true;
        }
      }
      if (!hasVisiblePixel) {
        transparentTilesSkipped += 1;
        continue;
      }
      nonEmptyTileCount += 1;
      resources.push({
        id: `${entry.pack.name}/${tileId}`,
        width: WORLD_TILE_PX,
        height: WORLD_TILE_PX,
        rgba,
        // Transform equivalence is prohibited until a family contract opts in.
        allowedTransforms: ["identity"],
      });
    }
    atlasInputs.push({
      packName: entry.pack.name,
      compiledSha256: digests[0]!,
      tileCount: entry.pack.tileCount,
      nonEmptyTileCount,
    });
  }

  const duplicates = buildRgbaDuplicateReportV1(resources);
  process.stdout.write(
    `${JSON.stringify(
      {
        schemaVersion: "compiled-tile-duplicate-audit@1",
        worldTilePx: WORLD_TILE_PX,
        atlasInputs,
        comparedTileCount: resources.length,
        transparentTilesSkipped,
        exactOrNormalizedGroups: duplicates.groups,
        declaredSafeTransformPairs: duplicates.transformPairs,
      },
      null,
      2,
    )}\n`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
