import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAT_MODULES, preloadModules } from "../src/routes/chat.ts";

describe("the browser modules under /chat/mod", () => {
  it("each have a file", () => {
    const missing = [...CHAT_MODULES].filter(([, file]) => !existsSync(file)).map(([name]) => name);
    expect(missing).toEqual([]);
  });

  it("only need others that are served too", () => {
    const scripts = [...CHAT_MODULES.keys()].map(
      (name) => `<script type="module" src="/chat/mod/${name}.js"></script>`,
    );
    const page = preloadModules(`<head></head>${scripts.join("")}`, CHAT_MODULES);
    const needed = [...page.matchAll(/href="\/chat\/mod\/([\w-]+)\.js"/gu)].map(([, name]) => name);
    expect(needed.filter((name) => !CHAT_MODULES.has(name!))).toEqual([]);
    expect(needed.length).toBe(CHAT_MODULES.size);
  });
});
