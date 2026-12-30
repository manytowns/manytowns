/** Finding a thing by the words somebody would use for it. */

/** Everyday words, and what the things are called here. */
const ALSO: Readonly<Record<string, readonly string[]>> = {
  aerial: ["antenna", "dish"],
  ac: ["airconditioner", "conditioner"],
  automobile: ["car", "sedan", "coupe", "van"],
  bath: ["bathtub"],
  bin: ["trash"],
  blinds: ["curtain"],
  bonfire: ["campfire"],
  bookcase: ["bookshelf", "halfbookcase"],
  bookshelf: ["bookcase", "halfbookcase"],
  bush: ["shrub", "hedge"],
  cabinet: ["cupboard"],
  car: ["sedan", "coupe", "van", "limo"],
  carpet: ["rug"],
  chair: ["armchair"],
  closet: ["wardrobe"],
  cooker: ["stove", "oven"],
  couch: ["sofa"],
  cupboard: ["cabinet"],
  fire: ["campfire", "hearth", "fireplace", "brazier"],
  fireplace: ["hearth"],
  garbage: ["trash"],
  grave: ["gravestone", "headstone"],
  light: ["lamp", "lantern", "candle", "sconce", "torch"],
  gutter: ["downpipe"],
  loo: ["toilet"],
  lorry: ["boxtruck"],
  oven: ["stove"],
  picture: ["painting"],
  rock: ["boulder"],
  rubbish: ["trash"],
  satellite: ["dish"],
  settee: ["sofa"],
  shelf: ["shelves", "bookshelf", "bookcase"],
  stone: ["rock", "boulder"],
  streetlight: ["street lamp"],
  tap: ["sink"],
  tombstone: ["gravestone", "headstone"],
  tree: ["fir", "pine", "spruce", "evergreen", "conifer", "palm"],
  truck: ["boxtruck"],
  tub: ["bathtub"],
  tv: ["television"],
};

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** A word without its plural ending, near enough to compare two. */
const single = (word: string): string =>
  word.length > 4 && /(?:[sxz]|ch|sh)es$/u.test(word)
    ? word.slice(0, -2)
    : word.length > 3 && /[^s]s$/u.test(word)
      ? word.slice(0, -1)
      : word;

/** How far a word is from being said: 0 is the word itself, undefined is not at all. */
function distance(asked: string, words: readonly string[]): number | undefined {
  const one = single(asked);
  const said = (word: string) => words.some((other) => single(other) === single(word));
  if (said(asked)) return 0;
  if ((ALSO[one] ?? ALSO[asked])?.some((name) => wordsOf(name).every(said))) return 1;
  return words.some((word) => word.startsWith(asked)) ? 2 : undefined;
}

/**
 * The things somebody means, the nearest first and otherwise in the order they came. Only when
 * no word fits does a part of one count: "table" is not a stall of vegetables. `namesOf` gives what
 * a thing is called, and then what else it goes by.
 */
export function findThings<T>(
  things: readonly T[],
  asked: string,
  namesOf: (thing: T) => readonly [name: string, ...others: string[]],
): T[] {
  const words = wordsOf(asked);
  if (!words.length) return [...things];
  const found = things.flatMap((thing) => {
    const [name, ...others] = namesOf(thing);
    const own = wordsOf(name);
    const all = [...own, ...others.flatMap(wordsOf)];
    let far = 0;
    for (const word of words) {
      const near = distance(word, own);
      const by = near ?? distance(word, all);
      if (by === undefined) return [];
      far += near === undefined ? by + 3 : by;
    }
    // Just what was asked for comes before what only has the word in it.
    if (far === 0 && own.length === words.length) far = -1;
    return [{ thing, far }];
  });
  if (found.length) return found.sort((a, b) => a.far - b.far).map(({ thing }) => thing);
  return things.filter((thing) => {
    const text = namesOf(thing).join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
