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
  /**
   * Stable until this figure leaves, and never given to another. Players use their room id; placed
   * figures and walk-ons have one too. A placed figure keeps its id when other staff take it over and
   * while somebody plays it: whoever plays it is listed under it, with their own `playerId`.
   */
  id: string;
  /** The player who placed them, `server` for a walk-on, or null for an ordinary player. */
  placedBy: string | null;
  /** Null for whoever the game sent in itself for a moment (walk-ons). */
  playerId: string | null;
  /**
   * Who they are seen as, null when we have never seen them in this room. For a placed figure, who it
   * was placed as, also while it is played. Null when it was placed without one.
   */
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

/** A figure placed for a scene. Its orders and position live only in the game server. */
export interface PlacedFigure {
  id: string;
  uuid: string;
  npcId: string | null;
  characterId: string | null;
  name: string;
  picture: string;
  at: Place;
  faces: Faces;
  placedBy: string;
  ownerId: string;
  movedBy: string;
  revision: number;
  steppedInBy: string | null;
  isWalking: boolean;
  why: string | null;
}

export interface FigureOrderResult {
  /** Only on successful placement: exactly the figures this call added. */
  createdIds?: string[];
  ok: boolean;
  why?: string;
  figures: PlacedFigure[];
}

export interface PlaceFigure {
  name: string;
  /** A complete walking sprite sheet, as for a walk-on. */
  picture: string;
  at: Place;
  count?: number;
  npcId?: string;
  characterId?: string;
}

/** Who doesn't see them. Themselves and staff always do. */
export type HiddenFrom =
  | { from: readonly string[] }
  /** Everybody but these, also whoever comes in later. */
  | { seenBy: readonly string[] };

/** What takes people from one square of a map to another, over whatever is between. */
export interface CrossingInfo {
  /** It stays the same while the map is changed, but for the ladder of a building, which has its
   * place in it. */
  id: string;
  kind: "ladder" | "zipline" | "rope" | "rubble";
  /** What the map maker called it. */
  name: string;
}
/** One end: a square of the map, and how many tiles up the roof is that it is on. 0 on the ground. */
export interface CrossingEnd {
  x: number;
  y: number;
  height: number;
}
export interface Crossing extends CrossingInfo {
  from: CrossingEnd;
  to: CrossingEnd;
  /** Only from `from` to `to`. */
  oneWay: boolean;
}

export interface Figures {
  /** Everybody in the room at this moment. Nobody when it is empty. */
  in(roomUrl: string): Promise<Figure[]>;
  /** Place figures for the game's server. A restart takes them out. */
  place(roomUrl: string, who: PlaceFigure): Promise<FigureOrderResult>;
  /** Walk around walls and shut doors. Failure leaves them in place and gives a short reason. */
  walk(roomUrl: string, ids: readonly string[], at: Place): Promise<FigureOrderResult>;
  /** Face a spot from each figure's current position, ending any walk. */
  face(roomUrl: string, ids: readonly string[], at: Place): Promise<FigureOrderResult>;
  stop(roomUrl: string, ids: readonly string[]): Promise<FigureOrderResult>;
  say(roomUrl: string, ids: readonly string[], text: string): Promise<FigureOrderResult>;
  remove(roomUrl: string, ids: readonly string[]): Promise<FigureOrderResult>;
  /**
   * Whether two people standing there could see each other: no wall and no shut door between them, as
   * the room is now. Tables, fences and trees are not in the way, nor is it asked how far it is, how
   * dark, or which way anybody looks. False while nobody is in the room.
   *
   * Instead of a place, either may be somebody's `id` from `in`, or a `playerId`: where they stand
   * at that moment. False when nobody in that room has it, such as a figure that was taken out.
   */
  canSee(roomUrl: string, one: Place | string, other: Place | string): Promise<boolean>;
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
  /** Everything people can cross by in that room, the ladders on buildings too. None while nobody is
   * in the room. */
  crossings(roomUrl: string): Promise<Crossing[]>;
  /**
   * Sends them over one, from the end they are at, or at most two tiles from. Also whoever `hold`
   * keeps there: they are held at the other end then. False when they are too far away, when it only
   * goes the other way, or when there is no room at the other end.
   */
  cross(roomUrl: string, playerId: string, crossingId: string): Promise<boolean>;
  /**
   * Leaves them out for others: their figure, name, footsteps, voice, coming and going, and the lists
   * of who is here. For an hour at most, and until they leave the room. Asked again, the newest counts.
   * What they write in the chat still has their name on it.
   */
  hide(roomUrl: string, playerId: string, how: HiddenFrom & { forMs: number }): Promise<boolean>;
  show(roomUrl: string, playerId: string): Promise<boolean>;
}
