import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadBlockoutSpec } from "../src/build.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryPath(name: string): string {
  const directory = mkdtempSync(join(tmpdir(), "wa-maps-build-"));
  temporaryDirectories.push(directory);
  return join(directory, name);
}

describe("development blockout loading", () => {
  it("ignores a present local blockout unless explicitly enabled", () => {
    const path = temporaryPath("blockout-grid.json");
    writeFileSync(path, JSON.stringify({ source: "local-only" }));

    expect(loadBlockoutSpec(path, false)).toBeUndefined();
  });

  it("fails when explicitly enabled without a generated blockout", () => {
    const path = temporaryPath("missing-blockout.json");

    expect(() => loadBlockoutSpec(path, true)).toThrow(/BUILD_BLOCKOUT=1.*no blockout spec/);
  });

  it("loads the generated spec when explicitly enabled", () => {
    const path = temporaryPath("blockout-grid.json");
    const spec = {
      source: "concept.png",
      width: 1,
      height: 1,
      gids: [0],
    };
    writeFileSync(path, JSON.stringify(spec));

    expect(loadBlockoutSpec(path, true)).toEqual(spec);
  });
});
