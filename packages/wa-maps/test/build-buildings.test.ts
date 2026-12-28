import { schema } from "@manytowns/db";
import { describe, expect, it, vi } from "vitest";
import {
  compilerRoomPath,
  groupBuildingRows,
  ROOM_BUILDING_CONTENT_COLUMNS,
  ROOM_BUILDING_META_COLUMNS,
  type BuildingRow,
} from "../src/build-buildings.ts";

// Rows carry the REGISTRY path shape (map-storage key), the shape the
// live rooms table stores — the grouping must translate to compiler paths.
const row = (over: Partial<BuildingRow> = {}): BuildingRow => ({
  path: "maps/sandbox/build-sandbox.wam",
  kind: "banded",
  x: 4,
  y: 20,
  width: 5,
  depth: 2,
  roofRecipe: "pyramid-hip",
  roofFamily: "slate-mauve",
  floors: [{ family: "brick-red" }],
  storefront: "storefront-cream",
  door: null,
  windows: null,
  ...over,
});

describe("groupBuildingRows", () => {
  it("maps rows to records grouped by room path", () => {
    const grouped = groupBuildingRows([
      row(),
      row({ path: "maps/sandbox/build-sandbox.wam", x: 12, roofFamily: "cobalt" }),
      row({
        path: "maps/demo/mainstreet.wam",
        kind: "mansard",
        width: 9,
        roofRecipe: null,
        roofFamily: "shingle-rust",
      }),
    ]);
    expect(Object.keys(grouped).sort()).toEqual(["demo/mainstreet", "sandbox/build-sandbox"]);
    expect(grouped["sandbox/build-sandbox"]).toHaveLength(2);
    expect(grouped["sandbox/build-sandbox"]![0]).toMatchObject({
      kind: "banded",
      x: 4,
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
    });
    // mansard row drops the null recipe.
    expect(grouped["demo/mainstreet"]![0]!.roofRecipe).toBeUndefined();
    expect(grouped["demo/mainstreet"]![0]!.kind).toBe("mansard");
  });

  it("skips an invalid record with a warning instead of failing the build", () => {
    const warn = vi.fn();
    // A family retired from the code catalog after the row was stored.
    const grouped = groupBuildingRows([row(), row({ roofFamily: "gone-from-catalog" })], warn);
    expect(grouped["sandbox/build-sandbox"]).toHaveLength(1);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/skipping an invalid building record/);
  });

  it("returns an empty map for no rows", () => {
    expect(groupBuildingRows([])).toEqual({});
  });
});

describe("compilerRoomPath", () => {
  it("inverts the map-storage key to the compiler room path", () => {
    // The lookup contract with buildAllRooms: registry rows store
    // "maps/<room>.wam", the compiler indexes rooms by "<room>". Ungrouped
    // paths were how every constructor building silently missed every room.
    expect(compilerRoomPath("maps/millbrook.wam")).toBe("millbrook");
    expect(compilerRoomPath("maps/sandbox/build-sandbox.wam")).toBe("sandbox/build-sandbox");
    expect(compilerRoomPath("maps/interiors/millbrook/hall.wam")).toBe("interiors/millbrook/hall");
  });

  it("passes a non-canonical path through with a warning at group time", () => {
    const warn = vi.fn();
    const grouped = groupBuildingRows([row({ path: "weird/path" })], warn);
    expect(Object.keys(grouped)).toEqual(["weird/path"]);
    expect(warn.mock.calls[0]![0]).toMatch(/not maps\/<room>\.wam/);
  });
});

describe("room-buildings projection parity", () => {
  it("projects every content column of the room_buildings table", () => {
    // A column added to the table must be projected (or explicitly declared
    // metadata) before this suite goes green — the door/windows omission
    // could not have survived this check.
    // The table object also exposes drizzle API methods (enableRLS) as
    // enumerable keys — columns are the non-function properties.
    const table = schema.roomBuildings as unknown as Record<string, unknown>;
    const tableColumns = Object.keys(table)
      .filter((key) => typeof table[key] !== "function")
      .sort();
    const declared = [...ROOM_BUILDING_CONTENT_COLUMNS, ...ROOM_BUILDING_META_COLUMNS].sort();
    expect(tableColumns).toEqual(declared);
    for (const column of ROOM_BUILDING_CONTENT_COLUMNS) {
      expect(schema.roomBuildings[column], column).toBeDefined();
    }
  });
});
