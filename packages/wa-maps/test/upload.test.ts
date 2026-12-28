import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertCompleteDist } from "../src/world-release-bundle.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "wa-maps-upload-"));
  temporaryDirectories.push(directory);
  return directory;
}

function writeCompleteRuntime(dist: string): void {
  mkdirSync(join(dist, "demo"), { recursive: true });
  mkdirSync(join(dist, "collections", "props"), { recursive: true });
  writeFileSync(join(dist, "demo", "room.wam"), "{}\n");
  writeFileSync(join(dist, "demo", "room.tmj"), "{}\n");
  writeFileSync(join(dist, "collections", "props", "PropCollection.json"), "{}\n");
}

describe("upload build marker", () => {
  it("rejects a partial build without its completion marker", () => {
    const dist = temporaryDirectory();
    mkdirSync(join(dist, "demo"));
    writeFileSync(join(dist, "demo", "partial.tmj"), "{}");

    expect(() => assertCompleteDist(dist)).toThrow(/incomplete map build/);
  });

  it("accepts a build with the end-of-build marker", () => {
    const dist = temporaryDirectory();
    writeCompleteRuntime(dist);
    writeFileSync(join(dist, "BUILD_ID"), "test-build\n");

    expect(() => assertCompleteDist(dist)).not.toThrow();
  });

  it("rejects a BUILD_ID left behind before the prop collection was staged", () => {
    const dist = temporaryDirectory();
    mkdirSync(join(dist, "demo"), { recursive: true });
    writeFileSync(join(dist, "demo", "room.wam"), "{}\n");
    writeFileSync(join(dist, "demo", "room.tmj"), "{}\n");
    writeFileSync(join(dist, "BUILD_ID"), "test-build\n");

    expect(() => assertCompleteDist(dist)).toThrow(/PropCollection\.json.*missing or empty/);
  });

  it("rejects an explicitly development-only blockout build", () => {
    const dist = temporaryDirectory();
    writeFileSync(join(dist, "BUILD_ID"), "test-build\n");
    writeFileSync(
      join(dist, "DO_NOT_UPLOAD"),
      "Development-only map build: includes BUILD_BLOCKOUT=1 output.\n",
    );

    expect(() => assertCompleteDist(dist)).toThrow(/development-only map build/);
  });
});
