// Says whether the fixes that wait on the branch `fixes` should go out now. The timing is in
// timing.json, beside this file. An urgent fix doesn't ask.
//
//   git fetch --tags origin fixes && node tools/versions/due.mjs

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DAY = 24 * 60 * 60 * 1000;

/** `waitingSince` has the time each fix came in. All times are in milliseconds. */
export function due({ now, lastVersion, waitingSince, timing }) {
  if (waitingSince.length === 0) return { due: false, why: "No fixes are waiting." };
  const fixes = waitingSince.length === 1 ? "1 fix waits" : `${waitingSince.length} fixes wait`;
  if (now - lastVersion < timing.daysBetween * DAY)
    return { due: false, why: `${fixes}, but the last version is too recent.` };
  if (waitingSince.length >= timing.enoughToGo)
    return { due: true, why: `${fixes}, which is enough.` };
  // This is asked once a day, so what would be late by tomorrow goes today.
  if (now + DAY - Math.min(...waitingSince) > timing.longestWaitInDays * DAY)
    return { due: true, why: `${fixes}, and tomorrow would be too late.` };
  return { due: false, why: `${fixes}, and can wait for more.` };
}

function main() {
  const git = (...words) => execFileSync("git", words, { encoding: "utf8" }).trim();
  const times = (...words) =>
    git("log", "--format=%ct", ...words)
      .split("\n")
      .filter(Boolean)
      .map((time) => time * 1000);
  const last = git("describe", "--tags", "--abbrev=0", "--match", "v*", "origin/fixes");
  const { fixes: timing } = JSON.parse(
    readFileSync(new URL("timing.json", import.meta.url), "utf8"),
  );
  const answer = due({
    now: Date.now(),
    lastVersion: times("-1", last)[0],
    waitingSince: times("--first-parent", `${last}..origin/fixes`),
    timing,
  });
  console.log(`${answer.due ? "Due" : "Not due"}: ${answer.why} The last version is ${last}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
