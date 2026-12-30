/**
 * Parse the repo CHANGELOG.md's `[Unreleased]` section into the deterministic
 * changelog JSON embedded in a release archive.
 *
 * This is the single implementation of the changelog format. The preflight and
 * the approval service validate only the *derived JSON* (shape, bounds, version
 * binding), never the markdown, so the format cannot drift across languages.
 * Deliberately outside `packages/wa-maps/src`: the compiler-source closure and
 * its golden fixtures must not depend on release-notes tooling.
 */

import { readFileSync } from "node:fs";

export const WORLD_RELEASE_CHANGELOG_SCHEMA = "world-release-changelog@1";
export const CHANGELOG_CATEGORIES = [
  "added",
  "changed",
  "fixed",
  "removed",
  "deprecated",
  "security",
] as const;
export type ChangelogCategory = (typeof CHANGELOG_CATEGORIES)[number];

export const MAX_CHANGELOG_ENTRIES = 150;
export const MAX_CHANGELOG_ENTRY_CHARS = 500;
export const MAX_CHANGELOG_SOURCE_BYTES = 1024 * 1024;
/**
 * Bound on the DERIVED JSON, deliberately stricter than the verifiers' 64KiB
 * acceptance: a maximum-size record (128KiB -> 174,764 base64 chars) plus a
 * 60,000-byte changelog (80,000 base64 chars) plus envelope overhead stays
 * under the approval service's 256KiB body limit, so a prepared archive can
 * never produce a registration the transport rejects.
 */
export const MAX_CHANGELOG_JSON_BYTES = 60_000;

export interface ChangelogEntry {
  category: ChangelogCategory;
  text: string;
}

export interface ReleaseChangelog {
  schemaVersion: typeof WORLD_RELEASE_CHANGELOG_SCHEMA;
  releaseVersion: string;
  predecessorVersion: string;
  entries: ChangelogEntry[];
}

export class ChangelogError extends Error {}

const UNRELEASED_HEADING = /^## \[Unreleased\] \(follows (\d+\.\d+\.\d+)\)\s*$/u;
const SECTION_HEADING = /^## /u;
const CATEGORY_HEADING = /^### (\S.*?)\s*$/u;
const BULLET = /^- (\S.*)$/u;
const CONTINUATION = /^ {2,}(\S.*)$/u;

const CATEGORY_BY_HEADING = new Map<string, ChangelogCategory>(
  CHANGELOG_CATEGORIES.map((category) => [
    category[0]!.toUpperCase() + category.slice(1),
    category,
  ]),
);

/** Archive entry name for one release's embedded changelog. */
export function changelogArchiveEntryName(releaseVersion: string): string {
  return `changelog/CHANGELOG-${releaseVersion}.json`;
}

/**
 * Extract and validate the `[Unreleased]` section.
 *
 * Fails loud on: a missing or mis-stamped section, unknown category headings,
 * prose that is neither a bullet nor a continuation line, zero entries, or any
 * bound violation. A hard failure here aborts release preparation before any
 * build work, which is the entire point: the gate is what keeps the file alive.
 */
/**
 * Read the `[Unreleased] (follows X)` version base from a CHANGELOG file
 * without consuming the section. The release line is shared by app and world
 * releases, so the file — not any release record — is the authority on what
 * the next version succeeds.
 */
export function readChangelogFollows(path: string): string {
  const markdown = readFileSync(path, "utf8");
  if (Buffer.byteLength(markdown, "utf8") > MAX_CHANGELOG_SOURCE_BYTES) {
    throw new ChangelogError("CHANGELOG.md exceeds the bounded source size");
  }
  const lines = markdown.split(/\r?\n/u);
  const heading = lines.find((line) => UNRELEASED_HEADING.test(line));
  if (!heading) {
    const anyUnreleased = lines.some((line) => /^## \[Unreleased\]/u.test(line));
    throw new ChangelogError(
      anyUnreleased
        ? 'CHANGELOG.md [Unreleased] heading must be exactly "## [Unreleased] (follows x.y.z)"'
        : "CHANGELOG.md has no [Unreleased] section; add one before preparing a release",
    );
  }
  return UNRELEASED_HEADING.exec(heading)![1]!;
}

export function parseUnreleasedChangelog(args: {
  markdown: string;
  releaseVersion: string;
  predecessorVersion: string;
}): ReleaseChangelog {
  if (Buffer.byteLength(args.markdown, "utf8") > MAX_CHANGELOG_SOURCE_BYTES) {
    throw new ChangelogError("CHANGELOG.md exceeds the bounded source size");
  }
  const lines = args.markdown.split(/\r?\n/u);
  let index = lines.findIndex((line) => UNRELEASED_HEADING.test(line));
  if (index < 0) {
    const anyUnreleased = lines.some((line) => /^## \[Unreleased\]/u.test(line));
    throw new ChangelogError(
      anyUnreleased
        ? "CHANGELOG.md [Unreleased] heading must be exactly " +
            `"## [Unreleased] (follows ${args.predecessorVersion})"`
        : "CHANGELOG.md has no [Unreleased] section; add one before preparing a release",
    );
  }
  const follows = UNRELEASED_HEADING.exec(lines[index]!)![1]!;
  if (follows !== args.predecessorVersion) {
    throw new ChangelogError(
      `CHANGELOG.md [Unreleased] follows ${follows} but the release predecessor is ` +
        `${args.predecessorVersion}; rotate the released section and restamp [Unreleased]`,
    );
  }

  const entries: ChangelogEntry[] = [];
  let category: ChangelogCategory | undefined;
  // A continuation may only extend a bullet under the CURRENT category; a
  // heading resets this so an indented line under a fresh category fails loud
  // instead of silently gluing onto the previous category's last entry.
  let extendable: ChangelogEntry | undefined;
  for (index += 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (SECTION_HEADING.test(line)) break;
    if (line.trim() === "") continue;
    const heading = CATEGORY_HEADING.exec(line);
    if (heading) {
      category = CATEGORY_BY_HEADING.get(heading[1]!);
      extendable = undefined;
      if (category === undefined) {
        throw new ChangelogError(
          `CHANGELOG.md has an unknown category heading "### ${heading[1]!}"; use one of: ` +
            [...CATEGORY_BY_HEADING.keys()].join(", "),
        );
      }
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      if (category === undefined) {
        throw new ChangelogError(
          "CHANGELOG.md [Unreleased] entry appears before any category heading",
        );
      }
      extendable = { category, text: bullet[1]! };
      entries.push(extendable);
      continue;
    }
    const continuation = CONTINUATION.exec(line);
    if (continuation && extendable !== undefined) {
      extendable.text = `${extendable.text} ${continuation[1]!}`;
      continue;
    }
    throw new ChangelogError(
      `CHANGELOG.md [Unreleased] line is neither a category, bullet, nor continuation: ${line}`,
    );
  }

  if (entries.length === 0) {
    throw new ChangelogError(
      "CHANGELOG.md [Unreleased] has no entries; a release must ship authored notes",
    );
  }
  if (entries.length > MAX_CHANGELOG_ENTRIES) {
    throw new ChangelogError(
      `CHANGELOG.md [Unreleased] has ${entries.length} entries; the bound is ${MAX_CHANGELOG_ENTRIES}`,
    );
  }
  for (const entry of entries) {
    if (entry.text.length > MAX_CHANGELOG_ENTRY_CHARS) {
      throw new ChangelogError(
        `CHANGELOG.md entry exceeds ${MAX_CHANGELOG_ENTRY_CHARS} characters: ` +
          `${entry.text.slice(0, 60)}…`,
      );
    }
  }
  return {
    schemaVersion: WORLD_RELEASE_CHANGELOG_SCHEMA,
    releaseVersion: args.releaseVersion,
    predecessorVersion: args.predecessorVersion,
    entries,
  };
}

/** Deterministic bytes: fixed key order, no whitespace variance, one newline. */
export function encodeReleaseChangelog(changelog: ReleaseChangelog): Uint8Array {
  const canonical = {
    schemaVersion: changelog.schemaVersion,
    releaseVersion: changelog.releaseVersion,
    predecessorVersion: changelog.predecessorVersion,
    entries: changelog.entries.map((entry) => ({
      category: entry.category,
      text: entry.text,
    })),
  };
  return Buffer.from(`${JSON.stringify(canonical)}\n`, "utf8");
}

export function loadReleaseChangelog(args: {
  path: string;
  releaseVersion: string;
  predecessorVersion: string;
}): { changelog: ReleaseChangelog; jsonBytes: Uint8Array } {
  let markdown: string;
  try {
    markdown = readFileSync(args.path, "utf8");
  } catch (error) {
    throw new ChangelogError(
      `CHANGELOG.md is unreadable at ${args.path}: ${(error as Error).message}`,
    );
  }
  const changelog = parseUnreleasedChangelog({
    markdown,
    releaseVersion: args.releaseVersion,
    predecessorVersion: args.predecessorVersion,
  });
  const jsonBytes = encodeReleaseChangelog(changelog);
  if (jsonBytes.byteLength > MAX_CHANGELOG_JSON_BYTES) {
    throw new ChangelogError(
      `derived changelog JSON is ${jsonBytes.byteLength} bytes; the bound is ` +
        `${MAX_CHANGELOG_JSON_BYTES} — shorten the [Unreleased] notes`,
    );
  }
  return { changelog, jsonBytes };
}
