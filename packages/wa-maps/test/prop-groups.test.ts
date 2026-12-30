import { describe, expect, it } from "vitest";
import {
  facingLike,
  groupFault,
  liesOnly,
  looksOf,
  looksTogether,
  oneOfEach,
  type Facing,
  type PropGroup,
  shelvesByKind,
  wayOf,
} from "../src/prop-groups.ts";

const SACK = { name: "Sack", kind: "Storage/Sack" };
const GROUPS: Record<string, PropGroup> = {
  SACK_TORN_LEFT: { ...SACK, look: "Torn", facing: "left" },
  SACK_TORN: { ...SACK, look: "Torn", facing: "front" },
  SACK: SACK,
  SACK_AGAIN: { ...SACK, like: "SACK" },
  SACK_TWIN: SACK,
  SACK_10: { ...SACK, look: "10" },
  SACK_2: { ...SACK, look: "2" },
  CHEST: { name: "Chest", kind: "Storage/Chest" },
  STOOL: { name: "Stool", kind: "Seats" },
  CART: { name: "Cart" },
};
const PROPS = ["WHEEL", ...Object.keys(GROUPS)];
const groupOf = (prop: string) => GROUPS[prop];

describe("things in several looks", () => {
  it("puts the plain one first, and each facing with its look", () => {
    expect(looksOf("SACK", PROPS, groupOf)).toEqual([
      { name: "", props: [{ prop: "SACK", facing: "front" }] },
      { name: "2", props: [{ prop: "SACK_2", facing: "front" }] },
      { name: "10", props: [{ prop: "SACK_10", facing: "front" }] },
      {
        name: "Torn",
        props: [
          { prop: "SACK_TORN", facing: "front" },
          { prop: "SACK_TORN_LEFT", facing: "left" },
        ],
      },
    ]);
    expect(looksOf("WHEEL", PROPS, groupOf)).toEqual([]);
  });

  it("finds the one that is on a map, also when the list leaves it out", () => {
    for (const prop of ["SACK_AGAIN", "SACK_TWIN"]) {
      expect(looksOf(prop, PROPS, groupOf)[0]?.props).toEqual([{ prop, facing: "front" }]);
      expect(looksOf(prop, [], groupOf)[0]?.props).toEqual([{ prop, facing: "front" }]);
    }
  });

  it("keeps the facing when another look is picked, where that is drawn", () => {
    const [plain, , , torn] = looksOf("SACK", PROPS, groupOf);
    expect(facingLike(torn!, "left")).toBe("SACK_TORN_LEFT");
    expect(facingLike(torn!, "back")).toBe("SACK_TORN");
    expect(facingLike(plain!, "left")).toBe("SACK");
  });

  it("lights both ends of what lies, and one arrow for what faces somewhere", () => {
    const look = (...facings: Facing[]) => ({
      name: "",
      props: facings.map((facing) => ({ prop: facing.toUpperCase(), facing })),
    });
    const arrows = (facing: Facing, ...facings: Facing[]) => {
      const one = look(...facings);
      return wayOf(facing, one.props, liesOnly([one])).arrows;
    };
    expect(arrows("front", "front", "turned")).toEqual(["left", "right"]);
    expect(arrows("turned", "front", "turned")).toEqual(["back", "front"]);
    expect(arrows("turned", "turned")).toEqual(["back", "front"]);
    expect(arrows("front", "front", "back")).toEqual(["front"]);
    expect(arrows("turned", "front", "back", "turned")).toEqual(["left", "right"]);
    expect(arrows("turned", "front", "left", "turned")).toEqual(["right"]);
    expect(arrows("angle", "front", "angle")).toEqual(["front-left", "front-right"]);
    expect(arrows("upright", "front", "upright")).toEqual([]);
    expect(liesOnly([look("front"), look("turned")])).toBe(true);
    expect(liesOnly([look("front"), look("back")])).toBe(false);
  });

  it("lists a thing once, and nothing that looks like another", () => {
    expect(oneOfEach(PROPS, groupOf)).toEqual([
      "WHEEL",
      "SACK_TORN_LEFT",
      "CHEST",
      "STOOL",
      "CART",
    ]);
    expect(oneOfEach(["SACK_AGAIN"], groupOf)).toEqual([]);
  });

  it("keeps the engine's own apart from a game's of the same name", () => {
    const both: Record<string, PropGroup> = {
      ...GROUPS,
      OLD_SACK: { name: "Sack", engine: true },
      OLD_SACK_TORN: { name: "Sack", look: "Torn", engine: true },
    };
    const props = Object.keys(both);
    const of = (prop: string) => both[prop];
    expect(looksOf("OLD_SACK", props, of).map(({ name }) => name)).toEqual(["", "Torn"]);
    expect(looksOf("SACK", props, of)).toEqual(looksOf("SACK", PROPS, groupOf));
    expect(oneOfEach(["SACK", "OLD_SACK", "OLD_SACK_TORN"], of)).toEqual(["SACK", "OLD_SACK"]);
  });

  it("puts the looks of a thing where its first one was, the plain one first", () => {
    expect(looksTogether(["SACK_TORN", "WHEEL", "CART", "SACK_2", "SACK"], groupOf)).toEqual([
      "SACK",
      "SACK_2",
      "SACK_TORN",
      "WHEEL",
      "CART",
    ]);
  });

  it("makes shelves of kinds, and leaves the others where they are", () => {
    const mill = { name: "Mill", pieces: PROPS };
    const { shelves, kinds } = shelvesByKind([mill, { name: "Pond", pieces: ["STOOL"] }], groupOf);
    expect(shelves).toEqual([{ name: "Mill", pieces: ["WHEEL", "CART"] }]);
    expect(kinds.map(({ name, parts }) => [name, parts?.map((part) => part.name)])).toEqual([
      ["Seats", [""]],
      ["Storage", ["Chest", "Sack"]],
    ]);
    expect(kinds[1]?.pieces.slice(0, 2)).toEqual(["CHEST", "SACK"]);
    expect(oneOfEach(kinds[1]!.pieces, groupOf)).toEqual(["CHEST", "SACK"]);
  });

  it("says in words what is wrong", () => {
    expect(groupFault(undefined)).toBeUndefined();
    expect(groupFault(GROUPS.SACK_TORN_LEFT)).toBeUndefined();
    expect(groupFault("Sack")).toContain('has a "name"');
    expect(groupFault({ look: "Torn" })).toContain('needs a "name"');
    expect(groupFault({ name: "Sack", color: "red" })).toContain('can\'t have "color"');
    expect(groupFault({ name: "Sack", look: 3 })).toContain("is words");
    expect(groupFault({ name: "Sack", facing: "north" })).toContain("is one of front, back");
  });
});
