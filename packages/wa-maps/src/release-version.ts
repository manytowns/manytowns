export const RELEASE_BUMP_CLASSES = ["patch", "minor", "major"] as const;
export const MAX_RELEASE_VERSION_LENGTH = 128;

export type ReleaseBumpClass = (typeof RELEASE_BUMP_CLASSES)[number];

const CORE_SEMVER_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export class ReleaseVersionError extends Error {
  constructor(message: string) {
    super(`Release version: ${message}`);
    this.name = "ReleaseVersionError";
  }
}

/**
 * Parse the project release identity. Only canonical SemVer core versions are
 * accepted: exactly x.y.z, with no prefix, leading zeroes, prerelease, or build
 * metadata. The string form is retained so large numeric identifiers remain
 * exact rather than passing through JavaScript numbers.
 */
export function parseReleaseVersion(value: unknown, label = "releaseVersion"): string {
  const match =
    typeof value === "string" && value.length <= MAX_RELEASE_VERSION_LENGTH
      ? CORE_SEMVER_PATTERN.exec(value)
      : null;
  if (!match || match[0] !== value) {
    throw new ReleaseVersionError(
      `${label} must be canonical core SemVer x.y.z of at most ${MAX_RELEASE_VERSION_LENGTH} characters`,
    );
  }
  return value;
}

export function parseReleaseBumpClass(
  value: unknown,
  label = "bumpClass",
): ReleaseBumpClass {
  if (typeof value !== "string" || !RELEASE_BUMP_CLASSES.includes(value as ReleaseBumpClass)) {
    throw new ReleaseVersionError(`${label} must be patch, minor, or major`);
  }
  return value as ReleaseBumpClass;
}

function components(version: string): [major: bigint, minor: bigint, patch: bigint] {
  const match = CORE_SEMVER_PATTERN.exec(parseReleaseVersion(version));
  if (!match) throw new ReleaseVersionError("releaseVersion could not be parsed");
  return [BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!)];
}

/** Compare two canonical release versions without numeric precision loss. */
export function compareReleaseVersions(left: string, right: string): number {
  const leftParts = components(left);
  const rightParts = components(right);
  for (let index = 0; index < leftParts.length; index += 1) {
    const leftPart = leftParts[index]!;
    const rightPart = rightParts[index]!;
    if (leftPart < rightPart) return -1;
    if (leftPart > rightPart) return 1;
  }
  return 0;
}

/** Return the one canonical immediate successor for the selected bump class. */
export function nextReleaseVersion(
  predecessorVersion: string,
  bumpClass: ReleaseBumpClass,
): string {
  const [major, minor, patch] = components(predecessorVersion);
  const parsedBump = parseReleaseBumpClass(bumpClass);
  if (parsedBump === "major") return `${major + 1n}.0.0`;
  if (parsedBump === "minor") return `${major}.${minor + 1n}.0`;
  return `${major}.${minor}.${patch + 1n}`;
}

/**
 * Fail closed on skipped, repeated, downgraded, or misclassified versions.
 * Returns the canonical release version for convenient parser composition.
 */
export function assertReleaseVersionSuccessor(
  releaseVersion: unknown,
  predecessorVersion: unknown,
  bumpClass: unknown,
): string {
  const current = parseReleaseVersion(releaseVersion);
  const predecessor = parseReleaseVersion(predecessorVersion, "predecessor releaseVersion");
  const parsedBump = parseReleaseBumpClass(bumpClass);
  const expected = nextReleaseVersion(predecessor, parsedBump);
  if (current !== expected) {
    throw new ReleaseVersionError(
      `${current} is not the ${parsedBump} successor of ${predecessor}; expected ${expected}`,
    );
  }
  return current;
}

/** True when `left` ≤ `right` on the release line (numeric semver compare). */
export function releaseVersionAtMost(left: unknown, right: unknown): boolean {
  const a = parseReleaseVersion(left).split(".").map(Number);
  const b = parseReleaseVersion(right).split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (a[index]! !== b[index]!) return a[index]! < b[index]!;
  }
  return true;
}
