import { relative, sep } from "node:path";
import { catalogEntry, folderForSourcePath } from "../../packs/catalog.ts";
import { PROP_DISPLAY_NAMES } from "../../packs/prop-display-names.ts";
import { ENGINE_PROP_PACKS, ENGINE_PROPS, PROP_SEMANTICS } from "../../packs/prop-prefabs.ts";
import type { ProcessedPack } from "../../packs/types.ts";
import type { LicenseId } from "../../packs/catalog/schema.ts";
import type { Prefab } from "../builder.ts";
import { REPO_ROOT } from "../env.ts";
import { gameLabel, gamePrefabs, gamePropPacks, gameProps } from "../game-props.ts";
import { canonicalJsonSha256, canonicalJsonString } from "../spec/canonical-json.ts";

export const WORLD_PROP_MANIFEST_SCHEMA = "asset-manifest@1" as const;
export const WORLD_PROP_ASSET_TYPE = "world_prop" as const;
export const WORLD_PROP_COLLECTION_NAME = "World Props" as const;

const SOURCE_DIGEST_DOMAIN = "dystopia/world-prop-source-spine/v1";
const MANIFEST_DIGEST_DOMAIN = "dystopia/world-prop-manifest-source/v1";
const PREFAB_NAME = /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/;
const NAMESPACE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRESENTATION_CATEGORY = /^mt-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Under `assets`, the engine's or a game's. */
const ATLAS_PATH = /^(?:(?:games|themes)\/[a-z0-9]+(?:-[a-z0-9]+)*\/)?assets\//;
const SHA256 = /^[0-9a-f]{64}$/;
const SEMANTIC_ROLE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const SHARE_ALIKE_LICENSES = new Set<LicenseId>([
  "CC-BY-SA-3.0",
  "CC-BY-SA-4.0",
  "GPL-2.0",
  "GPL-3.0",
  "LGPL-3.0",
]);

/**
 * Stable namespaces from the first 685-prop editor export. Existing WAM
 * `prefabRef.id` values carry these names, so changing one would orphan placed
 * entities even if the source sprite were otherwise unchanged.
 */
const LEGACY_PACK_NAMESPACES: Readonly<Record<string, string>> = {
  "props-trees": "trees-dead",
  "props-doors": "doors",
  "props-windows": "windows",
  "props-containers": "containers",
  "props-cars": "cars",
  "props-beach-desert": "beach-desert",
  "props-rocks": "rocks",
  "props-signposts": "signposts",
};

/** Initial presentation taxonomy copied exactly from the original Python exporter. */
const PACK_PRESENTATION_CATEGORY: Readonly<Record<string, string>> = {
  "props-trees": "mt-flora",
  "props-rocks": "mt-rocks",
  "props-beach-desert": "mt-desert",
  "props-containers": "mt-containers",
  "props-cars": "mt-vehicles",
  "props-doors": "mt-doors",
  "props-windows": "mt-windows",
  "props-signposts": "mt-signs",
};

const CLASS_PRESENTATION_CATEGORY: Readonly<Record<WorldPropClass, string>> = {
  flora: "mt-flora",
  vehicle: "mt-vehicles",
  "wall-mount": "mt-fixtures",
  "ground-decal": "mt-ground-decals",
  structure: "mt-structures",
  canopy: "mt-canopies",
  drape: "mt-drapes",
  prop: "mt-props",
};

const SUBDIVIDED_PACKS = new Set(["props-containers", "props-windows"]);
const SUBDIVISION_THRESHOLD = 8;

export type WorldPropClass = NonNullable<Prefab["class"]>;

export interface WorldPropSourceAtlasV1 {
  path: string;
  packName: string;
  tileSize: number;
  columns: number;
  rows: number;
}

export interface WorldPropGeometryV1 {
  /** Source-atlas tile coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
  footprintRows: number;
  overheadRows: number;
  footprint: {
    x: number;
    width: number;
  };
  /** The footprint rows from the top one down, "#" where it stands. Only for a slanted one. */
  solid?: readonly string[];
}

export interface WorldPropAssetManifestItemV1 {
  /** Exact prefab id persisted in WAM `prefabRef.id`. */
  manifestKey: string;
  /** Hash of immutable identity, image, geometry, class, and license facts. */
  sourceDigest: string;
  prefabName: string;
  namespace: string;
  displayName: string;
  presentationCategory: string;
  tags: string[];
  imagePath: string;
  class: WorldPropClass;
  sourceAtlas: WorldPropSourceAtlasV1;
  geometry: WorldPropGeometryV1;
  collisionGrid: number[][] | null;
  electedLicense: LicenseId;
  licenseShareAlike: boolean;
}

export interface WorldPropAssetManifestV1 {
  schemaVersion: typeof WORLD_PROP_MANIFEST_SCHEMA;
  assetType: typeof WORLD_PROP_ASSET_TYPE;
  collectionName: typeof WORLD_PROP_COLLECTION_NAME;
  itemCount: number;
  /** Hash of every ordered `(manifestKey, sourceDigest)` pair. */
  sourceDigest: string;
  items: WorldPropAssetManifestItemV1[];
}

type ManifestItemWithoutDigest = Omit<WorldPropAssetManifestItemV1, "sourceDigest">;

interface PackFacts {
  sourceAtlas: WorldPropSourceAtlasV1;
  namespace: string;
  electedLicense: LicenseId;
  licenseShareAlike: boolean;
}

function lexical(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function repositoryPath(absolutePath: string): string {
  return relative(REPO_ROOT, absolutePath).split(sep).join("/");
}

function packNamespace(packName: string): string {
  return LEGACY_PACK_NAMESPACES[packName] ??
    (packName.startsWith("props-") ? packName.slice("props-".length) : packName);
}

function leadingToken(prefabName: string): string {
  return prefabName.split("_", 1)[0]!;
}

function pluralizedCategory(token: string): string {
  const lower = token.toLowerCase();
  if (lower.endsWith("s")) return `mt-${lower}`;
  if (
    lower.endsWith("x") ||
    lower.endsWith("z") ||
    lower.endsWith("ch") ||
    lower.endsWith("sh")
  ) {
    return `mt-${lower}es`;
  }
  return `mt-${lower}s`;
}

/** Match Python `str.title()` for the ASCII prefab vocabulary. */
function humanizePrefabName(prefabName: string): string {
  let result = "";
  let wordStart = true;
  for (const character of prefabName.replace(/_+/gu, " ")) {
    if (/[A-Za-z]/u.test(character)) {
      result += wordStart ? character.toUpperCase() : character.toLowerCase();
      wordStart = false;
    } else {
      result += character;
      wordStart = true;
    }
  }
  return result.trim();
}

function collisionGrid(prefab: Prefab): number[][] | null {
  if (prefab.footprintRows <= 0) return null;
  const { solid } = prefab;
  if (solid) {
    const top = prefab.h - prefab.footprintRows;
    return Array.from({ length: prefab.h }, (_, row) =>
      Array.from({ length: prefab.w }, (_, column) =>
        solid[row - top]?.[column] === "#" ? 1 : 0,
      ),
    );
  }
  const footprint = prefab.footprint ?? { x: 0, w: prefab.w };
  return Array.from({ length: prefab.h }, (_, row) =>
    Array.from({ length: prefab.w }, (_, column) =>
      row >= Math.max(0, prefab.h - prefab.footprintRows) &&
      column >= footprint.x &&
      column < Math.min(prefab.w, footprint.x + footprint.w)
        ? 1
        : 0,
    ),
  );
}

function packFacts(packs: readonly ProcessedPack[]): Map<string, PackFacts> {
  const facts = new Map<string, PackFacts>();
  for (const { pack, source } of packs) {
    if (facts.has(pack.name)) {
      throw new Error(`World prop manifest: duplicate source pack ${pack.name}.`);
    }
    const folder = folderForSourcePath(source.image);
    const license = folder ? catalogEntry(folder) : undefined;
    if (!folder || !license) {
      throw new Error(`World prop manifest: ${pack.name} has no machine-readable catalog source.`);
    }
    if (!license.shippable || license.status !== "active-lpc" || !license.electedLicense) {
      throw new Error(
        `World prop manifest: ${pack.name} source assets/${folder} has no shippable elected license.`,
      );
    }
    if (!license.license.includes(license.electedLicense)) {
      throw new Error(
        `World prop manifest: ${pack.name} source assets/${folder} elects a license it does not offer.`,
      );
    }
    facts.set(pack.name, {
      sourceAtlas: {
        path: repositoryPath(source.image),
        packName: pack.name,
        tileSize: source.tileSize,
        columns: source.columns,
        rows: source.rows,
      },
      namespace: packNamespace(pack.name),
      electedLicense: license.electedLicense,
      licenseShareAlike: SHARE_ALIKE_LICENSES.has(license.electedLicense),
    });
  }
  return facts;
}

function subdividedCategories(props: Readonly<Record<string, Prefab>>): Map<string, string> {
  const result = new Map<string, string>();
  const namesByPack = new Map<string, string[]>();
  for (const [prefabName, prefab] of Object.entries(props)) {
    const names = namesByPack.get(prefab.pack) ?? [];
    names.push(prefabName);
    namesByPack.set(prefab.pack, names);
  }
  for (const packName of SUBDIVIDED_PACKS) {
    const names = namesByPack.get(packName) ?? [];
    const counts = new Map<string, number>();
    for (const name of names) {
      const token = leadingToken(name);
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    const fallback = PACK_PRESENTATION_CATEGORY[packName] ?? "mt-props";
    for (const name of names) {
      const token = leadingToken(name);
      result.set(
        name,
        (counts.get(token) ?? 0) >= SUBDIVISION_THRESHOLD
          ? pluralizedCategory(token)
          : fallback,
      );
    }
  }
  return result;
}

type PropRoles = Readonly<Record<string, { semanticRoles: readonly string[] }>>;

function presentationCategory(
  prefabName: string,
  prefab: Prefab,
  subdivisions: ReadonlyMap<string, string>,
  roles: PropRoles,
): string {
  const subdivided = subdivisions.get(prefabName);
  if (subdivided) return subdivided;
  const fallback =
    PACK_PRESENTATION_CATEGORY[prefab.pack] ??
    CLASS_PRESENTATION_CATEGORY[prefab.class ?? "prop"] ??
    "mt-props";
  const role = roles[prefabName]?.semanticRoles[0];
  if (role === undefined) return fallback;
  if (!SEMANTIC_ROLE.test(role)) {
    throw new Error(`World prop manifest: ${prefabName} has invalid primary semantic role ${role}.`);
  }
  return `mt-${role}`;
}

function sourceProjection(item: ManifestItemWithoutDigest | WorldPropAssetManifestItemV1) {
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

export function worldPropSourceDigest(
  item: ManifestItemWithoutDigest | WorldPropAssetManifestItemV1,
): string {
  return canonicalJsonSha256(SOURCE_DIGEST_DOMAIN, sourceProjection(item));
}

function manifestSourceDigest(items: readonly WorldPropAssetManifestItemV1[]): string {
  return canonicalJsonSha256(
    MANIFEST_DIGEST_DOMAIN,
    items.map(({ manifestKey, sourceDigest }) => ({ manifestKey, sourceDigest })),
  );
}

function isSafeRelativePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").some((part) => part === "" || part === "." || part === "..")
  );
}

function isInteger(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

function itemHealthIssues(value: unknown, index: number): string[] {
  const at = `items[${index}]`;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [`${at} must be an object`];
  }
  const item = value as Partial<WorldPropAssetManifestItemV1>;
  const issues: string[] = [];
  if (typeof item.prefabName !== "string" || !PREFAB_NAME.test(item.prefabName)) {
    issues.push(`${at}.prefabName is invalid`);
  }
  if (typeof item.namespace !== "string" || !NAMESPACE.test(item.namespace)) {
    issues.push(`${at}.namespace is invalid`);
  }
  const expectedKey = `mt:${item.namespace ?? ""}:${item.prefabName ?? ""}`;
  if (item.manifestKey !== expectedKey) issues.push(`${at}.manifestKey is not the stable id`);
  if (typeof item.displayName !== "string" || item.displayName.trim() === "") {
    issues.push(`${at}.displayName is empty`);
  }
  if (
    typeof item.presentationCategory !== "string" ||
    !PRESENTATION_CATEGORY.test(item.presentationCategory)
  ) {
    issues.push(`${at}.presentationCategory is invalid`);
  }
  if (
    !Array.isArray(item.tags) ||
    item.tags.length !== 1 ||
    item.tags[0] !== item.presentationCategory
  ) {
    issues.push(`${at}.tags must contain exactly the initial presentation category`);
  }
  const expectedImagePath = `props/${item.namespace ?? ""}/${item.prefabName ?? ""}.png`;
  if (!isSafeRelativePath(item.imagePath) || item.imagePath !== expectedImagePath) {
    issues.push(`${at}.imagePath is not the stable collection-relative path`);
  }
  if (!(item.class && Object.hasOwn(CLASS_PRESENTATION_CATEGORY, item.class))) {
    issues.push(`${at}.class is invalid`);
  }

  const atlas = item.sourceAtlas;
  if (!atlas || typeof atlas !== "object") {
    issues.push(`${at}.sourceAtlas is missing`);
  } else {
    if (!isSafeRelativePath(atlas.path) || !ATLAS_PATH.test(atlas.path)) {
      issues.push(`${at}.sourceAtlas.path is unsafe`);
    }
    if (typeof atlas.packName !== "string" || atlas.packName.length === 0) {
      issues.push(`${at}.sourceAtlas.packName is empty`);
    }
    for (const field of ["tileSize", "columns", "rows"] as const) {
      if (!isInteger(atlas[field], 1)) issues.push(`${at}.sourceAtlas.${field} is invalid`);
    }
  }

  const geometry = item.geometry;
  if (!geometry || typeof geometry !== "object") {
    issues.push(`${at}.geometry is missing`);
  } else {
    for (const field of ["x", "y", "footprintRows", "overheadRows"] as const) {
      if (!isInteger(geometry[field])) issues.push(`${at}.geometry.${field} is invalid`);
    }
    for (const field of ["width", "height"] as const) {
      if (!isInteger(geometry[field], 1)) issues.push(`${at}.geometry.${field} is invalid`);
    }
    if (
      !geometry.footprint ||
      !isInteger(geometry.footprint.x) ||
      !isInteger(geometry.footprint.width, 1)
    ) {
      issues.push(`${at}.geometry.footprint is invalid`);
    } else if (
      isInteger(geometry.width, 1) &&
      geometry.footprint.x + geometry.footprint.width > geometry.width
    ) {
      issues.push(`${at}.geometry.footprint exceeds the sprite width`);
    }
    if (isInteger(geometry.height, 1) && isInteger(geometry.footprintRows)) {
      if (geometry.footprintRows > geometry.height) {
        issues.push(`${at}.geometry.footprintRows exceeds the sprite height`);
      }
      if (
        isInteger(geometry.overheadRows) &&
        geometry.footprintRows + geometry.overheadRows !== geometry.height
      ) {
        issues.push(`${at}.geometry vertical bands do not cover the sprite height`);
      }
    }
    if (
      atlas &&
      isInteger(atlas.columns, 1) &&
      isInteger(atlas.rows, 1) &&
      isInteger(geometry.x) &&
      isInteger(geometry.y) &&
      isInteger(geometry.width, 1) &&
      isInteger(geometry.height, 1) &&
      (geometry.x + geometry.width > atlas.columns || geometry.y + geometry.height > atlas.rows)
    ) {
      issues.push(`${at}.geometry source rectangle exceeds the atlas`);
    }
  }

  if (geometry && typeof geometry === "object") {
    const expectedGrid =
      isInteger(geometry.width, 1) &&
      isInteger(geometry.height, 1) &&
      isInteger(geometry.footprintRows) &&
      geometry.footprint &&
      isInteger(geometry.footprint.x) &&
      isInteger(geometry.footprint.width, 1)
        ? collisionGrid({
            pack: item.sourceAtlas?.packName ?? "invalid",
            x: geometry.x,
            y: geometry.y,
            w: geometry.width,
            h: geometry.height,
            footprintRows: geometry.footprintRows,
            overheadRows: geometry.overheadRows,
            footprint: { x: geometry.footprint.x, w: geometry.footprint.width },
            ...(geometry.solid ? { solid: geometry.solid } : {}),
            class: item.class,
          })
        : undefined;
    if (expectedGrid !== undefined) {
      try {
        if (canonicalJsonString(item.collisionGrid) !== canonicalJsonString(expectedGrid)) {
          issues.push(`${at}.collisionGrid does not match the immutable footprint`);
        }
      } catch {
        issues.push(`${at}.collisionGrid is invalid`);
      }
    }
  }

  if (typeof item.electedLicense !== "string" || item.electedLicense.length === 0) {
    issues.push(`${at}.electedLicense is missing`);
  }
  if (typeof item.licenseShareAlike !== "boolean") {
    issues.push(`${at}.licenseShareAlike is missing`);
  } else if (
    typeof item.electedLicense === "string" &&
    SHARE_ALIKE_LICENSES.has(item.electedLicense as LicenseId) !== item.licenseShareAlike
  ) {
    issues.push(`${at}.licenseShareAlike disagrees with the elected license`);
  }
  if (typeof item.sourceDigest !== "string" || !SHA256.test(item.sourceDigest)) {
    issues.push(`${at}.sourceDigest is invalid`);
  } else {
    try {
      if (worldPropSourceDigest(item as WorldPropAssetManifestItemV1) !== item.sourceDigest) {
        issues.push(`${at}.sourceDigest does not match the immutable source spine`);
      }
    } catch {
      issues.push(`${at}.sourceDigest could not be verified`);
    }
  }
  return issues;
}

/**
 * Structural health gate shared by generation tests and the future API loader.
 * It deliberately checks source facts without opening ignored/licensed PNGs.
 */
export function worldPropManifestHealthIssues(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return ["manifest must be an object"];
  }
  const manifest = value as Partial<WorldPropAssetManifestV1>;
  const issues: string[] = [];
  if (manifest.schemaVersion !== WORLD_PROP_MANIFEST_SCHEMA) {
    issues.push(`schemaVersion must be ${WORLD_PROP_MANIFEST_SCHEMA}`);
  }
  if (manifest.assetType !== WORLD_PROP_ASSET_TYPE) {
    issues.push(`assetType must be ${WORLD_PROP_ASSET_TYPE}`);
  }
  if (manifest.collectionName !== WORLD_PROP_COLLECTION_NAME) {
    issues.push(`collectionName must be ${WORLD_PROP_COLLECTION_NAME}`);
  }
  if (!Array.isArray(manifest.items)) {
    issues.push("items must be an array");
    return issues;
  }
  if (manifest.itemCount !== manifest.items.length) {
    issues.push("itemCount does not match items.length");
  }
  const seen = new Set<string>();
  for (const [index, item] of manifest.items.entries()) {
    issues.push(...itemHealthIssues(item, index));
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const key = (item as Partial<WorldPropAssetManifestItemV1>).manifestKey;
      if (typeof key === "string") {
        if (seen.has(key)) issues.push(`items[${index}].manifestKey is duplicated`);
        seen.add(key);
      }
    }
  }
  if (typeof manifest.sourceDigest !== "string" || !SHA256.test(manifest.sourceDigest)) {
    issues.push("sourceDigest is invalid");
  } else {
    try {
      const expected = manifestSourceDigest(manifest.items as WorldPropAssetManifestItemV1[]);
      if (expected !== manifest.sourceDigest) {
        issues.push("sourceDigest does not match the ordered item source digests");
      }
    } catch {
      issues.push("sourceDigest could not be verified");
    }
  }
  return issues;
}

export function assertWorldPropManifestHealthy(
  value: unknown,
): asserts value is WorldPropAssetManifestV1 {
  const issues = worldPropManifestHealthIssues(value);
  if (issues.length > 0) {
    throw new Error(`World prop manifest is unhealthy:\n- ${issues.join("\n- ")}`);
  }
}

/** The engine's complete manifest, whatever game is in. Reads no licensed image bytes. */
export const buildWorldPropAssetManifest = (): WorldPropAssetManifestV1 =>
  manifestOf(ENGINE_PROPS, ENGINE_PROP_PACKS, PROP_SEMANTICS);

/** The manifest of the game's own props, or of its setting's, once they are put in (setGameProps). */
export function buildGamePropAssetManifest(layer = gameProps()): WorldPropAssetManifestV1 {
  const roles: PropRoles = Object.assign({}, ...(layer?.sheets ?? []).map(({ prefabs }) => prefabs));
  const own = Object.entries(gamePrefabs()).filter(([name]) => Object.hasOwn(roles, name));
  return manifestOf(Object.fromEntries(own), gamePropPacks(), roles);
}

/** One manifest of both sets. */
export function withGameManifest(
  engine: WorldPropAssetManifestV1,
  game: WorldPropAssetManifestV1,
): WorldPropAssetManifestV1 {
  const items = [...engine.items, ...game.items].sort((left, right) =>
    lexical(left.manifestKey, right.manifestKey),
  );
  const both = {
    ...engine,
    itemCount: items.length,
    sourceDigest: manifestSourceDigest(items),
    items,
  };
  assertWorldPropManifestHealthy(both);
  return both;
}

function manifestOf(
  props: Readonly<Record<string, Prefab>>,
  propPacks: readonly ProcessedPack[],
  roles: PropRoles,
): WorldPropAssetManifestV1 {
  const packs = packFacts(propPacks);
  const subdivisions = subdividedCategories(props);
  const items = Object.entries(props).map(([prefabName, prefab]) => {
    const pack = packs.get(prefab.pack);
    if (!pack) {
      throw new Error(`World prop manifest: ${prefabName} references unknown pack ${prefab.pack}.`);
    }
    const category = presentationCategory(prefabName, prefab, subdivisions, roles);
    const footprint = prefab.footprint ?? { x: 0, w: prefab.w };
    const item: ManifestItemWithoutDigest = {
      manifestKey: `mt:${pack.namespace}:${prefabName}`,
      prefabName,
      namespace: pack.namespace,
      displayName:
        gameLabel(prefabName) ??
        PROP_DISPLAY_NAMES[prefabName] ??
        humanizePrefabName(prefabName),
      presentationCategory: category,
      tags: [category],
      imagePath: `props/${pack.namespace}/${prefabName}.png`,
      class: prefab.class ?? "prop",
      sourceAtlas: { ...pack.sourceAtlas },
      geometry: {
        x: prefab.x,
        y: prefab.y,
        width: prefab.w,
        height: prefab.h,
        footprintRows: prefab.footprintRows,
        overheadRows: prefab.overheadRows ?? prefab.h - prefab.footprintRows,
        footprint: { x: footprint.x, width: footprint.w },
        ...(prefab.solid ? { solid: [...prefab.solid] } : {}),
      },
      collisionGrid: collisionGrid(prefab),
      electedLicense: pack.electedLicense,
      licenseShareAlike: pack.licenseShareAlike,
    };
    return { ...item, sourceDigest: worldPropSourceDigest(item) };
  });
  // Source identity order must not depend on staff-editable presentation seed
  // values. The Python collection projection independently restores its
  // historical category/name/id order.
  items.sort((left, right) => lexical(left.manifestKey, right.manifestKey));
  const manifest: WorldPropAssetManifestV1 = {
    schemaVersion: WORLD_PROP_MANIFEST_SCHEMA,
    assetType: WORLD_PROP_ASSET_TYPE,
    collectionName: WORLD_PROP_COLLECTION_NAME,
    itemCount: items.length,
    sourceDigest: manifestSourceDigest(items),
    items,
  };
  assertWorldPropManifestHealthy(manifest);
  return manifest;
}
