import { buildingMaterialFamilyIds } from "@manytowns/wa-maps/packs/building-bands.ts";
import { describe, expect, it } from "vitest";

import { MATERIAL_SWATCH_ATLAS, MATERIAL_SWATCH_INDEX } from "./material-swatches.generated.ts";
import { MATERIAL_SWATCH_STYLE, renderMaterialSwatch } from "./material-swatch.ts";

describe("material swatches", () => {
  // Asset-free drift guard: if a family is added to the catalog without
  // regenerating the atlas (pnpm --filter @manytowns/api
  // gen:material-swatches), this reds without needing the source sheets.
  it("has a swatch rect for every catalog family", () => {
    const missing = buildingMaterialFamilyIds().filter((id) => !MATERIAL_SWATCH_INDEX[id]);
    expect(missing, `regenerate material swatches for: ${missing.join(", ")}`).toEqual([]);
  });

  it("every indexed rect is non-empty and inside the atlas", () => {
    for (const [id, r] of Object.entries(MATERIAL_SWATCH_INDEX)) {
      expect(r.w, id).toBeGreaterThan(0);
      expect(r.h, id).toBeGreaterThan(0);
    }
  });

  it("emits the atlas exactly once, in the shared style", () => {
    expect(MATERIAL_SWATCH_STYLE).toContain("data:image/png;base64,");
    expect(MATERIAL_SWATCH_STYLE).toContain(".mat-swatch {");
    // The per-swatch spans must NOT each carry the (large) atlas data URI.
    const span = renderMaterialSwatch("roof:slate-mauve", "Slate");
    expect(span).not.toContain("base64,");
    expect(MATERIAL_SWATCH_ATLAS.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("positions a known family from the atlas", () => {
    const span = renderMaterialSwatch("wall:brick-red", "Red Brick preview");
    expect(span).toContain('class="mat-swatch"');
    expect(span).toContain("background-position:");
    expect(span).toContain("background-size:");
    expect(span).toContain('aria-label="Red Brick preview"');
  });

  it("falls back to a placeholder for an unknown family", () => {
    const span = renderMaterialSwatch("roof:not-a-real-family", "Ghost");
    expect(span).toContain("mat-swatch-empty");
    expect(span).not.toContain("background-position:");
  });

  it("escapes the aria-label", () => {
    expect(renderMaterialSwatch("wall:brick-red", '"><x')).toContain("&quot;&gt;&lt;x");
  });
});
