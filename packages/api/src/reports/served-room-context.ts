import { plotTypeFromWam } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import type { ApiConfig } from "../config.ts";
import { classifyMapStorageRoomPathname } from "../registry/room-path.ts";
import type { RoomTokenContext } from "../room-token.ts";

const BUILD_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_WAM_BYTES = 1_000_000;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function safeBuildId(value: unknown): string | null {
  return typeof value === "string" && BUILD_ID.test(value) ? value : null;
}

/** Read the compiler's served build identity from a WAM's versioned TMJ link. */
export function buildIdFromServedWam(value: unknown): string | null {
  const mapUrl = record(value).mapUrl;
  if (typeof mapUrl !== "string" || mapUrl.length > 2_048) return null;
  try {
    return safeBuildId(new URL(mapUrl, "https://served-room.invalid/").searchParams.get("v"));
  } catch {
    return null;
  }
}

/** The WAM map-storage serves at this path, or null when it cannot be read. */
async function fetchLocalWam(
  roomPath: string,
  internalMapStorageUrl: string,
  request: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  try {
    const base = `${internalMapStorageUrl.replace(/\/+$/, "")}/`;
    const response = await request(new URL(roomPath, base), {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_WAM_BYTES) return null;
    const text = await response.text();
    if (text.length > MAX_WAM_BYTES) return null;
    return JSON.parse(text) as unknown;
  } catch {
    // Context capture must never prevent room entry. A later access can retry.
    return null;
  }
}

function isHomeWam(wam: unknown, roomPath: string): boolean {
  try {
    return plotTypeFromWam(wam, roomPath) === "home";
  } catch {
    return false;
  }
}

export interface ServedRoom {
  /** What player reports made in this room carry. */
  context: RoomTokenContext;
  /** Whether players live here. */
  isHome: boolean;
}

export interface ServedRoomContextOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** The map a room is drawn from, when it has no file of its own. */
  mapOf?: (roomPath: string) => string;
}

/**
 * Resolve report context, and whether the room holds homes, at the game's authenticated room-access seam.
 * The room claim is canonicalized from the room that the game is authorizing, while
 * the build claim is read from the WAM bytes map-storage is actually serving.
 */
export async function resolveServedRoom(
  playUri: URL,
  config: Pick<ApiConfig, "internalMapStorageUrl">,
  options: ServedRoomContextOptions = {},
): Promise<ServedRoom> {
  const localRoom = classifyMapStorageRoomPathname(playUri.pathname);
  if (localRoom.kind === "local") {
    const wam = await fetchLocalWam(
      options.mapOf?.(localRoom.roomPath) ?? localRoom.roomPath,
      config.internalMapStorageUrl,
      options.fetch ?? fetch,
      options.timeoutMs ?? 750,
    );
    return {
      context: { roomId: localRoom.roomPath, buildId: buildIdFromServedWam(wam) },
      isHome: isHomeWam(wam, localRoom.roomPath),
    };
  }

  // Global rooms have no platform-owned WAM from which to prove a build. Keep
  // the server-observed room URL but omit build rather than trusting a query.
  if (localRoom.kind === "nonlocal") {
    const roomId = `${playUri.origin}${playUri.pathname}`;
    return { context: roomId.length <= 512 ? { roomId, buildId: null } : {}, isHome: false };
  }
  return { context: {}, isHome: false };
}
