import { posix, win32 } from "node:path";
import type { ApiConfig } from "../config.ts";

export const MAX_ROOM_STORAGE_PATH_LENGTH = 512;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const ENCODED_SEPARATOR = /%(?:2f|5c)/iu;

export type MapStorageRoomPathname =
  | { kind: "local"; roomPath: string; format: "wam" | "tmj" }
  | { kind: "invalid-local" }
  | { kind: "nonlocal" };

/** Released maps live in the first, maps built on the Maps page in the second. */
const MAP_FOLDERS = ["maps/", "built/"] as const;

/** Mirrors wa-maps slugToDistPath without coupling the API to the compiler package. */
export function isCanonicalRoomStoragePath(path: string): boolean {
  if (path.length > MAX_ROOM_STORAGE_PATH_LENGTH || path !== path.trim()) return false;
  if (CONTROL_CHARACTERS.test(path)) return false;
  if (path.includes("\\") || path.includes("?") || path.includes("#") || path.includes("%")) {
    return false;
  }
  if (posix.isAbsolute(path) || win32.isAbsolute(path)) return false;
  const folder = MAP_FOLDERS.find((prefix) => path.startsWith(prefix));
  if (!folder || !path.endsWith(".wam")) return false;

  const relativeWam = path.slice(folder.length);
  if (posix.isAbsolute(relativeWam) || win32.isAbsolute(relativeWam)) return false;
  const segments = relativeWam.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    return false;
  }

  const basename = segments.at(-1)!;
  const roomBasename = basename.slice(0, -".wam".length);
  if (!roomBasename || roomBasename === "." || roomBasename === "..") return false;

  const distPath = relativeWam.slice(0, -".wam".length);
  const posixRoot = "/map-dist";
  const winRoot = "C:\\map-dist";
  const posixResolved = posix.resolve(posixRoot, distPath);
  const winResolved = win32.resolve(winRoot, distPath);
  return (
    posixResolved.startsWith(`${posixRoot}/`) &&
    winResolved.toLowerCase().startsWith(`${winRoot.toLowerCase()}\\`)
  );
}

/** Classify the one canonical local-room route shared by map resolution and access. */
export function classifyMapStorageRoomPathname(pathname: string): MapStorageRoomPathname {
  const match = /^\/~\/(.+)$/.exec(pathname);
  if (!match) {
    // A nested marker must not be resolved as local by one endpoint and global
    // by another. It is an invalid local alias, not an ordinary global path.
    return pathname.includes("/~/") ? { kind: "invalid-local" } : { kind: "nonlocal" };
  }
  if (ENCODED_SEPARATOR.test(match[1]!)) return { kind: "invalid-local" };

  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]!);
  } catch {
    return { kind: "invalid-local" };
  }

  const format = decoded.endsWith(".wam") ? "wam" : decoded.endsWith(".tmj") ? "tmj" : undefined;
  if (!format) return { kind: "invalid-local" };
  const roomPath = format === "wam" ? decoded : `${decoded.slice(0, -".tmj".length)}.wam`;
  return isCanonicalRoomStoragePath(roomPath)
    ? { kind: "local", roomPath, format }
    : { kind: "invalid-local" };
}

/**
 * Convert a WHATWG URL pathname back to the canonical WAM storage key used in
 * the database. URL.pathname retains percent-encoding for spaces and Unicode,
 * while registry/module rows retain the decoded identifier. Encoded path
 * separators remain forbidden because proxies and filesystems can disagree.
 */
export function roomStoragePathFromPathname(pathname: string): string | undefined {
  const classification = classifyMapStorageRoomPathname(pathname);
  return classification.kind === "local" ? classification.roomPath : undefined;
}

export function roomStoragePathFromUrl(
  roomUrl: string | undefined,
  config: Pick<ApiConfig, "playUrl">,
): string | undefined {
  if (!roomUrl) return undefined;
  try {
    return roomStoragePathFromPathname(new URL(roomUrl, config.playUrl).pathname);
  } catch {
    return undefined;
  }
}
