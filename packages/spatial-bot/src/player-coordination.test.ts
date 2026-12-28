import assert from "node:assert/strict";
import test from "node:test";
import type {
  BotContext,
  NavigationOptions,
  NavigationResult,
  NearbyPlayer,
  WaitForPlayersOptions,
  WaitForPlayersResult,
  Waypoint,
  WorldPoint,
} from "./bot-context.js";
import {
  captureParty,
  followPlayer,
  waitForParty,
  waitForZoneEntry,
  type PlayerIdentity,
} from "./player-coordination.js";

class CoordinationContext implements BotContext {
  public position: WorldPoint = { x: 0, y: 0 };
  public nearbyCalls = 0;
  public moveTargets: WorldPoint[] = [];
  public checkpoints: string[] = [];
  public onCheckpoint: (name: string) => void = () => undefined;
  public nearbyProvider: (call: number, position: WorldPoint) => NearbyPlayer[] = () => [];

  public async getPosition(): Promise<WorldPoint> {
    return { ...this.position };
  }

  public async moveTo(
    waypoint: Waypoint,
    _options: NavigationOptions,
    _signal: AbortSignal,
  ): Promise<NavigationResult> {
    const target = { x: waypoint.x, y: waypoint.y };
    this.moveTargets.push(target);
    this.position = target;
    await delay(1);
    return {
      status: "arrived",
      position: target,
      target,
      attempts: 1,
      distancePx: 0,
    };
  }

  public async getNearbyPlayers(radiusPx = Number.POSITIVE_INFINITY): Promise<NearbyPlayer[]> {
    this.nearbyCalls += 1;
    return this.nearbyProvider(this.nearbyCalls, this.position)
      .map((player) => ({
        ...player,
        distancePx: Math.hypot(
          this.position.x - player.position.x,
          this.position.y - player.position.y,
        ),
      }))
      .filter((player) => player.distancePx <= radiusPx)
      .sort((left, right) => left.distancePx - right.distancePx);
  }

  public async waitForNearbyPlayers(
    options: WaitForPlayersOptions,
    signal: AbortSignal,
  ): Promise<WaitForPlayersResult> {
    const players = await this.getNearbyPlayers(options.radiusPx);
    if (signal.aborted) return { status: "aborted", players };
    return {
      status: players.length >= (options.minimum ?? 1) ? "matched" : "timeout",
      players,
    };
  }

  public async say(): Promise<void> {}

  public async pressKey(): Promise<void> {}

  public async wait(durationMs: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    await delay(Math.max(1, durationMs));
    return !signal.aborted;
  }

  public checkpoint(name: string): void {
    this.checkpoints.push(name);
    this.onCheckpoint(name);
  }
}

test("follow reacquires the same user after their player ID changes", async () => {
  const context = new CoordinationContext();
  const controller = new AbortController();
  context.nearbyProvider = (call) => {
    if (call === 2) return [];
    return [player(call < 3 ? 10 : 11, "stable-user", "Guide Target", 100, 0)];
  };
  context.onCheckpoint = (name) => {
    if (name === "follow:reacquired") controller.abort();
  };

  const result = await followPlayer(
    context,
    {
      durationMs: 1_000,
      acquireRadiusPx: 200,
      stopDistancePx: 20,
      resumeDistancePx: 30,
      targetLossGraceMs: 10,
      pollIntervalMs: 1,
      moveTimeoutMs: 10,
    },
    controller.signal,
  );

  assert.equal(result.status, "aborted");
  assert.equal(result.target?.playerId, 11);
  assert.ok(context.checkpoints.includes("follow:reacquired"));
  assert.ok(context.moveTargets.length > 0);
  assert.ok(Math.abs(context.position.x - 80) < 0.001);
});

test("follow reports target loss after the configured grace period", async () => {
  const context = new CoordinationContext();
  context.nearbyProvider = (call) =>
    call === 1 ? [player(10, "stable-user", "Target", 100, 0)] : [];

  const result = await followPlayer(
    context,
    {
      durationMs: 100,
      acquireRadiusPx: 200,
      targetLossGraceMs: 2,
      pollIntervalMs: 1,
    },
    new AbortController().signal,
  );

  assert.equal(result.status, "target-lost");
  assert.ok(context.checkpoints.includes("follow:target-lost"));
});

test("party capture takes the nearest bounded set", async () => {
  const context = new CoordinationContext();
  context.nearbyProvider = () => [
    player(3, "three", "Far", 90, 0),
    player(1, "one", "Near", 10, 0),
    player(2, "two", "Middle", 40, 0),
  ];

  const result = await captureParty(
    context,
    { minimum: 2, maximum: 2, radiusPx: 100, timeoutMs: 100 },
    new AbortController().signal,
  );

  assert.equal(result.status, "captured");
  assert.deepEqual(
    result.members.map((member) => member.name),
    ["Near", "Middle"],
  );
});

test("party assembly reconciles a reconnecting member by UUID", async () => {
  const context = new CoordinationContext();
  context.nearbyProvider = (call) =>
    call === 1 ? [] : [player(22, "stable-user", "Returning Player", 20, 0)];
  const captured: PlayerIdentity[] = [
    { playerId: 4, uuid: "stable-user", name: "Returning Player" },
  ];

  const result = await waitForParty(
    context,
    captured,
    { radiusPx: 50, timeoutMs: 50, stableMs: 0, pollIntervalMs: 1 },
    new AbortController().signal,
  );

  assert.equal(result.status, "assembled");
  assert.equal(result.members[0]?.playerId, 22);
  assert.equal(result.present[0]?.name, "Returning Player");
});

test("party stability requires the same connection set, not only the same count", async () => {
  const context = new CoordinationContext();
  context.nearbyProvider = (call) =>
    call % 2 === 0 ? [player(1, "one", "One", 10, 0)] : [player(2, "two", "Two", 10, 0)];
  const captured: PlayerIdentity[] = [
    { playerId: 1, uuid: "one", name: "One" },
    { playerId: 2, uuid: "two", name: "Two" },
  ];

  const result = await waitForParty(
    context,
    captured,
    { minimum: 1, radiusPx: 50, timeoutMs: 8, stableMs: 5, pollIntervalMs: 1 },
    new AbortController().signal,
  );

  assert.equal(result.status, "timeout");
});

// The Millbrook gate-guide zone: tiles x 34..37, y 49..53 at 32px tiles.
const GATE_GUIDE = { x: 34, y: 49, w: 4, h: 5 };

test("zone entry ignores whoever is already standing in the zone", async () => {
  const context = new CoordinationContext();
  // The same loiterer on every poll, never leaving. A level test would fire.
  context.nearbyProvider = () => [player(1, "loiterer", "Loiterer", 35 * 32, 51 * 32)];

  const result = await waitForZoneEntry(
    context,
    { zone: GATE_GUIDE, timeoutMs: 20, pollIntervalMs: 1 },
    new AbortController().signal,
  );

  assert.equal(result.status, "timeout");
  assert.deepEqual(result.entrants, []);
  assert.ok(context.checkpoints.includes("zone:residents"));
});

test("zone entry fires for someone who walks in after the wait begins", async () => {
  const context = new CoordinationContext();
  const loiterer = player(1, "loiterer", "Loiterer", 35 * 32, 51 * 32);
  context.nearbyProvider = (call) =>
    call < 3 ? [loiterer] : [loiterer, player(2, "arrival", "Arrival", 36 * 32, 50 * 32)];

  const result = await waitForZoneEntry(
    context,
    { zone: GATE_GUIDE, timeoutMs: 500, pollIntervalMs: 1 },
    new AbortController().signal,
  );

  assert.equal(result.status, "entered");
  assert.deepEqual(
    result.entrants.map((entrant) => entrant.name),
    ["Arrival"],
  );
});

test("zone entry re-arms for a player who leaves and comes back", async () => {
  const context = new CoordinationContext();
  const visitor = player(1, "visitor", "Visitor", 35 * 32, 51 * 32);
  const away = player(1, "visitor", "Visitor", 35 * 32, 60 * 32);
  // Present, gone, present again: the return is a fresh entry.
  context.nearbyProvider = (call) => [call === 1 ? visitor : call === 2 ? away : visitor];

  const result = await waitForZoneEntry(
    context,
    { zone: GATE_GUIDE, timeoutMs: 500, pollIntervalMs: 1 },
    new AbortController().signal,
  );

  assert.equal(result.status, "entered");
  assert.deepEqual(
    result.entrants.map((entrant) => entrant.name),
    ["Visitor"],
  );
});

test("zone entry ignores other cast members", async () => {
  const context = new CoordinationContext();
  context.nearbyProvider = (call) =>
    call < 2 ? [] : [player(9, "npc-uuid", "Another NPC", 36 * 32, 50 * 32)];

  const result = await waitForZoneEntry(
    context,
    {
      zone: GATE_GUIDE,
      timeoutMs: 20,
      pollIntervalMs: 1,
      ignoreUuids: new Set(["npc-uuid"]),
    },
    new AbortController().signal,
  );

  assert.equal(result.status, "timeout");
});

test("zone entry ignores a player standing just outside the rectangle", async () => {
  const context = new CoordinationContext();
  // Tile 38 is one column east of the zone's last tile (34 + 4 - 1 = 37).
  context.nearbyProvider = (call) =>
    call < 2 ? [] : [player(3, "outside", "Outside", 38 * 32, 51 * 32)];

  const result = await waitForZoneEntry(
    context,
    { zone: GATE_GUIDE, timeoutMs: 20, pollIntervalMs: 1 },
    new AbortController().signal,
  );

  assert.equal(result.status, "timeout");
});

test("zone entry aborts with its session", async () => {
  const context = new CoordinationContext();
  const controller = new AbortController();
  context.nearbyProvider = () => [];
  controller.abort();

  const result = await waitForZoneEntry(
    context,
    { zone: GATE_GUIDE, timeoutMs: 1_000, pollIntervalMs: 1 },
    controller.signal,
  );

  assert.equal(result.status, "aborted");
});

function player(playerId: number, uuid: string, name: string, x: number, y: number): NearbyPlayer {
  return { playerId, uuid, name, position: { x, y }, distancePx: 0 };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
