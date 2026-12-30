import assert from "node:assert/strict";
import { test } from "node:test";
import { due, reachesATown } from "./due.mjs";

const at = (day, hour) => Date.UTC(2030, 0, day, hour);
const waiting = {
  now: at(10, 14),
  lastVersion: at(9, 20),
  lastSubVersion: at(5, 14),
  onMain: ["rpgjs/src/a.ts"],
  onNext: [],
  timing: { daysBetweenRevisions: 1, daysBetweenSubVersions: 7 },
};

test("a revision goes the day after the last version, even a late one", () =>
  assert.equal(due(waiting), "revision"));
test("never two in a day", () =>
  assert.equal(due({ ...waiting, lastVersion: at(10, 1) }), "nothing"));
test("nothing goes when nothing reaches a town", () =>
  assert.equal(due({ ...waiting, onMain: ["docs/art.md", "rpgjs/test/a.test.ts"] }), "nothing"));
test("what asks something of a game waits for its week", () => {
  const next = { ...waiting, onNext: ["packages/api/src/a.ts"] };
  assert.equal(due(next), "revision");
  assert.equal(due({ ...next, lastSubVersion: at(3, 23) }), "sub-version");
});
test("knows what a town gets", () => {
  for (const file of [
    "rpgjs/src/a.ts",
    "assets/a.png",
    "docker-compose.yml",
    "infra/town/readme.txt",
  ])
    assert.equal(reachesATown(file), true, file);
  for (const file of [
    "CHANGELOG.md",
    "packages/theme/README.md",
    ".github/version.json",
    "tools/a.mjs",
  ])
    assert.equal(reachesATown(file), false, file);
});
