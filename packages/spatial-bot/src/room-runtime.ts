import type { BotRuntime, RuntimeMoveResult, TrackedPlayer, WorldPoint } from "./bot-context.js";
import type { Facing } from "./npc-words.js";
import type { RoomPresence } from "./room-client.js";
import { findRoute, lampRound, type RoomMap } from "./room-map.js";
import type { Town, TownVariables } from "./town-lights.js";
import { assertPanelSpeechLine } from "./speech-line.js";

/** The scripting event a player's chat panel sends (packages/api chat/rp-events.ts). */
const SPEECH_EVENT = "dystopia:rp:msg:v1";
/** How often a walking player's client reports where it is. */
const STEP_MS = 200;
/** The game's walking speed, and the pixels a second one unit is worth. */
const WALKING_SPEED = 9;
const PX_PER_SPEED = 20;
/** How close a player has to be for whoever speaks to turn to them, in pixels: six tiles. */
const TURNS_WITHIN = 192;

export interface RoomRuntimeOptions {
  presence: Pick<RoomPresence, "getPosition" | "place" | "showBubble" | "broadcast"> & {
    readonly variables: TownVariables;
  };
  /** Read again for each walk, so a republished room is walked as it now stands. */
  map: () => Promise<RoomMap>;
  players: () => TrackedPlayer[];
  ownUuid: string;
  /** Everybody who is no player, this one included. */
  npcUuids: readonly string[];
  /** Have the api sign and record a line; resolves to what the panels expect. */
  speak: (message: string, position: WorldPoint) => Promise<unknown>;
}

/** Drives an NPC straight through the game server, with no game client. */
export class RoomBotRuntime implements BotRuntime {
  private walk: symbol | undefined;
  private facing: Facing = "DOWN";
  private bubble: NodeJS.Timeout | undefined;
  /** Ends the wait for the bubble that is up now. */
  private turnPage: (() => void) | undefined;
  private disposed = false;

  public constructor(private readonly options: RoomRuntimeOptions) {}

  public readonly town: Town = {
    read: (name) => this.options.presence.variables.read(name),
    write: (name, value) => this.options.presence.variables.write(name, value),
    lampRound: async () => {
      const map = await this.options.map();
      return lampRound(map, this.options.presence.getPosition());
    },
  };

  public getPosition(): Promise<WorldPoint> {
    return Promise.resolve(this.options.presence.getPosition());
  }

  public async moveTo(target: WorldPoint, speed = WALKING_SPEED): Promise<RuntimeMoveResult> {
    const { presence } = this.options;
    const walk = Symbol("walk");
    this.walk = walk;
    const map = await this.options.map();
    let position = presence.getPosition();
    const route = findRoute(map, position, target);
    if (!route) {
      throw new Error(
        `There is no way to walk to tile ${Math.floor(target.x / map.tileWidth)}, ` +
          `${Math.floor(target.y / map.tileHeight)}.`,
      );
    }

    let reportedAt = performance.now();
    while (route.length > 0 && this.walk === walk) {
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
      if (this.walk !== walk) break;
      const now = performance.now();
      let reach = ((now - reportedAt) / 1_000) * speed * PX_PER_SPEED;
      reportedAt = now;
      const from = position;
      while (route.length > 0 && reach > 0) {
        const next = route[0]!;
        const left = Math.hypot(next.x - position.x, next.y - position.y);
        if (left <= reach) {
          position = next;
          route.shift();
          reach -= left;
        } else {
          position = {
            x: position.x + ((next.x - position.x) * reach) / left,
            y: position.y + ((next.y - position.y) * reach) / left,
          };
          reach = 0;
        }
      }
      this.facing = facingAlong(from, position) ?? this.facing;
      presence.place(position, this.facing);
    }
    const cancelled = this.walk !== walk;
    if (!cancelled) this.walk = undefined;
    return { ...presence.getPosition(), cancelled };
  }

  public cancelMovement(): Promise<void> {
    if (this.walk) {
      this.walk = undefined;
      this.options.presence.place(this.options.presence.getPosition(), this.facing);
    }
    return Promise.resolve();
  }

  public getNearbyPlayers(): Promise<TrackedPlayer[]> {
    return Promise.resolve(
      this.options.players().filter((player) => player.uuid !== this.options.ownUuid),
    );
  }

  public say(message: string): Promise<void> {
    return this.sayViaPanel(message);
  }

  public async sayViaPanel(message: string): Promise<void> {
    assertPanelSpeechLine(message);
    const { presence } = this.options;
    this.turnToListener();
    const line = await this.options.speak(message, presence.getPosition());
    await presence.broadcast(SPEECH_EVENT, line);
    // Resolves once the last part is up, so the next step cannot cut the line short.
    await this.showBubbles(message);
  }

  /** A nudge for a browser whose avatar is stuck. This one never is. */
  public pressKey(): Promise<void> {
    return Promise.resolve();
  }

  public dispose(): void {
    this.walk = undefined;
    this.disposed = true;
    clearTimeout(this.bubble);
    this.turnPage?.();
  }

  /** Whoever speaks while standing still looks at the nearest player, not where they last walked. */
  private turnToListener(): void {
    if (this.walk) return;
    const here = this.options.presence.getPosition();
    const away = ({ position }: TrackedPlayer) =>
      Math.hypot(position.x - here.x, position.y - here.y);
    const { players, npcUuids } = this.options;
    const [nearest] = players()
      .filter((player) => !npcUuids.includes(player.uuid) && away(player) <= TURNS_WITHIN)
      .sort((a, b) => away(a) - away(b));
    const facing = nearest && facingAlong(here, nearest.position);
    if (!facing || facing === this.facing) return;
    this.facing = facing;
    this.options.presence.place(here, facing);
  }

  /** Shows a line over the head, a long one in parts, each up long enough to read. */
  private async showBubbles(message: string): Promise<void> {
    clearTimeout(this.bubble);
    this.turnPage?.();
    const parts = bubbleParts(message);
    for (const [index, text] of parts.entries()) {
      this.options.presence.showBubble(text);
      const last = index === parts.length - 1;
      const read = Promise.withResolvers<void>();
      this.turnPage = read.resolve;
      this.bubble = setTimeout(() => {
        if (last) this.options.presence.showBubble("");
        read.resolve();
      }, bubbleMs(text)).unref();
      if (last) return;
      await read.promise;
      if (this.disposed) return;
    }
  }
}

/** The longest text a player's bubble shows (rp-panel-client.ts). */
const BUBBLE_MAX_CHARS = 100;

/** As long as a player's bubble of the same length stays up (rp-panel-client.ts). */
function bubbleMs(text: string): number {
  return Math.min(12_000, Math.max(4_000, 2_500 + text.length * 60));
}

/** Cuts a line into bubbles, at the end of a sentence if one fits, else between words. */
export function bubbleParts(message: string): string[] {
  const parts: string[] = [];
  let rest = message.trim();
  while (rest.length > BUBBLE_MAX_CHARS) {
    const window = rest.slice(0, BUBBLE_MAX_CHARS + 1);
    const sentence = /^.*[.!?…]["'”’)]*(?=\s)/su.exec(window)?.[0].length ?? 0;
    const word = window.search(/\s\S*$/u);
    // A lone short sentence ("Hey.") is not worth a bubble of its own.
    const cut = sentence >= 30 ? sentence : word > 0 ? word : BUBBLE_MAX_CHARS;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return [...parts, rest];
}

function facingAlong(from: WorldPoint, to: WorldPoint): Facing | undefined {
  const x = to.x - from.x;
  const y = to.y - from.y;
  if (x === 0 && y === 0) return undefined;
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? "RIGHT" : "LEFT";
  return y > 0 ? "DOWN" : "UP";
}
