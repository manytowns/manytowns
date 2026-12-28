import { statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PACK_CATALOG } from "../packs/catalog.ts";
import { utilizedFolders } from "../packs/shipped.ts";
import { creditFilesForEntry } from "../packs/catalog/lints.ts";
import {
  renderShippedAttribution,
  shippedAttributionEntries,
  shippedCreditFiles,
} from "../src/attribution.ts";
import { REPO_ROOT } from "../src/env.ts";

const HYDRATED_CREDIT_PREFLIGHT_ENV = "WA_MAPS_V5B_H_VERIFY_CREDITS";
const hydratedCreditPreflightValue = process.env[HYDRATED_CREDIT_PREFLIGHT_ENV];
const hydratedCreditPreflightEnabled = hydratedCreditPreflightValue === "1";

describe("shipped attribution", () => {
  it("accepts only an explicit legacy hydrated-credit preflight value", () => {
    expect(
      hydratedCreditPreflightValue === undefined ||
        hydratedCreditPreflightValue === "0" ||
        hydratedCreditPreflightValue === "1",
      `${HYDRATED_CREDIT_PREFLIGHT_ENV} must be unset, "0", or "1"; ` +
        "this existence preflight does not satisfy V5b-H evidence",
    ).toBe(true);
  });

  it("is deterministic and contains every utilized catalog folder", () => {
    const first = renderShippedAttribution();
    const second = renderShippedAttribution();

    expect(second).toBe(first);
    for (const folder of utilizedFolders()) {
      expect(first).toContain(`| \`${folder}\` |`);
    }
  });

  it("does not claim non-utilized reference assets as shipped", () => {
    const attribution = renderShippedAttribution();
    const nonUtilized = PACK_CATALOG.filter((entry) => !entry.utilized);

    for (const entry of nonUtilized) {
      expect(attribution).not.toContain(`| \`${entry.folder}\` |`);
    }
  });

  it("records elected licenses rather than an ambiguous license set", () => {
    const attribution = renderShippedAttribution();

    for (const entry of PACK_CATALOG.filter((candidate) => candidate.utilized)) {
      expect(attribution).toContain(
        `| \`${entry.folder}\` | ${entry.title} | ${entry.vendor} | ${entry.electedLicense} |`,
      );
    }
  });

  it("discloses the deterministic color, scale, and seam transformations", () => {
    const attribution = renderShippedAttribution();

    expect(attribution).toContain("configured for retoning have their colors changed");
    expect(attribution).toContain("ship at their native 32px world-tile size");
    expect(attribution).toContain("1px repeated-edge extrusion after downscaling");
  });

  it("closes every catalog credit source over its exact emitted target without live assets", () => {
    const attribution = renderShippedAttribution();
    const entries = shippedAttributionEntries();
    const emitted = shippedCreditFiles(entries);

    expect(new Set(emitted.map((file) => file.sourcePath)).size).toBe(emitted.length);
    expect(new Set(emitted.map((file) => file.targetPath)).size).toBe(emitted.length);
    for (const entry of entries) {
      for (const ref of creditFilesForEntry(entry)) {
        expect(attribution).toContain(`credits/${ref.folder}/${ref.path}`);
      }
    }
    expect(emitted.length).toBeGreaterThan(0);
  });

  it("supports multiple and inherited notices without duplicating physical targets", () => {
    const entries = shippedAttributionEntries();
    const windows = entries.find((entry) => entry.folder === "lpc-windows-doors")!;
    const composed = entries.find((entry) => entry.folder === "lpc-composed")!;
    const windowNotices = creditFilesForEntry(windows);

    expect(windowNotices).toHaveLength(2);
    expect(creditFilesForEntry(composed)).toEqual(expect.arrayContaining(windowNotices));
    expect(
      shippedCreditFiles([windows, composed]).filter((file) => file.folder === "lpc-windows-doors"),
    ).toHaveLength(2);
  });

  it.skipIf(!hydratedCreditPreflightEnabled)(
    `legacy preflight sees every elected production credit (${HYDRATED_CREDIT_PREFLIGHT_ENV}=1)`,
    () => {
      const invalidCreditFiles: string[] = [];

      for (const creditFile of shippedCreditFiles()) {
        const sourcePath = join(REPO_ROOT, ...creditFile.sourcePath.split("/"));
        try {
          if (!statSync(sourcePath).isFile()) invalidCreditFiles.push(sourcePath);
        } catch {
          invalidCreditFiles.push(sourcePath);
        }
      }

      expect(
        invalidCreditFiles,
        "hydrated credit preflight requires every elected source to exist as a file",
      ).toEqual([]);
    },
  );
});
