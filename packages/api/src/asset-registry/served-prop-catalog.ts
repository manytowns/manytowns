import type {
  PropAssetDriftEntry,
  PropAssetServedCatalogStatus,
} from "../routes/manager/prop-assets.ts";
import { type WorldPropManifest, type WorldPropManifestItem } from "./prop-manifest.ts";

export const MAX_SERVED_PROP_CATALOG_BYTES = 16 * 1024 * 1024;

const TOP_LEVEL_KEYS = ["collectionName", "tags", "version", "collection"] as const;
const ENTRY_KEYS = ["id", "name", "tags", "imagePath", "direction", "color"] as const;
const ENTRY_KEYS_WITH_COLLISION = [...ENTRY_KEYS, "collisionGrid"] as const;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const MAX_ITEMS = 10_000;
const MAX_ISSUES = 50;
const MAX_DRIFT_DETAILS = 200;

export interface ServedWorldPropCatalogEntry {
  id: string;
  name: string;
  tags: string[];
  imagePath: string;
  direction: string;
  color: string;
  collisionGrid?: number[][];
}

export interface ServedWorldPropCatalog {
  collectionName: string;
  tags: string[];
  version: string;
  collection: ServedWorldPropCatalogEntry[];
}

export type ServedWorldPropCatalogParseResult =
  { ok: true; catalog: ServedWorldPropCatalog } | { ok: false; issues: string[] };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function issue(issues: string[], message: string): void {
  if (issues.length < MAX_ISSUES) issues.push(message);
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  path: string,
  issues: string[],
): void {
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  if (actual.length !== required.length || actual.some((key, index) => key !== required[index])) {
    issue(issues, `${path} must contain exactly: ${expected.join(", ")}`);
  }
}

function boundedText(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= maximum && !CONTROL.test(value)
  );
}

function safeRelativePath(value: unknown): value is string {
  return (
    boundedText(value, 1_024) &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").some((part) => part === "" || part === "." || part === "..")
  );
}

function stringArray(
  value: unknown,
  path: string,
  issues: string[],
  maximumItems: number,
  maximumLength: number,
): string[] | null {
  if (!Array.isArray(value) || value.length > maximumItems) {
    issue(issues, `${path} must be an array with at most ${maximumItems} entries`);
    return null;
  }
  if (value.some((entry) => !boundedText(entry, maximumLength))) {
    issue(issues, `${path} entries must be bounded non-control strings`);
    return null;
  }
  return [...(value as string[])];
}

function collisionGrid(value: unknown, path: string, issues: string[]): number[][] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 256) {
    issue(issues, `${path} must have between 1 and 256 rows`);
    return null;
  }
  let width: number | null = null;
  const parsed: number[][] = [];
  for (let rowIndex = 0; rowIndex < value.length; rowIndex += 1) {
    const row = value[rowIndex];
    if (!Array.isArray(row) || row.length < 1 || row.length > 256) {
      issue(issues, `${path}[${rowIndex}] must have between 1 and 256 cells`);
      return null;
    }
    if (width !== null && row.length !== width) {
      issue(issues, `${path} must be rectangular`);
      return null;
    }
    if (row.some((cell) => cell !== 0 && cell !== 1)) {
      issue(issues, `${path}[${rowIndex}] must contain only 0 or 1`);
      return null;
    }
    width = row.length;
    parsed.push([...(row as number[])]);
  }
  return parsed;
}

/** Strictly parse the untrusted collection document served by map-storage. */
export function parseServedWorldPropCatalog(value: unknown): ServedWorldPropCatalogParseResult {
  const issues: string[] = [];
  const root = record(value);
  if (!root) return { ok: false, issues: ["catalog must be an object"] };
  exactKeys(root, TOP_LEVEL_KEYS, "catalog", issues);

  if (!boundedText(root.collectionName, 200)) {
    issue(issues, "catalog.collectionName must be a bounded non-control string");
  }
  const tags = stringArray(root.tags, "catalog.tags", issues, 32, 64);
  if (!boundedText(root.version, 32)) {
    issue(issues, "catalog.version must be a bounded non-control string");
  }
  if (!Array.isArray(root.collection) || root.collection.length > MAX_ITEMS) {
    issue(issues, `catalog.collection must be an array with at most ${MAX_ITEMS} entries`);
    return { ok: false, issues };
  }

  const entries: ServedWorldPropCatalogEntry[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < root.collection.length; index += 1) {
    const path = `catalog.collection[${index}]`;
    const raw = record(root.collection[index]);
    if (!raw) {
      issue(issues, `${path} must be an object`);
      continue;
    }
    const hasCollision = Object.hasOwn(raw, "collisionGrid");
    exactKeys(raw, hasCollision ? ENTRY_KEYS_WITH_COLLISION : ENTRY_KEYS, path, issues);
    const rawId = raw.id;
    if (!boundedText(rawId, 300)) {
      issue(issues, `${path}.id is invalid`);
    } else if (ids.has(rawId)) {
      issue(issues, `${path}.id duplicates ${rawId}`);
    } else {
      ids.add(rawId);
    }
    if (!boundedText(raw.name, 300)) issue(issues, `${path}.name is invalid`);
    const entryTags = stringArray(raw.tags, `${path}.tags`, issues, 32, 64);
    if (!safeRelativePath(raw.imagePath)) issue(issues, `${path}.imagePath is invalid`);
    if (!boundedText(raw.direction, 32)) issue(issues, `${path}.direction is invalid`);
    if (!boundedText(raw.color, 64)) issue(issues, `${path}.color is invalid`);
    const parsedCollision = hasCollision
      ? collisionGrid(raw.collisionGrid, `${path}.collisionGrid`, issues)
      : undefined;
    if (
      typeof raw.id !== "string" ||
      typeof raw.name !== "string" ||
      !entryTags ||
      typeof raw.imagePath !== "string" ||
      typeof raw.direction !== "string" ||
      typeof raw.color !== "string" ||
      (hasCollision && !parsedCollision)
    ) {
      continue;
    }
    entries.push({
      id: raw.id,
      name: raw.name,
      tags: entryTags,
      imagePath: raw.imagePath,
      direction: raw.direction,
      color: raw.color,
      ...(parsedCollision ? { collisionGrid: parsedCollision } : {}),
    });
  }

  if (
    issues.length ||
    !tags ||
    typeof root.collectionName !== "string" ||
    typeof root.version !== "string"
  ) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    catalog: {
      collectionName: root.collectionName,
      tags,
      version: root.version,
      collection: entries,
    },
  };
}

function lexical(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function expectedEntry(item: WorldPropManifestItem): ServedWorldPropCatalogEntry {
  return {
    id: item.manifestKey,
    name: item.displayName,
    tags: [...item.tags],
    imagePath: item.imagePath,
    direction: "Down",
    color: "default",
    ...(item.collisionGrid ? { collisionGrid: item.collisionGrid.map((row) => [...row]) } : {}),
  };
}

/** The list as a release makes it (packages/wa-maps/tools/emit-entity-collection.py). */
export function servedPropCatalogOf(
  manifest: Pick<WorldPropManifest, "collectionName" | "items">,
): ServedWorldPropCatalog {
  return {
    collectionName: manifest.collectionName,
    tags: [],
    version: "1",
    collection: manifest.items
      .map(expectedEntry)
      .sort(
        (left, right) =>
          lexical(left.tags[0] ?? "", right.tags[0] ?? "") ||
          lexical(left.name, right.name) ||
          lexical(left.id, right.id),
      ),
  };
}

function equalJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Compare every compiler-owned field and the deterministic collection order. `formerName` is what
 * the game's list was called before (MapRules.formerPropCollection), and is as good.
 */
export function compareServedWorldPropCatalog(
  manifest: WorldPropManifest,
  catalog: ServedWorldPropCatalog,
  formerName?: string,
): PropAssetServedCatalogStatus {
  const drift: PropAssetDriftEntry[] = [];
  let differenceCount = 0;
  const addDrift = (entry: PropAssetDriftEntry): void => {
    differenceCount += 1;
    if (drift.length < MAX_DRIFT_DETAILS) drift.push(entry);
  };
  if (catalog.collectionName !== manifest.collectionName && catalog.collectionName !== formerName) {
    addDrift({
      manifestKey: "(catalog)",
      detail: `collectionName is ${JSON.stringify(catalog.collectionName)}, expected ${JSON.stringify(manifest.collectionName)}`,
    });
  }
  if (catalog.version !== "1") {
    addDrift({
      manifestKey: "(catalog)",
      detail: `version is ${JSON.stringify(catalog.version)}, expected \"1\"`,
    });
  }
  if (!equalJson(catalog.tags, [])) {
    addDrift({
      manifestKey: "(catalog)",
      detail: "top-level tags differ from the compiler projection",
    });
  }

  const { collection: expected } = servedPropCatalogOf(manifest);
  const expectedById = new Map(expected.map((entry) => [entry.id, entry]));
  const actualById = new Map(catalog.collection.map((entry) => [entry.id, entry]));

  for (const entry of expected) {
    const actual = actualById.get(entry.id);
    if (!actual) {
      addDrift({ manifestKey: entry.id, detail: "missing from the served catalog" });
      continue;
    }
    const changed = (
      ["name", "tags", "imagePath", "direction", "color", "collisionGrid"] as const
    ).filter((field) => !equalJson(actual[field], entry[field]));
    if (changed.length) {
      addDrift({
        manifestKey: entry.id,
        detail: `served ${changed.join(", ")} differ${changed.length === 1 ? "s" : ""} from the compiler projection`,
      });
    }
  }
  for (const entry of catalog.collection) {
    if (!expectedById.has(entry.id)) {
      addDrift({ manifestKey: entry.id, detail: "unexpected identity in the served catalog" });
    }
  }
  if (
    !equalJson(
      catalog.collection.map((entry) => entry.id),
      expected.map((entry) => entry.id),
    )
  ) {
    addDrift({
      manifestKey: "(catalog order)",
      detail: "served ordering differs from the compiler projection",
    });
  }

  return {
    state: differenceCount ? "stale" : "current",
    expectedItemCount: manifest.itemCount,
    itemCount: catalog.collection.length,
    differenceCount,
    detail: differenceCount
      ? `${differenceCount} served-catalog difference${differenceCount === 1 ? "" : "s"}${differenceCount > drift.length ? `; first ${drift.length} shown` : ""}`
      : undefined,
    drift,
  };
}

/** Decode a response without allowing a lying/missing Content-Length to bypass the cap. */
export async function readBoundedServedCatalogJson(response: Response): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (declared && (!/^\d+$/u.test(declared) || Number(declared) > MAX_SERVED_PROP_CATALOG_BYTES)) {
    throw new Error(`response exceeds ${MAX_SERVED_PROP_CATALOG_BYTES} bytes`);
  }
  if (!response.body) throw new Error("response body is missing");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MAX_SERVED_PROP_CATALOG_BYTES) {
        await reader.cancel();
        throw new Error(`response exceeds ${MAX_SERVED_PROP_CATALOG_BYTES} bytes`);
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return JSON.parse(text) as unknown;
}
