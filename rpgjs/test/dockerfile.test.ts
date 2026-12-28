import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const game = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Its image has nothing of the other packages, so a new import builds here and fails there.
test("the image gets every file the game takes from another package", () => {
  const dockerfile = readFileSync(resolve(game, "Dockerfile"), "utf8");
  for (const file of globSync("src/**/*.ts", { cwd: game })) {
    const code = readFileSync(resolve(game, file), "utf8");
    for (const [, path] of code.matchAll(/from "(?:\.\.\/)+(packages\/[^"]+)"/gu)) {
      const wanted = `${path!.replace(/\.ts$/u, "")}.ts`;
      assert.ok(dockerfile.includes(`COPY ${wanted} /repo/${wanted}`), `${file} needs ${wanted}`);
    }
  }
});
