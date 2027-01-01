import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const game = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const withEnding = (path: string) => `${path.replace(/\.[tj]s$/u, "")}.ts`;

// Its image has nothing of the other packages, so a new import builds here and fails there.
test("the image gets every file the game takes from another package", () => {
  const dockerfile = readFileSync(resolve(game, "Dockerfile"), "utf8");
  const repository = resolve(game, "..");
  const looked = new Set<string>();
  /** A file from another package, and what it takes from the files beside it. */
  const needs = (wanted: string, by: string): void => {
    if (looked.has(wanted)) return;
    looked.add(wanted);
    assert.ok(dockerfile.includes(`COPY ${wanted} /repo/${wanted}`), `${by} needs ${wanted}`);
    const code = readFileSync(resolve(repository, wanted), "utf8");
    for (const [, path] of code.matchAll(/from "(\.[^"]+)"/gu)) {
      needs(join(dirname(wanted), withEnding(path!)), wanted);
    }
  };
  for (const file of globSync("src/**/*.ts", { cwd: game })) {
    const code = readFileSync(resolve(game, file), "utf8");
    for (const [, path] of code.matchAll(/from "(?:\.\.\/)+(packages\/[^"]+)"/gu)) {
      needs(withEnding(path!), file);
    }
  }
  assert.ok(looked.size > 0);
});
