import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ChangelogError,
  MAX_CHANGELOG_ENTRIES,
  MAX_CHANGELOG_ENTRY_CHARS,
  MAX_CHANGELOG_JSON_BYTES,
  changelogArchiveEntryName,
  encodeReleaseChangelog,
  loadReleaseChangelog,
  parseUnreleasedChangelog,
  readChangelogFollows,
} from "../tools/release-changelog.ts";

const VERSIONS = { releaseVersion: "0.1.2", predecessorVersion: "0.1.1" };

function markdown(unreleased: string): string {
  return [
    "# Changelog",
    "",
    "Prose preamble that the parser must ignore.",
    "",
    unreleased,
    "",
    "## [0.1.1] - 2026-08-04",
    "",
    "### Added",
    "",
    "- A released entry the parser must not read.",
    "",
  ].join("\n");
}

describe("parseUnreleasedChangelog", () => {
  it("parses categories, bullets, and continuation lines from [Unreleased] only", () => {
    const changelog = parseUnreleasedChangelog({
      markdown: markdown(
        [
          "## [Unreleased] (follows 0.1.1)",
          "",
          "### Added",
          "",
          "- A brand new thing",
          "- A wrapped entry that continues",
          "  onto the next line.",
          "",
          "### Fixed",
          "",
          "- A repaired thing",
        ].join("\n"),
      ),
      ...VERSIONS,
    });
    expect(changelog).toEqual({
      schemaVersion: "world-release-changelog@1",
      releaseVersion: "0.1.2",
      predecessorVersion: "0.1.1",
      entries: [
        { category: "added", text: "A brand new thing" },
        { category: "added", text: "A wrapped entry that continues onto the next line." },
        { category: "fixed", text: "A repaired thing" },
      ],
    });
  });

  it("rejects a missing [Unreleased] section with an actionable message", () => {
    expect(() => parseUnreleasedChangelog({ markdown: "# Changelog\n", ...VERSIONS })).toThrow(
      /no \[Unreleased\] section/u,
    );
  });

  it("rejects a mis-stamped follows version and names both versions", () => {
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown("## [Unreleased] (follows 0.1.0)\n\n### Added\n\n- Entry"),
        ...VERSIONS,
      }),
    ).toThrow(/follows 0\.1\.0 but the release predecessor is 0\.1\.1/u);
  });

  it("rejects an [Unreleased] heading without a follows stamp", () => {
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown("## [Unreleased]\n\n### Added\n\n- Entry"),
        ...VERSIONS,
      }),
    ).toThrow(/must be exactly "## \[Unreleased\] \(follows 0\.1\.1\)"/u);
  });

  it("rejects an empty [Unreleased] section", () => {
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown("## [Unreleased] (follows 0.1.1)"),
        ...VERSIONS,
      }),
    ).toThrow(/no entries/u);
  });

  it("rejects unknown category headings, bullets before a category, and stray prose", () => {
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown("## [Unreleased] (follows 0.1.1)\n\n### Balance\n\n- Entry"),
        ...VERSIONS,
      }),
    ).toThrow(ChangelogError);
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown("## [Unreleased] (follows 0.1.1)\n\n- Entry"),
        ...VERSIONS,
      }),
    ).toThrow(/before any category heading/u);
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown("## [Unreleased] (follows 0.1.1)\n\n### Added\n\nStray prose."),
        ...VERSIONS,
      }),
    ).toThrow(/neither a category, bullet, nor continuation/u);
  });

  it("enforces the entry-count and entry-length bounds", () => {
    const bullets = Array.from({ length: MAX_CHANGELOG_ENTRIES + 1 }, (_, i) => `- Entry ${i}`);
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown(`## [Unreleased] (follows 0.1.1)\n\n### Added\n\n${bullets.join("\n")}`),
        ...VERSIONS,
      }),
    ).toThrow(/the bound is/u);
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown(
          `## [Unreleased] (follows 0.1.1)\n\n### Added\n\n- ${"x".repeat(
            MAX_CHANGELOG_ENTRY_CHARS + 1,
          )}`,
        ),
        ...VERSIONS,
      }),
    ).toThrow(/exceeds 500 characters/u);
  });
});

describe("parseUnreleasedChangelog continuation reset", () => {
  it("rejects an indented line under a fresh category instead of gluing it to the previous entry", () => {
    expect(() =>
      parseUnreleasedChangelog({
        markdown: markdown(
          [
            "## [Unreleased] (follows 0.1.1)",
            "",
            "### Added",
            "",
            "- entry one",
            "",
            "### Fixed",
            "  Players no longer lose items on death.",
          ].join("\n"),
        ),
        ...VERSIONS,
      }),
    ).toThrow(/neither a category, bullet, nor continuation/u);
  });
});

describe("loadReleaseChangelog", () => {
  it("reads a real file and enforces the derived-JSON bound", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "changelog-test-"));
    try {
      const path = join(dir, "CHANGELOG.md");
      writeFileSync(
        path,
        markdown("## [Unreleased] (follows 0.1.1)\n\n### Changed\n\n- One entry"),
      );
      const { changelog, jsonBytes } = loadReleaseChangelog({ path, ...VERSIONS });
      expect(changelog.entries).toHaveLength(1);
      expect(jsonBytes.byteLength).toBeLessThanOrEqual(MAX_CHANGELOG_JSON_BYTES);

      // Escape-dense notes whose markdown passes every source bound but whose
      // derived JSON exceeds the embed bound must fail at prepare, not at a
      // downstream verifier with a misattributed message.
      const dense = Array.from({ length: 100 }, () => `- ${'"'.repeat(498)}`).join("\n");
      writeFileSync(path, markdown(`## [Unreleased] (follows 0.1.1)\n\n### Changed\n\n${dense}`));
      expect(() => loadReleaseChangelog({ path, ...VERSIONS })).toThrow(
        /derived changelog JSON is \d+ bytes/u,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails with a readable message when the file is missing", () => {
    expect(() => loadReleaseChangelog({ path: "/nonexistent/CHANGELOG.md", ...VERSIONS })).toThrow(
      /unreadable/u,
    );
  });
});

describe("readChangelogFollows", () => {
  it("returns the [Unreleased] follows version without consuming the section", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "changelog-follows-"));
    try {
      const path = join(dir, "CHANGELOG.md");
      writeFileSync(path, markdown("## [Unreleased] (follows 0.1.10)\n\n### Added\n\n- An entry"));
      expect(readChangelogFollows(path)).toBe("0.1.10");

      writeFileSync(path, markdown("## [Unreleased]\n\n### Added\n\n- An entry"));
      expect(() => readChangelogFollows(path)).toThrow(/must be exactly/u);

      writeFileSync(path, markdown("### Added\n\n- An entry"));
      expect(() => readChangelogFollows(path)).toThrow(/no \[Unreleased\] section/u);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("encodeReleaseChangelog", () => {
  it("is deterministic and newline-terminated", () => {
    const changelog = parseUnreleasedChangelog({
      markdown: markdown("## [Unreleased] (follows 0.1.1)\n\n### Changed\n\n- One entry"),
      ...VERSIONS,
    });
    const first = Buffer.from(encodeReleaseChangelog(changelog));
    const second = Buffer.from(encodeReleaseChangelog(changelog));
    expect(first.equals(second)).toBe(true);
    expect(first.toString("utf8").endsWith("}\n")).toBe(true);
    expect(JSON.parse(first.toString("utf8"))).toMatchObject({
      schemaVersion: "world-release-changelog@1",
      entries: [{ category: "changed", text: "One entry" }],
    });
  });
});

describe("changelogArchiveEntryName", () => {
  it("derives the versioned archive entry path", () => {
    expect(changelogArchiveEntryName("0.1.2")).toBe("changelog/CHANGELOG-0.1.2.json");
  });
});

describe("the repository's own CHANGELOG.md", () => {
  const path = fileURLToPath(new URL("../../../CHANGELOG.md", import.meta.url));
  const source = readFileSync(path, "utf8");
  const unreleased = /^## \[Unreleased\][^\n]*\n([\s\S]*?)(?=^## |$(?![\s\S]))/mu.exec(source)?.[1];

  // Without notes (between retitling a release and the next change) there is nothing to check.
  it.skipIf(!unreleased || !/^- /mu.test(unreleased))(
    "has [Unreleased] notes the next maps release can be prepared from",
    () => {
      const follows = readChangelogFollows(path);
      const newestReleased = /^## \[(\d+\.\d+\.\d+)\]/mu.exec(source)?.[1];
      expect(follows).toBe(newestReleased);
      const { changelog } = loadReleaseChangelog({
        path,
        releaseVersion: "999.0.0",
        predecessorVersion: follows,
      });
      expect(changelog.entries.length).toBeGreaterThan(0);
    },
  );
});
