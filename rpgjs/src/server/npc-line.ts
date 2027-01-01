/**
 * How the program that runs the NPCs (packages/spatial-bot) stands them in our rooms. What the two
 * say to each other is in its npc-words.ts.
 */
import { timingSafeEqual } from "node:crypto";
import { type WebSocket, WebSocketServer } from "ws";
import type {
  Entering,
  FirstWord,
  GameWord,
  NpcWord,
  PersonThere,
} from "../../../packages/spatial-bot/src/npc-words";
import type { Point } from "../world/room";
import type { RoomMap } from "../../../packages/spatial-bot/src/room-map.ts";
import type { Viewer } from "./unseen.ts";
import type { Facing } from "./cast";

/** How a room's people are told to the NPCs, five times a second. */
const EVERY_MS = 200;
/** A line that hasn't answered by the next one is dead. */
const HERE_MS = 30_000;

export interface Somebody {
  id: string;
  uuid: string;
  name: string;
  at: Point;
}

/** What an NPC may do in a room, for as long as it is in there. */
export interface Part {
  move(at: Point, facing: Facing): void;
  say(text: string): void;
  tell(name: string, data: unknown): void;
  remember(name: string, value: unknown): void;
  leave(): void;
}

export interface Stage {
  /** The live walking grid, including furniture and shut doors. */
  routeMap?(): RoomMap | undefined;
  hasPlayer?(uuid: string): boolean;
  isStaff?(uuid: string): boolean;
  isOnline?(uuid: string): boolean;
  playerAt?(uuid: string): Point | undefined;
  playingVisibility?(sourceUuid: string, ownerUuid: string, isIn: boolean): void;
  visibilityRoom?: string;
  copyVisibility?(uuid: string, to: Stage): void;
  copySourceVisibility?(sourceUuid: string, placedUuid: string): void;
  isHiddenFrom?(viewer: Viewer, uuid: string): boolean;
  remembered(): [name: string, value: unknown][];
  people(): Somebody[];
  /** Hears what the room remembers from now on; returns how to stop. */
  onRemember(heard: (name: string, value: unknown) => void): () => void;
  enter(
    npc: { uuid: string; name: string; picture: string; tags: string[]; at: Point; facing: Facing },
    /** Staff sent it away. */
    removed: () => void,
  ): Promise<Part>;
}

interface Line {
  tell(word: GameWord): void;
  /** When the line is over, however that came. */
  after(stop: () => void): void;
  hangUp(): void;
}

const isSame = (one: unknown, other: string) => {
  const [mine, theirs] = [Buffer.from(String(one)), Buffer.from(other)];
  return mine.length === theirs.length && timingSafeEqual(mine, theirs);
};

/** Stands an NPC in its room; returns what to do with everything it says from then on. */
async function takeNpc(
  line: Line,
  { room, picture, uuid, name, tags, x, y, facing }: Entering,
  stage: Stage,
): Promise<(word: NpcWord) => void> {
  if (!picture) throw new Error("An NPC needs a figure.");
  const { pathname, search } = new URL(picture, room);
  const npc = { uuid, name, picture: pathname + search, tags, at: { x, y }, facing };
  const part = await stage.enter(npc, () => {
    line.tell({ is: "removed" });
    line.hangUp();
  });
  line.after(part.leave);
  line.tell({
    is: "in",
    remembered: stage.remembered().map(([name, value]) => ({ name, value })),
  });
  return (word) => {
    switch (word.do) {
      case "move":
        return part.move({ x: word.x, y: word.y }, word.facing);
      case "say":
        return part.say(word.text);
      case "remember":
        return part.remember(word.name, word.value);
      case "tell":
        part.tell(word.name, word.data);
        return line.tell({ is: "told", id: word.id });
    }
  };
}

/** Tells who is where in a room, for all the NPCs standing in it. */
function takeWatcher(line: Line, stage: Stage): void {
  const places = new Map<number, string>();
  const timer = setInterval(() => {
    const here = new Set<number>();
    const people: PersonThere[] = [];
    for (const { id: called, uuid, name, at } of stage.people()) {
      // Everybody in a room is called "p" and a number.
      const id = Number(called.slice(1));
      here.add(id);
      const [x, y] = [Math.round(at.x), Math.round(at.y)];
      if (places.get(id) === `${x},${y}`) continue;
      places.set(id, `${x},${y}`);
      people.push({ id, uuid, name, x, y });
    }
    const gone = [...places.keys()].filter((id) => !here.has(id));
    gone.forEach((id) => places.delete(id));
    if (people.length || gone.length) line.tell({ is: "people", people, gone });
  }, EVERY_MS);
  line.after(() => clearInterval(timer));
  line.after(stage.onRemember((name, value) => line.tell({ is: "remembered", name, value })));
}

/** On a port of its own, for our own programs: who has the token can put a figure in a room. */
export function npcLine(
  address: string,
  token: string,
  open: (address: string) => Promise<Stage>,
): WebSocketServer {
  const { hostname: host, port } = new URL(`ws://${address}`);
  /** An NPC has one line per room: a new one ends one that broke without our noticing. */
  const standing = new Map<string, () => void>();

  function take(socket: WebSocket): void {
    const stops: (() => void)[] = [];
    let isOver = false;
    const end = () => {
      if (isOver) return;
      isOver = true;
      stops.forEach((stop) => stop());
      socket.close();
    };
    const line: Line = {
      tell: (word) => isOver || socket.send(JSON.stringify(word)),
      after: (stop) => (isOver ? stop() : void stops.push(stop)),
      hangUp: end,
    };

    let isAlive = true;
    socket.on("pong", () => (isAlive = true));
    const beat = setInterval(() => {
      if (!isAlive) {
        end();
        return socket.terminate();
      }
      isAlive = false;
      socket.ping();
      line.tell({ is: "here" });
    }, HERE_MS);
    line.after(() => clearInterval(beat));

    let hear: ((word: NpcWord) => void) | undefined;
    async function hearOne(word: FirstWord | NpcWord): Promise<void> {
      if (isOver) return;
      if (hear) return hear(word as NpcWord);
      const first = word as FirstWord;
      if (!isSame(first.token, token)) throw new Error("Not one of our own programs.");
      const stage = await open(first.room);
      if (isOver) return;
      if (first.do === "watch") {
        takeWatcher(line, stage);
        hear = () => {};
        return;
      }
      const key = `${first.room} ${first.uuid}`;
      standing.get(key)?.();
      standing.set(key, end);
      line.after(() => standing.get(key) === end && standing.delete(key));
      hear = await takeNpc(line, first, stage);
    }
    // One after another: what it says on coming in must not overtake the coming in.
    let last = Promise.resolve();
    socket.on("message", (raw) => {
      last = last
        .then(() => hearOne(JSON.parse(String(raw))))
        .catch((error) => {
          line.tell({ is: "no", why: error instanceof Error ? error.message : String(error) });
          end();
        });
    });
    socket.on("close", end);
    socket.on("error", end);
  }

  const server = new WebSocketServer({ host, port: Number(port), maxPayload: 64 * 1024 });
  server.on("connection", take);
  server.on("error", (error) => console.error("NPCs can't come in:", error.message));
  return server;
}
