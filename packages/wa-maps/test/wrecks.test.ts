import { describe, expect, it } from "vitest";
import { PROPS } from "../packs/prop-prefabs.ts";
import { SHIPPED_PACKS } from "../packs/shipped.ts";
import {
  CARS,
  CLEAN_CARS,
  OLD_WRECKS,
  PACK_CLEAN_CARS,
  WRECK_PACKS,
  WRECKS,
} from "../packs/wrecks.ts";
import { RoomBuilder } from "../src/builder.ts";
import { PIECES, mapOnlyPacksOf } from "../src/plan/pieces.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";

const HEADINGS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];

describe("wrecks", () => {
  it("ships every sheet, and gives a map only the ones it has", () => {
    for (const pack of WRECK_PACKS) expect(SHIPPED_PACKS).toContain(pack);
    const names = (...prefabs: string[]) =>
      mapOnlyPacksOf(prefabs.map((prefab) => ({ prefab }))).map(({ pack }) => pack.name);
    expect(names("CAR_LIMO_SIDE_E", "BARREL_DARKOAK_A")).toEqual([]);
    expect(names("WRECK_BUS_BURNT_NE", "WRECK_SEDAN_BLUE_SIDE_E", "WRECK_BUS_BURNT_E")).toEqual([
      "props-wreck-bus-burnt",
      "props-wreck-sedan-rusted",
    ]);
  });

  it("has every wreck from all eight sides", () => {
    const wrecks = new Set(Object.keys(WRECKS).map((name) => name.replace(/_[NESW]+$/u, "")));
    expect(wrecks.size).toBe(34);
    for (const wreck of wrecks)
      for (const heading of HEADINGS) expect(WRECKS).toHaveProperty(`${wreck}_${heading}`);
  });

  it("has every car clean as well, standing where the rusted one does", () => {
    expect(SHIPPED_PACKS).toContain(PACK_CLEAN_CARS);
    for (const [name, car] of Object.entries(CARS)) {
      const clean = CLEAN_CARS[name.replace(/_(SIDE|TOP)_/u, "_CLEAN_$1_")];
      expect(clean, name).toBeDefined();
      expect([clean!.w, clean!.h, clean!.footprintRows], name).toEqual([
        car.w,
        car.h,
        car.footprintRows,
      ]);
      expect(PIECES).toHaveProperty(name.replace(/_(SIDE|TOP)_/u, "_CLEAN_$1_"));
    }
  });

  it("still knows the wrecks and cars an older map names", () => {
    expect(Object.keys(CARS)).toHaveLength(48);
    for (const car of Object.keys(CARS)) {
      expect(PROPS[car]).toBe(CARS[car]);
      expect(PIECES[car.replace(/^CAR_/u, "WRECK_")]).toBeDefined();
    }
    // Facing the way the old picture did, not the way its name said.
    expect(OLD_WRECKS.WRECK_BOXTRUCK_RED_SIDE_W).toBe(WRECKS.WRECK_BOXTRUCK_RUSTED_E);
    expect(OLD_WRECKS.WRECK_SEDAN_BLUE_TOP_N).toBe(WRECKS.WRECK_SEDAN_RUSTED_S);
    expect(OLD_WRECKS.WRECK_HATCH_RED_TOP_N).toBe(WRECKS.WRECK_HATCHBACK_RUSTED_N);
  });

  it("stops a figure at a slanted wreck's body and not at its box's corners", () => {
    const { pack } = WRECK_PACKS.find(({ pack: { name } }) => name === "props-wreck-bus-rusted")!;
    const wreck = WRECKS.WRECK_BUS_RUSTED_SE!;
    const room = new RoomBuilder(20, 20);
    room.registerPack(pack);
    room.registerPack(SYNTHETIC_PACK);
    room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
    room.stampPrefab(wreck, 5, 15);
    const layer = room.build().layers.find(({ name }) => name === "collisions")!;
    const data = "data" in layer ? (layer.data as number[]) : [];
    const rows = Array.from({ length: wreck.footprintRows }, (_, row) => {
      const at = (15 - wreck.footprintRows + 1 + row) * 20 + 5;
      return data
        .slice(at, at + wreck.w)
        .map((gid) => (gid ? "#" : "."))
        .join("");
    });
    expect(rows).toEqual(wreck.solid);
    expect(rows[0]!.endsWith(".")).toBe(true);
    expect(rows.at(-1)!.startsWith(".")).toBe(true);
  });

  it("marks where each slanted wreck stands over its whole footprint", () => {
    for (const [name, { solid, w, footprintRows }] of Object.entries(WRECKS)) {
      expect(solid !== undefined, name).toBe(/_[NS][EW]$/u.test(name));
      if (!solid) continue;
      expect(solid).toHaveLength(footprintRows);
      for (const row of solid) expect(row, name).toMatch(new RegExp(`^[#.]{${w}}$`, "u"));
      for (const row of solid) expect(row, name).toContain("#");
    }
  });
});
