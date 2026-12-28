import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { readOpenPages } from "../src/server/open-pages.ts";

const repo = new URL("../../", import.meta.url);
const list = "infra/authentik/blueprints/app-forward-auth.yaml";
const isOpen = readOpenPages(readFileSync(new URL(list, repo), "utf8"));

test("everything the chat panel asks for loads inside the town, also for guests", () => {
  const folder = new URL("packages/api/src/routes/", repo);
  const asked = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap((file) => [
      ...readFileSync(new URL(file, folder), "utf8").matchAll(
        /\b(?:app\s*\.(?:get|post)|onPost)(?:<[^(]*>)?\(\s*"(\/chat[^"]*)"/gu,
      ),
    ])
    .map(([, path]) => path!);
  assert.ok(asked.length > 70);
  assert.deepEqual(
    asked.filter((path) => !isOpen(path)),
    [],
    `add these to skip_path_regex in ${list}`,
  );
});

test("everything else needs somebody signed in", () => {
  for (const path of ["/", "/characters", "/manager", "/manager/players", "/chat/panelx"]) {
    assert.equal(isOpen(path), false, path);
  }
  assert.throws(() => readOpenPages("nothing: here"), /missing/u);
});
