/**
 * Makes everything the engine needs of a game's own props from what the game's maker wrote.
 *
 *   pnpm --filter @manytowns/wa-maps game:props <game>             make it
 *   pnpm --filter @manytowns/wa-maps game:props <game> --check     say whether it is up to date
 *   pnpm --filter @manytowns/wa-maps game:props <game> --pending   what is still to be approved
 *
 * For one of the engine's own packs, <game> is its folder: themes/offices.
 *
 * docs/art.md says what goes in the game's `props` folder. Needs Python with Pillow.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertGamePropsFit } from "../packs/shipped.ts";
import { buildGamePropAssetManifest } from "../src/asset-library/prop-asset-manifest.ts";
import { REPO_ROOT } from "../src/env.ts";
import { gameMapSheets } from "../src/game-map-sheets.ts";
import { gameFolder, setGameProps } from "../src/game-props.ts";
import { gamePropFile, readGameProps } from "../src/read-game-props.ts";
// Loaded here so that a prop with the name of a wreck is found out too.
import "../src/plan/pieces.ts";

const TOOL = fileURLToPath(new URL("./game_props.py", import.meta.url));

/** What the tool could not do, in words for whoever ran it. */
export class GamePropsError extends Error {
  override name = "GamePropsError";
}

function draw(what: "sheets" | "categories" | "pending", game: string, check: boolean): void {
  const { status, stderr } = spawnSync(
    "python3",
    [TOOL, what, game, ...(check ? ["--check"] : [])],
    {
      encoding: "utf8",
      stdio: ["ignore", "inherit", "pipe"],
    },
  );
  if (status !== 0) throw new GamePropsError(stderr?.trim() || "python3 did not run.");
}

function put(folder: string, files: ReadonlyMap<string, Buffer>, check: boolean): void {
  for (const [file, bytes] of files) {
    const path = join(REPO_ROOT, folder, file);
    if (check) {
      let now: Buffer | undefined;
      try {
        now = readFileSync(path);
      } catch {}
      if (!now?.equals(bytes)) throw new GamePropsError(`${folder}/${file} is out of date.`);
      continue;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
}

/** Finished pictures of an older version, which nothing asks for any more. */
function clearOld(folder: string, files: ReadonlyMap<string, Buffer>): void {
  const tilesets = join(REPO_ROOT, folder, "tilesets");
  if (!existsSync(tilesets)) return;
  for (const file of readdirSync(tilesets)) {
    if (/\.[a-f0-9]{16}\.png$/u.test(file) && !files.has(`tilesets/${file}`)) {
      rmSync(join(tilesets, file));
    }
  }
}

export function makeGameProps(game: string, check = false): void {
  // A game may bring ground and no props. Then there are no lists of them to make.
  const hasProps = existsSync(join(REPO_ROOT, gamePropFile(game, "regions.json")));
  if (hasProps) draw("sheets", game, check);
  setGameProps(readGameProps(game));
  assertGamePropsFit();
  if (hasProps) {
    const manifest = Buffer.from(`${JSON.stringify(buildGamePropAssetManifest(), null, 2)}\n`);
    put(".", new Map([[gamePropFile(game, "manifest.json"), manifest]]), check);
    draw("categories", game, check);
  }
  const folder = `${gameFolder(game)}/map-sheets`;
  const finished = gameMapSheets();
  put(folder, finished, check);
  if (!check) clearOld(folder, finished);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [game, option, ...rest] = process.argv.slice(2);
  try {
    if (!game || rest.length > 0 || ![undefined, "--check", "--pending"].includes(option)) {
      throw new GamePropsError("Name the game's folder, and at most one of --check and --pending.");
    }
    if (option === "--pending") draw("pending", game, false);
    else {
      makeGameProps(game, option === "--check");
      console.log(option ? "The game's props are up to date." : "Made the game's props.");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
