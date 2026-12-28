import { describe, expect, it } from "vitest";
import type { ServableMapsResult } from "./map-storage.ts";
import type { InventoryNoticeQuery } from "./inventory-page.ts";
import { renderInventory } from "./inventory-page.ts";

// P6 trust bug: the statline status breakdown must be a stable overview, not a
// reduction of the already-status-filtered rows (which collapsed every other
// count to zero under a filter — "0 served" while viewing retired). The route
// passes a q/world-scoped, status-UNfiltered count map; renderInventory honours it.
describe("Rooms statline overview (P6)", () => {
  const servable: ServableMapsResult = { maps: null } as ServableMapsResult;
  const query: InventoryNoticeQuery = {} as InventoryNoticeQuery;

  it("renders the status breakdown from statusCounts, independent of the rendered rows", () => {
    const html = renderInventory([], servable, query, {
      filter: {
        q: "",
        status: "retired",
        world: "",
        visibility: "",
        source: "",
        policy: "",
        reach: "",
      },
      statusCounts: {
        ok: 5,
        "registered-not-served": 2,
        "built-not-registered": 1,
        retired: 3,
      },
    });
    // Even with the rows filtered down (empty here), the overview keeps every count.
    expect(html).toMatch(/<b>5<\/b> served/);
    expect(html).toMatch(/<b>2<\/b> no-map/);
    expect(html).toMatch(/<b>1<\/b> unregistered/);
    expect(html).toMatch(/<b>3<\/b> retired/);
  });

  it("falls back to counting the rendered rows when statusCounts is absent", () => {
    const html = renderInventory([], servable, query, {});
    expect(html).toMatch(/<b>0<\/b> served/);
  });
});
