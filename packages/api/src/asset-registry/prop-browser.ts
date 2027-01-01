/** Read-only browser projection over the current deployment manifest and registry. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { THEMES, type GameProps } from "@manytowns/wa-maps/src/game-props.ts";
import { thingGroup } from "@manytowns/wa-maps/src/plan/thing-group.ts";
import { FACINGS, thingKey, type PropGroup } from "@manytowns/wa-maps/src/prop-groups.ts";
import { PROP_METADATA_SHA256, safePreparationHref } from "./prop-preparation.ts";
import type {
  PropAssetBrowserAsset,
  PropAssetBrowserCard,
  PropAssetBrowserResult,
  PropAssetCollectionSummary,
  PropAssetFacet,
  PropAssetInclusion,
  PropAssetListFilter,
  PropAssetOrigin,
  PropAssetOriginKind,
  PropAssetSummary,
} from "../routes/manager/prop-assets.ts";
import {
  loadWorldPropManifest,
  type WorldPropManifest,
  type WorldPropManifestItem,
} from "./prop-manifest.ts";
import {
  evaluateWorldPropAuthoringPolicy,
  evaluateWorldPropPolicy,
  explainWorldPropPolicy,
  type WorldPropRegistryPolicyRecord,
} from "./prop-policy.ts";

export interface PropBrowserRecord {
  asset: PropAssetSummary;
  policy: WorldPropRegistryPolicyRecord;
  aliases: readonly string[];
}

export interface PropBrowserMetadata {
  props?: GameProps;
  /** Only an authorized, sanitized origin projection. This never creates prop rows. */
  authorizedOrigins?: ReadonlyMap<string, PropAssetOrigin>;
  /** Injection for tests or an authorized preparation service; not a source inventory. */
  availableCollections?: readonly PropAssetCollectionSummary[];
  groupOf?: (item: WorldPropManifestItem) => PropGroup | undefined;
}

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const words = (value: string) =>
  value
    .replace(/^props-/u, "")
    .replace(/[-_]+/gu, " ")
    .replace(/^./u, (letter) => letter.toUpperCase());
const ORIGIN_LABELS: Record<PropAssetOriginKind, string> = {
  core: "Engine core",
  theme: "Theme",
  setting: "Setting",
  custom: "Custom art",
  unknown: "Unknown origin",
};
const safeLabel = (value: unknown, fallback: string, maximum = 160): string => {
  if (typeof value !== "string") return fallback;
  const label = value.trim();
  return label &&
    label.length <= maximum &&
    !/[\u0000-\u001f\u007f\\]/u.test(label) &&
    !/^(?:\/|[a-z]:)/iu.test(label) &&
    !/\/(?:home|mnt|Users|private-notes)\//u.test(label)
    ? label
    : fallback;
};
const safeId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9][a-z0-9:._-]{0,127}$/iu.test(value);

function projectedOrigin(value: PropAssetOrigin | undefined): PropAssetOrigin | undefined {
  if (
    !value ||
    !value.collection ||
    !value.pack ||
    !Object.hasOwn(ORIGIN_LABELS, value.kind) ||
    !safeId(value.id) ||
    !safeId(value.collection.id) ||
    !safeId(value.pack.id)
  )
    return undefined;
  const lineage =
    value.lineage &&
    [
      "verified-original",
      "derived-verified",
      "recorded-source-definition",
      "candidate",
      "unknown",
    ].includes(value.lineage.state) &&
    PROP_METADATA_SHA256.test(value.lineage.sourceRevision)
      ? value.lineage
      : undefined;
  const originals =
    lineage?.state === "verified-original"
      ? [
          ...new Map(
            (value.confirmedOriginalPacks ?? [])
              .filter((pack) => safeId(pack.id) && pack.id.startsWith("original:"))
              .map((pack) => [
                pack.id,
                { id: pack.id, label: safeLabel(pack.label, "Original pack") },
              ]),
          ).values(),
        ]
      : [];
  // Whitelist fields so additional private lineage never reaches the read contract.
  return {
    id: value.id,
    kind: value.kind,
    label: safeLabel(value.label, ORIGIN_LABELS[value.kind]),
    collection: {
      id: value.collection.id,
      label: safeLabel(value.collection.label, "Included props"),
    },
    pack: { id: value.pack.id, label: safeLabel(value.pack.label, "Source pack") },
    ...(lineage
      ? { lineage: { state: lineage.state, sourceRevision: lineage.sourceRevision } }
      : {}),
    ...(originals.length ? { confirmedOriginalPacks: originals } : {}),
  };
}

function preparedCollection(
  value: PropAssetCollectionSummary,
): PropAssetCollectionSummary | undefined {
  if (
    !value ||
    !value.origin ||
    !value.inclusion ||
    !safeId(value.id) ||
    !safeId(value.origin.id) ||
    value.inclusion.included ||
    !["available", "awaiting-review", "blocked"].includes(value.inclusion.state) ||
    !["configure-build", "import", "review"].includes(value.inclusion.preparation) ||
    !Number.isSafeInteger(value.packCount) ||
    value.packCount < 0
  )
    return undefined;
  const hrefs = new Set([
    "/manager/assets/add",
    "/manager/assets/add/prop",
    "/manager/assets/add/pack",
  ]);
  const preparedPacks = value.preparedPacks
    ? [
        ...new Map(
          value.preparedPacks
            .filter(
              (pack) =>
                safeId(pack.id) &&
                Number.isSafeInteger(pack.preparedCount) &&
                pack.preparedCount >= 0,
            )
            .map((pack) => [
              pack.id,
              {
                id: pack.id,
                label: safeLabel(pack.label, "Prepared pack"),
                preparedCount: pack.preparedCount,
              },
            ]),
        ).values(),
      ].sort((a, b) => lexical(a.label, b.label) || lexical(a.id, b.id))
    : undefined;
  return {
    id: value.id,
    label: safeLabel(value.label, "Prepared collection"),
    origin: { id: value.origin.id, label: safeLabel(value.origin.label, "Prepared art") },
    recordCount: 0,
    packCount: preparedPacks?.length ?? value.packCount,
    ...(preparedPacks
      ? {
          preparedPacks,
          preparedCount: preparedPacks.reduce((total, pack) => total + pack.preparedCount, 0),
        }
      : Number.isSafeInteger(value.preparedCount) && value.preparedCount! >= 0
        ? { preparedCount: value.preparedCount }
        : {}),
    ...(value.preparationHref &&
    (hrefs.has(value.preparationHref) || safePreparationHref(value.preparationHref))
      ? { preparationHref: value.preparationHref }
      : {}),
    inclusion: {
      state: value.inclusion.state,
      included: false,
      preparation: value.inclusion.preparation,
      explanation: safeLabel(
        value.inclusion.explanation,
        "Prepare and review this collection before including it in a deployment.",
        500,
      ),
    },
  };
}

interface Layer {
  kind: PropAssetOriginKind;
  id: string;
  label: string;
  group?: PropGroup;
}
function layersOf(props?: GameProps): Map<string, Layer> {
  const layers = new Map<string, Layer>();
  function add(layer: GameProps, kind: PropAssetOriginKind, id: string, label: string): void {
    for (const sheet of layer.sheets)
      for (const [name, prop] of Object.entries(sheet.prefabs)) {
        layers.set(name, { kind, id, label, group: prop.group });
      }
  }
  function game(layer: GameProps, isSetting: boolean): void {
    for (const theme of layer.themes ?? []) {
      const name = theme.game.replace(/^themes\//u, "");
      add(theme, "theme", `theme:${name}`, words(name));
    }
    if (layer.setting) game(layer.setting, true);
    if (layer.dropped) add(layer.dropped, "custom", "custom:dropped", "Host-prepared props");
    add(
      layer,
      isSetting ? "setting" : "custom",
      `${isSetting ? "setting" : "game"}:${layer.game}`,
      isSetting ? "Setting props" : "Game props",
    );
  }
  if (props) game(props, false);
  return layers;
}

/** One compiled-pack identity scheme for fallback and authorized metadata. */
export function compiledPropPackIdentity(
  collectionId: string,
  pack: string,
): PropAssetOrigin["pack"] {
  const packKey = /^[a-z0-9][a-z0-9-]{0,63}$/iu.test(pack)
    ? pack
    : createHash("sha256").update(pack).digest("hex").slice(0, 16);
  const packId = `${collectionId}:${packKey}`;
  const legacy =
    packId.length <= 128
      ? packId
      : `${collectionId}:${createHash("sha256").update(pack).digest("hex").slice(0, 16)}`;
  return {
    id:
      legacy.length <= 128
        ? legacy
        : `compiled:${createHash("sha256")
            .update(JSON.stringify([collectionId, pack]))
            .digest("hex")}`,
    label: safeLabel(words(pack), "Source pack"),
  };
}

function originOf(
  item: WorldPropManifestItem | undefined,
  layer: Layer | undefined,
): PropAssetOrigin {
  let kind = layer?.kind ?? ("unknown" as PropAssetOriginKind);
  let id = layer?.id ?? "installed";
  let label = layer?.label ?? "Installed props";
  if (!layer && item) {
    const theme = /^themes\/([a-z0-9-]+)\//u.exec(item.sourceAtlas.path)?.[1];
    if (theme && (THEMES as readonly string[]).includes(theme)) {
      kind = "theme";
      id = `theme:${theme}`;
      label = words(theme);
    } else if (item.sourceAtlas.path.startsWith("assets/")) {
      kind = "core";
      id = "core";
      label = "Engine core";
    }
  }
  if (!item) {
    kind = "unknown";
    id = "missing";
    label = "Missing source";
  }
  if (id.length > 64 || !safeId(id))
    id = `${kind}:${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
  const pack = item?.sourceAtlas.packName ?? "missing";
  return {
    id: kind,
    kind,
    label: ORIGIN_LABELS[kind],
    collection: { id, label },
    pack: compiledPropPackIdentity(id, pack),
  };
}

function inclusionOf(
  row: WorldPropRegistryPolicyRecord,
  item: WorldPropManifestItem | undefined,
): PropAssetInclusion {
  if (!item)
    return {
      state: "blocked",
      included: false,
      preparation: "configure-build",
      explanation:
        "The source is not included in this deployment. Prepare it and rebuild before use.",
    };
  if (
    row.licenseShareAlike !== item.licenseShareAlike ||
    row.healthStatus === "invalid" ||
    row.healthStatus === "orphaned"
  ) {
    return {
      state: "blocked",
      included: true,
      preparation: "review",
      explanation: "Included in the deployment, but its source or license needs attention.",
    };
  }
  if (
    row.healthStatus === "pending" ||
    row.currentSourceSpineSha256 !== item.sourceDigest ||
    row.reviewedSourceSpineSha256 !== row.currentSourceSpineSha256
  ) {
    return {
      state: "awaiting-review",
      included: true,
      preparation: "review",
      explanation:
        "Included in the deployment; staff must review the changed source before runtime use.",
    };
  }
  return {
    state: "included",
    included: true,
    preparation: "none",
    explanation:
      "Included in the deployment. Publication, availability and audience still control runtime use.",
  };
}

let themeCollections: readonly PropAssetCollectionSummary[] | undefined;
export function publicPreparedPropCollections(): readonly PropAssetCollectionSummary[] {
  if (themeCollections) return themeCollections;
  themeCollections = THEMES.map((name): PropAssetCollectionSummary => {
    let preparedCount = 0,
      valid = false;
    const packs = new Map<string, { id: string; label: string; preparedCount: number }>();
    try {
      const manifest = loadWorldPropManifest(
        join(REPO_ROOT, "themes", name, "props/manifest.json"),
      );
      preparedCount = manifest.itemCount;
      for (const item of manifest.items) {
        const { pack } = originOf(item, { kind: "theme", id: `theme:${name}`, label: words(name) });
        const current = packs.get(pack.id) ?? { ...pack, preparedCount: 0 };
        current.preparedCount++;
        packs.set(pack.id, current);
      }
      valid = true;
    } catch {
      /* Missing prepared files are blocked, never treated as runtime inclusion. */
    }
    return {
      id: `theme:${name}`,
      label: words(name),
      origin: { id: "theme", label: "Theme" },
      recordCount: 0,
      preparedCount,
      packCount: packs.size,
      preparedPacks: [...packs.values()],
      preparationHref: "/manager/assets/add",
      inclusion: {
        state: valid ? "available" : "blocked",
        included: false,
        preparation: "configure-build",
        explanation: valid
          ? "Prepared engine theme. Add it to the game's configuration and build a deployment before use. Importing alone does not activate it."
          : "Prepared theme files are missing or invalid. Prepare and review them before configuring and building a deployment.",
      },
    };
  });
  return themeCollections;
}

type Dimension = "origin" | "collection" | "pack" | "inclusion";
function inclusionMatches(
  inclusion: PropAssetInclusion,
  value: PropAssetListFilter["inclusion"],
): boolean {
  return !value || (value === "included" ? inclusion.included : inclusion.state === value);
}
function matches(
  asset: PropAssetBrowserAsset,
  aliases: readonly string[],
  filter: PropAssetListFilter,
  except?: Dimension,
): boolean {
  if (filter.presentationCategory && filter.presentationCategory !== asset.presentationCategory)
    return false;
  if (filter.status && filter.status !== asset.availabilityState) return false;
  if (filter.tier && filter.tier !== asset.tier) return false;
  if (filter.health && filter.health !== asset.healthStatus) return false;
  if (filter.source && filter.source !== asset.source) return false;
  if (except !== "origin" && filter.origin && filter.origin !== asset.origin.id) return false;
  if (
    except !== "collection" &&
    filter.collection &&
    filter.collection !== asset.origin.collection.id
  )
    return false;
  if (
    except !== "pack" &&
    filter.pack &&
    filter.pack !== asset.origin.pack.id &&
    !asset.origin.confirmedOriginalPacks?.some((pack) => pack.id === filter.pack)
  )
    return false;
  if (except !== "inclusion" && !inclusionMatches(asset.inclusion, filter.inclusion)) return false;
  const haystack = [
    asset.manifestKey,
    asset.displayName,
    ...aliases,
    ...asset.tags,
    asset.group?.name,
    asset.group?.kind,
    asset.group?.look,
    asset.group?.facing,
    asset.group?.facing ? FACINGS[asset.group.facing] : undefined,
    asset.origin.label,
    asset.origin.collection.label,
    asset.origin.pack.label,
    ...(asset.origin.confirmedOriginalPacks ?? []).map((pack) => pack.label),
  ]
    .join(" ")
    .toLowerCase();
  return filter.q
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

function preparedMatches(
  collection: PropAssetCollectionSummary,
  filter: PropAssetListFilter,
): PropAssetCollectionSummary | undefined {
  // A preparation collection has no registry publication/audience/category facts to claim.
  if (filter.presentationCategory || filter.status || filter.tier || filter.health || filter.source)
    return undefined;
  if (filter.origin && filter.origin !== collection.origin.id) return undefined;
  if (filter.collection && filter.collection !== collection.id) return undefined;
  if (!inclusionMatches(collection.inclusion, filter.inclusion)) return undefined;
  const words = filter.q.toLowerCase().split(/\s+/u).filter(Boolean);
  const matchesLabel = (packLabel = "") => {
    const label = `${collection.label} ${collection.origin.label} ${packLabel}`.toLowerCase();
    return words.every((word) => label.includes(word));
  };
  if (!collection.preparedPacks) return !filter.pack && matchesLabel() ? collection : undefined;
  const preparedPacks = collection.preparedPacks.filter(
    (pack) => (!filter.pack || filter.pack === pack.id) && matchesLabel(pack.label),
  );
  if (!preparedPacks.length && (filter.pack || !matchesLabel())) return undefined;
  return {
    ...collection,
    preparedPacks,
    packCount: preparedPacks.length,
    preparedCount: preparedPacks.reduce((total, pack) => total + pack.preparedCount, 0),
  };
}

function cardsOf(
  records: readonly PropAssetBrowserAsset[],
  selectedId?: string,
): PropAssetBrowserCard[] {
  const groups = new Map<string, PropAssetBrowserAsset[]>();
  for (const asset of records) {
    const key = asset.group ? `group:${asset.group.key}` : `prop:${asset.id}`;
    const group = groups.get(key) ?? [];
    group.push(asset);
    groups.set(key, group);
  }
  const order = Object.keys(FACINGS);
  const cards: PropAssetBrowserCard[] = [];
  for (const [key, members] of groups) {
    const first = members[0]!;
    // Equal labels/facings do not prove that drawings or stable ids are equivalent.
    const choices = members.filter((asset) => !asset.group?.aliasOf);
    const selectedAlias = members.find((asset) => asset.id === selectedId && asset.group?.aliasOf);
    if (selectedAlias) {
      const target = choices.findIndex(
        (asset) => asset.manifestKey === selectedAlias.group!.aliasOf,
      );
      if (target >= 0) choices[target] = selectedAlias;
      else choices.push(selectedAlias);
    }
    const variants = choices.sort(
      (a, b) =>
        lexical(a.group?.look ?? "", b.group?.look ?? "") ||
        order.indexOf(a.group?.facing ?? "front") - order.indexOf(b.group?.facing ?? "front") ||
        lexical(a.manifestKey, b.manifestKey),
    );
    if (!variants.length) continue;
    cards.push({
      key,
      kind: first.group ? "group" : "standalone",
      name: first.group?.name ?? first.displayName,
      ...(first.group?.kind ? { groupKind: first.group.kind } : {}),
      selectedId: variants.find((asset) => asset.id === selectedId)?.id ?? variants[0]!.id,
      variants,
      variantCount: variants.length,
      recordCount: members.length,
    });
  }
  return cards.sort((a, b) => lexical(a.name, b.name) || lexical(a.key, b.key));
}

function recordProjection(manifest: WorldPropManifest, metadata: PropBrowserMetadata) {
  const items = new Map(manifest.items.map((item) => [item.manifestKey, item]));
  const keys = new Map(manifest.items.map((item) => [item.prefabName, item.manifestKey]));
  const layers = layersOf(metadata.props);
  return {
    layers,
    project({ asset, policy }: PropBrowserRecord): PropAssetBrowserAsset {
      const item = items.get(asset.manifestKey);
      const layer = item ? layers.get(item.prefabName) : undefined;
      const sourceGroup = item
        ? (metadata.groupOf?.(item) ?? layer?.group ?? thingGroup(item.prefabName))
        : undefined;
      const renamed = item && asset.displayName !== item.displayName;
      const group =
        sourceGroup && !renamed
          ? {
              key: thingKey(sourceGroup),
              name: sourceGroup.name,
              ...(sourceGroup.kind ? { kind: sourceGroup.kind } : {}),
              ...(sourceGroup.look ? { look: sourceGroup.look } : {}),
              ...(sourceGroup.facing ? { facing: sourceGroup.facing } : {}),
              ...(sourceGroup.like && keys.has(sourceGroup.like)
                ? { aliasOf: keys.get(sourceGroup.like)! }
                : {}),
            }
          : null;
      const runtime = (tier: "public" | "staff" | "gm") => {
        const decision = evaluateWorldPropPolicy(policy, item ?? null, tier);
        return { ...decision, explanation: explainWorldPropPolicy(decision) };
      };
      const authoring = evaluateWorldPropAuthoringPolicy(policy, item ?? null);
      const value: PropAssetBrowserAsset = {
        ...asset,
        origin:
          projectedOrigin(metadata.authorizedOrigins?.get(asset.manifestKey)) ??
          originOf(item, layer),
        inclusion: inclusionOf(policy, item),
        group,
        effectiveUse: {
          player: runtime("public"),
          staff: runtime("staff"),
          gm: runtime("gm"),
          authoring: {
            ...authoring,
            explanation: explainWorldPropPolicy(authoring, "authoring"),
          },
        },
      };
      return value;
    },
  };
}

/** Enrich one registry record; family counts belong to the full browser projection. */
export function projectPropAssetRecord(
  record: PropBrowserRecord,
  manifest: WorldPropManifest,
  metadata: PropBrowserMetadata = {},
): PropAssetBrowserAsset {
  return recordProjection(manifest, metadata).project(record);
}

export function projectPropAssetBrowser(
  records: readonly PropBrowserRecord[],
  manifest: WorldPropManifest,
  filter: PropAssetListFilter,
  metadata: PropBrowserMetadata = {},
): {
  items: PropAssetBrowserAsset[];
  total: number;
  page: number;
  pageSize: number;
  browser: PropAssetBrowserResult;
} {
  const { layers, project } = recordProjection(manifest, metadata);
  const enriched = records
    .map((record) => ({ asset: project(record), aliases: record.aliases }))
    .sort(
      (a, b) =>
        lexical(a.asset.displayName, b.asset.displayName) ||
        lexical(a.asset.manifestKey, b.asset.manifestKey),
    );
  const filtered = enriched
    .filter(({ asset, aliases }) => matches(asset, aliases, filter))
    .map(({ asset }) => asset);
  const activeCollections = new Set(
    manifest.items.map(
      (item) =>
        (
          projectedOrigin(metadata.authorizedOrigins?.get(item.manifestKey)) ??
          originOf(item, layers.get(item.prefabName))
        ).collection.id,
    ),
  );
  const available = (metadata.availableCollections ?? publicPreparedPropCollections())
    .map(preparedCollection)
    .filter(
      (collection): collection is PropAssetCollectionSummary =>
        collection !== undefined && !activeCollections.has(collection.id),
    );
  const facets = (dimension: Dimension): PropAssetFacet[] => {
    const values = new Map<string, PropAssetFacet>();
    for (const { asset, aliases } of enriched) {
      if (!matches(asset, aliases, filter, dimension)) continue;
      const options =
        dimension === "origin"
          ? [asset.origin]
          : dimension === "collection"
            ? [asset.origin.collection]
            : dimension === "pack"
              ? [
                  asset.origin.pack,
                  ...(asset.origin.confirmedOriginalPacks ?? []).map((pack) => ({
                    id: pack.id,
                    label: `Verified original: ${pack.label}`,
                  })),
                ]
              : [{ id: asset.inclusion.state, label: words(asset.inclusion.state) }];
      for (const value of options) {
        const current = values.get(value.id) ?? { id: value.id, label: value.label, count: 0 };
        current.count++;
        values.set(value.id, current);
      }
      if (
        dimension === "inclusion" &&
        asset.inclusion.included &&
        asset.inclusion.state !== "included"
      ) {
        const included = values.get("included") ?? { id: "included", label: "Included", count: 0 };
        included.count++;
        values.set("included", included);
      }
    }
    for (const collection of available) {
      const without = { ...filter, [dimension]: undefined };
      const matched = preparedMatches(collection, without);
      if (!matched) continue;
      const options =
        dimension === "origin"
          ? [matched.origin]
          : dimension === "collection"
            ? [matched]
            : dimension === "pack"
              ? (matched.preparedPacks ?? [])
              : [{ id: matched.inclusion.state, label: words(matched.inclusion.state) }];
      for (const value of options)
        if (!values.has(value.id))
          values.set(value.id, { id: value.id, label: value.label, count: 0 });
    }
    return [...values.values()].sort((a, b) => lexical(a.label, b.label) || lexical(a.id, b.id));
  };
  const collections = new Map<string, PropAssetCollectionSummary>();
  const collectionPacks = new Map<string, Set<string>>();
  for (const asset of filtered) {
    const { collection } = asset.origin;
    const previous = collections.get(collection.id);
    const packs = collectionPacks.get(collection.id) ?? new Set<string>();
    packs.add(asset.origin.pack.id);
    collectionPacks.set(collection.id, packs);
    const counts = {
      ...(previous?.inclusionCounts ?? { included: 0, awaitingReview: 0, blocked: 0 }),
    };
    if (asset.inclusion.included) counts.included++;
    if (asset.inclusion.state === "awaiting-review") counts.awaitingReview++;
    if (asset.inclusion.state === "blocked") counts.blocked++;
    const state =
      counts.blocked > 0 ? "blocked" : counts.awaitingReview > 0 ? "awaiting-review" : "included";
    collections.set(collection.id, {
      ...collection,
      origin: { id: asset.origin.id, label: asset.origin.label },
      inclusion: {
        state,
        included: counts.included > 0,
        preparation:
          state === "included" ? "none" : counts.included > 0 ? "review" : "configure-build",
        explanation: `${counts.included} included; ${counts.awaitingReview} awaiting review; ${counts.blocked} blocked. Publication and audience are separate checks.`,
      },
      inclusionCounts: counts,
      recordCount: (previous?.recordCount ?? 0) + 1,
      packCount: packs.size,
    });
  }
  for (const collection of available) {
    const matched = preparedMatches(collection, filter);
    if (matched) collections.set(matched.id, matched);
  }
  const allCards = cardsOf(filtered, filter.selectedId);
  const totalPages = Math.max(1, Math.ceil(allCards.length / filter.pageSize));
  const groupPage = Math.min(filter.page, totalPages);
  const page = Math.min(filter.page, Math.max(1, Math.ceil(filtered.length / filter.pageSize)));
  return {
    items: filtered.slice((page - 1) * filter.pageSize, page * filter.pageSize),
    total: filtered.length,
    page,
    pageSize: filter.pageSize,
    browser: {
      cards: allCards.slice((groupPage - 1) * filter.pageSize, groupPage * filter.pageSize),
      facets: {
        origins: facets("origin"),
        collections: facets("collection"),
        packs: facets("pack"),
        inclusion: facets("inclusion"),
      },
      pagination: {
        unit: "groups",
        page: groupPage,
        pageSize: filter.pageSize,
        total: allCards.length,
        totalPages,
      },
      recordCount: filtered.length,
      groupCount: allCards.length,
      ...(filtered.some((asset) => asset.id === filter.selectedId)
        ? { selectedId: filter.selectedId }
        : {}),
      collections: [...collections.values()].sort((a, b) => lexical(a.label, b.label)),
      scope: {
        kind: "deployment-database",
        label: "This deployment",
        explanation:
          "These choices apply to the prop registry in this API's connected database, across its rooms. There is no per-world prop override.",
      },
    },
  };
}
