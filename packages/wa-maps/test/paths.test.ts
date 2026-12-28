import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { slugToDistPath } from "../src/paths.ts";

describe("slugToDistPath", () => {
  it("returns a nested POSIX-relative path without the WAM extension", () => {
    expect(slugToDistPath("maps/modules/wave-1.v2.wam")).toBe("modules/wave-1.v2");
  });

  it.each([
    ["path traversal", "maps/modules/../../outside.wam"],
    ["current-directory segment", "maps/./module.wam"],
    ["empty segment", "maps/modules//module.wam"],
    ["empty filename", "maps/modules/.wam"],
    ["dot filename after extension removal", "maps/modules/..wam"],
    ["parent filename after extension removal", "maps/modules/...wam"],
    ["POSIX absolute path", "/maps/modules/module.wam"],
    ["Windows absolute path", "C:\\maps\\modules\\module.wam"],
    ["Windows drive below maps", "maps/C:/outside.wam"],
    ["backslash traversal", "maps/modules\\..\\outside.wam"],
    ["query string", "maps/modules/module.wam?download=1"],
    ["URL fragment", "maps/modules/module.wam#area"],
    ["encoded traversal", "maps/modules/%2e%2e/outside.wam"],
    ["missing maps prefix", "modules/module.wam"],
    ["wrong extension", "maps/modules/module.tmj"],
  ])("rejects %s", (_label, slug) => {
    expect(() => slugToDistPath(slug)).toThrow(/safe "maps\/<path>\.wam" path/);
  });

  it("returns a path contained by a dist root on POSIX and Windows", () => {
    const relative = slugToDistPath("maps/events/wave-1/briefing.wam");
    const posixRoot = "/tmp/map-dist";
    const winRoot = "C:\\tmp\\map-dist";

    expect(posix.resolve(posixRoot, relative).startsWith(`${posixRoot}/`)).toBe(true);
    expect(
      win32.resolve(winRoot, relative).toLowerCase().startsWith(`${winRoot.toLowerCase()}\\`),
    ).toBe(true);
  });
});
