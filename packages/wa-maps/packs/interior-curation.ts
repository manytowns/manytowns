/**
 * The reviewed interior-prop CURATION OVERLAY at its production boundary.
 *
 * 122 rows — one per promoted interior prop (sheets home-objects / interior /
 * city-inside) — carrying the original seven reviewed attributes plus an
 * optional, pixel-reviewed wall-projection depth for upright furniture. Data
 * lives in interior-curation.generated.ts (regenerated from
 * the repo-owned reviewed source curation/interior-curation.json — see
 * tools/generate-interior-curation.ts); this
 * module owns the types and VALIDATES the overlay at import time against both
 * the reviewed shape (exact counts) and the live promoted catalog (per-key
 * class/footprint/size/pack agreement). Any drift — a regenerated catalog, an
 * edited row, a lost key — fails the build with the exact mismatch instead of
 * furnishing rooms from unreviewed data.
 *
 * The 8 low-confidence rows — the pixel-review-confirmed stable-feeder
 * horse heads, all EXCLUDE-marked — are the standing exclusion set;
 * planners must not auto-select them without an explicit include override.
 * (The other 8 formerly-low keys were reviewed 2026-07-26 and promoted to
 * medium; see curation/README.md.)
 */
import { PROMOTED_PROP_PREFAB_SHEETS } from "./prop-prefabs.promoted.generated.ts";
import { PROPS } from "./prop-prefabs.ts";
import { INTERIOR_CURATION_ROWS } from "./interior-curation.generated.ts";

export type CurationAnchor =
  | "against-wall"
  | "wall-mount"
  | "corner"
  | "freestanding"
  | "on-surface"
  | "floor-decal";

export type CurationSupport = "wall-behind" | "wall-face" | "floor" | "host-surface" | "none";

export interface InteriorCurationRow {
  sheet: "home-objects" | "interior" | "city-inside";
  size: string;
  footprint_rows: number;
  /**
   * Non-colliding upper art rows that may project north over declared wall
   * support when a furnishing zone opts into curated-overlap-v1.
   * Omission means the sprite has not been reviewed for that mode.
   */
  wall_projection_rows?: number;
  /**
   * Reviewed alternate named-placement role: this sprite may sit one tile
   * immediately south of one of these earlier host fixtures. Its primary
   * anchor remains unchanged so legacy automatic recipe pools stay stable.
   */
  front_attachment_host_keys?: string[];
  class: string;
  functional_groups: string[];
  anchor: CurationAnchor;
  facing: "S" | "omni" | "none";
  support: CurationSupport;
  confidence: "high" | "medium" | "low";
  exclusions: string;
}

class InteriorCurationError extends TypeError {}

const EXPECTED = {
  rows: 122,
  sheets: { "home-objects": 13, interior: 87, "city-inside": 22 },
  confidence: { high: 76, medium: 38, low: 8 },
  anchors: {
    "against-wall": 56,
    "wall-mount": 31,
    "on-surface": 13,
    "floor-decal": 8,
    freestanding: 8,
    corner: 6,
  },
  wallProjectionRows: { "0": 4, "1": 7 },
  // Anchor -> the single support requirement it implies (reviewed coherence).
  support: {
    "against-wall": "wall-behind",
    "wall-mount": "wall-face",
    "on-surface": "host-surface",
    "floor-decal": "none",
    freestanding: "floor",
    corner: "floor",
  } as Record<CurationAnchor, CurationSupport>,
} as const;

function count<T extends string>(values: Iterable<T>): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const value of values) totals[value] = (totals[value] ?? 0) + 1;
  return totals;
}

function assertCounts(
  what: string,
  actual: Record<string, number>,
  expected: Record<string, number>,
): void {
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  for (const key of keys) {
    if ((actual[key] ?? 0) !== (expected[key] ?? 0)) {
      throw new InteriorCurationError(
        `interior curation ${what} drifted: ${key} is ${actual[key] ?? 0}, ` +
          `the reviewed overlay has ${expected[key] ?? 0}`,
      );
    }
  }
}

/** Exported for drift tests; runs against the real overlay at import time. */
export function validateInteriorCuration(
  rows: Record<string, InteriorCurationRow>,
  sheets: typeof PROMOTED_PROP_PREFAB_SHEETS = PROMOTED_PROP_PREFAB_SHEETS,
): void {
  const entries = Object.entries(rows);
  if (entries.length !== EXPECTED.rows) {
    throw new InteriorCurationError(
      `interior curation must hold ${EXPECTED.rows} rows, found ${entries.length}`,
    );
  }
  assertCounts("sheet counts", count(entries.map(([, row]) => row.sheet)), EXPECTED.sheets);
  assertCounts(
    "confidence counts",
    count(entries.map(([, row]) => row.confidence)),
    EXPECTED.confidence,
  );
  assertCounts("anchor counts", count(entries.map(([, row]) => row.anchor)), EXPECTED.anchors);
  assertCounts(
    "wall-projection counts",
    count(
      entries.flatMap(([, row]) =>
        row.wall_projection_rows === undefined ? [] : [String(row.wall_projection_rows)],
      ),
    ),
    EXPECTED.wallProjectionRows,
  );

  for (const [key, row] of entries) {
    if (EXPECTED.support[row.anchor] !== row.support) {
      throw new InteriorCurationError(
        `curation row ${key}: anchor ${row.anchor} implies support ` +
          `${EXPECTED.support[row.anchor]}, found ${row.support}`,
      );
    }
    if (row.exclusions.includes("EXCLUDE") && row.confidence !== "low") {
      throw new InteriorCurationError(
        `curation row ${key} is EXCLUDE-marked but not low-confidence — ` +
        `the review set must contain every exclusion`,
      );
    }
    if (row.wall_projection_rows !== undefined) {
      const height = Number(row.size.split("x")[1]);
      if (
        row.anchor !== "against-wall" ||
        !Number.isSafeInteger(row.wall_projection_rows) ||
        row.wall_projection_rows < 0 ||
        row.wall_projection_rows > height - row.footprint_rows
      ) {
        throw new InteriorCurationError(
          `curation row ${key}: wall_projection_rows must be a non-negative ` +
            "non-colliding art depth on an against-wall sprite",
        );
      }
    }
    if (row.front_attachment_host_keys !== undefined) {
      if (
        row.front_attachment_host_keys.length === 0 ||
        new Set(row.front_attachment_host_keys).size !== row.front_attachment_host_keys.length ||
        [...row.front_attachment_host_keys].sort().some(
          (hostKey, index) => hostKey !== row.front_attachment_host_keys![index],
        )
      ) {
        throw new InteriorCurationError(
          `curation row ${key}: front_attachment_host_keys must be sorted and unique`,
        );
      }
      if (row.footprint_rows <= 0) {
        throw new InteriorCurationError(
          `curation row ${key}: a front attachment must have a physical footprint`,
        );
      }
      for (const hostKey of row.front_attachment_host_keys) {
        const hostRow = rows[hostKey];
        if (
          !hostRow ||
          (hostRow.anchor !== "against-wall" && hostRow.anchor !== "freestanding") ||
          hostRow.footprint_rows <= 0 ||
          hostRow.size.split("x")[0] !== row.size.split("x")[0]
        ) {
          throw new InteriorCurationError(
            `curation row ${key}: front attachment host ${hostKey} must be reviewed ` +
              "physical furniture of matching width",
          );
        }
      }
    }
    // Cross-check the live promoted catalog: the overlay reviewed EXACTLY
    // these sprites; a catalog regeneration that moves one fails here.
    const prefab = PROPS[key];
    const sheet = PROMOTED_PROP_PREFAB_SHEETS[row.sheet];
    if (!prefab || !sheet || !(key in sheet.prefabs)) {
      throw new InteriorCurationError(
        `curation row ${key} has no promoted catalog entry on sheet ${row.sheet}`,
      );
    }
    if (prefab.pack !== sheet.packName) {
      throw new InteriorCurationError(
        `curation row ${key} resolves to pack ${prefab.pack}, sheet says ${sheet.packName}`,
      );
    }
    const catalog = sheet.prefabs[key]!;
    if (row.class !== catalog.class) {
      throw new InteriorCurationError(
        `curation row ${key} class ${row.class} != catalog ${catalog.class}`,
      );
    }
    if (row.footprint_rows !== catalog.footprintRows) {
      throw new InteriorCurationError(
        `curation row ${key} footprint_rows ${row.footprint_rows} != catalog ${catalog.footprintRows}`,
      );
    }
    if (row.size !== `${catalog.w}x${catalog.h}`) {
      throw new InteriorCurationError(
        `curation row ${key} size ${row.size} != catalog ${catalog.w}x${catalog.h}`,
      );
    }
  }

  const low = entries.filter(([, row]) => row.confidence === "low");
  if (low.length !== EXPECTED.confidence.low) {
    throw new InteriorCurationError("interior curation low-confidence set drifted");
  }

  // Exact three-sheet key-set CLOSURE, catalog -> overlay: every prefab on
  // the three interior sheets must carry a reviewed row on that same sheet.
  // (The per-row loop above proves the overlay -> catalog direction.) A newly
  // promoted interior prop without review fails the build here.
  for (const sheetKey of ["home-objects", "interior", "city-inside"] as const) {
    const sheet = sheets[sheetKey];
    if (!sheet) {
      throw new InteriorCurationError(`promoted catalog is missing interior sheet ${sheetKey}`);
    }
    for (const prefabKey of Object.keys(sheet.prefabs)) {
      const row = rows[prefabKey];
      if (!row || row.sheet !== sheetKey) {
        throw new InteriorCurationError(
          `promoted ${sheetKey} prop ${prefabKey} has no curation row — ` +
            `review it into the overlay before it can ship`,
        );
      }
    }
  }
}

validateInteriorCuration(INTERIOR_CURATION_ROWS);

/** The validated overlay, keyed by exact prop key. */
export const INTERIOR_CURATION: ReadonlyMap<string, InteriorCurationRow> = new Map(
  Object.entries(INTERIOR_CURATION_ROWS),
);

export function interiorCurationFor(key: string): InteriorCurationRow {
  const row = INTERIOR_CURATION.get(key);
  if (!row) {
    throw new InteriorCurationError(`no interior curation row for ${JSON.stringify(key)}`);
  }
  return row;
}

/**
 * The standing exclusion set: every low-confidence key (8 — exactly the
 * EXCLUDE-marked stable-feeder horse heads). Planners exclude these by
 * default.
 */
export const REVIEW_EXCLUDED_KEYS: readonly string[] = [...INTERIOR_CURATION.entries()]
  .filter(([, row]) => row.confidence === "low")
  .map(([key]) => key)
  .sort();

/** Keys a planner may auto-select (122 - 8 = 114), sorted for determinism. */
export const DEFAULT_FURNISHABLE_KEYS: readonly string[] = [...INTERIOR_CURATION.keys()]
  .filter((key) => !REVIEW_EXCLUDED_KEYS.includes(key))
  .sort();
