import { globSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The api image holds the part of this package that packages/api/Dockerfile
 * copies and .dockerignore lets through, and nothing else. A value import of a
 * module that is not there crashes the server at boot, and the first thing to
 * notice is the merge gate's image check on `main`. This walks the same graph
 * from source, starting at what the api names, so the local suite says so
 * before a merge.
 *
 * The walk reads import statements as text and treats every import not
 * marked `type` as a value import. That is stricter than the bundler, which
 * also drops unmarked imports used only as types: mark such an import
 * `import type`, or let the module into the image.
 */

const repo = (path: string) => new URL(`../../../${path}`, import.meta.url);
const read = (path: string) => readFileSync(repo(path), "utf8");

const PACKAGE = "packages/wa-maps/";

/** Every file under a path, or the path itself, as repository paths. */
function filesUnder(path: string): string[] {
  if (!statSync(repo(path)).isDirectory()) return [path];
  return readdirSync(repo(`${path}/`), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(fileURLToPath(repo("")), join(entry.parentPath, entry.name)))
    .map((file) => file.split(sep).join("/"));
}

/** Docker's rule: the last line that matches a file or a folder above it decides. */
function contextFilter(ignoreFile: string): (path: string) => boolean {
  const rules = ignoreFile
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const pattern = line
        .replace(/^!/, "")
        .replace(/^\/|\/$/g, "")
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*\/|\*\*|\*|\?/g, (glob) =>
          glob === "**/" ? "(?:.*/)?" : glob === "**" ? ".*" : glob === "*" ? "[^/]*" : "[^/]",
        );
      return { keep: line.startsWith("!"), pattern: new RegExp(`^${pattern}(?:/.*)?$`) };
    });
  return (path) => rules.findLast(({ pattern }) => pattern.test(path))?.keep ?? true;
}

/** This package's files the api image ends up with, as repository paths. */
function copiedIntoApiImage(): Set<string> {
  const inContext = contextFilter(read(".dockerignore"));
  return new Set(
    [...read("packages/api/Dockerfile").matchAll(/^COPY (\S+) (\S+)$/gm)]
      .map((match) => match[1]!)
      .filter((source) => source.startsWith(PACKAGE))
      .flatMap(filesUnder)
      .filter(inContext),
  );
}

/** This package's modules the api runs: those it imports, and the page it bundles. */
function namedByTheApi(): string[] {
  const named = [
    "packages/api/src",
    ...globSync("games/*/{api,maps}/src", { cwd: fileURLToPath(repo("")) }),
  ]
    .flatMap(filesUnder)
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => [...read(file).matchAll(NAMED)])
    .map((match) => PACKAGE + match[1]!);
  const page = filesUnder(`${PACKAGE}studio`).filter((file) => file.endsWith(".ts"));
  return [...new Set([...named, ...page])];
}

const NAMED =
  /^(?!\s*import type\b).*["'`](?:@manytowns\/wa-maps\/|[^"'`\s]*\/wa-maps\/)([^"'`\s]+\.ts)["'`]/gm;
const CLAUSE = String.raw`\*\s+as\s+\w+|\*|\w+\s*,\s*\{[^}]*\}|\{[^}]*\}|\w+`;
const FROM = new RegExp(
  String.raw`^(?:import|export)\s+(type\s+)?(${CLAUSE})\s+from\s+["']([^"']+)["']`,
  "gm",
);
const BARE = /^import\s+["']([^"']+)["']/gm;
const DYNAMIC = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** The relative modules a source file needs at run time. */
function valueImports(source: string): string[] {
  const found: string[] = [];
  for (const [, typeOnly, clause, specifier] of source.matchAll(FROM)) {
    if (typeOnly) continue;
    const names = /^\{([^}]*)\}$/.exec(clause!)?.[1];
    const erased =
      names !== undefined &&
      names
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0)
        .every((name) => name.startsWith("type "));
    if (!erased) found.push(specifier!);
  }
  for (const [, specifier] of source.matchAll(BARE)) found.push(specifier!);
  for (const [, specifier] of source.matchAll(DYNAMIC)) found.push(specifier!);
  return found.filter((specifier) => specifier.startsWith("."));
}

describe("valueImports", () => {
  it("keeps value imports and drops the ones the bundler erases", () => {
    const source = [
      'import { a, type B } from "./a.ts";',
      'import type { C } from "./c.ts";',
      'import { type D, type E } from "./d.ts";',
      "import {",
      "  f,",
      "  g,",
      '} from "./f.ts";',
      'export * from "./h.ts";',
      'export type { I } from "./i.ts";',
      'import "./j.ts";',
      'const k = await import("./k.ts");',
      'import { l } from "node:fs";',
    ].join("\n");
    expect(valueImports(source)).toEqual(["./a.ts", "./f.ts", "./h.ts", "./j.ts", "./k.ts"]);
  });
});

describe("the api image's copy of this package", () => {
  const copied = copiedIntoApiImage();

  it("holds the modules the api names", () => {
    const named = namedByTheApi();
    expect(named).toContain("packages/wa-maps/packs/building-bands.ts");
    expect(named).toContain("packages/wa-maps/studio/page.ts");
    expect(named.filter((file) => !copied.has(file))).toEqual([]);
  });

  it("holds every module those import at run time", () => {
    const missing: string[] = [];
    const seen = new Set(namedByTheApi());
    for (const file of seen) {
      for (const specifier of valueImports(read(file))) {
        const target = posix.normalize(posix.join(posix.dirname(file), specifier));
        if (!target.startsWith(PACKAGE)) continue;
        if (!copied.has(target)) missing.push(`${file} imports ${target}`);
        else if (target.endsWith(".ts")) seen.add(target);
      }
    }
    expect(missing).toEqual([]);
    expect(seen).toContain("packages/wa-maps/src/interiors/dressing.ts");
  });

  it("leaves tests, art and the other tools out", () => {
    const allowed =
      /^packages\/wa-maps\/(package\.json$|(src|client|packs|studio|schemas|generated)\/)/;
    expect([...copied].filter((file) => !allowed.test(file)).sort()).toEqual([
      "packages/wa-maps/tools/merge-overlays.ts",
      "packages/wa-maps/tools/reconcile-plot-claims.ts",
    ]);
    expect([...copied].filter((file) => file.endsWith(".png"))).toEqual([]);
  });
});
