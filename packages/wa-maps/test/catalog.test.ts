import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  assertCatalogSynced,
  assertCatalogUtilized,
  assertSourceAllowed,
  catalogEntry,
  creditFilesForEntry,
  folderForSourcePath,
  PACK_CATALOG,
} from "../packs/catalog.ts";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import { MARKUP_SOURCE_FOLDERS, utilizedFolders } from "../packs/shipped.ts";
import { REPO_ROOT } from "../src/env.ts";

describe("PACK_CATALOG invariants", () => {
  it("lists only art that is used, so a copy of the engine names nothing it doesn't have", () => {
    const unused = PACK_CATALOG.filter((e) => !e.utilized).map((e) => e.folder);
    expect(unused).toEqual(["generated"]);
  });

  it("names every artist, never 'and others'", () => {
    for (const e of PACK_CATALOG) {
      expect(e.authors.join(", "), e.folder).not.toMatch(/et al|and others|^see /u);
    }
  });

  it("folders are unique", () => {
    const folders = PACK_CATALOG.map((e) => e.folder);
    expect(new Set(folders).size).toBe(folders.length);
  });

  it("electedLicense is one of the offered licenses", () => {
    for (const e of PACK_CATALOG) {
      if (e.electedLicense) expect(e.license).toContain(e.electedLicense);
    }
  });

  it("every shippable active entry has provenance (url or project-owned)", () => {
    for (const e of PACK_CATALOG) {
      if (e.status === "active-lpc" && e.shippable) {
        expect(
          e.originUrls.length > 0 || e.license.includes("project-owned"),
          `${e.folder} lacks provenance`,
        ).toBe(true);
      }
    }
  });

  it("no-redistribution licenses are never committable", () => {
    for (const e of PACK_CATALOG) {
      if (e.license.includes("custom-no-redistribution")) {
        expect(e.committable, `${e.folder} must not be committable`).toBe(false);
      }
    }
  });

  it("every utilized non-CC0 source has an emitted credit-file closure", () => {
    for (const entry of PACK_CATALOG.filter((candidate) => candidate.utilized)) {
      if (entry.electedLicense === "CC0-1.0" || entry.electedLicense === "project-owned") {
        continue;
      }
      expect(
        creditFilesForEntry(entry),
        `${entry.folder} must elect at least one exact credit source`,
      ).not.toHaveLength(0);
    }
  });

  it("the sheets we put together credit every set they were cut from", () => {
    const credited = creditFilesForEntry(catalogEntry("lpc-composed")!).map((ref) => ref.folder);
    for (const folder of MARKUP_SOURCE_FOLDERS) {
      if (folder === "lpc-composed" || catalogEntry(folder)!.electedLicense === "CC0-1.0") continue;
      expect(credited).toContain(folder);
    }
  });

  it("rejects unsafe and duplicate multi-file credit references", () => {
    const entry = catalogEntry("lpc-modern-streets")!;
    expect(() =>
      creditFilesForEntry({
        ...entry,
        creditFiles: [{ folder: "../escape", path: "NOTICE.txt" }],
      }),
    ).toThrow(/unsafe credit source folder/);
    expect(() =>
      creditFilesForEntry({
        ...entry,
        creditFiles: [
          { folder: "lpc-modern-streets", path: "SOURCE.txt" },
          { folder: "lpc-modern-streets", path: "SOURCE.txt" },
        ],
      }),
    ).toThrow(/repeats credit file/);
  });
});

describe("folderForSourcePath", () => {
  it("extracts the assets folder segment, including spaces", () => {
    expect(folderForSourcePath("/x/assets/a set with spaces/32/a.png")).toBe("a set with spaces");
    expect(folderForSourcePath("/x/assets/lpc-terrains/t.png")).toBe("lpc-terrains");
    expect(folderForSourcePath("/x/elsewhere/a.png")).toBeUndefined();
  });
});

describe("assertSourceAllowed (the shippable lint)", () => {
  // The catalog itself lists only what is used, so the folders to refuse are made up here.
  const refused = (change: Partial<PackCatalogEntry>) => () => ({
    ...catalogEntry("lpc-terrains")!,
    ...change,
  });

  it("passes active-lpc folders silently", () => {
    const warn = vi.fn();
    assertSourceAllowed("/r/assets/lpc-modern-streets/chainlink.png", warn);
    expect(warn).not.toHaveBeenCalled();
  });

  it("fails closed on legacy-retire sources instead of grandfathering publication", () => {
    const warn = vi.fn();
    expect(() =>
      assertSourceAllowed("/r/assets/old/x.png", warn, refused({ status: "legacy-retire" })),
    ).toThrow(/legacy-retire.*not registrable/);
    expect(warn).not.toHaveBeenCalled();
  });

  it("checks shippable:false before status classification", () => {
    const entry = refused({ shippable: false, status: "reference-only" });
    expect(() => assertSourceAllowed("/r/assets/bought/plant.png", undefined, entry)).toThrow(
      /shippable:false/,
    );
  });

  it("throws on reference-only folders", () => {
    const entry = refused({ status: "reference-only" });
    expect(() => assertSourceAllowed("/r/assets/kept/terrain.png", undefined, entry)).toThrow(
      /reference-only/,
    );
  });

  it("throws on uncataloged folders (intake gap)", () => {
    expect(() => assertSourceAllowed("/r/assets/some-new-pull/sheet.png")).toThrow(
      /no PACK_CATALOG entry/,
    );
  });

  it("throws on sources outside assets/", () => {
    expect(() => assertSourceAllowed("/tmp/sheet.png")).toThrow(/not under assets/);
  });
});

describe("assertCatalogSynced", () => {
  const folders = PACK_CATALOG.map((e) => e.folder);

  it("passes when disk matches the catalog", () => {
    expect(() => assertCatalogSynced(folders)).not.toThrow();
  });

  it("throws on a cataloged folder missing from disk", () => {
    expect(() => assertCatalogSynced(folders.slice(1))).toThrow(/no folder on disk/);
  });

  it("throws on an on-disk folder missing from the catalog", () => {
    expect(() => assertCatalogSynced([...folders, "mystery-pull"])).toThrow(/uncataloged/);
  });

  it("takes every folder of art that is in the repository", () => {
    const tracked = execFileSync("git", ["ls-files", "assets"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .flatMap((path) => /^assets\/([^/]+)\//u.exec(path)?.[1] ?? []);
    expect(tracked).toContain("map-sheets");
    expect(() => assertCatalogSynced([...folders, ...tracked])).not.toThrow();
  });
});

describe("catalogEntry", () => {
  it("looks up by folder", () => {
    expect(catalogEntry("lpc-terrains")?.status).toBe("active-lpc");
    expect(catalogEntry("nope")).toBeUndefined();
  });
});

describe("assertCatalogUtilized (the dark-inventory guard)", () => {
  const util = utilizedFolders();

  it("every entry's utilized flag matches what shipped.ts consumes", () => {
    // The load-bearing assertion: the whole `utilized` column is honest right
    // now. Wire a pack in/out without updating its row and this goes red.
    expect(() => assertCatalogUtilized(util, () => {})).not.toThrow();
  });

  it("utilized computes to a non-empty subset of cataloged folders", () => {
    expect(util.size).toBeGreaterThan(0);
    for (const f of util) expect(catalogEntry(f), `${f} uncataloged`).toBeTruthy();
  });

  it("throws when a utilized:true folder is not actually consumed", () => {
    // lpc-terrains is wired in (utilized:true); drop it from the consumed set
    // so the flag now lies about it.
    const truant = new Set(util);
    truant.delete("lpc-terrains");
    expect(() => assertCatalogUtilized(truant, () => {})).toThrow(
      /assets\/lpc-terrains declares utilized:true/,
    );
  });

  it("throws when a consumed folder has no catalog entry", () => {
    expect(() => assertCatalogUtilized(new Set([...util, "ghost-pull"]), () => {})).toThrow(
      /assets\/ghost-pull is consumed.*no PACK_CATALOG entry/s,
    );
  });

  it("rejects a folder kept for reference when any pipeline marks it consumed", () => {
    expect(() => assertCatalogUtilized(new Set([...util, "generated"]), () => {})).toThrow(
      /reference-only.*not registrable/,
    );
  });

  it("WARNS on active-lpc dark inventory and returns the folder list", () => {
    const warn = vi.fn();
    const dark = assertCatalogUtilized(util, warn);
    // Every returned folder is active-lpc + not consumed (owned-but-unwired).
    for (const f of dark) {
      expect(catalogEntry(f)?.status).toBe("active-lpc");
      expect(util.has(f)).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(dark.length);
    if (dark.length) expect(warn.mock.calls[0]![0]).toMatch(/DARK INVENTORY/);
  });
});

describe("per-entry lint mode (collect every offender)", () => {
  const folders = PACK_CATALOG.map((e) => e.folder);
  const thrown = (fn: () => void): string => {
    try {
      fn();
    } catch (e) {
      return (e as Error).message;
    }
    return "";
  };

  it("assertCatalogSynced perEntry lists all gaps in one error", () => {
    // one cataloged folder gone from disk + two uncataloged on disk
    const disk = [...folders.slice(1), "ghost-a", "ghost-b"];
    const msg = thrown(() => assertCatalogSynced(disk, { perEntry: true }));
    expect(msg).toMatch(/3 issue\(s\)/); // 1 stale + 2 uncataloged, not fail-fast
    expect(msg).toContain(folders[0]!);
    expect(msg).toContain("ghost-a");
    expect(msg).toContain("ghost-b");
  });

  it("assertCatalogUtilized perEntry lists all gaps in one error", () => {
    const truant = new Set(utilizedFolders());
    truant.delete("lpc-terrains"); // utilized:true but no longer consumed
    truant.add("ghost-consumed"); // consumed but uncataloged
    const msg = thrown(() => assertCatalogUtilized(truant, () => {}, { perEntry: true }));
    expect(msg).toMatch(/issue\(s\)/);
    expect(msg).toContain("lpc-terrains"); // both offenders in ONE message
    expect(msg).toContain("ghost-consumed");
  });
});
