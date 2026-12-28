import type { TrackedPlayer, WorldPoint } from "./bot-context.js";
import type { Facing, FirstWord, GameWord, NpcWord, Remembered } from "./npc-words.js";

/** How long an NPC keeps trying to get back into a room that dropped it. */
export const ROOM_RECONNECT_WINDOW_MS = 120_000;
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 5_000, 10_000];
const JOIN_TIMEOUT_MS = 10_000;
const TELL_TIMEOUT_MS = 5_000;
/** The game says "here" every 30 seconds. */
const SILENCE_LIMIT_MS = 100_000;

/**
 * Marks a character that this service drives. Only the server side sets a user's
 * uuid, so no player can wear the mark. The game client reads it to leave out
 * what makes no sense on an NPC: a status dot, an invite, a block button.
 */
export const NPC_UUID_PREFIX = "npc:";

export interface RoomIdentity {
  name: string;
  /** The NPC player's uuid, without the prefix. */
  userUuid: string;
  textures: readonly { id: string; url: string }[];
}

/** Where the game listens for NPCs, and the secret it knows us by. */
export interface GameAddress {
  /** host:port, on the servers' own network. */
  address: string;
  token: string;
}

type WithoutToken<Word> = Word extends unknown ? Omit<Word, "token"> : never;

interface Line {
  say(word: NpcWord): void;
  /** Hangs up; `ended` is not called for it. */
  close(): void;
}

/** One line to the game. `ended` is called once, when it breaks or the game hangs up. */
function openLine(
  { address, token }: GameAddress,
  first: WithoutToken<FirstWord>,
  heard: (word: GameWord) => void,
  ended: (reason: string) => void,
): Line {
  const socket = new WebSocket(`ws://${address}`);
  let isOver = false;
  const close = (): void => {
    isOver = true;
    clearTimeout(silence);
    socket.close();
  };
  const end = (reason: string): void => {
    if (isOver) return;
    close();
    ended(reason);
  };
  let silence: NodeJS.Timeout | undefined;
  const listen = (): void => {
    clearTimeout(silence);
    silence = setTimeout(() => end("The room went silent."), SILENCE_LIMIT_MS).unref();
  };
  listen();
  socket.onopen = () => socket.send(JSON.stringify({ ...first, token }));
  socket.onmessage = ({ data }) => {
    if (isOver) return;
    listen();
    const word = JSON.parse(String(data)) as GameWord;
    if (word.is === "no") end(word.why);
    else heard(word);
  };
  socket.onerror = () => end("The game could not be reached.");
  socket.onclose = () => end("The room closed the connection.");
  return { say: (word) => isOver || socket.send(JSON.stringify(word)), close };
}

/** One NPC's presence in a room, held through short interruptions. */
export class RoomPresence {
  private line: Line | undefined;
  private closed = false;
  private position: WorldPoint;
  private facing: Facing = "DOWN";
  private toldId = 0;
  private readonly shared = new Map<string, unknown>();
  private readonly answers = new Map<number, (error: string | null) => void>();
  private readonly lostGate = Promise.withResolvers<Error>();

  /** Settles when staff removed the NPC or the room stayed out of reach. */
  public readonly lost: Promise<Error> = this.lostGate.promise;

  public constructor(
    private readonly game: GameAddress,
    private readonly roomUrl: string,
    private readonly identity: RoomIdentity,
    start: WorldPoint,
    private readonly options: {
      /** Beyond `npc`, for what this NPC may do in the room. */
      tags?: readonly string[];
      onReconnect?: (reason: string) => void;
      reconnectWindowMs?: number;
      reconnectDelaysMs?: readonly number[];
    },
  ) {
    this.position = { ...start };
  }

  public join(): Promise<void> {
    return this.connect();
  }

  public get connected(): boolean {
    return this.line !== undefined;
  }

  public getPosition(): WorldPoint {
    return { ...this.position };
  }

  public place(position: WorldPoint, facing: Facing): void {
    this.position = { ...position };
    this.facing = facing;
    this.line?.say({ do: "move", ...this.whereabouts() });
  }

  /** The room's shared variables, as last heard. */
  public readonly variables = {
    read: (name: string): unknown => this.shared.get(name),
    write: (name: string, value: unknown): void => {
      // Lost while rejoining; whoever tends the lights looks at them again.
      if (!this.line) return;
      this.line.say({ do: "remember", name, value });
      this.shared.set(name, value);
    },
  };

  /** The room's feed reports changes; the join only says how things stood. */
  public readonly hearVariable = ({ name, value }: Remembered): void => {
    this.shared.set(name, value);
  };

  /** Text over the avatar's head; an empty string clears it. */
  public showBubble(text: string): void {
    this.line?.say({ do: "say", text });
  }

  /** Send a scripting event to everyone in the room, as a player's panel does. */
  public broadcast(name: string, data: unknown): Promise<void> {
    const { line } = this;
    if (!line) return Promise.reject(new Error("The NPC is not connected to its room."));
    const id = ++this.toldId;
    return new Promise((resolve, reject) => {
      const finish = (error: string | null): void => {
        clearTimeout(timer);
        this.answers.delete(id);
        if (error === null) resolve();
        else reject(new Error(error));
      };
      const timer = setTimeout(
        () => finish("The room did not answer a broadcast."),
        TELL_TIMEOUT_MS,
      );
      this.answers.set(id, finish);
      line.say({ do: "tell", id, name, data });
    });
  }

  public leave(): void {
    if (this.closed) return;
    this.closed = true;
    this.line?.close();
    this.dropLine("The NPC left the room.");
  }

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const { name, userUuid, textures } = this.identity;
      let joined = false;
      const ended = (reason: string): void => {
        clearTimeout(joinTimer);
        line.close();
        if (!joined) {
          reject(new Error(reason));
          return;
        }
        if (this.line !== line) return;
        this.dropLine(reason);
        if (!this.closed) void this.reconnect(reason);
      };
      const heard = (word: GameWord): void => {
        switch (word.is) {
          case "in":
            if (this.closed) return ended("The NPC left the room.");
            clearTimeout(joinTimer);
            joined = true;
            this.shared.clear();
            word.remembered.forEach(this.hearVariable);
            this.line = line;
            resolve();
            break;
          case "told":
            this.answers.get(word.id)?.(null);
            break;
          case "removed":
            // Staff took it out of the room, perhaps to play it themselves. The
            // supervisor decides when it may return, not a reconnect.
            this.leave();
            this.lostGate.resolve(new Error("Staff removed the NPC from its room."));
            break;
        }
      };
      const line = openLine(
        this.game,
        {
          do: "enter",
          room: this.roomUrl,
          uuid: `${NPC_UUID_PREFIX}${userUuid}`,
          name,
          picture: textures[0]?.url ?? "",
          tags: ["npc", ...(this.options.tags ?? [])],
          ...this.whereabouts(),
        },
        heard,
        ended,
      );
      const joinTimer = setTimeout(
        () => ended("The room did not let the NPC in."),
        JOIN_TIMEOUT_MS,
      );
    });
  }

  private async reconnect(reason: string): Promise<void> {
    this.options.onReconnect?.(reason);
    const delays = this.options.reconnectDelaysMs ?? RECONNECT_DELAYS_MS;
    const deadline = Date.now() + (this.options.reconnectWindowMs ?? ROOM_RECONNECT_WINDOW_MS);
    let lastReason = reason;
    for (let attempt = 0; !this.closed; attempt += 1) {
      await new Promise((wake) =>
        setTimeout(wake, delays[Math.min(attempt, delays.length - 1)]).unref(),
      );
      if (this.closed) return;
      try {
        await this.connect();
        return;
      } catch (error) {
        lastReason = error instanceof Error ? error.message : String(error);
      }
      if (Date.now() >= deadline) {
        this.lostGate.resolve(new Error(`The NPC lost its room: ${lastReason}`));
        return;
      }
    }
  }

  private dropLine(reason: string): void {
    this.line = undefined;
    for (const answer of [...this.answers.values()]) answer(reason);
  }

  private whereabouts() {
    const { x, y } = this.position;
    return { x: Math.round(x), y: Math.round(y), facing: this.facing };
  }
}

/** Who is where in one room. Shared by every NPC standing in it. */
export class RoomWatcher {
  private readonly players = new Map<number, TrackedPlayer>();
  private line: Line | undefined;
  private retry: NodeJS.Timeout | undefined;
  private closed = false;
  private attempt = 0;

  public constructor(
    private readonly game: GameAddress,
    private readonly roomUrl: string,
    private readonly onReconnect?: (reason: string) => void,
    private readonly onVariable?: (variable: Remembered) => void,
  ) {
    this.connect();
  }

  /** NPCs are listed too, under their own uuid, so callers can tell the cast. */
  public list(): TrackedPlayer[] {
    return [...this.players.values()].map((player) => ({
      ...player,
      position: { ...player.position },
    }));
  }

  public close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.line?.close();
    this.players.clear();
  }

  private connect(): void {
    const ended = (reason: string): void => {
      this.players.clear();
      if (this.closed) return;
      this.onReconnect?.(reason);
      const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)];
      this.attempt += 1;
      this.retry = setTimeout(() => this.connect(), delay).unref();
    };
    const heard = (word: GameWord): void => {
      this.attempt = 0;
      if (word.is === "remembered") this.onVariable?.(word);
      if (word.is !== "people") return;
      for (const { id, uuid, name, x, y } of word.people) {
        this.players.set(id, {
          playerId: id,
          name,
          uuid: uuid.startsWith(NPC_UUID_PREFIX) ? uuid.slice(NPC_UUID_PREFIX.length) : uuid,
          position: { x, y },
        });
      }
      for (const id of word.gone) this.players.delete(id);
    };
    this.line = openLine(this.game, { do: "watch", room: this.roomUrl }, heard, ended);
  }
}
