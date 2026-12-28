import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(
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

/** Read one process-owned value, falling back to the same repo-root file as Drizzle. */
export function environmentValue(name: string): string | undefined {
  return process.env[name] ?? readRootEnv()[name];
}

/** DATABASE_URL wins; otherwise derive from the repo-root .env the compose stack uses. */
export function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const env = readRootEnv();
  const password = env.PLATFORM_DB_PASSWORD;
  if (!password) {
    throw new Error(
      "No DATABASE_URL set and no PLATFORM_DB_PASSWORD in repo-root .env — run scripts/gen-env.sh first.",
    );
  }
  const port = env.PLATFORM_DB_PORT ?? "5433";
  return `postgres://platform:${encodeURIComponent(password)}@127.0.0.1:${port}/platform`;
}
