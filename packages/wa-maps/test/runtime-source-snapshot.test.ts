import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readConfinedRegularFile } from "./fixtures/build/two-modules/fixture-lib.ts";

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "manytowns-confined-source-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe.runIf(process.platform === "linux")("immutable runtime source capture", () => {
  it("reads one confined regular file through its checked descriptor", () => {
    const root = temporaryRoot();
    mkdirSync(join(root, "assets"));
    writeFileSync(join(root, "assets/source.png"), "exact-source-bytes");

    expect(readConfinedRegularFile(root, "assets/source.png").toString("utf8")).toBe(
      "exact-source-bytes",
    );
  });

  it("rejects final, intermediate, and root symbolic links", () => {
    const parent = temporaryRoot();
    const root = join(parent, "root");
    mkdirSync(join(root, "actual"), { recursive: true });
    writeFileSync(join(root, "actual/source.png"), "source");
    symlinkSync("actual/source.png", join(root, "final-link.png"));
    symlinkSync("actual", join(root, "directory-link"));

    expect(() => readConfinedRegularFile(root, "final-link.png")).toThrow(/symbolic-link/);
    expect(() => readConfinedRegularFile(root, "directory-link/source.png")).toThrow(
      /symbolic-link/,
    );

    const rootLink = join(parent, "root-link");
    symlinkSync("root", rootLink);
    expect(() => readConfinedRegularFile(rootLink, "actual/source.png")).toThrow(
      /root must not be a symbolic link/,
    );
  });
});
