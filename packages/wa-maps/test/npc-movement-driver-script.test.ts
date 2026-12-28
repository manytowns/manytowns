import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  emitNpcMovementDriverScript,
  NPC_MOVEMENT_DRIVER_GLOBAL,
  NPC_MOVEMENT_DRIVER_SCRIPT_NAME,
  NPC_MOVEMENT_DRIVER_VERSION,
} from "../client/npc-movement-driver-script.ts";
import {
  NPC_DRIVER_GLOBAL,
  NPC_DRIVER_SCRIPT_NAME,
  NPC_DRIVER_VERSION,
} from "../client/npc-driver-script.ts";

describe("production NPC movement driver", () => {
  it("exposes only movement, tracking, readiness, and diagnostics", async () => {
    let trackingOptions: unknown;
    const sandbox: Record<string, unknown> = {
      console: { error: () => undefined },
      WA: {
        onInit: async () => undefined,
        player: {
          getPosition: async () => ({ x: 10, y: 20 }),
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
                position: { x: 12, y: 20 },
              },
            ].values(),
        },
      },
    };

    runInNewContext(emitNpcMovementDriverScript(), sandbox);
    await nextTurn();
    const driver = sandbox[NPC_MOVEMENT_DRIVER_GLOBAL] as {
      version: number;
      ready: boolean;
      getPosition(): Promise<{ x: number; y: number }>;
      moveTo(x: number, y: number): Promise<{ x: number; y: number; cancelled: boolean }>;
      getNearbyPlayers(): unknown[];
      getDiagnostics(): { trackingConfigured: boolean };
      say?: unknown;
    };

    expect(driver.version).toBe(NPC_MOVEMENT_DRIVER_VERSION);
    expect(driver.ready).toBe(true);
    expect(Object.hasOwn(driver, "say")).toBe(false);
    expect(trackingOptions).toEqual({ players: true, movement: true });
    await expect(driver.getPosition()).resolves.toEqual({ x: 10, y: 20 });
    await expect(driver.moveTo(30, 40)).resolves.toEqual({
      x: 30,
      y: 40,
      cancelled: false,
    });
    expect(driver.getNearbyPlayers()).toEqual([
      {
        playerId: 7,
        uuid: "player-7",
        name: "Nearby",
        position: { x: 12, y: 20 },
      },
    ]);
    expect(driver.getDiagnostics()).toEqual({ trackingConfigured: true });
  });

  it("contains none of the unauthenticated speech surface", () => {
    const script = emitNpcMovementDriverScript();
    for (const unsafeSymbol of [
      "SPEECH_EVENT",
      "dystopia:npc:speech:v1",
      "parseSpeech",
      "deliverSpeech",
      "WA.event",
      "broadcast",
      "sendChatMessage",
    ]) {
      expect(script).not.toContain(unsafeSymbol);
    }
    expect(script).not.toMatch(/\bsay\s*(?:\(|:)/u);
  });

  it("uses a filename, global, and version distinct from the full test driver", () => {
    expect(NPC_MOVEMENT_DRIVER_SCRIPT_NAME).toBe("npc-movement-driver.v1.js");
    expect(NPC_MOVEMENT_DRIVER_SCRIPT_NAME).not.toBe(NPC_DRIVER_SCRIPT_NAME);
    expect(NPC_MOVEMENT_DRIVER_GLOBAL).not.toBe(NPC_DRIVER_GLOBAL);
    expect(NPC_MOVEMENT_DRIVER_VERSION).not.toBe(NPC_DRIVER_VERSION);
  });

  it("reports tracking initialization failure without becoming ready", async () => {
    const sandbox: Record<string, unknown> = {
      console: { error: () => undefined },
      WA: {
        onInit: async () => undefined,
        player: { getPosition: async () => ({ x: 0, y: 0 }), moveTo: async () => ({}) },
        players: {
          configureTracking: async () => {
            throw new Error("tracking refused");
          },
          list: () => [][Symbol.iterator](),
        },
      },
    };

    runInNewContext(emitNpcMovementDriverScript(), sandbox);
    await nextTurn();
    const driver = sandbox[NPC_MOVEMENT_DRIVER_GLOBAL] as {
      ready: boolean;
      error: string | null;
      getDiagnostics(): { trackingConfigured: boolean };
    };

    expect(driver.ready).toBe(false);
    expect(driver.error).toContain("tracking refused");
    expect(driver.getDiagnostics()).toEqual({ trackingConfigured: false });
  });
});

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
