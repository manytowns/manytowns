/** What the server tells the screens about papers. Shared by both sides; no code of either. */
import type { SayLine } from "./rp-events.ts";
import type { Reach } from "./rp-grammar.ts";

/** What paper looks like, by the name it is kept under. */
export const PAPER_KINDS = {
  plain: "Parchment",
  lined: "Lined",
  kraft: "Brown paper",
  torn: "Torn",
  burnt: "Burnt",
} as const;

/** Each handwriting: its name on the list, its font, and how much bigger that font has to be. */
export const HANDS = {
  kalam: ["Neat", "Kalam", 1],
  caveat: ["Quick", "Caveat", 1.25],
  shadows: ["Round", "Shadows Into Light", 1.1],
  cedar: ["Schoolroom", "Cedarville Cursive", 1.08],
  aurore: ["Elegant", "La Belle Aurore", 1.2],
  apple: ["Old-fashioned", "Homemade Apple", 0.86],
  reenie: ["Scratchy", "Reenie Beanie", 1.4],
  salt: ["Rough", "Rock Salt", 0.68],
  gochi: ["Childish", "Gochi Hand", 1.1],
  grace: ["Heavy", "Covered By Your Grace", 1.2],
  marker: ["Marker", "Permanent Marker", 0.9],
  elite: ["Typed", "Special Elite", 0.85],
} as const;

export const WAXES = ["Red", "Black", "Green", "Gold", "Blue", "Purple", "White", "Brown"];
export const MARKS = [
  ...["Crow", "Key", "Eye", "Flame", "Skull", "Moon", "Star", "Heart"],
  ...["Anchor", "Blade", "Flower", "Tree", "Hand", "Bell", "Crown", "Gear"],
];

/** What the page tells its script about the game's look (routes/papers-page.ts). */
export interface PapersLook {
  /** Other names for papers, handwritings, waxes and marks, by the engine's in small letters. */
  names: Record<string, string>;
}

export const OUTSIDE_MAX = 60;
export const SIGNED_MAX = 40;
export const WORDS_MAX = 2000;
export const EXTRA_MAX = 600;
export const NOTE_MAX = 80;
export const BOX_MAX = 500;
export const PICTURES_MAX = 10;
/** A page's longer side, in pixels: a letter page is sharp at that. */
export const PICTURE_SIDE = 1600;

export const PAPER_SORTS = { new: "Newest", old: "Oldest", name: "By name", from: "By sender" };
export const PAPER_SHOWS = {
  all: "All",
  letters: "Letters",
  handouts: "Other papers",
  unread: "Unread",
};

export interface PaperLook {
  paper: keyof typeof PAPER_KINDS;
  hand: keyof typeof HANDS;
  /** The seal's wax and mark, by number. Null: never sealed. */
  seal: { wax: number; mark: number } | null;
}

/** A paper as it lies there: what anybody can see of it, and what this character knows. */
export interface PaperCard extends PaperLook {
  id: string;
  kind: "letter" | "handout";
  outside: string;
  /** Sealed, and nobody has broken the seal. */
  isShut: boolean;
  wasMailed: boolean;
  /** This character wrote it. */
  isMine: boolean;
  isNew: boolean;
  /** The name it is signed with, once they have read it. */
  signed: string | null;
  at: string;
  note: string;
  /** Where the words looked for stand in the text. */
  found?: string;
}

/** A page's size. The page itself is asked for by its number. */
export interface PaperPicture {
  width: number;
  height: number;
}

/** Where the paper is, for whoever opened it. */
export type PaperHeld = "bag" | "box" | "ground" | "shown" | "desk";

export interface PaperRead extends PaperCard {
  held: PaperHeld;
  /** Null while it is shut. */
  text: string | null;
  pictures: PaperPicture[];
  /**
   * What only some characters find in it: `lore` is the game's key for who, and `keyName` what
   * such a key is called. `text` is null until this character looked, for `cost`.
   */
  extra: {
    lore: string;
    keyName: string;
    text: string | null;
    isMine: boolean;
    cost?: string;
  } | null;
  /** A player wrote it, somebody else than the reader. */
  canReport: boolean;
  /** The writer can be turned away: a player's character, not an NPC of the Guides'. */
  canRefuse: boolean;
}

export interface PaperList {
  papers: PaperCard[];
  /** How many match. The list stops sooner. */
  total: number;
  /** How many there are without a search. */
  all: number;
  /** How many letters wait at the Post Office. */
  waiting: number;
  /** Whether this room has a Post Office. */
  isAtPost: boolean;
}

export interface PostView {
  waiting: PaperCard[];
  /** What this character carries, for the list of what to send. */
  bag: PaperCard[];
  onItsWay: { id: string; outside: string; to: string; minutes: number }[];
  /** Names to offer while somebody types. */
  names: string[];
  boxed: number;
}

/** Papers as every room's script hears of them each half minute. */
export interface PapersNow {
  ground: { id: string; x: number; y: number; isShut: boolean; what: string }[];
  /** New in the bag, and waiting at the Post Office. */
  unread: number;
  waiting: number;
  /** Held out to this player. `what` is "a letter", "a sealed letter" or "a paper". */
  offer: { id: string; from: string; outside: string; what: string; isToRead: boolean } | null;
  /** Held out by this player, still. */
  holding: { id: string; isToRead: boolean } | null;
  /** For the Guides: letters to NPCs that nobody dealt with. */
  toNpcs?: number;
}

export interface DeskLetter extends PaperCard {
  to: string;
  /** Who an answer goes to. */
  sender: string;
  /** Who sent it and who wrote it, really. */
  from: string;
}
export interface DeskHandout extends PaperCard {
  where: string;
  text: string;
  pictures: PaperPicture[];
  lore: string | null;
  extra: string;
  /** The Guide has this copy in their own bag. */
  isHere: boolean;
  isGone: boolean;
  readBy: string[];
  loreBy: string[];
}
/** Lying about, or torn up in the last 30 days. Guides see the outside only. */
export interface DeskLost extends PaperCard {
  where: string;
  by: string;
  isTorn: boolean;
}
export interface DeskView {
  /** The signed-in author and character whose browser drafts may be opened. */
  draftOwner: string;
  handouts: DeskHandout[];
  letters: (DeskLetter & { text: string })[];
  lost: DeskLost[];
  /** What a part can be kept for, what one of those is called, and what it takes to read one. */
  lores: string[];
  keyName: string;
  cost?: string;
  /** Whether handouts take pictures here. An open site takes none: anybody with its link may be a Guide. */
  hasPictures: boolean;
}

/** What came of a button. */
export interface PaperChange {
  paper?: PaperRead;
  /** A paper's id, when it is only that. */
  id?: string;
  done?: string;
  /** For the player's game to tell whoever is near. */
  /** What people nearby see of it. A room script sends it on, so it says how far it goes. */
  say?: SayLine & { reach: Reach };
}
