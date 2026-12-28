import { describe, expect, it } from "vitest";
import {
  MAX_RELEASE_VERSION_LENGTH,
  assertReleaseVersionSuccessor,
  compareReleaseVersions,
  nextReleaseVersion,
  parseReleaseBumpClass,
  parseReleaseVersion,
} from "../src/release-version.ts";

describe("official release versions", () => {
  it.each(["0.0.0", "0.1.0", "1.2.3", "10.20.300", "9007199254740993.0.0"])(
    "accepts canonical core SemVer %s without numeric precision loss",
    (version) => {
      expect(parseReleaseVersion(version)).toBe(version);
    },
  );

  it.each([
    "",
    "v1.2.3",
    "1",
    "1.2",
    "1.2.3.4",
    "01.2.3",
    "1.02.3",
    "1.2.03",
    "1.2.3-alpha",
    "1.2.3+build",
    " 1.2.3",
    "1.2.3 ",
    "1.2.3\n",
    "1.2.3\r\n",
    "+1.2.3",
  ])("rejects non-canonical version %j", (version) => {
    expect(() => parseReleaseVersion(version)).toThrow(/canonical core SemVer/);
  });

  it("computes the one immediate patch, minor, or major successor", () => {
    expect(nextReleaseVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(nextReleaseVersion("1.2.3", "minor")).toBe("1.3.0");
    expect(nextReleaseVersion("1.2.3", "major")).toBe("2.0.0");
    expect(nextReleaseVersion("9007199254740993.9.9", "major")).toBe("9007199254740994.0.0");
  });

  it("orders versions numerically without timestamp or number precision authority", () => {
    expect(compareReleaseVersions("9.10.0", "9.9.999")).toBeGreaterThan(0);
    expect(compareReleaseVersions("9.9.999", "9.10.0")).toBeLessThan(0);
    expect(compareReleaseVersions("1.2.3", "1.2.3")).toBe(0);
    expect(
      compareReleaseVersions("9007199254740993.0.0", "9007199254740992.999999999999.999"),
    ).toBeGreaterThan(0);
  });

  it("accepts a 128-character wire version and rejects a 129-character successor", () => {
    const acceptedPredecessor = `1.1.${"9".repeat(123)}`;
    const acceptedSuccessor = `1.1.1${"0".repeat(123)}`;
    expect(acceptedPredecessor).toHaveLength(MAX_RELEASE_VERSION_LENGTH - 1);
    expect(acceptedSuccessor).toHaveLength(MAX_RELEASE_VERSION_LENGTH);
    expect(parseReleaseVersion(acceptedSuccessor)).toBe(acceptedSuccessor);
    expect(nextReleaseVersion(acceptedPredecessor, "patch")).toBe(acceptedSuccessor);
    expect(assertReleaseVersionSuccessor(acceptedSuccessor, acceptedPredecessor, "patch")).toBe(
      acceptedSuccessor,
    );

    const maximumPredecessor = `1.1.${"9".repeat(124)}`;
    const oversizedSuccessor = `1.1.1${"0".repeat(124)}`;
    expect(maximumPredecessor).toHaveLength(MAX_RELEASE_VERSION_LENGTH);
    expect(nextReleaseVersion(maximumPredecessor, "patch")).toBe(oversizedSuccessor);
    expect(oversizedSuccessor).toHaveLength(MAX_RELEASE_VERSION_LENGTH + 1);
    expect(() => parseReleaseVersion(oversizedSuccessor)).toThrow(/at most 128 characters/);
  });

  it.each([
    ["1.2.3", "1.2.3", "patch"],
    ["1.2.5", "1.2.3", "patch"],
    ["1.3.1", "1.2.3", "minor"],
    ["2.1.0", "1.2.3", "major"],
    ["1.3.0", "1.2.3", "patch"],
  ])("rejects non-immediate transition %s from %s as %s", (current, predecessor, bump) => {
    expect(() => assertReleaseVersionSuccessor(current, predecessor, bump)).toThrow(
      /is not the .* successor/,
    );
  });

  it("rejects unsupported bump classes", () => {
    expect(() => parseReleaseBumpClass("bootstrap")).toThrow(/patch, minor, or major/);
    expect(() => parseReleaseBumpClass("PATCH")).toThrow(/patch, minor, or major/);
  });
});
