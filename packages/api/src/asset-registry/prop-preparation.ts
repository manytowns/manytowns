/** Safe identities and baseline digests shared by the staff browser and local pack review. */
export interface PropPreparationIdentity {
  id: string;
  label: string;
}

export interface PropPreparationSource {
  /** Opaque digest of an existing stable sheet id, never a source filename or path. */
  key: string;
  definitionSha256: string;
  imageSha256: string;
}

export interface PropPreparationPack extends PropPreparationIdentity {
  sourceRevision: string;
  preparedCount: number;
  /** Original baselines, including intentionally skipped sheets. Edits do not replace these. */
  sources: readonly PropPreparationSource[];
}

export interface PropPreparationContext {
  collection: PropPreparationIdentity;
  sourceRevision: string;
  selectedPackId?: string;
  packs: readonly PropPreparationPack[];
}

export type PropPreparationLookupResult =
  | { ok: true; context: PropPreparationContext }
  | { ok: false; statusCode: 400 | 404 | 409; message: string };

export interface PropPreparationResolver {
  resolve(query: unknown): PropPreparationLookupResult;
}

export const PROP_PREPARATION_SHEET_KEY_DOMAIN = "manytowns/prop-preparation-sheet@1\n";
export const PROP_PREPARATION_REVISION_DOMAIN = "manytowns/prop-preparation-sources@1\n";
export const PROP_PREPARATION_COLLECTION_DOMAIN = "manytowns/prop-preparation-collection@1\n";
export const PROP_PREPARATION_PATH = "/manager/assets/add/pack";
export const PROP_METADATA_ID = /^[a-z0-9][a-z0-9:._-]{0,127}$/u;
export const PROP_METADATA_SHA256 = /^[0-9a-f]{64}$/u;

/** The byte string to hash after the revision domain. No private file names participate. */
export function preparationSourcesJson(sources: readonly PropPreparationSource[]): string {
  return JSON.stringify(
    [...sources]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(({ key, definitionSha256, imageSha256 }) => ({ key, definitionSha256, imageSha256 })),
  );
}

export interface PropPreparationQuery {
  collection: string;
  pack?: string;
  revision: string;
}

/** Duplicate fields, labels, paths and unknown selectors never choose authorized metadata. */
export function parsePreparationQuery(query: unknown): PropPreparationQuery | undefined {
  if (!query || typeof query !== "object" || Array.isArray(query)) return undefined;
  const value = query as Record<string, unknown>;
  if (Object.keys(value).some((key) => !["collection", "pack", "revision"].includes(key)))
    return undefined;
  if (
    typeof value.collection !== "string" ||
    !PROP_METADATA_ID.test(value.collection) ||
    typeof value.revision !== "string" ||
    !PROP_METADATA_SHA256.test(value.revision) ||
    (value.pack !== undefined &&
      (typeof value.pack !== "string" || !PROP_METADATA_ID.test(value.pack)))
  )
    return undefined;
  return {
    collection: value.collection,
    ...(value.pack === undefined ? {} : { pack: value.pack as string }),
    revision: value.revision,
  };
}

export function preparationHref(query: PropPreparationQuery): string {
  const safe = parsePreparationQuery(query);
  if (!safe) throw new TypeError("Invalid preparation context");
  const params = new URLSearchParams({ collection: safe.collection });
  if (safe.pack) params.set("pack", safe.pack);
  params.set("revision", safe.revision);
  return `${PROP_PREPARATION_PATH}?${params}`;
}

/** Accept only the canonical local route, exact selectors and their canonical encoding. */
export function safePreparationHref(value: string): string | undefined {
  if (!value.startsWith(`${PROP_PREPARATION_PATH}?`)) return undefined;
  const params = new URLSearchParams(value.slice(PROP_PREPARATION_PATH.length + 1));
  const query: Record<string, string> = {};
  for (const [key, entry] of params) {
    if (Object.hasOwn(query, key)) return undefined;
    query[key] = entry;
  }
  const safe = parsePreparationQuery(query);
  if (!safe) return undefined;
  const canonical = preparationHref(safe);
  return canonical === value ? canonical : undefined;
}
