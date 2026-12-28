import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  emitNpcDriverScript,
  NPC_DRIVER_GLOBAL,
  NPC_DRIVER_VERSION,
} from "../client/npc-driver-script.ts";

describe("NPC map driver", () => {
  it("initializes the pinned scripting contract and relays radius-scoped speech", async () => {
    let trackingOptions: unknown;
    let broadcast: { name: string; data: unknown } | undefined;
    let speechSubscriber: ((event: { data: unknown }) => void) | undefined;
    const chatMessages: unknown[][] = [];
    const sandbox: Record<string, unknown> = {
      console: { error: () => undefined },
      WA: {
        onInit: async () => undefined,
        player: {
          getPosition: async () => ({ x: 10, y: 10 }),
          moveTo: async (x: number, y: number) => ({ x, y, cancelled: false }),
        },
        players: {
          configureTracking: async (options: unknown) => {
            trackingOptions = options;
          },
          list: () =>
            [
              {
                playerId: 7,
                uuid: "player-7",
                name: "Nearby",
                position: { x: 12, y: 10 },
              },
            ].values(),
        },
        event: {
          on: () => ({
            subscribe: (callback: (event: { data: unknown }) => void) => {
              speechSubscriber = callback;
            },
          }),
          broadcast: async (name: string, data: unknown) => {
            broadcast = { name, data };
          },
        },
        chat: {
          sendChatMessage: (...args: unknown[]) => chatMessages.push(args),
        },
      },
    };

    runInNewContext(emitNpcDriverScript(), sandbox);
    await nextTurn();
    const driver = sandbox[NPC_DRIVER_GLOBAL] as {
      version: number;
      ready: boolean;
      getNearbyPlayers(): unknown[];
      getDiagnostics(): {
        speechReceivedCount: number;
        lastSpeech: { message: string; author: string } | null;
      };
      say(message: string, author: string, radiusPx: number): Promise<void>;
    };

    expect(driver.version).toBe(NPC_DRIVER_VERSION);
    expect(driver.ready).toBe(true);
    expect(trackingOptions).toEqual({ players: true, movement: true });
    expect(driver.getNearbyPlayers()).toEqual([
      {
        playerId: 7,
        uuid: "player-7",
        name: "Nearby",
        position: { x: 12, y: 10 },
      },
    ]);

    await driver.say("Range check.", "Signal Crier", 50);
    expect(broadcast).toMatchObject({
      name: "dystopia:npc:speech:v1",
      data: { message: "Range check.", author: "Signal Crier", radiusPx: 50, x: 10, y: 10 },
    });

    speechSubscriber?.({
      data: { message: "Welcome.", author: "Guide", radiusPx: 5, x: 12, y: 10 },
    });
    await nextTurn();
    expect(chatMessages).toEqual([["Welcome.", { scope: "local", author: "[NPC] Guide" }]]);
    expect(driver.getDiagnostics()).toEqual({
      speechReceivedCount: 1,
      lastSpeech: { message: "Welcome.", author: "Guide" },
    });
  });

  it("rejects malformed or out-of-range speech on the receiving client", async () => {
    let speechSubscriber: ((event: { data: unknown }) => void) | undefined;
    const chatMessages: unknown[][] = [];
    const sandbox: Record<string, unknown> = {
      console: { error: () => undefined },
      WA: {
        onInit: async () => undefined,
        player: { getPosition: async () => ({ x: 0, y: 0 }), moveTo: async () => ({}) },
        players: {
          configureTracking: async () => undefined,
          list: () => [][Symbol.iterator](),
        },
        event: {
          on: () => ({
            subscribe: (callback: (event: { data: unknown }) => void) => {
              speechSubscriber = callback;
            },
          }),
          broadcast: async () => undefined,
        },
        chat: { sendChatMessage: (...args: unknown[]) => chatMessages.push(args) },
      },
    };

    runInNewContext(emitNpcDriverScript(), sandbox);
    await nextTurn();
    speechSubscriber?.({ data: { message: "Too far", author: "Guide", radiusPx: 5, x: 50, y: 0 } });
    speechSubscriber?.({ data: { message: "Missing fields" } });
    await nextTurn();

    expect(chatMessages).toEqual([]);
  });
});

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
