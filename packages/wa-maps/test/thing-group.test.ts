import { describe, expect, it } from "vitest";
import { PROP_LOOKS, PROPS_LIKE } from "../packs/prop-looks.ts";
import { lightSources } from "../src/light/sources.ts";
import { PIECES } from "../src/plan/pieces.ts";
import { groupedProps, thingGroup } from "../src/plan/thing-group.ts";
import { groupFault, looksOf, oneOfEach } from "../src/prop-groups.ts";

const props = [...groupedProps()];

describe("the looks and facings of the engine's own props", () => {
  it("are of props that there are, and are said as a game says its own", () => {
    expect(props.filter((prop) => !PIECES[prop])).toEqual([]);
    for (const prop of props) {
      const { engine, ...said } = thingGroup(prop)!;
      expect(engine).toBe(true);
      expect(groupFault(said), prop).toBeUndefined();
    }
  });

  it("can all be picked, but for what looks like another", () => {
    const shown = new Set(
      oneOfEach(props, thingGroup).flatMap((prop) =>
        looksOf(prop, props, thingGroup).flatMap((look) => look.props.map((one) => one.prop)),
      ),
    );
    expect(props.filter((prop) => !shown.has(prop)).sort()).toEqual(Object.keys(PROPS_LIKE).sort());
  });

  it("are more than one to a name", () => {
    const alone = Object.keys(PROP_LOOKS).filter(
      (name) => props.filter((prop) => thingGroup(prop)!.name === name).length < 2,
    );
    expect(alone).toEqual([]);
  });

  it("never hide the one that gives light", () => {
    const lights = lightSources();
    const lost = Object.entries(PROPS_LIKE).filter(
      ([hidden, shown]) => lights[hidden] && !lights[shown],
    );
    expect(lost).toEqual([]);
  });

  it("turn a chair round", () => {
    const [cream] = looksOf("ARMCHAIR_CREAM_E", props, thingGroup).filter(
      ({ name }) => name === "Cream",
    );
    expect(cream?.props).toEqual([
      { prop: "ARMCHAIR_CREAM_S", facing: "front" },
      { prop: "ARMCHAIR_CREAM_N", facing: "back" },
      { prop: "ARMCHAIR_CREAM_W", facing: "left" },
      { prop: "ARMCHAIR_CREAM_E", facing: "right" },
    ]);
  });
});
