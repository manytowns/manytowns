import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";
import type { Entering, FirstWord, GameWord, NpcWord, Remembered } from "./npc-words.js";
import type { GameAddress } from "./room-client.js";

type Message = Record<string, any>;

export interface FakeConnection {
  join: Entering;
  received: NpcWord[];
  send(word: GameWord): void;
  drop(): void;
  open: boolean;
}

/** The game's side of the NPCs' line, over a real socket. */
export class FakeGame {
  public readonly connections: FakeConnection[] = [];
  public readonly watchers: { send(word: GameWord): void }[] = [];
  public refuseJoins = false;
  /** What the room remembers, as somebody coming in is told it. */
  public remembered: Remembered[] = [];
  private readonly server = new WebSocketServer({ host: "127.0.0.1", port: 0 });

  public async start(): Promise<GameAddress> {
    this.server.on("connection", (socket) => {
      socket.once("message", (raw) => this.welcome(socket, JSON.parse(String(raw)) as FirstWord));
    });
    await new Promise((listening) => this.server.once("listening", listening));
    const { port } = this.server.address() as AddressInfo;
    return { address: `127.0.0.1:${port}`, token: "npc-token" };
  }

  public stop(): void {
    this.server.clients.forEach((socket) => socket.terminate());
    this.server.close();
  }

  private welcome(socket: WebSocket, first: FirstWord): void {
    const send = (word: GameWord): void => socket.send(JSON.stringify(word));
    if (first.token !== "npc-token" || this.refuseJoins) {
      send({ is: "no", why: "The room is closed." });
      return;
    }
    if (first.do === "watch") {
      this.watchers.push({ send });
      return;
    }
    const connection: FakeConnection = {
      join: first,
      received: [],
      send,
      drop: () => socket.close(),
      open: true,
    };
    this.connections.push(connection);
    socket.on("close", () => (connection.open = false));
    socket.on("message", (raw) => {
      const word = JSON.parse(String(raw)) as NpcWord;
      connection.received.push(word);
      if (word.do === "tell") send({ is: "told", id: word.id });
    });
    send({ is: "in", remembered: this.remembered });
  }
}

export async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * A room drawn in text: `#` a wall tile, `S` the start layer, `.` floor. Props
 * are given as cells of a one-tile solid prefab.
 */
export function drawnRoom(
  rows: readonly string[],
  props: readonly (readonly [column: number, row: number])[] = [],
): [wam: Message, tiled: Message, collections: Message[]] {
  const cells = rows.join("");
  const layer = (name: string, mark: string, gid: number): Message => ({
    type: "tilelayer",
    name,
    data: [...cells].map((cell) => (cell === mark ? gid : 0)),
  });
  return [
    {
      mapUrl: "room.tmj",
      entityCollections: [{ url: "props.json", type: "file" }],
      entities: Object.fromEntries(
        props.map(([column, row], index) => [
          `prop-${index}`,
          { x: column * 32, y: row * 32, prefabRef: { collectionName: "props", id: "crate" } },
        ]),
      ),
    },
    {
      width: rows[0]!.length,
      height: rows.length,
      tilewidth: 32,
      tileheight: 32,
      tilesets: [
        {
          firstgid: 1,
          tiles: [{ id: 0, properties: [{ name: "collides", type: "bool", value: true }] }],
        },
      ],
      layers: [layer("walls", "#", 1), layer("start", "S", 2)],
    },
    [{ collectionName: "props", collection: [{ id: "crate", collisionGrid: [[1]] }] }],
  ];
}
