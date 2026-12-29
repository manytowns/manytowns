/** A room smaller than the screen is moved to its middle, and all that is in it moves along. */
import { expect, it } from "vitest";
import { roomPadding } from "../src/interiors/pad-room.ts";
import { BOARDS, compileRoomPlan } from "../src/plan/compile-room.ts";
import { blankRoom } from "../src/plan/edit-room.ts";
import type { TmjTileLayer } from "../src/tmj.ts";

const office = {
  ...blankRoom({
    key: "office",
    name: "The Office",
    width: 14,
    height: 11,
    walls: "wall.lpc.cabin",
    floor: BOARDS,
    doorWidth: 2,
  }),
  // Two tiles high: whoever is behind it is behind its upper half.
  pieces: [{ prefab: "HOME_FURNISHING_WRITINGDESK", x: 5, y: 6 }],
};

/** The rows that have tiles in each layer named after the row it stands on ("above-props@6"). */
const rowsOf = (unpadded: boolean) => {
  const { tmj } = compileRoomPlan(office, { slug: "test", entityCollections: [], unpadded });
  return tmj.layers
    .flatMap((layer) => (layer.type === "group" ? layer.layers : [layer]))
    .filter((layer): layer is TmjTileLayer => layer.type === "tilelayer")
    .filter(({ name }) => name.includes("@"))
    .map(({ name, data }) => {
      const [stem, row] = name.split("@");
      const rows = data.flatMap((gid, i) => (gid ? [Math.floor(i / tmj.width)] : []));
      return { stem, row: Number(row), rows: [...new Set(rows)] };
    });
};

it("keeps the row in a layer's name on the row its tiles are in", () => {
  const { top } = roomPadding(office.width, office.height)!;
  expect(top).toBeGreaterThan(0);

  const before = rowsOf(true);
  expect(before.some(({ stem }) => stem!.startsWith("above-"))).toBe(true);
  expect(rowsOf(false)).toEqual(
    before.map(({ stem, row, rows }) => ({ stem, row: row + top, rows: rows.map((y) => y + top) })),
  );
});
