import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { WorldPropManifest } from "./prop-manifest.ts";

export const PROP_PRESENTATION_TAXONOMY_SCHEMA = "prop-presentation-taxonomy@1" as const;
export const MAX_PROP_PRESENTATION_TAXONOMY_BYTES = 8 * 1024 * 1024;

const SHA256 = /^[0-9a-f]{64}$/u;
const MANIFEST_KEY = /^mt:[a-z0-9]+(?:-[a-z0-9]+)*:[A-Z0-9]+(?:_[A-Z0-9]+)*$/u;
const CATEGORY_ID = /^mt-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const RULE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)*$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const ASSIGNMENT_DIGEST_DOMAIN = "dystopia/world-prop-presentation-assignment/v1";

const TAXONOMY_KEYS = [
  "schemaVersion",
  "taxonomyRevision",
  "manifestSourceDigest",
  "classificationInputDigest",
  "assignmentDigest",
  "itemCount",
  "categories",
  "items",
] as const;
const CATEGORY_KEYS = ["id", "label", "order", "description"] as const;
const ITEM_KEYS = [
  "manifestKey",
  "sourceDigest",
  "semanticInputDigest",
  "presentationCategory",
  "tags",
  "ruleId",
] as const;

export interface PropPresentationCategory {
  id: string;
  label: string;
  order: number;
  description: string;
}

export interface PropPresentationTaxonomyItem {
  manifestKey: string;
  sourceDigest: string;
  semanticInputDigest: string;
  presentationCategory: string;
  tags: string[];
  ruleId: string;
}

export interface PropPresentationTaxonomy {
  schemaVersion: typeof PROP_PRESENTATION_TAXONOMY_SCHEMA;
  taxonomyRevision: number;
  manifestSourceDigest: string;
  classificationInputDigest: string;
  assignmentDigest: string;
  itemCount: number;
  categories: PropPresentationCategory[];
  items: PropPresentationTaxonomyItem[];
}

export type PropPresentationTaxonomyParseResult =
  { ok: true; taxonomy: PropPresentationTaxonomy } | { ok: false; issues: string[] };

export class PropPresentationTaxonomyError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid prop presentation taxonomy: ${issues.join("; ")}`);
    this.name = "PropPresentationTaxonomyError";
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

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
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
  if (value.normalize("NFC") !== value) {
    throw new TypeError(`${path} is not NFC-normalized`);
  }
  return value;
}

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
  entries.sort(({ key: left }, { key: right }) => compareUtf8(left, right));
  return `{${entries
    .map(
      ({ rawKey, key }) =>
        `${JSON.stringify(key)}:${canonicalJson(object[rawKey], `${path}[${JSON.stringify(key)}]`)}`,
    )
    .join(",")}}`;
}

function assignmentDigest(value: unknown): string {
  const payload = Buffer.from(canonicalJson(value), "utf8");
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(payload.byteLength));
  return createHash("sha256")
    .update(Buffer.from(ASSIGNMENT_DIGEST_DOMAIN, "utf8"))
    .update(Uint8Array.of(0))
    .update(length)
    .update(payload)
    .digest("hex");
}

function boundedText(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= maximum &&
    !CONTROL.test(value)
  );
}

function parseCategory(
  value: unknown,
  index: number,
  issues: string[],
): PropPresentationCategory | null {
  const path = `categories[${index}]`;
  const category = record(value);
  if (!category) {
    issues.push(`${path} must be an object`);
    return null;
  }
  exactKeys(category, CATEGORY_KEYS, path, issues);
  const idInvalid =
    typeof category.id !== "string" || category.id.length > 64 || !CATEGORY_ID.test(category.id);
  if (idInvalid) {
    issues.push(`${path}.id must be a lowercase mt-* slug no longer than 64 characters`);
  }
  const labelValid = boundedText(category.label, 100);
  if (!labelValid) {
    issues.push(`${path}.label must be trimmed text no longer than 100 characters`);
  }
  const orderValid = positiveInteger(category.order);
  if (!orderValid) {
    issues.push(`${path}.order must be a positive safe integer`);
  }
  const descriptionValid = boundedText(category.description, 240);
  if (!descriptionValid) {
    issues.push(`${path}.description must be trimmed text no longer than 240 characters`);
  }
  return !idInvalid && labelValid && orderValid && descriptionValid
    ? (category as unknown as PropPresentationCategory)
    : null;
}

function parseItem(
  value: unknown,
  index: number,
  issues: string[],
): PropPresentationTaxonomyItem | null {
  const path = `items[${index}]`;
  const item = record(value);
  if (!item) {
    issues.push(`${path} must be an object`);
    return null;
  }
  exactKeys(item, ITEM_KEYS, path, issues);
  const manifestKeyInvalid =
    typeof item.manifestKey !== "string" ||
    item.manifestKey.length > 200 ||
    !MANIFEST_KEY.test(item.manifestKey);
  if (manifestKeyInvalid) {
    issues.push(`${path}.manifestKey is invalid`);
  }
  let digestsValid = true;
  for (const field of ["sourceDigest", "semanticInputDigest"] as const) {
    if (typeof item[field] !== "string" || !SHA256.test(item[field])) {
      issues.push(`${path}.${field} must be a lowercase SHA-256 digest`);
      digestsValid = false;
    }
  }
  const categoryInvalid =
    typeof item.presentationCategory !== "string" ||
    item.presentationCategory.length > 64 ||
    !CATEGORY_ID.test(item.presentationCategory);
  if (categoryInvalid) {
    issues.push(`${path}.presentationCategory is invalid`);
  }
  const tags = item.tags;
  let tagsValid = true;
  if (
    !Array.isArray(tags) ||
    tags.length > 32 ||
    !tags.every((tag) => typeof tag === "string" && tag.length <= 64 && TAG.test(tag))
  ) {
    issues.push(`${path}.tags must contain at most 32 lowercase hyphenated slugs`);
    tagsValid = false;
  } else if (new Set(tags).size !== tags.length) {
    issues.push(`${path}.tags must be unique`);
    tagsValid = false;
  } else {
    if (tags.some((tag) => tag === item.presentationCategory)) {
      issues.push(`${path}.tags must not repeat presentationCategory`);
      tagsValid = false;
    }
    if (tags.some((tag, tagIndex) => tagIndex > 0 && compareUtf8(tags[tagIndex - 1], tag) >= 0)) {
      issues.push(`${path}.tags must be strictly sorted by unsigned UTF-8 bytes`);
      tagsValid = false;
    }
  }
  const ruleValid =
    typeof item.ruleId === "string" && item.ruleId.length <= 200 && RULE_ID.test(item.ruleId);
  if (!ruleValid) {
    issues.push(`${path}.ruleId is invalid`);
  }
  return !manifestKeyInvalid && digestsValid && !categoryInvalid && tagsValid && ruleValid
    ? (item as unknown as PropPresentationTaxonomyItem)
    : null;
}

export function parsePropPresentationTaxonomyDocument(
  value: unknown,
  manifest: WorldPropManifest,
): PropPresentationTaxonomyParseResult {
  const document = record(value);
  if (!document) return { ok: false, issues: ["taxonomy must be an object"] };
  const issues: string[] = [];
  exactKeys(document, TAXONOMY_KEYS, "taxonomy", issues);
  if (document.schemaVersion !== PROP_PRESENTATION_TAXONOMY_SCHEMA) {
    issues.push(`schemaVersion must be ${PROP_PRESENTATION_TAXONOMY_SCHEMA}`);
  }
  if (!positiveInteger(document.taxonomyRevision)) {
    issues.push("taxonomyRevision must be a positive safe integer");
  }
  for (const field of [
    "manifestSourceDigest",
    "classificationInputDigest",
    "assignmentDigest",
  ] as const) {
    if (typeof document[field] !== "string" || !SHA256.test(document[field])) {
      issues.push(`${field} must be a lowercase SHA-256 digest`);
    }
  }
  if (document.manifestSourceDigest !== manifest.sourceDigest) {
    issues.push("manifestSourceDigest must match the loaded world-prop manifest");
  }
  if (!Array.isArray(document.categories) || document.categories.length === 0) {
    issues.push("categories must be a nonempty array");
    return { ok: false, issues };
  }
  if (!Array.isArray(document.items)) {
    issues.push("items must be an array");
    return { ok: false, issues };
  }
  if (
    !Number.isSafeInteger(document.itemCount) ||
    document.itemCount !== document.items.length ||
    document.itemCount !== manifest.itemCount
  ) {
    issues.push("itemCount must match both items.length and the world-prop manifest");
  }

  const categories: PropPresentationCategory[] = [];
  const categoryIds = new Set<string>();
  const categoryOrders = new Set<number>();
  let previousOrder = 0;
  for (const [index, rawCategory] of document.categories.entries()) {
    const category = parseCategory(rawCategory, index, issues);
    if (!category) continue;
    if (categoryIds.has(category.id)) issues.push(`categories[${index}].id is duplicated`);
    if (categoryOrders.has(category.order)) issues.push(`categories[${index}].order is duplicated`);
    if (category.order <= previousOrder) {
      issues.push("categories must be ordered by strictly increasing order");
    }
    categoryIds.add(category.id);
    categoryOrders.add(category.order);
    previousOrder = category.order;
    categories.push(category);
  }

  const manifestByKey = new Map(manifest.items.map((item) => [item.manifestKey, item]));
  const items: PropPresentationTaxonomyItem[] = [];
  const itemKeys = new Set<string>();
  let previousManifestKey = "";
  for (const [index, rawItem] of document.items.entries()) {
    const item = parseItem(rawItem, index, issues);
    if (!item || typeof item.manifestKey !== "string") continue;
    if (itemKeys.has(item.manifestKey)) issues.push(`items[${index}].manifestKey is duplicated`);
    if (previousManifestKey && compareUtf8(previousManifestKey, item.manifestKey) >= 0) {
      issues.push("items must be ordered by strictly increasing manifestKey");
    }
    const manifestItem = manifestByKey.get(item.manifestKey);
    if (!manifestItem) {
      issues.push(`items[${index}].manifestKey is absent from the world-prop manifest`);
    } else if (item.sourceDigest !== manifestItem.sourceDigest) {
      issues.push(`items[${index}].sourceDigest does not match the world-prop manifest`);
    }
    if (!categoryIds.has(item.presentationCategory)) {
      issues.push(`items[${index}].presentationCategory is not registered`);
    }
    itemKeys.add(item.manifestKey);
    previousManifestKey = item.manifestKey;
    items.push(item);
  }
  if (itemKeys.size !== manifestByKey.size) {
    issues.push("items must cover every world-prop manifest identity exactly once");
  }

  try {
    const expectedAssignmentDigest = assignmentDigest({
      schemaVersion: document.schemaVersion,
      taxonomyRevision: document.taxonomyRevision,
      manifestSourceDigest: document.manifestSourceDigest,
      classificationInputDigest: document.classificationInputDigest,
      itemCount: document.itemCount,
      categories,
      items,
    });
    if (document.assignmentDigest !== expectedAssignmentDigest) {
      issues.push("assignmentDigest does not match the canonical taxonomy assignment");
    }
  } catch {
    issues.push("assignmentDigest could not be verified");
  }

  return issues.length > 0
    ? { ok: false, issues }
    : { ok: true, taxonomy: document as unknown as PropPresentationTaxonomy };
}

/** The engine's categories, then the game's own, over the props of both. */
export function withMorePropPresentation(
  manifest: WorldPropManifest,
  engine: PropPresentationTaxonomy,
  game: PropPresentationTaxonomy,
): PropPresentationTaxonomy {
  const known = new Set(engine.categories.map(({ id }) => id));
  const last = Math.max(...engine.categories.map(({ order }) => order));
  const own = game.categories.filter(({ id }) => !known.has(id));
  const items = [...engine.items, ...game.items].sort((left, right) =>
    compareUtf8(left.manifestKey, right.manifestKey),
  );
  const both = {
    schemaVersion: engine.schemaVersion,
    taxonomyRevision: engine.taxonomyRevision,
    manifestSourceDigest: manifest.sourceDigest,
    classificationInputDigest: createHash("sha256")
      .update(`${engine.classificationInputDigest}\n${game.classificationInputDigest}\n`)
      .digest("hex"),
    itemCount: items.length,
    categories: [
      ...engine.categories,
      ...own.map((category, index) => ({ ...category, order: last + index + 1 })),
    ],
    items,
  };
  const parsed = parsePropPresentationTaxonomyDocument(
    { ...both, assignmentDigest: assignmentDigest(both) },
    manifest,
  );
  if (!parsed.ok) throw new PropPresentationTaxonomyError(parsed.issues);
  return parsed.taxonomy;
}

const DEFAULT_PROP_PRESENTATION_TAXONOMY = new URL(
  "../../../wa-maps/generated/prop-presentation-taxonomy.json",
  import.meta.url,
);

export function loadPropPresentationTaxonomy(
  manifest: WorldPropManifest,
  path: string | URL = process.env.MANYTOWNS_TEST_PROP_TAXONOMY_PATH ??
    DEFAULT_PROP_PRESENTATION_TAXONOMY,
): PropPresentationTaxonomy {
  const size = statSync(path).size;
  if (size > MAX_PROP_PRESENTATION_TAXONOMY_BYTES) {
    throw new PropPresentationTaxonomyError([
      `taxonomy exceeds ${MAX_PROP_PRESENTATION_TAXONOMY_BYTES} byte safety limit`,
    ]);
  }
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new PropPresentationTaxonomyError([
      error instanceof Error
        ? `taxonomy is not valid JSON: ${error.message}`
        : "taxonomy is not valid JSON",
    ]);
  }
  const parsed = parsePropPresentationTaxonomyDocument(document, manifest);
  if (!parsed.ok) throw new PropPresentationTaxonomyError(parsed.issues);
  return parsed.taxonomy;
}
