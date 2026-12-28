import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export const WORLD_PROP_MANIFEST_SCHEMA = "asset-manifest@1" as const;
export const WORLD_PROP_ASSET_TYPE = "world_prop" as const;
export const WORLD_PROP_COLLECTION_NAME = "World Props" as const;
export const MAX_WORLD_PROP_MANIFEST_BYTES = 16 * 1024 * 1024;

const ITEM_DIGEST_DOMAIN = "dystopia/world-prop-source-spine/v1";
const MANIFEST_DIGEST_DOMAIN = "dystopia/world-prop-manifest-source/v1";
const SHA256 = /^[0-9a-f]{64}$/u;
const PREFAB_NAME = /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/u;
const NAMESPACE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const PRESENTATION_CATEGORY = /^mt-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
/** Under `assets`, the engine's or a game's. */
const ATLAS_PATH = /^(?:(?:games|themes)\/[a-z0-9]+(?:-[a-z0-9]+)*\/)?assets\//u;
const MAX_ATLAS_DIMENSION = 4_096;
const MAX_PROP_DIMENSION = 256;
const MAX_PROP_CELLS = 65_536;
const PROP_CLASSES = new Set<WorldPropClass>([
  "prop",
  "structure",
  "canopy",
  "vehicle",
  "drape",
  "wall-mount",
  "ground-decal",
  "flora",
]);
const SHARE_ALIKE_LICENSES = new Set([
  "CC-BY-SA-3.0",
  "CC-BY-SA-4.0",
  "GPL-2.0",
  "GPL-3.0",
  "LGPL-3.0",
]);

const MANIFEST_KEYS = [
  "schemaVersion",
  "assetType",
  "collectionName",
  "itemCount",
  "sourceDigest",
  "items",
] as const;
const ITEM_KEYS = [
  "manifestKey",
  "sourceDigest",
  "prefabName",
  "namespace",
  "displayName",
  "presentationCategory",
  "tags",
  "imagePath",
  "class",
  "sourceAtlas",
  "geometry",
  "collisionGrid",
  "electedLicense",
  "licenseShareAlike",
] as const;
const ATLAS_KEYS = ["path", "packName", "tileSize", "columns", "rows"] as const;
const GEOMETRY_KEYS = [
  "x",
  "y",
  "width",
  "height",
  "footprintRows",
  "overheadRows",
  "footprint",
] as const;
const FOOTPRINT_KEYS = ["x", "width"] as const;

export type WorldPropClass =
  "prop" | "structure" | "canopy" | "vehicle" | "drape" | "wall-mount" | "ground-decal" | "flora";

export interface WorldPropSourceAtlas {
  path: string;
  packName: string;
  tileSize: number;
  columns: number;
  rows: number;
}

export interface WorldPropGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  footprintRows: number;
  overheadRows: number;
  footprint: { x: number; width: number };
  /** The footprint rows from the top one down, "#" where it stands. Only for a slanted one. */
  solid?: string[];
}

export interface WorldPropManifestItem {
  manifestKey: string;
  sourceDigest: string;
  prefabName: string;
  namespace: string;
  displayName: string;
  presentationCategory: string;
  tags: string[];
  imagePath: string;
  class: WorldPropClass;
  sourceAtlas: WorldPropSourceAtlas;
  geometry: WorldPropGeometry;
  collisionGrid: number[][] | null;
  electedLicense: string;
  licenseShareAlike: boolean;
}

export interface WorldPropManifest {
  schemaVersion: typeof WORLD_PROP_MANIFEST_SCHEMA;
  assetType: typeof WORLD_PROP_ASSET_TYPE;
  collectionName: typeof WORLD_PROP_COLLECTION_NAME;
  itemCount: number;
  sourceDigest: string;
  items: WorldPropManifestItem[];
}

export type WorldPropManifestParseResult =
  { ok: true; manifest: WorldPropManifest } | { ok: false; issues: string[] };

export class WorldPropManifestError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid world-prop manifest: ${issues.join("; ")}`);
    this.name = "WorldPropManifestError";
    this.issues = issues;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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
    issues.push(`${path} must contain exactly: ${expected.join(", ")}`);
  }
}

function integer(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

function safeRelativePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").some((part) => part === "" || part === "." || part === "..")
  );
}

function assertUnicodeScalar(value: string, path: string): string {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) {
        throw new TypeError(`${path} contains an unpaired high surrogate`);
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError(`${path} contains an unpaired low surrogate`);
    }
  }
  return value.normalize("NFC");
}

/** Minimal consumer implementation of the producer's dystopia-cjson-v1 contract. */
function canonicalJson(value: unknown, path = "$"): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError(`${path} is not a safe integer`);
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (typeof value === "string") return JSON.stringify(assertUnicodeScalar(value, path));
  if (Array.isArray(value)) {
    return `[${value.map((entry, index) => canonicalJson(entry, `${path}[${index}]`)).join(",")}]`;
  }
  const object = record(value);
  if (!object) throw new TypeError(`${path} is outside the canonical JSON domain`);
  const entries = Object.keys(object).map((rawKey) => ({
    rawKey,
    key: assertUnicodeScalar(rawKey, `${path}[key]`),
  }));
  if (new Set(entries.map(({ key }) => key)).size !== entries.length) {
    throw new TypeError(`${path} contains duplicate NFC-normalized keys`);
  }
  entries.sort(({ key: left }, { key: right }) =>
    Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")),
  );
  return `{${entries
    .map(
      ({ rawKey, key }) =>
        `${JSON.stringify(key)}:${canonicalJson(object[rawKey], `${path}[${JSON.stringify(key)}]`)}`,
    )
    .join(",")}}`;
}

function canonicalDigest(domain: string, value: unknown): string {
  const payload = Buffer.from(canonicalJson(value), "utf8");
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(payload.byteLength));
  return createHash("sha256")
    .update(Buffer.from(domain, "utf8"))
    .update(Uint8Array.of(0))
    .update(length)
    .update(payload)
    .digest("hex");
}

function sourceProjection(item: WorldPropManifestItem) {
  return {
    manifestKey: item.manifestKey,
    prefabName: item.prefabName,
    namespace: item.namespace,
    imagePath: item.imagePath,
    class: item.class,
    sourceAtlas: item.sourceAtlas,
    geometry: item.geometry,
    collisionGrid: item.collisionGrid,
    electedLicense: item.electedLicense,
    licenseShareAlike: item.licenseShareAlike,
  };
}

function expectedCollisionGrid(geometry: WorldPropGeometry): number[][] | null {
  if (geometry.footprintRows === 0) return null;
  const { solid } = geometry;
  if (solid) {
    const top = geometry.height - geometry.footprintRows;
    return Array.from({ length: geometry.height }, (_, row) =>
      Array.from({ length: geometry.width }, (_, column) =>
        solid[row - top]?.[column] === "#" ? 1 : 0,
      ),
    );
  }
  return Array.from({ length: geometry.height }, (_, row) =>
    Array.from({ length: geometry.width }, (_, column) =>
      row >= geometry.height - geometry.footprintRows &&
      column >= geometry.footprint.x &&
      column < geometry.footprint.x + geometry.footprint.width
        ? 1
        : 0,
    ),
  );
}

function parseItem(value: unknown, index: number, issues: string[]): WorldPropManifestItem | null {
  const path = `items[${index}]`;
  const item = record(value);
  if (!item) {
    issues.push(`${path} must be an object`);
    return null;
  }
  exactKeys(item, ITEM_KEYS, path, issues);
  const atlas = record(item.sourceAtlas);
  const geometry = record(item.geometry);
  const footprint = record(geometry?.footprint);
  if (!atlas) issues.push(`${path}.sourceAtlas must be an object`);
  else exactKeys(atlas, ATLAS_KEYS, `${path}.sourceAtlas`, issues);
  if (!geometry) issues.push(`${path}.geometry must be an object`);
  else {
    const { solid, ...rest } = geometry;
    exactKeys(rest, GEOMETRY_KEYS, `${path}.geometry`, issues);
    if (
      solid !== undefined &&
      !(
        Array.isArray(solid) &&
        solid.length === geometry.footprintRows &&
        solid.every(
          (row) => typeof row === "string" && row.length === geometry.width && /^[#.]+$/u.test(row),
        )
      )
    ) {
      issues.push(`${path}.geometry.solid must have a row for each footprint row`);
    }
  }
  if (!footprint) issues.push(`${path}.geometry.footprint must be an object`);
  else exactKeys(footprint, FOOTPRINT_KEYS, `${path}.geometry.footprint`, issues);

  const prefabName = item.prefabName;
  const namespace = item.namespace;
  if (typeof prefabName !== "string" || !PREFAB_NAME.test(prefabName)) {
    issues.push(`${path}.prefabName is invalid`);
  }
  if (typeof namespace !== "string" || !NAMESPACE.test(namespace)) {
    issues.push(`${path}.namespace is invalid`);
  }
  if (item.manifestKey !== `mt:${String(namespace)}:${String(prefabName)}`) {
    issues.push(`${path}.manifestKey does not match namespace and prefabName`);
  }
  if (
    typeof item.displayName !== "string" ||
    !item.displayName.trim() ||
    item.displayName.length > 200
  ) {
    issues.push(`${path}.displayName is invalid`);
  }
  if (
    typeof item.presentationCategory !== "string" ||
    !PRESENTATION_CATEGORY.test(item.presentationCategory)
  ) {
    issues.push(`${path}.presentationCategory is invalid`);
  }
  if (
    !Array.isArray(item.tags) ||
    item.tags.length !== 1 ||
    item.tags[0] !== item.presentationCategory
  ) {
    issues.push(`${path}.tags must contain exactly presentationCategory`);
  }
  if (
    !safeRelativePath(item.imagePath) ||
    item.imagePath !== `props/${String(namespace)}/${String(prefabName)}.png`
  ) {
    issues.push(`${path}.imagePath is invalid`);
  }
  if (typeof item.class !== "string" || !PROP_CLASSES.has(item.class as WorldPropClass)) {
    issues.push(`${path}.class is invalid`);
  }

  if (atlas) {
    if (!safeRelativePath(atlas.path) || !ATLAS_PATH.test(atlas.path)) {
      issues.push(`${path}.sourceAtlas.path is invalid`);
    }
    if (typeof atlas.packName !== "string" || !atlas.packName.trim()) {
      issues.push(`${path}.sourceAtlas.packName is invalid`);
    }
    for (const field of ["tileSize", "columns", "rows"] as const) {
      if (!integer(atlas[field], 1)) issues.push(`${path}.sourceAtlas.${field} is invalid`);
    }
    if (
      (integer(atlas.columns, 1) && atlas.columns > MAX_ATLAS_DIMENSION) ||
      (integer(atlas.rows, 1) && atlas.rows > MAX_ATLAS_DIMENSION)
    ) {
      issues.push(`${path}.sourceAtlas dimensions exceed the safety limit`);
    }
  }
  if (geometry) {
    for (const field of ["x", "y", "footprintRows", "overheadRows"] as const) {
      if (!integer(geometry[field])) issues.push(`${path}.geometry.${field} is invalid`);
    }
    for (const field of ["width", "height"] as const) {
      if (!integer(geometry[field], 1)) issues.push(`${path}.geometry.${field} is invalid`);
    }
    if (
      (integer(geometry.width, 1) && geometry.width > MAX_PROP_DIMENSION) ||
      (integer(geometry.height, 1) && geometry.height > MAX_PROP_DIMENSION) ||
      (integer(geometry.width, 1) &&
        integer(geometry.height, 1) &&
        geometry.width * geometry.height > MAX_PROP_CELLS)
    ) {
      issues.push(`${path}.geometry dimensions exceed the safety limit`);
    }
    if (footprint) {
      if (!integer(footprint.x) || !integer(footprint.width, 1)) {
        issues.push(`${path}.geometry.footprint is invalid`);
      }
    }
  }

  const typed = item as unknown as WorldPropManifestItem;
  const safeDerivedGeometry =
    atlas !== null &&
    integer(atlas.tileSize, 1) &&
    integer(atlas.columns, 1) &&
    atlas.columns <= MAX_ATLAS_DIMENSION &&
    integer(atlas.rows, 1) &&
    atlas.rows <= MAX_ATLAS_DIMENSION &&
    geometry !== null &&
    integer(geometry.x) &&
    integer(geometry.y) &&
    integer(geometry.width, 1) &&
    geometry.width <= MAX_PROP_DIMENSION &&
    integer(geometry.height, 1) &&
    geometry.height <= MAX_PROP_DIMENSION &&
    geometry.width * geometry.height <= MAX_PROP_CELLS &&
    integer(geometry.footprintRows) &&
    integer(geometry.overheadRows) &&
    footprint !== null &&
    integer(footprint.x) &&
    integer(footprint.width, 1);
  if (safeDerivedGeometry) {
    if (typed.geometry.footprintRows > typed.geometry.height) {
      issues.push(`${path}.geometry.footprintRows exceeds height`);
    }
    if (typed.geometry.footprintRows + typed.geometry.overheadRows !== typed.geometry.height) {
      issues.push(`${path}.geometry vertical bands do not cover height`);
    }
    if (typed.geometry.footprint.x + typed.geometry.footprint.width > typed.geometry.width) {
      issues.push(`${path}.geometry.footprint exceeds width`);
    }
    if (
      typed.geometry.x + typed.geometry.width > typed.sourceAtlas.columns ||
      typed.geometry.y + typed.geometry.height > typed.sourceAtlas.rows
    ) {
      issues.push(`${path}.geometry exceeds sourceAtlas`);
    }
    try {
      if (
        canonicalJson(item.collisionGrid) !== canonicalJson(expectedCollisionGrid(typed.geometry))
      ) {
        issues.push(`${path}.collisionGrid does not match geometry`);
      }
    } catch {
      issues.push(`${path}.collisionGrid is invalid`);
    }
  }
  if (typeof item.electedLicense !== "string" || !item.electedLicense) {
    issues.push(`${path}.electedLicense is invalid`);
  }
  if (typeof item.licenseShareAlike !== "boolean") {
    issues.push(`${path}.licenseShareAlike is invalid`);
  } else if (
    typeof item.electedLicense === "string" &&
    SHARE_ALIKE_LICENSES.has(item.electedLicense) !== item.licenseShareAlike
  ) {
    issues.push(`${path}.licenseShareAlike disagrees with electedLicense`);
  }
  if (typeof item.sourceDigest !== "string" || !SHA256.test(item.sourceDigest)) {
    issues.push(`${path}.sourceDigest is invalid`);
  } else {
    try {
      if (canonicalDigest(ITEM_DIGEST_DOMAIN, sourceProjection(typed)) !== item.sourceDigest) {
        issues.push(`${path}.sourceDigest does not match source spine`);
      }
    } catch {
      issues.push(`${path}.sourceDigest could not be verified`);
    }
  }
  return typed;
}

export function parseWorldPropManifestDocument(value: unknown): WorldPropManifestParseResult {
  const manifest = record(value);
  if (!manifest) return { ok: false, issues: ["manifest must be an object"] };
  const issues: string[] = [];
  exactKeys(manifest, MANIFEST_KEYS, "manifest", issues);
  if (manifest.schemaVersion !== WORLD_PROP_MANIFEST_SCHEMA) {
    issues.push(`schemaVersion must be ${WORLD_PROP_MANIFEST_SCHEMA}`);
  }
  if (manifest.assetType !== WORLD_PROP_ASSET_TYPE) {
    issues.push(`assetType must be ${WORLD_PROP_ASSET_TYPE}`);
  }
  if (manifest.collectionName !== WORLD_PROP_COLLECTION_NAME) {
    issues.push(`collectionName must be exactly ${WORLD_PROP_COLLECTION_NAME}`);
  }
  if (!Array.isArray(manifest.items)) {
    issues.push("items must be an array");
    return { ok: false, issues };
  }
  if (!integer(manifest.itemCount) || manifest.itemCount !== manifest.items.length) {
    issues.push("itemCount must match items.length");
  }
  const items: WorldPropManifestItem[] = [];
  const seen = new Set<string>();
  for (const [index, valueItem] of manifest.items.entries()) {
    const item = parseItem(valueItem, index, issues);
    if (!item) continue;
    if (seen.has(item.manifestKey)) issues.push(`items[${index}].manifestKey is duplicated`);
    seen.add(item.manifestKey);
    items.push(item);
  }
  if (typeof manifest.sourceDigest !== "string" || !SHA256.test(manifest.sourceDigest)) {
    issues.push("sourceDigest is invalid");
  } else {
    try {
      const expected = canonicalDigest(
        MANIFEST_DIGEST_DOMAIN,
        items.map(({ manifestKey, sourceDigest }) => ({ manifestKey, sourceDigest })),
      );
      if (expected !== manifest.sourceDigest) {
        issues.push("sourceDigest does not match ordered item source digests");
      }
    } catch {
      issues.push("sourceDigest could not be verified");
    }
  }
  return issues.length > 0
    ? { ok: false, issues }
    : { ok: true, manifest: manifest as unknown as WorldPropManifest };
}

/** The engine's props with a game's beside them. */
export function withMoreWorldProps(
  engine: WorldPropManifest,
  game: WorldPropManifest,
): WorldPropManifest {
  const names = new Set(engine.items.map(({ prefabName }) => prefabName));
  const twice = game.items.filter(({ prefabName }) => names.has(prefabName));
  if (twice.length > 0) {
    throw new WorldPropManifestError([
      `the engine already has props called ${twice.map(({ prefabName }) => prefabName).join(", ")}`,
    ]);
  }
  const items = [...engine.items, ...game.items].sort((left, right) =>
    left.manifestKey < right.manifestKey ? -1 : 1,
  );
  const sourceDigest = canonicalDigest(
    MANIFEST_DIGEST_DOMAIN,
    items.map(({ manifestKey, sourceDigest: digest }) => ({ manifestKey, sourceDigest: digest })),
  );
  return { ...engine, itemCount: items.length, sourceDigest, items };
}

const DEFAULT_WORLD_PROP_MANIFEST = new URL(
  "../../../wa-maps/generated/prop-asset-manifest.json",
  import.meta.url,
);

export function loadWorldPropManifest(
  path: string | URL = process.env.MANYTOWNS_TEST_PROP_MANIFEST_PATH ?? DEFAULT_WORLD_PROP_MANIFEST,
): WorldPropManifest {
  const size = statSync(path).size;
  if (size > MAX_WORLD_PROP_MANIFEST_BYTES) {
    throw new WorldPropManifestError([
      `manifest exceeds ${MAX_WORLD_PROP_MANIFEST_BYTES} byte safety limit`,
    ]);
  }
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new WorldPropManifestError([
      error instanceof Error
        ? `manifest is not valid JSON: ${error.message}`
        : "manifest is not valid JSON",
    ]);
  }
  const parsed = parseWorldPropManifestDocument(document);
  if (!parsed.ok) throw new WorldPropManifestError(parsed.issues);
  return parsed.manifest;
}
