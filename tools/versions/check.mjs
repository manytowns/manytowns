// Says whether the version in .github/version.json may be published, and writes what its page
// says. That file holds the version, and the commit that was tried in a full town. See docs/versions.md.
//
//   node tools/versions/check.mjs [file for the page's text]

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RECORD = ".github/version.json";

// What may change after the trial: nothing that runs in a town.
const maySkipTheTrial = (file) =>
  file === RECORD || file === "CHANGELOG.md" || (file.startsWith("docs/") && file.endsWith(".md"));

// How the changelog says that a game can take a version without doing anything.
const NOTHING_TO_DO = /^- \*\*To update:\*\* a game has to change nothing\./mu;

/** The newest part of the changelog: its version, whether it has a date, and its text. */
export function newestPart(changelog) {
  const [, heading = "", text = ""] =
    /^## (.*)\n([\s\S]*?)(?=^## |$(?![\s\S]))/mu.exec(changelog) ?? [];
  const [, version = null] =
    /^\[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/u.exec(heading.trim()) ?? [];
  return { version, text: text.trim() };
}

/** The version that a revision follows, or null for a sub-version. */
export function before(version) {
  const [, start, last] = /^(\d+\.\d+\.)(\d+)$/u.exec(version ?? "") ?? [];
  return Number(last) > 0 ? `${start}${last - 1}` : null;
}

/** Every reason not to publish. None means it may go. */
export function reasonsNotTo({
  record,
  triedVersion,
  triedIsIncluded,
  changedSince,
  changedSinceBefore,
  version,
  changelog,
}) {
  const reasons = [];
  const part = newestPart(changelog);
  const follows = before(record.version);
  if (!/^\d+\.\d+\.\d+$/u.test(record.version ?? ""))
    reasons.push(`${record.version} is not a version`);
  if (follows) {
    if (!changedSinceBefore) reasons.push(`it doesn't come after v${follows}`);
    else if (changedSinceBefore.some((file) => file.startsWith("packages/db/migrations/")))
      reasons.push("it changes the database, which a revision never does");
    if (part.version === record.version && !NOTHING_TO_DO.test(part.text))
      reasons.push(
        'a revision asks nothing of a game: "**To update:** a game has to change nothing."',
      );
  }
  if (!/^[0-9a-f]{40}$/u.test(record.tried ?? ""))
    reasons.push("the commit that was tried in a full town is missing");
  else if (!triedIsIncluded) reasons.push(`${record.tried} was tried, but isn't part of this`);
  else {
    if (triedVersion !== record.version)
      reasons.push(`what was tried calls itself ${triedVersion}, not ${record.version}`);
    const untried = changedSince.filter((file) => !maySkipTheTrial(file));
    if (untried.length > 0) reasons.push(`changed after the trial: ${untried.join(", ")}`);
  }
  if (version !== record.version)
    reasons.push(`packages/api/package.json says ${version}, not ${record.version}`);
  if (part.version !== record.version)
    reasons.push(`CHANGELOG.md doesn't begin with ${record.version} and its date`);
  else if (!/^### Changed\n+- \*\*To update\b/mu.test(part.text))
    reasons.push('"To update" isn\'t the first line under "Changed" in CHANGELOG.md');
  return reasons;
}

/** The changelog's text for GitHub's page, which would show every line break inside a paragraph. */
export const pageText = (text) => text.replace(/([^\n])\n +(?=[^\s-])/gu, "$1 ");

function say(go, words) {
  console.log(words);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `go=${go}\n`);
}

function main(pageFile) {
  const git = (...words) => execFileSync("git", words, { encoding: "utf8" }).trim();
  const changed = (from) =>
    git("diff", "--name-only", "--no-renames", from, "HEAD").split("\n").filter(Boolean);
  const isIncluded = (commit) => {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", commit, "HEAD"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  const record = JSON.parse(readFileSync(RECORD, "utf8"));
  if (git("tag", "--list", `v${record.version}`))
    return say(false, `${record.version} is published already.`);
  const changelog = readFileSync("CHANGELOG.md", "utf8");
  const triedIsIncluded = /^[0-9a-f]{40}$/u.test(record.tried ?? "") && isIncluded(record.tried);
  const follows = before(record.version);
  const reasons = reasonsNotTo({
    record,
    triedVersion:
      triedIsIncluded &&
      JSON.parse(git("show", `${record.tried}:packages/api/package.json`)).version,
    triedIsIncluded,
    changedSince: triedIsIncluded ? changed(record.tried) : [],
    changedSinceBefore: follows && isIncluded(`v${follows}`) ? changed(`v${follows}`) : null,
    version: JSON.parse(readFileSync("packages/api/package.json", "utf8")).version,
    changelog,
  });
  if (reasons.length > 0) {
    console.error(`Not ready to publish:\n${reasons.map((reason) => `- ${reason}`).join("\n")}`);
    process.exit(1);
  }
  if (pageFile) writeFileSync(pageFile, `${pageText(newestPart(changelog).text)}\n`);
  say(true, `${record.version} may be published.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2]);
