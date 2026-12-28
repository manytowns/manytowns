/**
 * What the NPCs' program and the game server (rpgjs/src/server/npc-line.ts) say to each other, as
 * JSON over a WebSocket. An NPC has a line of its own; the watcher's line is shared by a room's cast.
 */
export type Facing = "UP" | "RIGHT" | "DOWN" | "LEFT";

/** Something the room's scripts share and remember. Without a value it is forgotten. */
export interface Remembered {
  name: string;
  value?: unknown;
}

export interface Entering {
  do: "enter";
  token: string;
  /** The room's address on the site. */
  room: string;
  uuid: string;
  name: string;
  /** The address of their figure. */
  picture: string;
  tags: string[];
  x: number;
  y: number;
  facing: Facing;
}

/** The first word on a line says what it is for, and carries the token. */
export type FirstWord = Entering | { do: "watch"; token: string; room: string };

export type NpcWord =
  | { do: "move"; x: number; y: number; facing: Facing }
  /** Over their head; an empty text clears it. */
  | { do: "say"; text: string }
  | ({ do: "remember" } & Remembered)
  /** To everybody's scripts and panels in the room. */
  | { do: "tell"; id: number; name: string; data: unknown };

export interface PersonThere {
  id: number;
  uuid: string;
  name: string;
  x: number;
  y: number;
}

export type GameWord =
  /** Now and then, so the other side knows the line still works. */
  | { is: "here" }
  | { is: "in"; remembered: Remembered[] }
  /** The line closes after this. */
  | { is: "no"; why: string }
  /** Staff sent the NPC away. The line closes after this. */
  | { is: "removed" }
  | { is: "told"; id: number }
  | ({ is: "remembered" } & Remembered)
  /** Who is new or stands elsewhere, and who left. */
  | { is: "people"; people: PersonThere[]; gone: number[] };
