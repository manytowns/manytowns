/**
 * Props that are one thing to people: a folding chair is green or brown, and stands facing you or
 * the wall. Each keeps a name of its own for maps, and a list can show them as one.
 */

/** The ways a thing faces, and what people read. */
export const FACINGS = {
  front: "Toward you",
  back: "Away",
  left: "Left",
  right: "Right",
  "front-left": "Down left",
  "front-right": "Down right",
  "back-left": "Up left",
  "back-right": "Up right",
  angle: "At an angle",
  turned: "Turned",
  upright: "Upright",
} as const;
export type Facing = keyof typeof FACINGS;

export interface PropGroup {
  /** What people call the whole group. */
  name: string;
  /** Where people look for it: "Seats", or "Seats/Chair" for a heading in there. */
  kind?: string;
  /** What tells it from the others. Without it, it is the plain one. */
  look?: string;
  facing?: Facing;
  /** The prop it looks the same as. A list leaves this one out. */
  like?: string;
  /** Set for the engine's own. A game's sack is another thing than the engine's. */
  engine?: true;
}

/** Tells one thing from all others. */
export const thingKey = ({ name, engine }: PropGroup): string =>
  engine ? `engine: ${name}` : name;

const isWords = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

/** What is wrong with a prop's group, in words for whoever wrote it. */
export function groupFault(group: unknown): string | undefined {
  if (group === undefined) return undefined;
  if (typeof group !== "object" || group === null || Array.isArray(group)) {
    return '"group" has a "name", and may have "kind", "look", "facing" and "like".';
  }
  const { name, facing, ...words } = group as Record<string, unknown>;
  if (!isWords(name)) return 'its "group" needs a "name".';
  for (const [field, value] of Object.entries(words)) {
    if (!["kind", "look", "like"].includes(field)) return `its "group" can't have "${field}".`;
    if (value !== undefined && !isWords(value)) return `the "${field}" of its "group" is words.`;
  }
  if (facing !== undefined && !Object.hasOwn(FACINGS, facing as string)) {
    return `the "facing" of its "group" is one of ${Object.keys(FACINGS).join(", ")}.`;
  }
  return undefined;
}

type GroupOf = (prop: string) => PropGroup | undefined;

/** One look of a thing, with the prop for each way it faces. */
export interface Look {
  /** Empty for the plain one. */
  name: string;
  props: { prop: string; facing: Facing }[];
}

const ORDER = Object.keys(FACINGS) as Facing[];
const byName = new Intl.Collator("en", { numeric: true });

const inOrder = (a: PropGroup, b: PropGroup): number =>
  byName.compare(a.name, b.name) ||
  byName.compare(a.look ?? "", b.look ?? "") ||
  ORDER.indexOf(a.facing ?? "front") - ORDER.indexOf(b.facing ?? "front");

/** The looks of the thing this prop is one of: the plain one first, then by name. */
export function looksOf(prop: string, props: readonly string[], groupOf: GroupOf): Look[] {
  const own = groupOf(prop);
  if (!own) return [];
  const looks = new Map<string, Look>();
  for (const one of new Set([...props, prop])) {
    const group = groupOf(one);
    if (!group || thingKey(group) !== thingKey(own)) continue;
    if (group.like !== undefined && one !== prop) continue;
    const { look: name = "", facing = "front" } = group;
    const look = looks.get(name) ?? { name, props: [] };
    looks.set(name, look);
    // Two that say the same are two pictures of it: the first one, or the one that is asked about.
    const twin = look.props.findIndex((other) => other.facing === facing);
    if (twin < 0) look.props.push({ prop: one, facing });
    else if (one === prop) look.props[twin] = { prop, facing };
  }
  for (const { props: faces } of looks.values()) {
    faces.sort((a, b) => ORDER.indexOf(a.facing) - ORDER.indexOf(b.facing));
  }
  return [...looks.values()].sort((a, b) => byName.compare(a.name, b.name));
}

/** The prop of this look that faces the same way, or else the way it is drawn first. */
export function facingLike({ props }: Look, facing: Facing | undefined): string {
  return (props.find((one) => one.facing === facing) ?? props[0]!).prop;
}

const LIES: readonly Facing[] = ["front", "turned"];

/** True for a table or a fence: it lies across, or turned up and down, and faces neither way. */
export const liesOnly = (looks: readonly Look[]): boolean => {
  const all = looks.flatMap(({ props }) => props.map(({ facing }) => facing));
  return all.includes("turned") && all.every((facing) => LIES.includes(facing));
};

/** What people read for a facing of a look, and the arrows for it: both ends of what only lies. */
export function wayOf(
  facing: Facing,
  props: Look["props"],
  lies: boolean,
): { name: string; lies: boolean; arrows: Facing[] } {
  const has = (one: Facing) => props.some((other) => other.facing === one);
  if (lies || (facing === "turned" && !has("front") && !has("back"))) {
    return facing === "turned"
      ? { name: "Up and down", lies: true, arrows: ["back", "front"] }
      : { name: "Across", lies: true, arrows: ["left", "right"] };
  }
  if (facing === "turned") {
    // Its side looks the same from the left and the right, so it is used for both.
    const arrows = (["left", "right"] as const).filter((way) => !has(way));
    const name = arrows.length > 1 ? "Left or right" : FACINGS[arrows[0] ?? facing];
    return { name, lies: false, arrows };
  }
  if (facing === "angle") {
    const arrows = (["front-left", "front-right"] as const).filter((way) => !has(way));
    return { name: FACINGS[facing], lies: false, arrows };
  }
  return { name: FACINGS[facing], lies: false, arrows: facing === "upright" ? [] : [facing] };
}

/** What a list shows: each prop alone, but one for a whole group and none that looks like another. */
export function oneOfEach(props: readonly string[], groupOf: GroupOf): string[] {
  const shown = new Set<string>();
  return props.filter((prop) => {
    const group = groupOf(prop);
    if (!group) return true;
    const key = thingKey(group);
    if (group.like !== undefined || shown.has(key)) return false;
    shown.add(key);
    return true;
  });
}

/** The same props, with the looks of a thing together where its first one was, the plain one first. */
export function looksTogether(props: readonly string[], groupOf: GroupOf): string[] {
  const places = new Map<string, string[]>();
  for (const prop of props) {
    const group = groupOf(prop);
    const key = group ? `thing ${thingKey(group)}` : `prop ${prop}`;
    places.set(key, [...(places.get(key) ?? []), prop]);
  }
  return [...places.values()].flatMap((place) =>
    place.length > 1 ? place.sort((a, b) => inOrder(groupOf(a)!, groupOf(b)!)) : place,
  );
}

export interface Shelf {
  name: string;
  pieces: readonly string[];
  /** Its headings, for a shelf that is made of kinds. */
  parts?: readonly { name: string; pieces: readonly string[] }[];
}

/** The same shelves, and what says its kind on shelves of its own, whichever sheet it is from. */
export function shelvesByKind(
  shelves: readonly Shelf[],
  groupOf: GroupOf,
): { shelves: Shelf[]; kinds: Shelf[] } {
  const kinds = new Map<string, Map<string, string[]>>();
  const rest = shelves.flatMap((shelf) => {
    const pieces = shelf.pieces.filter((prop) => {
      const kind = groupOf(prop)?.kind;
      if (kind === undefined) return true;
      const [first = "", ...more] = kind.split("/").map((part) => part.trim());
      const parts = kinds.get(first) ?? new Map<string, string[]>();
      kinds.set(first, parts);
      const heading = more.join(", ");
      parts.set(heading, [...(parts.get(heading) ?? []), prop]);
      return false;
    });
    return pieces.length ? [{ ...shelf, pieces: looksTogether(pieces, groupOf) }] : [];
  });
  return {
    shelves: rest,
    kinds: [...kinds]
      .map(([name, headings]) => {
        const parts = [...headings]
          .map(([heading, pieces]) => ({
            name: heading,
            pieces: pieces.sort((a, b) => inOrder(groupOf(a)!, groupOf(b)!)),
          }))
          .sort((a, b) => byName.compare(a.name, b.name));
        return { name, pieces: parts.flatMap(({ pieces }) => pieces), parts };
      })
      .sort((a, b) => byName.compare(a.name, b.name)),
  };
}
