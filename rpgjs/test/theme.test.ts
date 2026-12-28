import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { readTheme } from "../../packages/theme/src/index.ts";

const at = (path: string) => new URL(path, import.meta.url).pathname;
const theme = readTheme(at("../../packages/theme/manytowns"));
const css = theme.css("map", "/theme");

test("the page asks for no color or shape that the look doesn't have", () => {
  const files = readdirSync(at("../src/client"), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => readFileSync(at(`../src/client/${name}`), "utf8"));
  const looked = files.flatMap((text) => [...text.matchAll(/\blook\("([\w-]+)"\)/gu)]);
  assert.ok(looked.length > 0);
  for (const [, name] of looked) assert.ok(css.includes(`--${name}:`), name);

  const page = readFileSync(at("../src/style.css"), "utf8");
  const own = new Set([...page.matchAll(/^\s*--([\w-]+):/gmu)].map(([, name]) => name));
  const set = files.join("\n");
  for (const [, name] of page.matchAll(/var\(--([\w-]+)/gu)) {
    if (own.has(name) || set.includes(`--${name}`)) continue;
    assert.ok(css.includes(`--${name}:`), name);
  }
});
