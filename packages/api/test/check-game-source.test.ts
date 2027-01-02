import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkGameSource } from "../src/check-game-source.ts";

const temporary: string[] = [];
async function game(source?: string) {
  const directory = await mkdtemp(join(tmpdir(), "game-source-"));
  temporary.push(directory);
  if (source !== undefined) {
    await mkdir(join(directory, "src"));
    await writeFile(join(directory, "src/main.ts"), source);
  }
  return directory;
}

async function workspaceGame(source: string) {
  const directory = await game();
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      private: true,
      scripts: { start: "pnpm --filter @game/api start" },
      dependencies: { "@game/api": "workspace:*" },
    }),
  );
  await mkdir(join(directory, "api/src"), { recursive: true });
  await writeFile(
    join(directory, "api/package.json"),
    JSON.stringify({
      name: "@game/api",
      scripts: { start: "tsx src/server.ts" },
    }),
  );
  await writeFile(join(directory, "api/src/server.ts"), source);
  return directory;
}
afterEach(async () => {
  await Promise.all(
    temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

it("checks imports without executing startup", async () => {
  const directory = await game(
    'import { n } from "./game.ts"; throw new Error(`startup ran ${n}`);',
  );
  await writeFile(join(directory, "src/game.ts"), "export const n = 1;");
  await expect(checkGameSource(directory)).resolves.toBeUndefined();
});

it("rejects removed engine content imports before startup", async () => {
  const removed = new URL("../src/map-templates/starter-town.ts", import.meta.url).pathname;
  const directory = await game(
    `import { starterTown } from ${JSON.stringify(removed)}; export const town = starterTown();`,
  );
  await expect(checkGameSource(directory)).rejects.toThrow("Could not resolve");
});

it("resolves engine workspace sources while leaving installed packages external", async () => {
  const engine = new URL("../src/app.ts", import.meta.url).pathname;
  const directory = await game(`export { buildApp } from ${JSON.stringify(engine)};`);
  await expect(checkGameSource(directory)).resolves.toBeUndefined();
});

it("checks a game's workspace packages too", async () => {
  const directory = await game("export const game = {};");
  await mkdir(join(directory, "maps/src"), { recursive: true });
  await writeFile(join(directory, "maps/package.json"), '{"name":"@game/maps"}');
  await writeFile(join(directory, "maps/src/main.ts"), 'export { map } from "./missing.ts";');
  await expect(checkGameSource(directory)).rejects.toThrow("Could not resolve");
});

it("allows startup entirely in workspace packages without running it", async () => {
  const directory = await workspaceGame(
    'import { n } from "./settings.ts"; throw new Error(`startup ran ${n}`);',
  );
  await writeFile(join(directory, "api/src/settings.ts"), "export const n = 1;");
  await expect(checkGameSource(directory)).resolves.toBeUndefined();
});

it("still checks imports when all sources are in workspace packages", async () => {
  const directory = await workspaceGame('export { game } from "./missing.ts";');
  await expect(checkGameSource(directory)).rejects.toThrow("Could not resolve");
});

it("rejects a game with no source roots", async () => {
  await expect(checkGameSource(await game())).rejects.toThrow(
    "The game has no production source to check.",
  );
});

it("rejects workspace packages containing only declarations", async () => {
  const directory = await workspaceGame("export const game = {};");
  await rm(join(directory, "api/src/server.ts"));
  await writeFile(join(directory, "api/src/types.d.ts"), "export declare const game: unknown;");
  await expect(checkGameSource(directory)).rejects.toThrow(
    "The game has no production source to check.",
  );
});
