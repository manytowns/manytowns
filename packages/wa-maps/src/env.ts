import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

export function readRootEnv(): Record<string, string> {
  try {
    const entries = readFileSync(join(REPO_ROOT, ".env"), "utf8")
      .split("\n")
      .filter(
        (line) =>
          line.trim() &&
          !line.trimStart().startsWith("#") &&
          line.includes("="),
      )
      .map((line) => {
        const eq = line.indexOf("=");
        return [line.slice(0, eq).trim(), line.slice(eq + 1).trim()] as const;
      });
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

/**
 * Headers for map-storage's list of every map it serves. The list names rooms that
 * players are not told about, so it needs the token that uploads use.
 */
export function servedMapListHeaders(): Record<string, string> {
  const token =
    process.env.MAP_STORAGE_AUTHENTICATION_TOKEN ?? readRootEnv().MAP_STORAGE_AUTHENTICATION_TOKEN;
  return {
    "Cache-Control": "no-cache",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}
