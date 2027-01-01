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
    .map(([, path]) =>
      path === "/chat/map-picture/:region/:version.png"
        ? `/chat/map-picture/${"a".repeat(64)}/${"b".repeat(64)}.png`
        : path!,
    );
  assert.ok(asked.length > 70);
  assert.deepEqual(
    asked.filter((path) => !isOpen(path)),
    [],
    `add these to skip_path_regex in ${list}`,
  );
});

test("navigation picture exceptions accept versioned image paths only", () => {
  const picture = `/chat/map-picture/${"a".repeat(64)}/${"b".repeat(64)}.png`;
  assert.equal(isOpen(picture), true);
  for (const path of [
    "/chat/map-picture/maps/town.wam",
    "/chat/map-picture/private.png",
    `${picture}/extra`,
    picture.replace(/\.png$/u, ".json"),
  ])
    assert.equal(isOpen(path), false, path);
});

test("everything else needs somebody signed in", () => {
  for (const path of ["/", "/characters", "/manager", "/manager/players", "/chat/panelx"]) {
    assert.equal(isOpen(path), false, path);
  }
  assert.throws(() => readOpenPages("nothing: here"), /missing/u);
});
