import { describe, expect, it } from "vitest";
import { layoutShop, type ShopRecipe } from "../src/interiors/shop-recipe.ts";

const WIDTHS: Record<string, number> = { SHELF: 2, CRATE: 1, CABINET: 1, RUG: 3, SACK: 1 };
const widthOf = (key: string): number => WIDTHS[key] ?? 1;

const TRADE: ShopRecipe = {
  name: "test",
  counter: { side: "e", wares: [["TILL", 5]] },
  back: [
    ["SHELF", "w", 0, 0],
    ["CABINET", "e", 0, 0],
    ["CRATE", "e", 2, 2],
  ],
  front: [
    ["RUG", "w", 0],
    ["SACK", "e", 0],
  ],
  fill: ["CRATE"],
};

describe("shop recipe", () => {
  it("measures every piece from its own wall", () => {
    const out = layoutShop(TRADE, { W: 12, H: 10, backRows: 3, doorX: 5, doorW: 2 }, widthOf);
    expect(out.stamps).toEqual([
      ["SHELF", 1, 3],
      ["CABINET", 10, 3],
      ["CRATE", 8, 5],
      ["HANGING_CAGE_OR_LANTERN_W", 2, 1],
      ["HANGING_CAGE_OR_LANTERN_W", 9, 1],
      ["RUG", 1, 8],
      ["SACK", 10, 8],
    ]);
    expect(out.tables).toEqual([
      { x: 5, y: 5, w: 6, h: 2, cloth: false, wares: [["TILL", 10, 5]] },
    ]);
    expect(out.seat).toEqual({ x: 7, y: 4 });
  });

  it("keeps the sides against their walls in a larger room and fills the gap", () => {
    const out = layoutShop(TRADE, { W: 16, H: 12, backRows: 3, doorX: 7, doorW: 2 }, widthOf);
    expect(out.stamps).toContainEqual(["CABINET", 14, 3]);
    expect(out.stamps).toContainEqual(["SACK", 14, 10]);
    expect(out.stamps.filter(([key, , row]) => key === "CRATE" && row === 3)).toEqual([
      ["CRATE", 6, 3],
      ["CRATE", 7, 3],
      ["CRATE", 8, 3],
      ["CRATE", 9, 3],
    ]);
    expect(out.tables[0]!.x).toBe(9);
  });

  it("lays the counter out by its plan", () => {
    const room = { W: 12, H: 10, backRows: 3, doorX: 5, doorW: 2 };
    const at = (plan: "centre" | "side" | "till") =>
      layoutShop({ ...TRADE, counter: { plan, side: "e", wares: [] } }, room, widthOf);
    expect(at("centre").tables[0]).toMatchObject({ x: 3, y: 5, w: 6, h: 2 });
    expect(at("side").tables[0]).toMatchObject({ x: 7, y: 4, w: 2, h: 4 });
    expect(at("side").seat).toEqual({ x: 10, y: 5 });
    expect(at("till").tables[0]).toMatchObject({ x: 9, y: 5, w: 2, h: 2 });
  });

  it("hangs one matched pair of lamps and refuses authored ones or tables at the door", () => {
    const room = { W: 12, H: 10, backRows: 3, doorX: 5, doorW: 2 };
    const authored: ShopRecipe = {
      ...TRADE,
      back: [...TRADE.back, ["HANGING_CAGE_OR_LANTERN_W", "w", 3, -2]],
    };
    expect(() => layoutShop(authored, room, widthOf)).toThrow(/placed by the recipe/);
    const blocked: ShopRecipe = {
      ...TRADE,
      tables: [{ side: "w", dx: 3, dy: 3, w: 3, h: 2, wares: [] }],
    };
    expect(() => layoutShop(blocked, room, widthOf)).toThrow(/arrive/);
    const offTop: ShopRecipe = { ...TRADE, counter: { side: "e", wares: [["TILL", 0, 1]] } };
    expect(() => layoutShop(offTop, room, widthOf)).toThrow(/off its table top/);
  });

  it("refuses display stock in the doorway and rooms that are too small", () => {
    const room = { W: 12, H: 10, backRows: 3, doorX: 2, doorW: 2 };
    expect(() => layoutShop(TRADE, room, widthOf)).toThrow(/doorway/);
    expect(() => layoutShop(TRADE, { ...room, W: 10 }, widthOf)).toThrow(/narrower/);
    expect(() => layoutShop(TRADE, { ...room, doorX: 5, H: 8 }, widthOf)).toThrow(/shallow/);
  });
});
