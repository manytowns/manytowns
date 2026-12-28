import { posix, win32 } from "node:path";

/**
 * Room-slug conventions. modules.wa_room_slug is the full map-storage path
 * ("maps/modules/wave1.wam" -> room URL /~/maps/modules/wave1.wam); dist/ is
 * laid out relative to the "maps" upload directory.
 */
export function slugToDistPath(slug: string): string {
  const invalid = (reason: string): never => {
    throw new Error(
      `module slug ${JSON.stringify(slug)} must be a safe "maps/<path>.wam" path (${reason})`,
    );
  };

  if (slug !== slug.trim()) invalid("leading or trailing whitespace is not allowed");
  if (/[\u0000-\u001f\u007f]/.test(slug)) invalid("control characters are not allowed");
  if (slug.includes("\\")) invalid("backslashes are not allowed");
  if (slug.includes("?")) invalid("query strings are not allowed");
  if (slug.includes("#")) invalid("URL fragments are not allowed");
  // Percent-encoded path separators and dot segments can acquire traversal
  // semantics after a URL-decoding hop even though they are harmless to
  // node:path at build time. Module slugs are canonical storage identifiers,
  // not arbitrary URLs, so encoded components are deliberately unsupported.
  if (slug.includes("%")) invalid("percent-encoded path components are not allowed");
  if (posix.isAbsolute(slug) || win32.isAbsolute(slug)) {
    invalid("absolute paths are not allowed");
  }
  if (!slug.startsWith("maps/") || !slug.endsWith(".wam")) {
    invalid("upload publishes only .wam files under maps/");
  }

  const relativeWam = slug.slice("maps/".length);
  if (posix.isAbsolute(relativeWam) || win32.isAbsolute(relativeWam)) {
    invalid("the path below maps/ must be relative");
  }

  const segments = relativeWam.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    invalid("empty path segments are not allowed");
  }
  if (segments.some((segment) => segment === "." || segment === "..")) {
    invalid("dot path segments are not allowed");
  }

  const basename = segments.at(-1)!;
  const roomBasename = basename.slice(0, -".wam".length);
  if (roomBasename.length === 0) invalid("the room filename must not be empty");
  if (roomBasename === "." || roomBasename === "..") {
    invalid("removing the extension must not create a dot path segment");
  }

  const distPath = relativeWam.slice(0, -".wam".length);
  // Defense in depth: prove the returned value remains below a sentinel root
  // under both path implementations. build-lib can safely join this relative
  // path to dist/ without platform-specific traversal behavior.
  const posixRoot = "/map-dist";
  const posixResolved = posix.resolve(posixRoot, distPath);
  const winRoot = "C:\\map-dist";
  const winResolved = win32.resolve(winRoot, distPath);
  if (
    !posixResolved.startsWith(`${posixRoot}/`) ||
    !winResolved.toLowerCase().startsWith(`${winRoot.toLowerCase()}\\`)
  ) {
    invalid("the resolved output path escapes the map build directory");
  }

  return distPath;
}
