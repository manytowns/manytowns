import type { ApiConfig } from "./config.ts";
import { isCanonicalRoomStoragePath } from "./registry/room-path.ts";

const DEFAULT_RESPONSE_LIMIT_BYTES = 16 * 1024 * 1024;
const MAP_STORAGE_DEADLINE_MS = 15_000;

export interface MapStorageReadOptions {
  signal?: AbortSignal;
  accountBytes?: (byteLength: number) => void;
}

export interface ServedWamArea {
  id?: unknown;
  name?: unknown;
  properties?: unknown;
  [key: string]: unknown;
}

export interface ServedWam {
  areas: ServedWamArea[];
  [key: string]: unknown;
}

export class ServedWamPathError extends Error {
  readonly code = "claim_projection_invalid";
  readonly statusCode = 503;

  constructor() {
    super("served WAM path is invalid");
    this.name = "ServedWamPathError";
  }
}

export function mapStorageRoot(config: Pick<ApiConfig, "internalMapStorageUrl">): URL {
  let root: URL;
  try {
    root = new URL(config.internalMapStorageUrl);
  } catch {
    throw new Error("internal map-storage URL is invalid");
  }
  if (
    !["http:", "https:"].includes(root.protocol) ||
    root.username ||
    root.password ||
    (root.pathname !== "" && root.pathname !== "/") ||
    root.search ||
    root.hash
  ) {
    throw new Error("internal map-storage URL must be one root HTTP(S) origin");
  }
  root.pathname = "/";
  return root;
}

export function servedWamUrl(root: URL, roomPath: string): URL {
  if (!isCanonicalRoomStoragePath(roomPath)) throw new ServedWamPathError();
  return new URL(roomPath, root);
}

export async function boundedResponseBytes(
  response: Response,
  label: string,
  maxBytes = DEFAULT_RESPONSE_LIMIT_BYTES,
  options: Pick<MapStorageReadOptions, "accountBytes"> = {},
): Promise<Buffer> {
  if (response.redirected) throw new Error(`${label} redirected`);
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) {
      throw new Error(`${label} exceeded its byte limit`);
    }
  }
  if (!response.body) throw new Error(`${label} returned no body`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel(`${label} exceeded its byte limit`);
        throw new Error(`${label} exceeded its byte limit`);
      }
      try {
        options.accountBytes?.(value.byteLength);
      } catch (error) {
        try {
          await reader.cancel(`${label} exceeded its aggregate byte limit`);
        } catch {
          // Preserve the aggregate-budget error rather than a secondary stream error.
        }
        throw error;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    byteLength,
  );
  if (bytes.byteLength === 0) throw new Error(`${label} returned an empty body`);
  return bytes;
}

export async function fetchBoundedMapStorageBytes(
  fetchImpl: typeof fetch,
  url: URL,
  token: string,
  label: string,
  maxBytes = DEFAULT_RESPONSE_LIMIT_BYTES,
  options: MapStorageReadOptions = {},
): Promise<Buffer> {
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(MAP_STORAGE_DEADLINE_MS)])
    : AbortSignal.timeout(MAP_STORAGE_DEADLINE_MS);
  const response = await fetchImpl(url, {
    credentials: "omit",
    headers: {
      Authorization: `Bearer ${token}`,
      "Cache-Control": "no-cache",
    },
    redirect: "error",
    signal,
  });
  if (response.redirected || (response.url !== "" && response.url !== url.href)) {
    throw new Error(`${label} redirected`);
  }
  if (!response.ok) {
    throw Object.assign(new Error(`${label} returned HTTP ${response.status}`), {
      httpStatus: response.status,
    });
  }
  return boundedResponseBytes(response, label, maxBytes, options);
}

export function parseServedWam(value: unknown): ServedWam {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("served WAM is not an object");
  }
  const areas = (value as { areas?: unknown }).areas;
  if (!Array.isArray(areas)) throw new Error("served WAM areas are invalid");
  if (areas.some((area) => area === null || typeof area !== "object" || Array.isArray(area))) {
    throw new Error("served WAM contains an invalid area");
  }
  return value as ServedWam;
}

/** The address of every room there is. */
export async function fetchServedMaps(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const bytes = await fetchBoundedMapStorageBytes(
    fetchImpl,
    new URL("maps", mapStorageRoot(config)),
    config.mapStorageAuthenticationToken,
    "map list",
  );
  const listing = JSON.parse(bytes.toString("utf8")) as { maps?: unknown };
  if (typeof listing.maps !== "object" || listing.maps === null) {
    throw new Error("map list has an unexpected shape");
  }
  return Object.keys(listing.maps);
}

export async function fetchServedWam(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  roomPath: string,
  fetchImpl: typeof fetch = fetch,
  options: MapStorageReadOptions = {},
): Promise<ServedWam> {
  const url = servedWamUrl(mapStorageRoot(config), roomPath);
  const bytes = await fetchBoundedMapStorageBytes(
    fetchImpl,
    url,
    config.mapStorageAuthenticationToken,
    "served WAM",
    DEFAULT_RESPONSE_LIMIT_BYTES,
    options,
  );
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("served WAM is not valid UTF-8 JSON");
  }
  return parseServedWam(value);
}

const KEPT_MS = 60_000;

/** Reads a room's map, or the one it read within the last minute. Null for a room without one. */
export function createServedMaps(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  fetchImpl: typeof fetch = fetch,
) {
  const kept = new Map<string, { at: number; wam: Promise<ServedWam | null> }>();
  return function mapAt(room: string): Promise<ServedWam | null> {
    const known = kept.get(room);
    if (known && Date.now() - known.at < KEPT_MS) return known.wam;
    const wam = fetchServedWam(config, room, fetchImpl).catch(() => {
      kept.delete(room);
      return null;
    });
    kept.set(room, { at: Date.now(), wam });
    return wam;
  };
}
export type MapAt = ReturnType<typeof createServedMaps>;
