import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { BUILD, getCatalog } from "./lpc-catalog.ts";

/**
 * Pictures of characters. A player's own comes from the avatar service, made from the look they
 * chose. The ready-made characters (lpc-collection.json, built by packages/wa-maps, served with the
 * maps) stand in for people who are nobody's character.
 */

export interface WokaUrls {
  /** Public play origin. */
  playUrl: string;
  /** Public map-storage root (LPC-collection texture urls are storage-relative). */
  publicMapStorageUrl: string;
  /** Public avatar-service base (derived per-character woka urls). */
  avatarPublicUrl: string;
  /** Server-only key used to bind effective policy versions to one character. */
  avatarCacheSigningKey?: string;
}

export type AvatarVersion = Date | string | number | null | undefined;

// This is part of the public texture URL contract. Bump it whenever avatar
// frame geometry or compositing semantics change, in lockstep with the avatar
// service's AVATAR_RENDER_SCHEMA. Appearance timestamps alone do not change
// during a renderer deployment and cannot invalidate CDN/browser caches.
export const AVATAR_RENDER_URL_VERSION = "native-woka-64px-v1";
const AVATAR_EFFECTIVE_CACHE_PREFIX = "avatar-effective-v1-";
export const AVATAR_SIGNED_CACHE_PREFIX = "avatar-signed-v2-";
const MAX_AVATAR_SIGNING_STATES = 10_000;
const avatarSigningStates = new Map<string, { cacheKey: string; generation: number }>();

export interface LpcCollectionManifest {
  collectionName: string;
  textures: { id: string; name: string; url: string }[];
}

export function loadLpcCollectionManifest(
  source: string | URL,
  required: boolean,
): LpcCollectionManifest | null {
  if (!existsSync(source)) {
    if (required) {
      throw new Error(
        "generated LPC collection manifest is missing from the runtime-data boundary",
      );
    }
    return null;
  }
  return JSON.parse(readFileSync(source, "utf8")) as LpcCollectionManifest;
}

// Hydrated releases consume the generated manifest through the repository's
// neutral runtime-data boundary. Tests use a checked-in metadata-only fixture so
// a clean clone does not depend on private LPC source assets; the override is
// deliberately unavailable in production.
const lpcManifestSource =
  process.env.NODE_ENV === "test" && process.env.MANYTOWNS_TEST_LPC_MANIFEST_PATH
    ? process.env.MANYTOWNS_TEST_LPC_MANIFEST_PATH
    : new URL("../../../runtime-data/world/lpc-collection.json", import.meta.url);
const lpcManifest = loadLpcCollectionManifest(
  lpcManifestSource,
  process.env.NODE_ENV === "production",
);

function absolutize(url: string, base: string): string {
  return /^https?:\/\//.test(url) ? url : `${base}/${url.replace(/^\//, "")}`;
}

export function avatarCacheKey(version: AvatarVersion): string | undefined {
  if (version == null) return undefined;
  const millis =
    version instanceof Date
      ? version.getTime()
      : typeof version === "number"
        ? version
        : Date.parse(version);
  if (Number.isFinite(millis)) return String(millis);
  const fallback = String(version).replace(/[^a-zA-Z0-9_-]/g, "");
  return fallback || undefined;
}

/**
 * Authenticate a policy/authority cache key without exposing the shared secret.
 * The character binding prevents a valid public URL from forcing refreshes for
 * other characters at the avatar origin.
 */
export function signAvatarCacheKey(
  characterId: string,
  cacheKey: string,
  signingKey: string,
  generation: number,
): string {
  if (!cacheKey.startsWith(AVATAR_EFFECTIVE_CACHE_PREFIX)) return cacheKey;
  const digest = cacheKey.slice(AVATAR_EFFECTIVE_CACHE_PREFIX.length);
  if (!/^[0-9a-f]{64}$/u.test(digest)) return cacheKey;
  const signature = createHmac("sha256", signingKey)
    .update(`avatar-cache-url-v2\u0000${characterId}\u0000${generation}\u0000${cacheKey}`)
    .digest("hex");
  return `${AVATAR_SIGNED_CACHE_PREFIX}${generation}-${digest}-${signature}`;
}

function avatarCacheGeneration(characterId: string, cacheKey: string): number {
  const current = avatarSigningStates.get(characterId);
  if (current?.cacheKey === cacheKey) return current.generation;
  // Millisecond wall time provides restart ordering; the three decimal places
  // reserve an in-process sequence so distinct effective keys never tie.
  const generation = Math.max(Date.now() * 1_000, (current?.generation ?? 0) + 1);
  avatarSigningStates.delete(characterId);
  avatarSigningStates.set(characterId, { cacheKey, generation });
  while (avatarSigningStates.size > MAX_AVATAR_SIGNING_STATES) {
    const oldest = avatarSigningStates.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    avatarSigningStates.delete(oldest);
  }
  return generation;
}

function publicAvatarCacheKey(
  characterId: string,
  urls: Pick<WokaUrls, "avatarCacheSigningKey">,
  version: AvatarVersion,
): string | undefined {
  const key = avatarCacheKey(version);
  if (!key || !key.startsWith(AVATAR_EFFECTIVE_CACHE_PREFIX)) return key;
  if (!urls.avatarCacheSigningKey) {
    throw new Error("effective avatar cache keys require the server signing key");
  }
  const signed = signAvatarCacheKey(
    characterId,
    key,
    urls.avatarCacheSigningKey,
    avatarCacheGeneration(characterId, key),
  );
  if (!signed.startsWith(AVATAR_SIGNED_CACHE_PREFIX)) {
    throw new Error("invalid effective avatar cache key");
  }
  return signed;
}

/** The layer of somebody in a wheelchair. */
const WHEELCHAIR = "wheelchair";
/** What the game has to know about a figure, in the address of its picture (chat/rp-moves.ts). */
export type FigureMarks = Readonly<{ wheels?: "1"; build?: string; size?: string; head?: string }>;
/**
 * In a wheelchair they draw the lines of wheels behind them, not footprints, and sit. And with a
 * build of the game's own, their head is higher or lower, and they are larger or smaller.
 */
export function figureMarks(appearance: { layers: unknown }): FigureMarks {
  const layers = appearance.layers as Record<string, { stem?: string } | null> | null;
  const build = getCatalog().builds?.[layers?.[BUILD]?.stem ?? ""];
  const { width = 100, height = 100, head = 100 } = build ?? {};
  return {
    ...(layers?.[WHEELCHAIR] ? { wheels: "1" } : {}),
    ...(build ? { build: `${build.legs}.${build.trunk}` } : {}),
    ...(width !== 100 || height !== 100 ? { size: `${width}.${height}` } : {}),
    ...(head !== 100 ? { head: String(head) } : {}),
  };
}

export function characterAvatarUrl(
  characterId: string,
  urls: Pick<WokaUrls, "avatarPublicUrl" | "avatarCacheSigningKey">,
  version?: AvatarVersion,
  marks: FigureMarks = {},
): string {
  const key = publicAvatarCacheKey(characterId, urls, version);
  const base = `${urls.avatarPublicUrl.replace(/\/$/, "")}/char-${characterId}.png`;
  const params = new URLSearchParams({ r: AVATAR_RENDER_URL_VERSION });
  if (key) params.set("v", key);
  for (const [name, value] of Object.entries(marks)) params.set(name, value);
  return `${base}?${params.toString()}`;
}

export function characterAvatarPreviewUrl(
  characterId: string,
  urls: Pick<WokaUrls, "avatarPublicUrl" | "avatarCacheSigningKey">,
  version?: AvatarVersion,
): string {
  const key = publicAvatarCacheKey(characterId, urls, version);
  const base = `${urls.avatarPublicUrl.replace(/\/$/, "")}/char-${characterId}-preview.png`;
  const params = new URLSearchParams({ r: AVATAR_RENDER_URL_VERSION });
  if (key) params.set("v", key);
  return `${base}?${params.toString()}`;
}

/**
 * A character's ASSIGNED woka: the avatar service serves (and lazily
 * self-heals) char-<id>.png at a same-origin url. Room-access calls this only
 * when the character actually has a character_appearance row, so the URL is
 * always backed by a derive.
 */
export function characterWokaTexture(
  characterId: string,
  urls: WokaUrls,
  version?: AvatarVersion,
  marks: FigureMarks = {},
): { id: string; url: string } {
  const key = avatarCacheKey(version);
  const textureVersion = key ? `${AVATAR_RENDER_URL_VERSION}-${key}` : AVATAR_RENDER_URL_VERSION;
  return {
    id: `char-${characterId}-${textureVersion}`,
    url: characterAvatarUrl(characterId, urls, key, marks),
  };
}

/** Pictures for people who are nobody's character: the first few ready-made characters. */
export function readyMadeFaces(publicMapStorageUrl: string): string[] {
  return (lpcManifest?.textures ?? []).map(({ url }) => absolutize(url, publicMapStorageUrl));
}
