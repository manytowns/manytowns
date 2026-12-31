import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import {
  DECK_ID,
  DECK_PICTURES,
  hasOwnCards,
  PLAIN_DECK,
  TABLE_PICTURES,
  wrongTable,
  type CardDeck,
  type DeckPack,
  type TableLook,
} from "./table.ts";
import { LETTER_PICTURES, wrongLetters, type LettersLook, type LettersPack } from "./letters.ts";
import { readTarot, tarotDeck, type TarotDeck, type TarotPack } from "./tarot.ts";

export type { LettersLook } from "./letters.ts";
export type { CardDeck, TableLook } from "./table.ts";
export type { TarotCard, TarotDeck, TarotPlace, TarotSpread } from "./tarot.ts";

/**
 * A game's look is a folder: `theme.json`, and the fonts and pictures it names. Whatever a game
 * leaves out comes from Manytowns' own folder, never from another game's. See README.md.
 */

/** Where something is shown. A pack may give one of them values of its own. */
export type Place =
  /** The page people walk around in, and what it lays over the map. */
  | "map"
  /** The pages about characters and the staff's pages, which open in a tab of their own. */
  | "pages"
  /** The screens that open over the map, such as the inventory. */
  | "screens"
  /** The chat beside the map. */
  | "chat";

export interface Font {
  /** The name of the font in `faces`. Without it the font is whatever `fallback` finds. */
  family?: string;
  /** What to use until it has loaded, and for letters it doesn't have. */
  fallback: string;
  weight: number;
  /** `sizeAdjust`, such as "125%", draws a font larger that looks small beside others. */
  faces?: { file: string; weight: string; sizeAdjust?: string }[];
}

interface Values {
  /** `#rrggbb`, by what the color is for. */
  colors: Record<string, string>;
  fonts: Record<string, Font>;
  /** Corners, sizes and the like, as CSS has them. */
  shape: Record<string, string>;
}
type Pack = Partial<Values> &
  Partial<Record<Place, Partial<Values>>> & {
    table?: Partial<Omit<TableLook, "pictures" | "decks">> & { decks?: Record<string, DeckPack> };
    letters?: LettersPack;
    /** From the `table/` folder. */
    pictures: Record<string, string>;
    /** From the `decks/` folder. */
    decks: Record<string, CardDeck>;
    /** From the `letters/` folder. */
    letterPictures: Record<string, string>;
    /** From the `tarot/` folder. */
    tarot?: TarotPack;
  };

export interface Theme {
  values(place: Place): Values;
  /**
   * The look as CSS: `--ink` for the color `ink`, `--font-heading` and `--weight-heading` for the
   * font `heading`, `--radius` for the shape `radius`, and the fonts themselves.
   * `filesUrl`: where the pack's files are served, without a slash at the end.
   */
  css(place: Place, filesUrl: string): string;
  /** Only the fonts themselves, for a page that has names of its own for its colors. */
  faces(place: Place, filesUrl: string): string;
  /** Where a file of the look is on this machine, or undefined when no pack has it. */
  file(name: string): { path: string; type: string } | undefined;
  /** What the game tables look like: only what is different from how the engine draws them. */
  table: TableLook;
  /** What letters, papers and keys look like, beyond their colors and fonts. */
  letters: LettersLook;
  /** The deck for readings at the tables. */
  tarot: TarotDeck;
  /**
   * A <script> for the top of a page, before any that reads what this browser keeps. It copies what
   * the game used to keep under other names (`former-names.json`), once. "" when there is no list.
   */
  formerNames: string;
}

/** What browsers may ask for. `theme.json`, licenses and notes are not among them. */
const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
const KINDS = ["colors", "fonts", "shape"] as const;
const PLACES: readonly string[] = ["map", "pages", "screens", "chat"];
const HEX = /^#[0-9a-f]{6}$/u;
const NAME = /^[a-z][a-zA-Z0-9]*$/u;
/** Nothing that could end the line, the rule or the <style> it is written into. */
const PLAIN = /^[^;{}<>\\]+$/u;

/** A name in a theme as CSS has it: `onDeskTag` is `on-desk-tag`. */
export const kebab = (name: string) =>
  name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);

function readPack(folder: string): Pack {
  const path = join(folder, "theme.json");
  const pack = JSON.parse(readFileSync(path, "utf8")) as Omit<
    Pack,
    "pictures" | "decks" | "letterPictures" | "tarot"
  >;
  const wrong = (what: string): never => {
    throw new Error(`${path}: ${what}`);
  };
  for (const key of Object.keys(pack)) {
    if (![...KINDS, ...PLACES, "table", "letters"].includes(key)) wrong(`there is no "${key}"`);
  }
  for (const part of [pack, pack.map, pack.pages, pack.screens, pack.chat]) {
    if (!part) continue;
    for (const kind of KINDS) {
      for (const [name, value] of Object.entries(part[kind] ?? {})) {
        if (!NAME.test(name)) wrong(`"${name}" is no name for one of the ${kind}`);
        if (kind === "colors" && !HEX.test(String(value))) wrong(`${name} is not like #1a2b3c`);
        if (kind === "shape" && !PLAIN.test(String(value))) wrong(`${name} can't be used in CSS`);
        if (kind !== "fonts") continue;
        const font = value as Font;
        if (!PLAIN.test(font.fallback) || !(font.weight > 0)) {
          wrong(`the font ${name} needs a fallback and a weight`);
        }
        if (font.family !== undefined && !/^[\w -]+$/u.test(font.family)) {
          wrong(`the font ${name} has a family that can't be used in CSS`);
        }
        for (const face of font.faces ?? []) {
          if (!/^\d+( \d+)?$/u.test(face.weight)) wrong(`${face.file} needs a weight`);
          if (face.sizeAdjust && !/^\d+%$/u.test(face.sizeAdjust)) {
            wrong(`${face.file} has a sizeAdjust that is not like 125%`);
          }
          if (!fileIn(folder, face.file)) wrong(`there is no ${face.file}`);
        }
      }
    }
  }
  const wrongNames = pack.table === undefined ? null : wrongTable(pack.table);
  if (wrongNames) wrong(wrongNames);
  const wrongInLetters =
    pack.letters === undefined
      ? null
      : wrongLetters(pack.letters, (name) => fileIn(folder, name) !== undefined);
  if (wrongInLetters) wrong(wrongInLetters);
  const letterPictures = readPictures(folder, "letters", LETTER_PICTURES, "in letters");
  return {
    ...pack,
    pictures: readPictures(folder, "table", TABLE_PICTURES, "at the tables"),
    decks: readDecks(folder, pack.table?.decks ?? {}, wrong),
    letterPictures: Object.fromEntries(
      Object.entries(letterPictures).map(([name, file]) => [LETTER_PICTURES.get(name)!, file]),
    ),
    tarot: readTarot(folder, isPicture),
  };
}

const isPicture = (file: string) => TYPES[extname(file)]?.startsWith("image/") === true;

/** The pictures in a folder such as `table/`. One with a name nothing looks for is a slip of the pen. */
function readPictures(
  folder: string,
  part: string,
  names: { has(name: string): boolean },
  where: string,
): Record<string, string> {
  const pictures: Record<string, string> = {};
  const inside = join(folder, part);
  if (!existsSync(inside)) return pictures;
  for (const file of readdirSync(inside)) {
    if (!isPicture(file)) continue;
    const name = basename(file, extname(file));
    if (!names.has(name)) {
      throw new Error(`${join(inside, file)}: nothing ${where} has a picture of that name`);
    }
    if (pictures[name]) throw new Error(`${inside}: there are two pictures called ${name}`);
    pictures[name] = `${part}/${file}`;
  }
  return pictures;
}

/** Every folder in `decks/` with pictures is a deck, with what theme.json says about it. */
function readDecks(
  folder: string,
  said: Record<string, DeckPack>,
  wrong: (what: string) => never,
): Record<string, CardDeck> {
  const inside = join(folder, "decks");
  const folders = existsSync(inside) ? readdirSync(inside, { withFileTypes: true }) : [];
  const found = new Map(
    folders
      .filter((one) => one.isDirectory())
      .map(({ name }) => name)
      .toSorted()
      .map((id) => [id, readPictures(folder, `decks/${id}`, DECK_PICTURES, "in a deck")] as const)
      // An empty folder is what stays behind when a deck is taken away.
      .filter(([, pictures]) => Object.keys(pictures).length > 0),
  );
  for (const id of Object.keys(said)) {
    if (!found.has(id)) wrong(`there are no pictures in decks/${id}`);
  }
  // The order in theme.json is the order to pick from.
  const inOrder = [...new Set([...Object.keys(said), ...found.keys()])];
  return Object.fromEntries(
    inOrder.map((id) => {
      if (!DECK_ID.test(id) || id === PLAIN_DECK) wrong(`a deck can't be called "${id}"`);
      const { title = titled(id), names = {}, isPixelArt = false } = said[id] ?? {};
      return [id, { title, pictures: found.get(id)!, names, isPixelArt }];
    }),
  );
}

/** `old-ship` as a title: "Old ship". */
const titled = (id: string): string => `${id[0]!.toUpperCase()}${id.slice(1)}`.replaceAll("-", " ");

/** With other decks to pick from, the engine's own cards can still be picked too. */
function withPlain(look: TableLook): TableLook {
  if (Object.keys(look.decks).length === 0 || !hasOwnCards(look)) return look;
  const title = look.names["plain-deck"] ?? "Plain";
  const plain = { title, pictures: {}, names: {}, isPixelArt: false };
  return { ...look, decks: { ...look.decks, [PLAIN_DECK]: plain } };
}

/** Only what is really in the folder, whatever the name asks for. */
function fileIn(folder: string, name: string): { path: string; type: string } | undefined {
  const type = TYPES[extname(name)];
  const path = resolve(folder, name);
  if (!type || name.includes("\0") || !path.startsWith(folder + sep) || !existsSync(path)) return;
  if (!realpathSync(path).startsWith(realpathSync(folder) + sep)) return;
  return { path, type };
}

/** Old name to new name. One that ends in ":" stands for every name that starts with it. */
function readFormerNames(folder: string): Record<string, string> {
  const path = join(folder, "former-names.json");
  if (!existsSync(path)) return {};
  const names = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!names || typeof names !== "object" || Array.isArray(names)) {
    throw new Error(`${path}: it is not a list of old names and new ones`);
  }
  for (const [old, now] of Object.entries(names)) {
    if (!old || typeof now !== "string" || !now || old === now) {
      throw new Error(`${path}: "${old}" needs a new name`);
    }
    if (old.endsWith(":") !== now.endsWith(":")) {
      throw new Error(`${path}: "${old}" and "${now}" have to end in ":" both, or neither`);
    }
  }
  return names as Record<string, string>;
}

/**
 * Runs in the browser. What is there under the new name stays, and two lists become one: a player
 * who blocked people before and after has both. The old ones stay too, for a game that has to go
 * back a version.
 */
const COPY_FORMER_NAMES = `(names) => {
  const COPIED = "manytowns-copied-names";
  const list = (text) => {
    try {
      const value = JSON.parse(text);
      return Array.isArray(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  try {
    const copied = list(localStorage.getItem(COPIED)) ?? [];
    const left = Object.keys(names).filter((old) => !copied.includes(old));
    if (left.length === 0) return;
    for (const old of left) {
      const all = old.endsWith(":")
        ? Object.keys(localStorage).filter((key) => key.startsWith(old))
        : [old];
      for (const key of all) {
        const name = names[old] + key.slice(old.length);
        const before = localStorage.getItem(key);
        const since = localStorage.getItem(name);
        if (before === null) continue;
        if (since === null) localStorage.setItem(name, before);
        else if (list(before) && list(since)) {
          const both = new Set([...list(since), ...list(before)]);
          localStorage.setItem(name, JSON.stringify([...both]));
        }
      }
    }
    localStorage.setItem(COPIED, JSON.stringify([...copied, ...left]));
  } catch {
    // This browser keeps nothing here, or has no room. It is tried again next time.
  }
}`;

/** A font as `font-family` has it. */
export const stack = ({ family, fallback }: Font) =>
  family ? `"${family}", ${fallback}` : fallback;

/** `base`: Manytowns' own folder. `game`: the folder of the game, if it has a look of its own. */
export function readTheme(base: string, game?: string): Theme {
  const folders = [...new Set([game, base].filter((one) => one !== undefined))].map((one) =>
    resolve(one),
  );
  const packs = folders.map(readPack);
  const former = game === undefined ? {} : readFormerNames(resolve(game));

  const ours = packs.at(-1)!.tarot ?? { pictures: {} };
  const theirs = packs.length > 1 ? packs[0]!.tarot : undefined;
  const tarot = tarotDeck(ours, theirs, join(folders[0]!, "tarot"));
  // A game that only gives the backs a color wants to see it, not our picture.
  const isBackColored = packs
    .slice(0, -1)
    .some(({ colors, screens }) => (screens?.colors?.tarotBack ?? colors?.tarotBack) !== undefined);
  if (isBackColored && !theirs?.pictures["card-back"]) delete tarot.back;

  const values = (place: Place): Values => {
    const found: Values = { colors: {}, fonts: {}, shape: {} };
    // The last one wins: Manytowns, then the game, and in each what it says about this place.
    for (const pack of packs.toReversed()) {
      for (const kind of KINDS) Object.assign(found[kind], pack[kind], pack[place]?.[kind]);
    }
    return found;
  };

  const faces = (place: Place, filesUrl: string): string =>
    [
      ...new Set(
        Object.values(values(place).fonts).flatMap(({ family, faces: files = [] }) =>
          files.map(
            ({ file, weight, sizeAdjust }) =>
              `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;${sizeAdjust ? `size-adjust:${sizeAdjust};` : ""}src:url("${filesUrl}/${file}")}`,
          ),
        ),
      ),
    ].join("\n");

  return {
    values,
    faces,
    table: withPlain({
      pictures: Object.assign({}, ...packs.toReversed().map(({ pictures }) => pictures)),
      names: Object.assign({}, ...packs.toReversed().map(({ table }) => table?.names)),
      lines: Object.assign({}, ...packs.toReversed().map(({ table }) => table?.lines)),
      isPixelArt:
        packs.find(({ table }) => table?.isPixelArt !== undefined)?.table?.isPixelArt ?? false,
      decks: Object.assign({}, ...packs.toReversed().map(({ decks }) => decks)),
    }),
    letters: {
      pictures: Object.assign({}, ...packs.toReversed().map((pack) => pack.letterPictures)),
      names: Object.assign({}, ...packs.toReversed().map(({ letters }) => letters?.names)),
      hands: Object.assign({}, ...packs.toReversed().map(({ letters }) => letters?.hands)),
      isPixelArt:
        packs.find(({ letters }) => letters?.isPixelArt !== undefined)?.letters?.isPixelArt ?? true,
      isPlainDesk: packs
        .slice(0, -1)
        .some(
          ({ colors, screens, letterPictures }) =>
            (screens?.colors?.desk ?? colors?.desk) !== undefined && !letterPictures.desk,
        ),
    },
    tarot,
    formerNames:
      Object.keys(former).length === 0
        ? ""
        : `<script>(${COPY_FORMER_NAMES})(${JSON.stringify(former).replaceAll("<", "\\u003c")})</script>`,
    css(place, filesUrl) {
      const { colors, fonts, shape } = values(place);
      const lines: string[] = [];
      for (const [name, color] of Object.entries(colors)) lines.push(`--${kebab(name)}:${color}`);
      for (const [name, font] of Object.entries(fonts)) {
        lines.push(
          `--font-${kebab(name)}:${stack(font)}`,
          `--weight-${kebab(name)}:${font.weight}`,
        );
      }
      for (const [name, value] of Object.entries(shape)) lines.push(`--${kebab(name)}:${value}`);
      return `${faces(place, filesUrl)}\n:root{${lines.join(";")}}\n`;
    },
    file(name) {
      for (const folder of folders) {
        const found = fileIn(folder, name);
        if (found) return found;
      }
      return undefined;
    },
  };
}
