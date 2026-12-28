import { builtMapDirectory } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import { townSlug } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { ApiConfig } from "../../config.ts";
import {
  compareServedWorldPropCatalog,
  parseServedWorldPropCatalog,
  readBoundedServedCatalogJson,
} from "../../asset-registry/served-prop-catalog.ts";
import type { WorldPropManifest } from "../../asset-registry/prop-manifest.ts";
import type { ServableMapMeta } from "./inventory.ts";
import type { PropAssetServedCatalogStatus } from "./prop-assets.ts";

export interface ServableMaps {
  version: string;
  maps: Record<string, ServableMapMeta>;
}

export interface ServableMapsResult {
  maps: ServableMaps | null;
  error?: string;
}

/** Fetch the servable-map inventory from map-storage over the compose network.
 * Fail-soft: a map-storage outage yields an empty inventory (the manager still
 * renders the DB registry + flags every room as unverified), never a 500. */
export async function fetchServableMaps(config: ApiConfig): Promise<ServableMapsResult> {
  const url = `${config.internalMapStorageUrl.replace(/\/+$/, "")}/maps`;
  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${config.mapStorageAuthenticationToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { maps: null, error: `map-storage GET /maps → ${res.status}` };
    const body = (await res.json()) as ServableMaps;
    if (!body || typeof body !== "object" || typeof body.maps !== "object") {
      return { maps: null, error: "map-storage /maps returned an unexpected shape" };
    }
    // The folder with the town's files has an empty room beside each of its maps, which map
    // storage makes by itself. The town's rooms are at their own addresses.
    const besideTown = `${builtMapDirectory(townSlug())}/`;
    const maps = Object.fromEntries(
      Object.entries(body.maps).filter(([path]) => !path.startsWith(besideTown)),
    );
    return { maps: { ...body, maps } };
  } catch (err) {
    return { maps: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function unavailableCatalog(
  manifest: WorldPropManifest,
  state: "missing" | "malformed" | "unreachable",
  detail: string,
): PropAssetServedCatalogStatus {
  return {
    state,
    expectedItemCount: manifest.itemCount,
    itemCount: null,
    differenceCount: 0,
    detail,
    drift: [],
  };
}

function servedCatalogUrl(config: ApiConfig, path: string): string | null {
  try {
    const base = new URL(config.internalMapStorageUrl);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      (base.pathname !== "" && base.pathname !== "/")
    ) {
      return null;
    }
    base.pathname = path;
    return base.href;
  } catch {
    return null;
  }
}

/**
 * Read the exact prop collection map-storage is serving, without mutating or
 * activating release state. Every failure remains visible to staff but does
 * not take down the manager page.
 */
export async function fetchServedWorldPropCatalog(
  config: ApiConfig,
  manifest: WorldPropManifest,
  formerName?: string,
): Promise<PropAssetServedCatalogStatus> {
  const path = "/maps/collections/props/PropCollection.json";
  const url = servedCatalogUrl(config, path);
  if (!url) {
    return unavailableCatalog(manifest, "unreachable", "internal map-storage URL is invalid");
  }
  try {
    const response = await fetch(url, {
      credentials: "omit",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) {
      return unavailableCatalog(manifest, "missing", `map-storage does not serve ${path}`);
    }
    if (!response.ok) {
      return unavailableCatalog(
        manifest,
        "unreachable",
        `map-storage GET ${path} → ${response.status}`,
      );
    }
    if (
      response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
      "application/json"
    ) {
      return unavailableCatalog(
        manifest,
        "malformed",
        "served catalog response is not application/json",
      );
    }
    let body: unknown;
    try {
      body = await readBoundedServedCatalogJson(response);
    } catch {
      return unavailableCatalog(
        manifest,
        "malformed",
        "served catalog response is not valid bounded UTF-8 JSON",
      );
    }
    const parsed = parseServedWorldPropCatalog(body);
    if (!parsed.ok) {
      return unavailableCatalog(
        manifest,
        "malformed",
        "served catalog failed strict structural validation",
      );
    }
    return compareServedWorldPropCatalog(manifest, parsed.catalog, formerName);
  } catch {
    return unavailableCatalog(manifest, "unreachable", "map-storage request failed");
  }
}
