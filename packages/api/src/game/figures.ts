/**
 * What a game can ask of the figures in a room, and do with them: where they stand, which way they
 * look, who could see whom, and having somebody turn, sit, stay put or go unseen.
 *
 * People are `playerId`s. A room is its address, as `Session.roomUrl` has it. A place is the middle
 * of a figure, as the room scripts count it (`WA.player.getPosition()`).
 *
 * Whatever is done to somebody answers false when they aren't in that room, or can't. Everything
 * here throws when the game server doesn't answer: then nobody knows, and nothing was done.
 */
export interface Place {
  x: number;
  y: number;
  /** Above 0 for whoever is on a roof. They are drawn at `y`, further up than the ground under it. */
  z?: number;
}
export type Faces = "up" | "down" | "left" | "right";

export interface Figure extends Place {
  /** Null for whoever the game sent in itself for a moment (walk-ons). */
  playerId: string | null;
  /** Who they are seen as, null when we have never seen them in this room. */
  characterId: string | null;
  name: string;
  isNpc: boolean;
  faces: Faces;
  /** On a chair, on the ground or in a wheelchair. */
  isSitting: boolean;
  /** Until when `hold` keeps them there. */
  heldUntil: Date | null;
  /** `hide` hides them from somebody. */
  isUnseen: boolean;
}

/** Who doesn't see them. Themselves and staff always do. */
export type HiddenFrom =
  | { from: readonly string[] }
  /** Everybody but these, also whoever comes in later. */
  | { seenBy: readonly string[] };

export interface Figures {
  /** Everybody in the room at this moment. Nobody when it is empty. */
  in(roomUrl: string): Promise<Figure[]>;
  /**
   * Whether two people standing there could see each other: no wall and no shut door between them, as
   * the room is now. Tables, fences and trees are not in the way, nor is it asked how far it is, how
   * dark, or which way anybody looks. False while nobody is in the room.
   */
  canSee(roomUrl: string, one: Place, other: Place): Promise<boolean>;
  /** On the spot. False for somebody on a chair, which has its own way to look. */
  turn(roomUrl: string, playerId: string, to: Faces): Promise<boolean>;
  /**
   * On the nearest free chair they can reach, or else on the ground. They get up by walking. False for
   * somebody who lies there, or whose figure has no picture of it, such as a creature.
   */
  sit(roomUrl: string, playerId: string): Promise<boolean>;
  stand(roomUrl: string, playerId: string): Promise<boolean>;
  /**
   * Keeps them where they stand, for a minute at most. Loading the page again doesn't free them. It
   * ends by itself, by `letGo`, when they leave by a door, and whenever they want: they are offered to
   * break free all along, under what `says` tells them, such as "The rope holds you." After that,
   * `hold` answers false for five seconds.
   */
  hold(roomUrl: string, playerId: string, how: { forMs: number; says?: string }): Promise<boolean>;
  letGo(roomUrl: string, playerId: string): Promise<boolean>;
  /**
   * Leaves them out for others: their figure, name, footsteps, voice, coming and going, and the lists
   * of who is here. For an hour at most, and until they leave the room. Asked again, the newest counts.
   * What they write in the chat still has their name on it.
   */
  hide(roomUrl: string, playerId: string, how: HiddenFrom & { forMs: number }): Promise<boolean>;
  show(roomUrl: string, playerId: string): Promise<boolean>;
}
