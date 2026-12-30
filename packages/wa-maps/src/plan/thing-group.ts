import { PROP_LOOKS, PROPS_LIKE } from "../../packs/prop-looks.ts";
import { gameGroup } from "../game-props.ts";
import type { Facing, PropGroup } from "../prop-groups.ts";

/** What stands after the last _ of a prop that is drawn from several sides. */
const SIDES: Readonly<Record<string, Facing>> = {
  N: "back",
  E: "right",
  S: "front",
  W: "left",
  NE: "back-right",
  SE: "front-right",
  SW: "front-left",
  NW: "back-left",
};

function engineGroups(): Map<string, PropGroup> {
  const groups = new Map<string, PropGroup>();
  const put = (prop: string, group: PropGroup) => {
    if (groups.has(prop)) throw new Error(`${prop} is in packs/prop-looks.ts twice.`);
    groups.set(prop, group);
  };
  for (const [name, looks] of Object.entries(PROP_LOOKS)) {
    for (const [look, props] of Object.entries(looks)) {
      const group = { name, engine: true as const, ...(look && { look }) };
      for (const said of props.split(" ")) {
        const [, facing, prop] = /^(?:([a-z-]+):)?(.+)$/u.exec(said)!;
        const [, start, sides] = /^(.+)\{(.+)\}$/u.exec(prop!) ?? [];
        if (sides === undefined) {
          put(prop!, { ...group, ...(facing && { facing: facing as Facing }) });
        } else {
          for (const side of sides.split(",")) put(start! + side, { ...group, facing: SIDES[side]! });
        }
      }
    }
  }
  for (const [prop, like] of Object.entries(PROPS_LIKE)) {
    const group = groups.get(like);
    if (!group) throw new Error(`${prop} looks like ${like}, which is in no group.`);
    put(prop, { ...group, like });
  }
  return groups;
}

const ENGINE_GROUPS: ReadonlyMap<string, PropGroup> = engineGroups();

/** The props of the engine's own that are a look or a facing of something. */
export const groupedProps = (): Iterable<string> => ENGINE_GROUPS.keys();

/** The thing a prop is a look or a facing of, whether it is the engine's own or a game's. */
export const thingGroup = (prop: string): PropGroup | undefined =>
  gameGroup(prop) ?? ENGINE_GROUPS.get(prop);
