/** Resolve the game's production imports at image build time, without running its startup. */
import { readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.[cm]?[jt]sx?$/.test(entry.name) &&
        !/\.(?:d|test|spec)\.[cm]?[jt]sx?$/.test(entry.name)
        ? [path]
        : [];
    }),
  );
  return files.flat();
}

const installedPackages: Plugin = {
  name: "installed-packages",
  setup(check) {
    check.onResolve({ filter: /^[^./]/ }, async (args) => {
      if (args.pluginData === installedPackages) return;
      const found = await check.resolve(args.path, {
        importer: args.importer,
        resolveDir: args.resolveDir,
        kind: args.kind,
        pluginData: installedPackages,
      });
      // Workspace symlinks resolve to their real source paths. Third-party packages stay external,
      // so the check follows the game and engine without bundling native drivers or running code.
      return found.path.includes(`${sep}node_modules${sep}`)
        ? { path: args.path, external: true }
        : found;
    });
  },
};

export async function checkGameSource(directory: string): Promise<void> {
  const game = resolve(directory);
  const entries = await readdir(game, { withFileTypes: true });
  const roots = entries.some((entry) => entry.isDirectory() && entry.name === "src")
    ? [join(game, "src")]
    : [];
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name !== "node_modules") {
      // A game's workspace packages may have their own production sources.
      const children = await readdir(join(game, entry.name));
      if (children.includes("package.json") && children.includes("src"))
        roots.push(join(game, entry.name, "src"));
    }
  }
  const entryPoints = (await Promise.all(roots.map(sourceFiles))).flat();
  if (!entryPoints.length) throw new Error("The game has no production source to check.");
  await build({
    entryPoints,
    bundle: true,
    platform: "node",
    format: "esm",
    outdir: join(game, ".source-check"),
    write: false,
    logLevel: "silent",
    plugins: [installedPackages],
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const directory = process.argv[2];
  if (!directory) throw new Error("Name the game's folder to check.");
  await checkGameSource(directory);
}
