import { describe, expect, it } from "vitest";
import { findOverlayClashes, formatOverlayClashes } from "../tools/overlay-clashes.ts";

const empty = () => new Array<number>(16).fill(0);
function tmj() {
  const props = empty();
  props[1 * 4 + 1] = 7; // a compiled lamp foot at (1,1)
  const ground = empty().fill(3);
  return {
    width: 4,
    height: 4,
    layers: [
      { type: "tilelayer", name: "ground", data: ground },
      { type: "tilelayer", name: "props@1", data: props },
      {
        type: "group",
        name: "above",
        layers: [{ type: "tilelayer", name: "above-props@1", data: empty() }],
      },
    ],
  };
}
const info = (id: string) =>
  id === "mt:x:SIGN"
    ? { width: 1, height: 1, wallMount: true }
    : id === "mt:x:TREE"
      ? { width: 2, height: 2, wallMount: false }
      : undefined;

describe("overlay clash check", () => {
  it("lists a placed prop that covers compiled standing art, and only that", () => {
    const clashes = findOverlayClashes(
      tmj(),
      {
        tree: { x: 0, y: 0, prefabRef: { id: "mt:x:TREE" } },
        clear: { x: 64, y: 64, prefabRef: { id: "mt:x:TREE" } },
        sign: { x: 32, y: 32, prefabRef: { id: "mt:x:SIGN" } },
        unknown: { x: 32, y: 32, prefabRef: { id: "custom:thing" } },
      },
      info,
    );
    expect(clashes).toEqual([
      { entityId: "tree", prefab: "mt:x:TREE", x: 0, y: 0, cells: ["1,1"], layers: ["props"] },
    ]);
    expect(formatOverlayClashes("maps/a.wam", clashes)[0]).toContain("placed mt:x:TREE at (0,0)");
  });

  it("ignores ground-level layers", () => {
    expect(
      findOverlayClashes(tmj(), { t: { x: 64, y: 0, prefabRef: { id: "mt:x:TREE" } } }, info),
    ).toEqual([]);
  });
});
