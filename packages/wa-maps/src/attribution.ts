import { allCatalogEntries, assetFolderPath, creditFilesForEntry } from "../packs/catalog.ts";
import { utilizedFolders } from "../packs/shipped.ts";
import type { CreditFileRef, PackCatalogEntry } from "../packs/catalog/schema.ts";

function markdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

/**
 * Deterministic build-wide attribution for the asset dependency set consumed
 * by the shipped map/character pipelines. Per-room closure belongs in the
 * future build manifest; today every non-test map directory receives the same
 * processed atlas set, so this is also the effective distributed dependency
 * closure.
 */
export function shippedAttributionEntries(): PackCatalogEntry[] {
  const utilized = utilizedFolders();
  const entries = allCatalogEntries().filter((entry) => utilized.has(entry.folder)).sort((a, b) =>
    a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0,
  );
  const represented = new Set(entries.map((entry) => entry.folder));
  const missing = [...utilized].filter((folder) => !represented.has(folder)).sort();
  if (missing.length) {
    throw new Error(
      `cannot render shipped attribution: no catalog record for ${missing.join(", ")}`,
    );
  }
  const catalogFolders = new Set(allCatalogEntries().map((entry) => entry.folder));
  for (const entry of entries) {
    const creditFiles = creditFilesForEntry(entry);
    for (const ref of creditFiles) {
      if (!catalogFolders.has(ref.folder)) {
        throw new Error(
          `cannot render shipped attribution: ${entry.folder} names uncataloged credit source ${ref.folder}`,
        );
      }
    }
    if (
      entry.electedLicense !== "CC0-1.0" &&
      entry.electedLicense !== "project-owned" &&
      creditFiles.length === 0
    ) {
      throw new Error(
        `cannot render shipped attribution: ${entry.folder} has no emitted credit notice closure`,
      );
    }
  }
  return entries;
}

export interface ShippedCreditFile extends CreditFileRef {
  sourcePath: string;
  targetPath: string;
}

/**
 * Exact, deterministic physical notice closure. A composed catalog entry can
 * inherit the same upstream notice as its source entry; the output is emitted
 * once because source and target identity are both content-addressable paths.
 */
export function shippedCreditFiles(
  entries: readonly PackCatalogEntry[] = shippedAttributionEntries(),
): ShippedCreditFile[] {
  const byTarget = new Map<string, ShippedCreditFile>();
  for (const entry of entries) {
    for (const ref of creditFilesForEntry(entry)) {
      const sourcePath = `${assetFolderPath(ref.folder)}/${ref.path}`;
      const targetPath = `credits/${ref.folder}/${ref.path}`;
      const prior = byTarget.get(targetPath);
      if (prior && prior.sourcePath !== sourcePath) {
        throw new Error(
          `cannot render shipped attribution: conflicting credit sources target ${targetPath}`,
        );
      }
      byTarget.set(targetPath, { ...ref, sourcePath, targetPath });
    }
  }
  return [...byTarget.values()].sort((left, right) =>
    left.targetPath < right.targetPath ? -1 : left.targetPath > right.targetPath ? 1 : 0,
  );
}

/** Render the production attribution format from an already captured entry authority. */
export function renderShippedAttributionEntries(entries: readonly PackCatalogEntry[]): string {
  const rows = entries.map((entry) => {
    const authors = entry.authors.length ? entry.authors.join(", ") : "Unspecified";
    const source = entry.originUrls[0] ?? "Project-owned/local source";
    const license = entry.electedLicense;
    if (!license) {
      throw new Error(`cannot render shipped attribution: ${entry.folder} has no elected license`);
    }
    const creditTargets = creditFilesForEntry(entry).map(
      (ref) => `credits/${ref.folder}/${ref.path}`,
    );
    const credits = creditTargets.length ? `; detailed credits: ${creditTargets.join(", ")}` : "";
    return (
      `| \`${markdownCell(entry.folder)}\` | ${markdownCell(entry.title)} | ` +
      `${markdownCell(entry.vendor)} | ${markdownCell(license)} | ` +
      `${markdownCell(authors + credits)} | ${markdownCell(source)} |`
    );
  });

  return `# Shipped map asset attribution

Generated from the catalog and the build's authoritative utilized-asset set.
Do not hand-edit this build artifact.

## Changes made to published map atlases

- Source sheets are repacked into deterministic 32px working atlases.
- Packs configured for retoning have their colors changed with either the project palette or the Liberated-palette lookup table.
- Working tiles ship at their native 32px world-tile size without downscaling.
- Atlases marked for seam protection receive a 1px repeated-edge extrusion after downscaling.
- Curated prefab atlases may crop, shelf-pack, or re-seat selected source sprites; their upstream notices remain listed below.

| Asset folder | Title | Vendor | Elected license | Authors / credits | Source |
| --- | --- | --- | --- | --- | --- |
${rows.join("\n")}
`;
}

export function renderShippedAttribution(): string {
  return renderShippedAttributionEntries(shippedAttributionEntries());
}
