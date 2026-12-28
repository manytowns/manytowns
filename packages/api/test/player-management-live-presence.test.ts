import { describe, expect, it, vi } from "vitest";
import {
  GameLivePresence,
  type GamePresenceSource,
} from "../src/player-management/live-presence.ts";
import {
  GameAdminClient,
  type GameKickResult,
  type GameRoomMonitor,
  type GameRoomSnapshot,
} from "../src/player-management/game-admin.ts";

const ROOM = "https://play.example.test/~/maps/demo/main.wam";

class FakeMonitor implements GameRoomMonitor {
  readonly roomId = ROOM;
  current: GameRoomSnapshot = {
    roomId: ROOM,
    status: "connecting",
    members: [],
  };
  readonly kick = vi.fn<GameRoomMonitor["kick"]>(async (userUuid) => ({
    status: "confirmed",
    roomId: ROOM,
    userUuid,
    observedConnections: 1,
  }));
  readonly close = vi.fn();
  snapshot(): GameRoomSnapshot {
    return this.current;
  }
}

class FakeSource implements GamePresenceSource {
  readonly monitor = new FakeMonitor();
  roomCounts: Readonly<Record<string, number>> = { [ROOM]: 1 };
  failDiscovery = false;
  readonly listRooms = vi.fn(async () => {
    if (this.failDiscovery) throw new Error("unavailable");
    return this.roomCounts;
  });
  readonly watchRoom = vi.fn(() => this.monitor);
  readonly close = vi.fn();
}

describe("Game live presence coordinator", () => {
  it("never upgrades a count-only room into player-online state", async () => {
    const source = new FakeSource();
    const tracker = new GameLivePresence(source, {
      refreshIntervalMs: 1,
      now: () => 1_000,
    });

    expect(await tracker.presenceFor("player-sub")).toEqual({
      status: "warming",
      rooms: [],
      observedAt: null,
    });
    source.monitor.current = { roomId: ROOM, status: "connected", members: [] };
    expect(await tracker.presenceFor("player-sub")).toMatchObject({
      status: "not-observed",
      rooms: [],
    });
  });

  it("sees and removes a browser-free NPC under its player's own uuid", async () => {
    const source = new FakeSource();
    source.monitor.current = {
      roomId: ROOM,
      status: "connected",
      members: [{ userUuid: "npc:wick-uuid", name: "Wick", connections: 1 }],
    };
    const tracker = new GameLivePresence(source, {
      refreshIntervalMs: 1,
      now: () => 2_000,
    });

    expect(await tracker.presenceFor("wick-uuid")).toMatchObject({
      status: "online",
      rooms: [{ roomUrl: ROOM, connections: 1 }],
    });
    expect(await tracker.kick("wick-uuid", ROOM, "Taking the stage")).toMatchObject({
      status: "confirmed",
      userUuid: "wick-uuid",
    });
    expect(source.monitor.kick).toHaveBeenCalledWith("npc:wick-uuid", {
      message: "Taking the stage",
    });
  });

  it("surfaces identity-bearing occupancy and delegates a room-bound kick", async () => {
    const source = new FakeSource();
    source.monitor.current = {
      roomId: ROOM,
      status: "connected",
      members: [{ userUuid: "player-sub", name: "Player", connections: 2 }],
    };
    const tracker = new GameLivePresence(source, {
      refreshIntervalMs: 1,
      now: () => 2_000,
    });

    expect(await tracker.presenceFor("player-sub")).toEqual({
      status: "online",
      rooms: [{ roomUrl: ROOM, connections: 2 }],
      observedAt: new Date(2_000),
    });
    const result: GameKickResult = await tracker.kick("player-sub", ROOM, "Removed by staff");
    expect(result.status).toBe("confirmed");
    expect(source.monitor.kick).toHaveBeenCalledWith("player-sub", {
      message: "Removed by staff",
    });
  });

  it("reports discovery failure without throwing or fabricating offline state", async () => {
    const source = new FakeSource();
    source.failDiscovery = true;
    const tracker = new GameLivePresence(source, {
      refreshIntervalMs: 1,
      now: () => 3_000,
    });
    await expect(tracker.presenceFor("player-sub")).resolves.toEqual({
      status: "unavailable",
      rooms: [],
      observedAt: null,
    });
    tracker.close();
    expect(source.close).toHaveBeenCalledOnce();
  });

  it("degrades to unavailable when room discovery never returns headers", async () => {
    vi.useFakeTimers();
    let tracker: GameLivePresence | undefined;
    try {
      let requestSignal: AbortSignal | undefined;
      const source = new GameAdminClient(
        {
          httpUrl: "http://play:3000",
          webSocketUrl: "ws://play:3001/ws/admin/rooms",
          adminApiToken: "raw-admin-token-00000000000000000001",
          adminSocketsToken: "test-admin-socket-signing-token-000000000001",
        },
        {
          fetch: vi.fn<typeof globalThis.fetch>((_input, init) => {
            requestSignal = init?.signal as AbortSignal;
            return new Promise<Response>(() => undefined);
          }),
          requestTimeoutMs: 250,
        },
      );
      tracker = new GameLivePresence(source, {
        refreshIntervalMs: 1,
        now: () => 3_500,
      });

      const fallback = expect(tracker.presenceFor("player-sub")).resolves.toEqual({
        status: "unavailable",
        rooms: [],
        observedAt: null,
      });
      await vi.advanceTimersByTimeAsync(250);
      await fallback;
      expect(requestSignal?.aborted).toBe(true);
    } finally {
      tracker?.close();
      vi.useRealTimers();
    }
  });

  it("closes monitors when room discovery no longer reports them active", async () => {
    const source = new FakeSource();
    let clock = 4_000;
    const tracker = new GameLivePresence(source, {
      refreshIntervalMs: 1,
      now: () => clock,
    });

    await tracker.presenceFor("player-sub");
    expect(source.watchRoom).toHaveBeenCalledOnce();
    source.roomCounts = {};
    clock += 2;

    await tracker.presenceFor("player-sub");
    expect(source.monitor.close).toHaveBeenCalledOnce();
  });
});
