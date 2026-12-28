import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./env.ts";

/** Neutral generated input consumed by the API and world-release preparation. */
export const LPC_COLLECTION_MANIFEST_PATH = join(
  REPO_ROOT,
  "runtime-data",
  "world",
  "lpc-collection.json",
);

function pathEntry(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function assertRealDirectory(path: string, label: string): void {
  const entry = pathEntry(path);
  if (!entry?.isDirectory() || entry.isSymbolicLink() || realpathSync(path) !== path) {
    throw new Error(`${label} is not a real confined directory: ${path}`);
  }
}

/**
 * Create the exact neutral producer namespace one component at a time. Each
 * existing component must be a real directory at its lexical in-repository
 * path; ignored symlinks must never redirect roster deletion or generation.
 */
export function ensureLpcCollectionManifestBoundary(repoRoot = REPO_ROOT): string {
  assertRealDirectory(repoRoot, "repository root");
  const runtimeRoot = join(repoRoot, "runtime-data");
  if (!pathEntry(runtimeRoot)) mkdirSync(runtimeRoot, { mode: 0o700 });
  assertRealDirectory(runtimeRoot, "neutral runtime-data root");
  const worldRoot = join(runtimeRoot, "world");
  if (!pathEntry(worldRoot)) mkdirSync(worldRoot, { mode: 0o700 });
  assertRealDirectory(worldRoot, "neutral world runtime boundary");
  return join(worldRoot, "lpc-collection.json");
}
