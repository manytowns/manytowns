/**
 * Pack catalog SCHEMA — the license/provenance TYPES for assets/ (split from
 * catalog.ts; the catalog.ts barrel carries the full doc). One entry per
 * asset FOLDER.
 */

export type LicenseId =
  | "CC0-1.0"
  | "CC-BY-3.0"
  | "CC-BY-4.0"
  | "OGA-BY-3.0"
  | "OGA-BY-4.0"
  | "CC-BY-SA-3.0"
  | "CC-BY-SA-4.0"
  | "GPL-2.0"
  | "GPL-3.0"
  | "LGPL-3.0"
  | "custom-no-redistribution"
  | "project-owned";

export type CameraClass =
  "lpc" | "avatar-band" | "hero-band" | "flat-kenney" | "side-view" | "character" | "mixed";

export type WangFormat = "wangset" | "terraintypes" | "hand-authored-ts" | "none";

/**
 * active-lpc: shipped map path. legacy-retire: quarantine/migration input,
 * never registrable in runtime publication. reference-only: on disk, never
 * registered. character-pipeline: the avatar path, outside the map-pack
 * lint but still covered by utilization/shippability checks. dead-prune:
 * delete after the recovery gate.
 */
export type CatalogStatus =
  "active-lpc" | "legacy-retire" | "reference-only" | "character-pipeline" | "dead-prune";

export type AssetCategory =
  | "terrain"
  | "elevation"
  | "water"
  | "building-exterior"
  | "building-interior"
  | "roofs"
  | "walls"
  | "floors"
  | "fences"
  | "roads"
  | "flora"
  | "props"
  | "vehicles"
  | "furniture"
  | "characters"
  | "decals"
  | "animations";

/**
 * One immutable attribution/credit file that must accompany a distributed
 * derivative. `folder` names the cataloged assets/ source folder and `path`
 * is relative to that folder. Keeping the source folder explicit lets a
 * composed atlas point at every upstream notice it inherits without copying
 * or inventing a second notice in the generated-art folder.
 */
export interface CreditFileRef {
  folder: string;
  path: string;
}

export interface PackCatalogEntry {
  /** Folder name under assets/ — the primary key. */
  folder: string;
  title: string;
  vendor: string;
  originUrls: string[];
  /** All licenses the source offers (dual/triple listings). */
  license: LicenseId[];
  /** Which offered license the project elects to comply under. */
  electedLicense?: LicenseId;
  /** Evidence pointer: in-folder file, SOURCE.txt, or verified URL + date. */
  licenseEvidence: string;
  /** May serve from map storage (the game serves raw PNGs = distribution). */
  shippable: boolean;
  /** May the raw asset enter git? (no-redistribution vendors: never.) */
  committable: boolean;
  camera: CameraClass;
  categories: AssetCategory[];
  wang: WangFormat;
  status: CatalogStatus;
  /**
   * Is this folder actually wired into a shipped pack / prop / character
   * pipeline? VERIFIED against packs/shipped.ts by assertCatalogUtilized —
   * `utilized: true` on a folder nothing consumes (or vice versa) fails the
   * build. `status: "active-lpc"` + `utilized: false` = owned-but-unwired
   * (dark inventory): license-cleared and available to mine, not yet used.
   */
  utilized: boolean;
  /** For ATTRIBUTION generation; SA packs need every name or a credits file. */
  authors: string[];
  /**
   * Legacy single-file spelling. Path relative to the asset folder; must ship
   * alongside used sheets. New or cross-folder records use creditFiles.
   */
  creditsFile?: string;
  /**
   * Ordered notice closure for sources that require multiple files or for
   * generated derivatives whose notices live in upstream source folders.
   * Exact duplicate refs are forbidden; identical refs across entries are
   * emitted once by the runtime writer.
   */
  creditFiles?: CreditFileRef[];
  /** Pins that block disk-pruning even after unshipping. */
  retainedFor?: string[];
  notes?: string[];
}
