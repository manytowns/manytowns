/**
 * Makes props and ground of the pictures in the engine's dropped-art folder.
 *
 *   pnpm --filter @manytowns/wa-maps dropped-art
 *
 * What it makes goes in games/dropped-art, for games that say `droppedArt: true` to readGameProps.
 * Neither folder is in git. docs/art.md says what goes in ("Your own sheets"). Needs Python with
 * Pillow.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "../src/env.ts";
import { DROPPED_ART, gameFolder } from "../src/game-props.ts";
import { gamePropFile } from "../src/read-game-props.ts";
import { GamePropsError, makeGameProps } from "./game-props.ts";

const TOOLS = dirname(fileURLToPath(import.meta.url));
const FROM = join(REPO_ROOT, DROPPED_ART);
const INTO = join(REPO_ROOT, gameFolder(DROPPED_ART));
const MADE = join(INTO, "made.json");

/** Everything the result depends on. */
function digest(): string {
  const all = createHash("sha256");
  const add = (folder: string, wanted: (file: string) => boolean) => {
    for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" }).sort()) {
      if (wanted(file))
        all
          .update(file)
          .update("\0")
          .update(readFileSync(join(folder, file)));
    }
  };
  add(TOOLS, (file) => /^[a-z_-]+\.(?:py|ts)$/u.test(file) && !file.startsWith("test_"));
  add(join(TOOLS, "../palette"), (file) => file.endsWith(".json"));
  add(FROM, (file) => /\.(?:png|json|zip)$/iu.test(file));
  return all.digest("hex");
}

const madeOf = (): unknown => {
  try {
    return (JSON.parse(readFileSync(MADE, "utf8")) as { from?: unknown }).from;
  } catch {
    return undefined;
  }
};

/** Says what happened, or nothing when all of it was made before. */
export function makeDroppedArt(): string {
  if (existsSync(MADE) && madeOf() === digest()) return "";
  // One that stops halfway starts again, also after somebody took back what stopped it.
  rmSync(MADE, { force: true });
  const { status, stdout, stderr } = spawnSync(
    "python3",
    ["-W", "ignore", join(TOOLS, "dropped_art.py")],
    { encoding: "utf8", maxBuffer: 1 << 26 },
  );
  if (status !== 0) throw new GamePropsError(stderr?.trim() || "python3 did not run.");
  if (existsSync(join(REPO_ROOT, gamePropFile(DROPPED_ART, "catalog.json")))) {
    makeGameProps(DROPPED_ART);
  } else {
    rmSync(join(INTO, "map-sheets"), { recursive: true, force: true });
  }
  mkdirSync(INTO, { recursive: true });
  // Counted again, since some of the files beside the pictures are new.
  writeFileSync(MADE, `${JSON.stringify({ from: digest() })}\n`);
  return stdout.trim() || "Made it again.";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    console.log(makeDroppedArt() || "Nothing in dropped-art has changed.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
