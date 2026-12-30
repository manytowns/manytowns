// Says what may go out today. The timing is in timing.json, beside this file. Ask once a day; an
// urgent fix doesn't ask.
//
//   git fetch --tags origin main && git fetch origin next; node tools/versions/due.mjs

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Whether a town gets anything from a change in this file. */
export const reachesATown = (file) =>
  !/^(docs|tools|\.github)\/|(^|\/)(test|tests)\/|\.test\.\w+$|(^|\/)[A-Z][A-Z-]*\.md$/u.test(file);

const days = (time) => Math.floor(time / (24 * 60 * 60 * 1000));

/**
 * Counts calendar days, so that a version that came out late yesterday doesn't hold up today's.
 * `onMain` and `onNext` are the files that changed there since the last version.
 */
export function due({ now, lastVersion, lastSubVersion, onMain, onNext, timing }) {
  if (
    onNext.some(reachesATown) &&
    days(now) - days(lastSubVersion) >= timing.daysBetweenSubVersions
  )
    return "sub-version";
  if (onMain.some(reachesATown) && days(now) - days(lastVersion) >= timing.daysBetweenRevisions)
    return "revision";
  return "nothing";
}

function main() {
  const git = (...words) => execFileSync("git", words, { encoding: "utf8" }).trim();
  const lines = (...words) =>
    git(...words)
      .split("\n")
      .filter(Boolean);
  const newest = (last) => {
    const tag = lines("tag", "--merged", "origin/main", "--sort=-v:refname").find((name) =>
      last.test(name),
    );
    return { tag, time: tag ? git("log", "-1", "--format=%ct", tag) * 1000 : 0 };
  };
  const version = newest(/^v\d+\.\d+\.\d+$/u);
  const sub = newest(/^v\d+\.\d+\.0$/u);
  const hasNext = lines("branch", "--remotes", "--list", "origin/next").length > 0;
  const answer = due({
    now: Date.now(),
    lastVersion: version.time,
    lastSubVersion: sub.time,
    onMain: lines("diff", "--name-only", version.tag, "origin/main"),
    onNext: hasNext ? lines("diff", "--name-only", "origin/main...origin/next") : [],
    timing: JSON.parse(readFileSync(new URL("timing.json", import.meta.url), "utf8")),
  });
  console.log(
    `Due: ${answer}. The last version is ${version.tag}, the last sub-version ${sub.tag ?? "none"}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
