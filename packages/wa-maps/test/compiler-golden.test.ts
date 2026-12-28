import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  captureCompilerFingerprint,
  validateCompilerFingerprint,
  type CompilerFingerprintV1,
} from "../src/spec/compiler-fingerprint.ts";

const goldenPath = new URL(
  "./fixtures/compiler/current/compiler-fingerprint.json",
  import.meta.url,
);
const goldenBytes = readFileSync(goldenPath, "utf8");
const golden = JSON.parse(goldenBytes) as CompilerFingerprintV1;

describe("compatibility compiler fingerprint", () => {
  it("matches the reviewed live compiler closure without a commit self-reference", () => {
    const current = captureCompilerFingerprint({ buildMode: "development" });
    validateCompilerFingerprint(golden);
    expect(`${JSON.stringify(golden, null, 2)}\n`).toBe(goldenBytes);

    if (golden.gitState === "dirty") {
      // Development-only fixtures can identify the exact uncommitted closure.
      // A publishable fixture must be regenerated from a clean source commit.
      expect(current).toEqual(golden);
      return;
    }

    expect(current.gitState).toBe("clean");
    // The digest of the compiler's source is among the fields compared, so this holds
    // whatever commit it was recorded at, also in a repository started from a copy.
    const stableProjection = (fingerprint: CompilerFingerprintV1) => {
      const { gitCommitSha: _commit, generatorVersion: _generator, ...stable } = fingerprint;
      return stable;
    };
    expect(stableProjection(current)).toEqual(stableProjection(golden));
  });

  it("records the package and semantic contract versions", () => {
    expect(golden).toMatchObject({
      packageVersion: "0.0.1",
      canonicalizationVersion: "dystopia-cjson-v1",
      cellMaskVersion: "row-spans-v1",
      prngVersion: "xoshiro256ss-sha256-v1",
      workAdventureVersion: "1.32.5",
      authorTilePx: 32,
      worldTilePx: 32,
    });
  });
});
