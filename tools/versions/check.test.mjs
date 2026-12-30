import assert from "node:assert/strict";
import { test } from "node:test";
import { before, newestPart, pageText, reasonsNotTo } from "./check.mjs";

const changelog = `# Changelog

## [0.3.0] - 2030-01-07

### Added

- **Kites**, for windy
  days.

### Changed

- **To update:** nothing.

## [0.2.0] - 2030-01-01

- Old.
`;
const tried = "a".repeat(40);
const ready = {
  record: { version: "0.3.0", tried },
  changedSinceBefore: null,
  triedVersion: "0.3.0",
  triedIsIncluded: true,
  changedSince: [".github/version.json", "CHANGELOG.md", "docs/versions.md"],
  version: "0.3.0",
  changelog,
};

const revision = {
  ...ready,
  record: { version: "0.3.1", tried },
  triedVersion: "0.3.1",
  changedSinceBefore: ["rpgjs/src/a.ts"],
  version: "0.3.1",
  changelog: changelog
    .replace("0.3.0", "0.3.1")
    .replace("**To update:** nothing.", "**To update:** a game has to change nothing."),
};

test("lets a tried version go", () => assert.deepEqual(reasonsNotTo(ready), []));
test("lets a tried revision go", () => assert.deepEqual(reasonsNotTo(revision), []));
test("knows what a revision follows", () => {
  assert.equal(before("0.3.0"), null);
  assert.equal(before("0.3.10"), "0.3.9");
});

const stopped = {
  "no trial": [{ record: { version: "0.3.0" } }, /tried in a full town is missing/u],
  "a trial of something else": [{ triedIsIncluded: false }, /isn't part of this/u],
  "a trial before the number went up": [{ triedVersion: "0.2.0" }, /calls itself 0\.2\.0/u],
  "code changed after the trial": [
    { changedSince: ["rpgjs/src/a.ts"] },
    /after the trial: rpgjs\/src\/a\.ts/u,
  ],
  "a script in docs changed after the trial": [{ changedSince: ["docs/a.sh"] }, /after the trial/u],
  "another number in package.json": [{ version: "0.2.0" }, /says 0\.2\.0/u],
  "a changelog that isn't closed": [
    { changelog: `## [Unreleased] (follows 0.2.0)\n\n- New.\n\n${changelog}` },
    /doesn't begin with 0\.3\.0/u,
  ],
  "no word on how to update": [
    { changelog: changelog.replace("**To update:** nothing.", "Things.") },
    /To update/u,
  ],
  "something that is no version": [{ record: { version: "soon", tried } }, /not a version/u],
};
for (const [name, [change, reason]] of Object.entries(stopped))
  test(`stops ${name}`, () =>
    assert.match(reasonsNotTo({ ...ready, ...change }).join("\n"), reason));

test("takes only the newest part, without breaks inside a paragraph", () => {
  const { text } = newestPart(changelog);
  assert.doesNotMatch(text, /Old/u);
  assert.match(text, /To update/u);
  assert.match(pageText(text), /for windy days\.\n\n### Changed/u);
  assert.equal(pageText("- One\n  - Two\n    more\n- Three"), "- One\n  - Two more\n- Three");
});

const stoppedRevisions = {
  "a revision that asks something of a game": [
    { changelog: changelog.replace("0.3.0", "0.3.1") },
    /asks nothing of a game/u,
  ],
  "a revision of something else": [{ changedSinceBefore: null }, /doesn't come after v0\.3\.0/u],
  "a revision that changes the database": [
    { changedSinceBefore: ["packages/db/migrations/engine/0099_x.sql"] },
    /changes the database/u,
  ],
};
for (const [name, [change, reason]] of Object.entries(stoppedRevisions))
  test(`stops ${name}`, () =>
    assert.match(reasonsNotTo({ ...revision, ...change }).join("\n"), reason));
