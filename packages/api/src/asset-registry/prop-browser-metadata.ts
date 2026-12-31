/** Optional deployment metadata; it never approves or installs art. */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { gameFolder, propLayers, type GameProps } from "@manytowns/wa-maps/src/game-props.ts";
import type {
  PropAssetCollectionSummary,
  PropAssetOrigin,
  PropAssetOriginKind,
} from "../routes/manager/prop-assets.ts";
import {
  compiledPropPackIdentity,
  publicPreparedPropCollections,
  type PropBrowserMetadata,
} from "./prop-browser.ts";
import { loadWorldPropManifest, type WorldPropManifest } from "./prop-manifest.ts";
import {
  PROP_METADATA_ID,
  PROP_METADATA_SHA256,
  PROP_PREPARATION_COLLECTION_DOMAIN,
  PROP_PREPARATION_REVISION_DOMAIN,
  PROP_PREPARATION_SHEET_KEY_DOMAIN,
  parsePreparationQuery,
  preparationHref,
  preparationSourcesJson,
  type PropPreparationContext,
  type PropPreparationIdentity,
  type PropPreparationPack,
  type PropPreparationResolver,
  type PropPreparationSource,
} from "./prop-preparation.ts";

export const PROP_BROWSER_METADATA_SCHEMA = "prop-browser-metadata@1";
export const AUTHORIZED_PROP_BROWSER_INPUT_SCHEMA = "authorized-prop-browser-input@1";
export const PROP_BROWSER_METADATA_FILE = "browser-metadata.json";
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const STATES = new Set([
  "verified-original",
  "derived-verified",
  "recorded-source-definition",
  "candidate",
  "unknown",
]);
const KINDS = new Set(["core", "theme", "setting", "custom", "unknown"]);
interface AuthorizedOrigin {
  manifestKey: string;
  sourceDigest: string;
  originKind: PropAssetOriginKind;
  collectionKey: string;
  collectionLabel: string;
  lineageState: NonNullable<PropAssetOrigin["lineage"]>["state"];
  sourceRevision: string;
  originalPacks: PropPreparationIdentity[];
}
interface PreparationCollection extends PropPreparationIdentity {
  originKind: PropAssetOriginKind;
  packs: PropPreparationPack[];
}
export interface PropBrowserMetadataArtifact {
  schemaVersion: typeof PROP_BROWSER_METADATA_SCHEMA;
  layerKey: string;
  manifestSourceDigest: string | null;
  origins: AuthorizedOrigin[];
  preparationCollections: PreparationCollection[];
}
export interface PreparedSourceBaseline {
  sources: PropPreparationSource[];
  preparedCount: number;
}
export class PropBrowserMetadataError extends Error {
  constructor() {
    super("Invalid authorized prop browser metadata.");
  }
}
function fail(): never {
  throw new PropBrowserMetadataError();
}
const sha256 = (text: string | Uint8Array): string =>
  createHash("sha256").update(text).digest("hex");
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fail();
function keys(value: Record<string, unknown>, required: string[], optional: string[] = []): void {
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    fail();
}
const id = (value: unknown): string =>
  typeof value === "string" && PROP_METADATA_ID.test(value) ? value : fail();
const digest = (value: unknown): string =>
  typeof value === "string" && PROP_METADATA_SHA256.test(value) ? value : fail();
function label(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > 160 ||
    /[\u0000-\u001f\u007f/\\]/u.test(value)
  )
    fail();
  return value;
}
const kind = (value: unknown): PropAssetOriginKind =>
  typeof value === "string" && KINDS.has(value) ? (value as PropAssetOriginKind) : fail();
function list(value: unknown, maximum: number): unknown[] {
  return Array.isArray(value) && value.length <= maximum ? value : fail();
}
function unique(values: readonly string[]): void {
  if (new Set(values).size !== values.length) fail();
}
function identity(value: unknown): PropPreparationIdentity {
  const object = record(value);
  keys(object, ["id", "label"]);
  return { id: id(object.id), label: label(object.label) };
}
function source(value: unknown): PropPreparationSource {
  const object = record(value);
  keys(object, ["key", "definitionSha256", "imageSha256"]);
  if (typeof object.key !== "string" || !/^sheet:[0-9a-f]{64}$/u.test(object.key)) fail();
  return {
    key: object.key,
    definitionSha256: digest(object.definitionSha256),
    imageSha256: digest(object.imageSha256),
  };
}
export const preparationSheetKey = (stableId: string): string =>
  `sheet:${sha256(PROP_PREPARATION_SHEET_KEY_DOMAIN + stableId)}`;
export const preparationSourceRevision = (sources: readonly PropPreparationSource[]): string =>
  sha256(PROP_PREPARATION_REVISION_DOMAIN + preparationSourcesJson(sources));
function pack(value: unknown): PropPreparationPack {
  const object = record(value);
  keys(object, ["id", "label", "sourceRevision", "preparedCount", "sources"]);
  const sources = list(object.sources, 2_000).map(source);
  if (
    !sources.length ||
    !Number.isSafeInteger(object.preparedCount) ||
    (object.preparedCount as number) < 0
  )
    fail();
  unique(sources.map((entry) => entry.key));
  const sourceRevision = digest(object.sourceRevision);
  if (sourceRevision !== preparationSourceRevision(sources)) fail();
  return {
    id: id(object.id),
    label: label(object.label),
    sourceRevision,
    preparedCount: object.preparedCount as number,
    sources,
  };
}
function collection(value: unknown): PreparationCollection {
  const object = record(value);
  keys(object, ["id", "label", "originKind", "packs"]);
  const packs = list(object.packs, 100).map(pack);
  if (!packs.length) fail();
  unique(packs.map((entry) => entry.id));
  return {
    id: id(object.id),
    label: label(object.label),
    originKind: kind(object.originKind),
    packs,
  };
}
function origin(value: unknown): AuthorizedOrigin {
  const object = record(value);
  keys(
    object,
    [
      "manifestKey",
      "sourceDigest",
      "originKind",
      "collectionKey",
      "collectionLabel",
      "lineageState",
      "sourceRevision",
    ],
    ["originalPacks"],
  );
  if (
    typeof object.manifestKey !== "string" ||
    !object.manifestKey ||
    object.manifestKey.length > 200 ||
    /[\u0000-\u0020\u007f/\\]/u.test(object.manifestKey) ||
    !STATES.has(object.lineageState as string)
  )
    fail();
  const originalPacks = list(object.originalPacks ?? [], 20).map(identity);
  if (originalPacks.length && object.lineageState !== "verified-original") fail();
  if (originalPacks.some((entry) => !entry.id.startsWith("original:"))) fail();
  unique(originalPacks.map((entry) => entry.id));
  return {
    manifestKey: object.manifestKey,
    sourceDigest: digest(object.sourceDigest),
    originKind: kind(object.originKind),
    collectionKey: id(object.collectionKey),
    collectionLabel: label(object.collectionLabel),
    lineageState: object.lineageState as AuthorizedOrigin["lineageState"],
    sourceRevision: digest(object.sourceRevision),
    originalPacks,
  };
}
export function parsePropBrowserMetadata(value: unknown): PropBrowserMetadataArtifact {
  const object = record(value);
  keys(object, [
    "schemaVersion",
    "layerKey",
    "manifestSourceDigest",
    "origins",
    "preparationCollections",
  ]);
  if (object.schemaVersion !== PROP_BROWSER_METADATA_SCHEMA) fail();
  const origins = list(object.origins, 20_000).map(origin);
  const manifestSourceDigest =
    object.manifestSourceDigest === null ? null : digest(object.manifestSourceDigest);
  if (origins.length && manifestSourceDigest === null) fail();
  unique(origins.map((entry) => entry.manifestKey));
  const preparationCollections = list(object.preparationCollections, 100).map(collection);
  unique(preparationCollections.map((entry) => entry.id));
  const result: PropBrowserMetadataArtifact = {
    schemaVersion: PROP_BROWSER_METADATA_SCHEMA,
    layerKey: id(object.layerKey),
    manifestSourceDigest,
    origins,
    preparationCollections,
  };
  serializePropBrowserMetadata(result);
  return result;
}
export function serializePropBrowserMetadata(value: PropBrowserMetadataArtifact): string {
  const bytes = JSON.stringify(value, null, 2) + "\n";
  if (Buffer.byteLength(bytes, "utf8") > MAX_METADATA_BYTES) fail();
  return bytes;
}

/** Materialize only the explicit authorized handoff; never discover a source library. */
export function producePropBrowserMetadata(
  input: unknown,
  options: {
    layerKey: string;
    manifest: WorldPropManifest | null;
    readPreparation: (directory: string) => PreparedSourceBaseline;
  },
): PropBrowserMetadataArtifact {
  const object = record(input);
  keys(object, ["schemaVersion", "layerKey", "origins", "preparationCollections"]);
  if (
    object.schemaVersion !== AUTHORIZED_PROP_BROWSER_INPUT_SCHEMA ||
    object.layerKey !== options.layerKey
  )
    fail();
  const origins = list(object.origins, 20_000).map(origin);
  const items = new Map(options.manifest?.items.map((item) => [item.manifestKey, item]));
  if (origins.some((entry) => items.get(entry.manifestKey)?.sourceDigest !== entry.sourceDigest))
    fail();
  const preparationCollections = list(object.preparationCollections, 100).map((value) => {
    const entry = record(value);
    keys(entry, ["id", "label", "originKind", "packs"]);
    const packs = list(entry.packs, 100).map((value) => {
      const selected = record(value);
      keys(selected, ["id", "label", "sourceDirectory"]);
      if (
        typeof selected.sourceDirectory !== "string" ||
        !selected.sourceDirectory ||
        selected.sourceDirectory.length > 4096 ||
        /[\u0000-\u001f]/u.test(selected.sourceDirectory)
      )
        fail();
      const baseline = options.readPreparation(selected.sourceDirectory);
      return {
        id: selected.id,
        label: selected.label,
        ...baseline,
        sourceRevision: preparationSourceRevision(baseline.sources),
      };
    });
    return { id: entry.id, label: entry.label, originKind: entry.originKind, packs };
  });
  return parsePropBrowserMetadata({
    schemaVersion: PROP_BROWSER_METADATA_SCHEMA,
    layerKey: options.layerKey,
    manifestSourceDigest: origins.length ? (options.manifest?.sourceDigest ?? null) : null,
    origins,
    preparationCollections,
  });
}

function collectionRevision(packs: readonly PropPreparationPack[]): string {
  return sha256(
    PROP_PREPARATION_COLLECTION_DOMAIN +
      JSON.stringify(
        [...packs]
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map(({ id, sourceRevision }) => ({ id, sourceRevision })),
      ),
  );
}
const ORIGIN_LABELS: Record<PropAssetOriginKind, string> = {
  core: "Engine core",
  theme: "Theme",
  setting: "Setting",
  custom: "Custom art",
  unknown: "Unknown origin",
};

export function createPropPreparationResolver(
  collections: readonly PreparationCollection[],
): PropPreparationResolver {
  const byId = new Map(collections.map((entry) => [entry.id, entry]));
  return {
    resolve(query) {
      const selection = parsePreparationQuery(query);
      if (!selection)
        return { ok: false, statusCode: 400, message: "Choose a valid collection and revision." };
      const found = byId.get(selection.collection);
      const selected = selection.pack
        ? found?.packs.find((entry) => entry.id === selection.pack)
        : undefined;
      if (!found || (selection.pack && !selected))
        return {
          ok: false,
          statusCode: 404,
          message: "This preparation is not available in this deployment.",
        };
      const sourceRevision = selected?.sourceRevision ?? collectionRevision(found.packs);
      if (sourceRevision !== selection.revision)
        return {
          ok: false,
          statusCode: 409,
          message: "This preparation changed. Open it again from Props.",
        };
      const context: PropPreparationContext = {
        collection: { id: found.id, label: found.label },
        sourceRevision,
        ...(selected ? { selectedPackId: selected.id } : {}),
        packs: selected ? [selected] : found.packs,
      };
      return { ok: true, context };
    },
  };
}
function summaries(collections: readonly PreparationCollection[]): PropAssetCollectionSummary[] {
  return collections.map((entry) => {
    const selected = entry.packs.length === 1 ? entry.packs[0] : undefined;
    return {
      id: entry.id,
      label: entry.label,
      origin: { id: entry.originKind, label: ORIGIN_LABELS[entry.originKind] },
      recordCount: 0,
      packCount: entry.packs.length,
      preparedCount: entry.packs.reduce((count, pack) => count + pack.preparedCount, 0),
      preparedPacks: entry.packs.map(({ id, label, preparedCount }) => ({
        id,
        label,
        preparedCount,
      })),
      preparationHref: preparationHref({
        collection: entry.id,
        ...(selected ? { pack: selected.id } : {}),
        revision: selected?.sourceRevision ?? collectionRevision(entry.packs),
      }),
      inclusion: {
        state: "available",
        included: false,
        preparation: "review",
        explanation:
          "Prepared sources can be reviewed locally. They are not installed; configuration, a build and a release are separate steps.",
      },
    };
  });
}
export const propBrowserLayerKey = (game: string): string =>
  game.startsWith("themes/") ? `theme:${game.slice(7)}` : `game:${game}`;
export interface ConfiguredPropBrowserMetadata {
  metadata: PropBrowserMetadata;
  preparations: PropPreparationResolver;
  diagnostics: readonly ("missing" | "invalid" | "stale" | "wrong-layer" | "conflict")[];
}

/** Only configured folders already packaged in the API image are candidates. */
export function loadConfiguredPropBrowserMetadata(options: {
  game: string;
  props?: GameProps;
  manifest: WorldPropManifest;
  root?: string;
}): ConfiguredPropBrowserMetadata {
  const root = options.root ?? REPO_ROOT;
  const layers = new Map(propLayers(options.props).map((layer) => [layer.game, layer]));
  if (!layers.has(options.game))
    layers.set(options.game, { game: options.game, sheets: [], catalog: [] });
  const diagnostics: Array<"missing" | "invalid" | "stale" | "wrong-layer" | "conflict"> = [];
  const authorizedOrigins = new Map<string, PropAssetOrigin>();
  const collections: PreparationCollection[] = [];
  const collectionIds = new Set<string>();
  const live = new Map(options.manifest.items.map((item) => [item.manifestKey, item]));
  for (const [name] of layers) {
    try {
      const directory = join(root, gameFolder(name));
      const file = join(directory, "props", PROP_BROWSER_METADATA_FILE);
      let stat;
      try {
        stat = lstatSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          diagnostics.push("missing");
          continue;
        }
        throw error;
      }
      if (
        !stat.isFile() ||
        stat.size > MAX_METADATA_BYTES ||
        !realpathSync(file).startsWith(realpathSync(directory) + sep)
      )
        throw new PropBrowserMetadataError();
      const artifact = parsePropBrowserMetadata(JSON.parse(readFileSync(file, "utf8")));
      if (artifact.layerKey !== propBrowserLayerKey(name)) {
        diagnostics.push("wrong-layer");
        continue;
      }
      if (artifact.manifestSourceDigest !== null) {
        // A game can authorize a projection of its exact deployment, or a configured layer.
        const bound =
          artifact.manifestSourceDigest === options.manifest.sourceDigest
            ? options.manifest
            : loadWorldPropManifest(join(directory, "props", "manifest.json"));
        const boundItems = new Map(bound.items.map((item) => [item.manifestKey, item]));
        if (
          bound.sourceDigest !== artifact.manifestSourceDigest ||
          artifact.origins.some(
            (entry) =>
              boundItems.get(entry.manifestKey)?.sourceDigest !== entry.sourceDigest ||
              live.get(entry.manifestKey)?.sourceDigest !== entry.sourceDigest,
          )
        ) {
          diagnostics.push("stale");
          continue;
        }
      }
      if (
        artifact.origins.some((entry) => authorizedOrigins.has(entry.manifestKey)) ||
        artifact.preparationCollections.some((entry) => collectionIds.has(entry.id))
      ) {
        diagnostics.push("conflict");
        continue;
      }
      const pendingOrigins = new Map<string, PropAssetOrigin>();
      for (const entry of artifact.origins) {
        const item = live.get(entry.manifestKey)!;
        const compiled = compiledPropPackIdentity(entry.collectionKey, item.sourceAtlas.packName);
        if (!/^[a-z0-9][a-z0-9:._-]{0,127}$/iu.test(compiled.id)) fail();
        pendingOrigins.set(entry.manifestKey, {
          id: entry.originKind,
          kind: entry.originKind,
          label: ORIGIN_LABELS[entry.originKind],
          collection: { id: entry.collectionKey, label: entry.collectionLabel },
          pack: { id: compiled.id, label: label(compiled.label) },
          ...(entry.originalPacks.length ? { confirmedOriginalPacks: entry.originalPacks } : {}),
          lineage: { state: entry.lineageState, sourceRevision: entry.sourceRevision },
        });
      }
      // Do not apply any part of a bad artifact, including failure in a later derived label.
      for (const [key, value] of pendingOrigins) authorizedOrigins.set(key, value);
      for (const entry of artifact.preparationCollections) {
        collectionIds.add(entry.id);
        collections.push(entry);
      }
    } catch {
      diagnostics.push("invalid");
    }
  }
  return {
    metadata: {
      props: options.props,
      authorizedOrigins,
      availableCollections: [...publicPreparedPropCollections(), ...summaries(collections)],
    },
    preparations: createPropPreparationResolver(collections),
    diagnostics,
  };
}
