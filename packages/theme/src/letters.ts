/** What a look may bring for letters, papers and keys: pictures in its `letters/` folder, names, and
 * handwritings. */

const PAPERS = ["plain", "lined", "kraft", "torn", "burnt"];
const HANDS = [
  ...["kalam", "caveat", "shadows", "cedar", "aurore", "apple"],
  ...["reenie", "salt", "gochi", "grace", "marker", "elite"],
];
const WAXES = ["red", "black", "green", "gold", "blue", "purple", "white", "brown"];
const MARKS = [
  ...["crow", "key", "eye", "flame", "skull", "moon", "star", "heart"],
  ...["anchor", "blade", "flower", "tree", "hand", "bell", "crown", "gear"],
];

/** Every picture there can be, without its ending, and what the engine calls its own. */
export const LETTER_PICTURES: ReadonlyMap<string, string> = new Map([
  ["desk", "desk"],
  ["mailboxes", "boxes"],
  ...PAPERS.map((paper) => [`paper-${paper}`, `s-${paper}`] as const),
  ...["plain", "kraft"].flatMap((paper) => [
    [`envelope-${paper}`, `e-${paper}`] as const,
    [`envelope-${paper}-back`, `e-${paper}-b`] as const,
  ]),
  ["seals", "wax"],
  ["marks", "mark"],
  ["mail", "mail"],
  ["mail-new", "mail-dot"],
  ...["brass", "iron", "rust"].map((key) => [`key-${key}`, `k-${key}`] as const),
]);
const NAMES: ReadonlySet<string> = new Set([...PAPERS, ...HANDS, ...WAXES, ...MARKS]);
const NAME_MOST = 24;

export interface Handwriting {
  file: string;
  /** Such as "125%", for a font that looks small beside the one it replaces. */
  sizeAdjust?: string;
}

/** `letters` in a theme.json. */
export interface LettersPack {
  /** Other names for the papers, handwritings, waxes and marks. */
  names?: Record<string, string>;
  hands?: Record<string, Handwriting>;
  isPixelArt?: boolean;
}

export interface LettersLook extends Required<LettersPack> {
  /** Where each picture is in the look's folder, by the engine's name for it. */
  pictures: Record<string, string>;
  /** A game that says only what color the desk is gets that color, without our wood on it. */
  isPlainDesk: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What is wrong with `letters` in a theme.json, or null. */
export function wrongLetters(value: unknown, hasFile: (name: string) => boolean): string | null {
  if (!isObject(value)) return `"letters" is not a list`;
  for (const [key, set] of Object.entries(value)) {
    if (key === "isPixelArt" && typeof set === "boolean") continue;
    if ((key !== "names" && key !== "hands") || !isObject(set)) {
      return `"${key}" can't be set for letters`;
    }
    for (const [name, now] of Object.entries(set)) {
      const wrong = key === "names" ? wrongName(name, now) : wrongHand(name, now, hasFile);
      if (wrong) return wrong;
    }
  }
  return null;
}

function wrongName(name: string, now: unknown): string | null {
  if (!NAMES.has(name)) return `there is no "${name}" in letters to name`;
  const isFine = typeof now === "string" && now.trim() !== "" && now.length <= NAME_MOST;
  return isFine ? null : `the name for "${name}" has to be 1 to ${NAME_MOST} letters`;
}

function wrongHand(name: string, now: unknown, hasFile: (name: string) => boolean): string | null {
  if (!HANDS.includes(name)) return `there is no handwriting "${name}"`;
  if (!isObject(now) || typeof now.file !== "string") return `the handwriting ${name} needs a file`;
  const other = Object.keys(now).find((key) => key !== "file" && key !== "sizeAdjust");
  if (other) return `the handwriting ${name} can't have "${other}"`;
  if (!/^[\w./-]+\.(?:woff2|ttf)$/u.test(now.file) || !hasFile(now.file)) {
    return `there is no font ${now.file}`;
  }
  const isSize = now.sizeAdjust === undefined || /^\d+%$/u.test(String(now.sizeAdjust));
  return isSize ? null : `the handwriting ${name} has a sizeAdjust that is not like 125%`;
}
