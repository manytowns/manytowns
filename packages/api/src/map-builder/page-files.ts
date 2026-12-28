import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const studio = (path: string) =>
  fileURLToPath(new URL(`../../../wa-maps/studio/${path}`, import.meta.url));

/** Node modules the compiler imports, and what the page has in their place. */
const SHIMS: Record<string, string> = {
  "node:path": studio("shims/path.ts"),
  "node:url": studio("shims/path.ts"),
  "node:fs": studio("shims/server-only.ts"),
  "node:crypto": studio("shims/server-only.ts"),
  pngjs: studio("shims/server-only.ts"),
};

/**
 * The map page's script: the page, and the same compiler the server builds
 * with, so the map on screen is the map that gets built.
 */
export async function mapPageScript(): Promise<string> {
  const { outputFiles } = await build({
    entryPoints: [studio("page.ts")],
    bundle: true,
    format: "esm",
    minify: true,
    write: false,
    alias: SHIMS,
    logLevel: "silent",
  });
  return outputFiles[0]!.text;
}

export const mapPageStyle = (): Promise<string> => readFile(studio("page.css"), "utf8");

interface PageFiles {
  script: string;
  style: string;
  /** For their addresses, so a browser asks again when they change. */
  scriptMark: string;
  styleMark: string;
}

let made: Promise<PageFiles> | undefined;
/** Both, made once and kept; a failure is tried again next time. */
export function pageFiles(): Promise<PageFiles> {
  made ??= (async () => {
    const [script, style] = await Promise.all([mapPageScript(), mapPageStyle()]);
    const mark = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
    return { script, style, scriptMark: mark(script), styleMark: mark(style) };
  })().catch((error: unknown) => {
    made = undefined;
    throw error;
  });
  return made;
}
