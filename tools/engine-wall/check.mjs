/**
 * Keeps the game out of the engine.
 *
 * The engine is packages/, rpgjs/, services/ and tools/. A game is a folder in games/. A game may
 * import the engine; the engine may neither import a game nor name what belongs to one. What it
 * still does from before the split is listed in known.json, and that list only gets shorter: a new
 * link or a new file with a game's words fails, and so does a listed one that is gone.
 *
 *   node tools/engine-wall/check.mjs            fails on anything new, and on stale lines
 *   node tools/engine-wall/check.mjs --update   takes the stale lines out; it never adds one
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const KNOWN = new URL("known.json", import.meta.url);

const ENGINE = ["packages", "rpgjs", "services", "tools"];
/**
 * The check itself, the lock file, and migrations, which are never edited once applied.
 */
const LEFT_OUT = /^(?:tools\/engine-wall\/|packages\/db\/migrations\/|rpgjs\/package-lock\.json$)/;
const TEXT = /\.(?:ts|tsx|js|mjs|cjs|vue|py|sh|css|html|json|ya?ml|md)$/;
const CODE = /\.(?:ts|tsx|js|mjs|cjs|vue)$/;

/** What only a game may say: its name, its rules' words and its places, as regular expressions. */
const WORDS = JSON.parse(readFileSync(new URL("words.json", import.meta.url), "utf8")).map(
  ([source, flags]) => new RegExp(source, flags),
);

/** A quoted path into games/, or a package that is a game. */
const QUOTED = /(["'`])((?:\.{1,2}\/)+(?:[\w.-]+\/)*|@manytowns\/)([^"'`\s]+)\1/g;

/** The files of a game that one engine file points at; `gamePackages` is folder by package name. */
export function linksToGames(file, source, gamePackages) {
  const found = new Set();
  for (const [, , start, rest] of source.matchAll(QUOTED)) {
    if (start.startsWith("@")) {
      const name = start + rest.split("/")[0];
      const folder = gamePackages.get(name);
      if (folder) found.add(posix.join(folder, ...rest.split("/").slice(1)));
      continue;
    }
    const target = posix.normalize(posix.join(posix.dirname(file), start + rest));
    if (target.startsWith("games/")) found.add(target);
  }
  return [...found].sort();
}

export function namesAGame(source, words = WORDS) {
  return words.some((word) => word.test(source));
}

/** What is new, and what is listed but gone. */
export function compare(known, found) {
  const pairs = (links) =>
    Object.entries(links).flatMap(([file, targets]) => targets.map((to) => `${file} -> ${to}`));
  const both = (before, now) => ({
    added: now.filter((one) => !before.includes(one)),
    gone: before.filter((one) => !now.includes(one)),
  });
  return {
    links: both(pairs(known.links), pairs(found.links)),
    words: both(known.words, found.words),
  };
}

/** The known list without what is gone. */
export function shrink(known, found) {
  const links = Object.entries(known.links)
    .map(([file, targets]) => [file, targets.filter((to) => found.links[file]?.includes(to))])
    .filter(([, targets]) => targets.length > 0);
  return {
    links: Object.fromEntries(links),
    words: known.words.filter((file) => found.words.includes(file)),
  };
}

function tracked(...paths) {
  const listed = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate", ...paths],
    { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return listed.split("\0").filter(Boolean).sort();
}

function read(file) {
  try {
    return readFileSync(posix.join(REPO, file), "utf8");
  } catch (error) {
    // Deleted but not yet committed.
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

export function scan() {
  const gamePackages = new Map(
    tracked("games")
      .filter((file) => file.endsWith("/package.json"))
      .flatMap((file) => {
        const source = read(file);
        return source ? [[JSON.parse(source).name, posix.dirname(file)]] : [];
      }),
  );
  const links = {};
  const words = [];
  for (const file of tracked(...ENGINE)) {
    if (LEFT_OUT.test(file) || !TEXT.test(file)) continue;
    const source = read(file);
    if (source === undefined) continue;
    if (namesAGame(source)) words.push(file);
    const games = CODE.test(file) ? linksToGames(file, source, gamePackages) : [];
    if (games.length > 0) links[file] = games;
  }
  return { links, words };
}

function main() {
  const known = JSON.parse(readFileSync(KNOWN, "utf8"));
  const found = scan();
  const { links, words } = compare(known, found);
  const say = (title, lines) => {
    if (lines.length > 0)
      console.error(`\n${title}\n${lines.map((line) => `  ${line}`).join("\n")}`);
  };
  say(
    "The engine may not import a game. Turn it round, or ask the game through the join:",
    links.added,
  );
  say("These engine files now name what belongs to a game. Move that part to games/:", words.added);
  if (process.argv.includes("--update")) {
    writeFileSync(KNOWN, `${JSON.stringify(shrink(known, found), null, 2)}\n`);
    console.log(`Took ${links.gone.length} links and ${words.gone.length} files off the list.`);
  } else {
    say("Gone, so take them off the list (node tools/engine-wall/check.mjs --update):", [
      ...links.gone,
      ...words.gone,
    ]);
    if (links.gone.length + words.gone.length > 0) process.exitCode = 1;
  }
  if (links.added.length + words.added.length > 0) process.exitCode = 1;
  if (!process.exitCode) {
    const count = Object.values(found.links).flat().length;
    console.log(`Engine wall: ${count} links to a game and ${found.words.length} files left.`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
