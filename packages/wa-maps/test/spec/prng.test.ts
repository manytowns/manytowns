import { describe, expect, it } from "vitest";
import {
  PRNG_VERSION_V1,
  Xoshiro256StarStarV1,
  deriveForkKey,
  deriveMasterKey,
  forkPrng,
} from "../../src/spec/prng.ts";

describe("xoshiro256ss-sha256-v1", () => {
  const master = deriveMasterKey("shelter-001", "example-world", PRNG_VERSION_V1);
  const fork = deriveForkKey(master, ["room", "interiors/shelter", "planner"]);

  it("matches the recorded master, fork, state and output vectors", () => {
    expect(master.toString("hex")).toBe(
      "4f3104c791f1912360677e7ab629fe7897927261551fb53f5a9b533a99610414",
    );
    expect(fork.toString("hex")).toBe(
      "1af9ba0160a665102596e39e7bb5d1121cdd425b70a5094e37d690843dd04ec9",
    );
    const random = Xoshiro256StarStarV1.fromForkKey(fork);
    expect(random.stateWords().map((word) => word.toString(16).padStart(16, "0"))).toEqual([
      "1065a66001baf91a",
      "12d1b57b9ee39625",
      "4e09a5705b42dd1c",
      "c94ed03d8490d637",
    ]);
    expect(
      Array.from({ length: 4 }, () => random.nextU64().toString(16).padStart(16, "0")),
    ).toEqual(["6e735d7700b24227", "ac8878bc6f2815b7", "dca517e2f42576c9", "a2f0a9eef83f272d"]);
  });

  it("normalizes seed framing to NFC", () => {
    expect(deriveMasterKey("e\u0301", "world")).toEqual(deriveMasterKey("é", "world"));
  });

  it("rejects trailing and standalone surrogate code units", () => {
    expect(() => deriveMasterKey("bad\ud800", "world")).toThrow(/unpaired high surrogate/);
    expect(() => deriveMasterKey("bad\udc00", "world")).toThrow(/unpaired low surrogate/);
  });

  it("isolates unrelated semantic forks", () => {
    const placementA = forkPrng(master, ["room", "demo/mainstreet", "placement", "a"]);
    const placementAAgain = forkPrng(master, ["room", "demo/mainstreet", "placement", "a"]);
    const decoration = forkPrng(master, ["room", "demo/mainstreet", "decoration", "a"]);
    expect(placementA.nextU64()).toBe(placementAAgain.nextU64());
    expect(placementA.nextU64()).toBe(placementAAgain.nextU64());
    expect(decoration.nextU64()).not.toBe(placementAAgain.nextU64());
  });

  it("rejects sparse fork-part arrays instead of hashing an ambiguous count", () => {
    const sparse = new Array<string>(1);
    expect(() => deriveForkKey(master, sparse)).toThrow(/sparse entry/);
  });

  it("uses a bounded unbiased integer API and validates weights", () => {
    const random = Xoshiro256StarStarV1.fromForkKey(fork);
    for (let index = 0; index < 100; index++) {
      const value = random.uniformBelow(7n);
      expect(value >= 0n && value < 7n).toBe(true);
    }
    expect(random.weightedIndex([1, 3, 2])).toBeGreaterThanOrEqual(0);
    expect(() => random.weightedIndex([1, 0])).toThrow(/positive/);
    expect(() => random.uniformBelow(0n)).toThrow(/1\.\.2\^64/);
  });
});
