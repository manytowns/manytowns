import {
  NavigationError,
  type BotContext,
  type NearbyPlayer,
  type WorldPoint,
} from "./bot-context.js";

export interface PlayerIdentity {
  playerId: number;
  uuid: string;
  name: string;
}

export interface PlayerSelector {
  playerId?: number;
  uuid?: string;
  name?: string;
}

export interface FollowPlayerOptions {
  target?: PlayerSelector;
  acquireRadiusPx?: number;
  acquireTimeoutMs?: number;
  durationMs: number;
  stopDistancePx?: number;
  resumeDistancePx?: number;
  targetLossGraceMs?: number;
  pollIntervalMs?: number;
  moveTimeoutMs?: number;
}

export interface FollowPlayerResult {
  status: "complete" | "target-lost" | "aborted";
  target?: PlayerIdentity;
}

interface NormalizedFollowOptions {
  target?: PlayerSelector;
  acquireRadiusPx: number;
  acquireTimeoutMs: number;
  durationMs: number;
  stopDistancePx: number;
  resumeDistancePx: number;
  targetLossGraceMs: number;
  pollIntervalMs: number;
  moveTimeoutMs: number;
}

export interface CapturePartyOptions {
  minimum: number;
  maximum?: number;
  radiusPx: number;
  timeoutMs: number;
  pollIntervalMs?: number;
}

export interface CapturePartyResult {
  status: "captured" | "timeout" | "aborted";
  members: PlayerIdentity[];
}

export interface WaitForPartyOptions {
  minimum?: number;
  radiusPx: number;
  timeoutMs: number;
  stableMs?: number;
  pollIntervalMs?: number;
}

export interface WaitForPartyResult {
  status: "assembled" | "timeout" | "aborted";
  members: PlayerIdentity[];
  present: NearbyPlayer[];
}

/** A tile-space rectangle, matching a map area's `tiles` block exactly. */
export interface ZoneRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WaitForZoneEntryOptions {
  zone: ZoneRect;
  tileSizePx?: number;
  timeoutMs: number;
  pollIntervalMs?: number;
  /** Cast members. An NPC crossing the zone is not a passer-by. */
  ignoreUuids?: ReadonlySet<string>;
}

export interface WaitForZoneEntryResult {
  status: "entered" | "timeout" | "aborted";
  entrants: PlayerIdentity[];
}

/**
 * Wait for somebody to CROSS INTO a zone — an edge, not a state.
 *
 * The distinction is the whole point of the step. `waitForNearbyPlayers` is a
 * level test: it is satisfied for as long as anyone stands in range, so a
 * looping scenario re-fires against a player who simply has not moved, which
 * reads as a timer. Here the occupants present when the wait BEGINS are
 * seeded as residents and never trigger it; only an arrival after that does.
 * A resident who leaves is dropped, so the same player greeted once can be
 * greeted again by coming back — which is what "in passing" means.
 *
 * Zone geometry is carried by the scenario rather than resolved from the map's
 * named area, deliberately: `WA.room.area.onEnter` reports the LOCAL player,
 * so it fires for the bot itself and never for a visitor. Remote presence is
 * only observable through tracked positions, so the rectangle has to be a
 * number the scenario knows.
 */
export async function waitForZoneEntry(
  context: BotContext,
  options: WaitForZoneEntryOptions,
  signal: AbortSignal,
): Promise<WaitForZoneEntryResult> {
  const tileSizePx = options.tileSizePx ?? 32;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  assertPositive(tileSizePx, "zone tile size");
  assertPositive(options.timeoutMs, "zone timeout");
  assertPositive(pollIntervalMs, "zone poll interval");
  assertNonNegative(options.zone.x, "zone x");
  assertNonNegative(options.zone.y, "zone y");
  assertPositive(options.zone.w, "zone width");
  assertPositive(options.zone.h, "zone height");

  const bounds = {
    left: options.zone.x * tileSizePx,
    top: options.zone.y * tileSizePx,
    right: (options.zone.x + options.zone.w) * tileSizePx,
    bottom: (options.zone.y + options.zone.h) * tileSizePx,
  };
  const ignoreUuids = options.ignoreUuids ?? new Set<string>();
  const deadline = Date.now() + options.timeoutMs;
  let residents: Set<string> | undefined;

  while (!signal.aborted) {
    const occupants = (await context.getNearbyPlayers()).filter(
      (player) => !ignoreUuids.has(player.uuid) && withinBounds(player.position, bounds),
    );
    const present = new Map(occupants.map((player) => [zoneKey(player), identityOf(player)]));
    if (residents === undefined) {
      // First look: everyone already standing here is scenery, not an arrival.
      residents = new Set(present.keys());
      if (residents.size > 0) {
        context.checkpoint("zone:residents", { residents: [...present.values()] });
      }
    } else {
      const seen = residents;
      const entrants = [...present]
        .filter(([key]) => !seen.has(key))
        .map(([, identity]) => identity);
      if (entrants.length > 0) {
        context.checkpoint("zone:entered", { zone: options.zone, entrants });
        return { status: "entered", entrants };
      }
      residents = new Set(present.keys());
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      context.checkpoint("zone:timeout", { zone: options.zone });
      return { status: "timeout", entrants: [] };
    }
    await context.wait(Math.min(pollIntervalMs, remainingMs), signal);
  }

  return { status: "aborted", entrants: [] };
}

/**
 * Identity for occupancy bookkeeping. The game leaves `uuid` empty for
 * some sessions, and `playerId` is reassigned across reconnects, so neither
 * alone survives both cases; preferring the uuid and falling back to the
 * player id keeps a reconnecting visitor from reading as a fresh arrival while
 * still distinguishing two uuid-less players.
 */
function zoneKey(player: Pick<NearbyPlayer, "playerId" | "uuid">): string {
  return player.uuid.length > 0 ? `uuid:${player.uuid}` : `player:${player.playerId}`;
}

function withinBounds(
  position: WorldPoint,
  bounds: { left: number; top: number; right: number; bottom: number },
): boolean {
  return (
    position.x >= bounds.left &&
    position.x < bounds.right &&
    position.y >= bounds.top &&
    position.y < bounds.bottom
  );
}

export async function followPlayer(
  context: BotContext,
  options: FollowPlayerOptions,
  signal: AbortSignal,
): Promise<FollowPlayerResult> {
  const acquireRadiusPx = options.acquireRadiusPx ?? 320;
  const acquireTimeoutMs = options.acquireTimeoutMs ?? 10_000;
  const stopDistancePx = options.stopDistancePx ?? 48;
  const resumeDistancePx = options.resumeDistancePx ?? stopDistancePx + 24;
  const targetLossGraceMs = options.targetLossGraceMs ?? 5_000;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  const moveTimeoutMs = options.moveTimeoutMs ?? 4_000;
  validateFollowOptions({
    ...options,
    acquireRadiusPx,
    acquireTimeoutMs,
    stopDistancePx,
    resumeDistancePx,
    targetLossGraceMs,
    pollIntervalMs,
    moveTimeoutMs,
  });

  const acquired = await acquirePlayer(
    context,
    options.target,
    acquireRadiusPx,
    acquireTimeoutMs,
    pollIntervalMs,
    signal,
  );
  if (acquired.status !== "matched") {
    return { status: acquired.status === "aborted" ? "aborted" : "target-lost" };
  }

  let targetIdentity = identityOf(acquired.player);
  context.checkpoint("follow:acquired", { target: targetIdentity });
  const deadline = Date.now() + options.durationMs;
  let lostAt: number | undefined;

  while (!signal.aborted && Date.now() < deadline) {
    const players = await context.getNearbyPlayers(acquireRadiusPx);
    const target = resolveIdentity(targetIdentity, players);
    if (!target) {
      lostAt ??= Date.now();
      if (Date.now() - lostAt >= targetLossGraceMs) {
        context.checkpoint("follow:target-lost", { target: targetIdentity });
        return { status: "target-lost", target: targetIdentity };
      }
      await context.wait(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())), signal);
      continue;
    }

    const previousPlayerId = targetIdentity.playerId;
    targetIdentity = identityOf(target);
    if (lostAt !== undefined || previousPlayerId !== targetIdentity.playerId) {
      context.checkpoint("follow:reacquired", {
        target: targetIdentity,
        previousPlayerId,
      });
    }
    lostAt = undefined;

    if (target.distancePx <= resumeDistancePx) {
      await context.wait(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())), signal);
      continue;
    }

    const follower = await context.getPosition();
    const destination = standoffPoint(follower, target.position, stopDistancePx);
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    try {
      const result = await context.moveTo(
        { name: `follow ${targetIdentity.name}`, ...destination, unit: "pixel" },
        {
          tolerancePx: Math.max(6, stopDistancePx / 4),
          timeoutMs: Math.max(1, Math.min(moveTimeoutMs, remainingMs)),
          maxAttempts: 1,
        },
        signal,
      );
      if (result.status === "aborted") {
        return { status: "aborted", target: targetIdentity };
      }
    } catch (error) {
      if (!(error instanceof NavigationError)) throw error;
      if (error.reason === "cancellation-unsettled") throw error;
      context.checkpoint("follow:movement-retry", {
        target: targetIdentity,
        distancePx: error.result.distancePx,
      });
    }
  }

  return {
    status: signal.aborted ? "aborted" : "complete",
    target: targetIdentity,
  };
}

export async function captureParty(
  context: BotContext,
  options: CapturePartyOptions,
  signal: AbortSignal,
): Promise<CapturePartyResult> {
  const maximum = options.maximum ?? options.minimum;
  assertPositiveInteger(options.minimum, "party minimum");
  assertPositiveInteger(maximum, "party maximum");
  assertNonNegative(options.radiusPx, "party capture radius");
  assertPositive(options.timeoutMs, "party capture timeout");
  if (options.pollIntervalMs !== undefined) {
    assertPositive(options.pollIntervalMs, "party capture poll interval");
  }
  if (maximum < options.minimum) {
    throw new Error("Party maximum cannot be smaller than its minimum.");
  }

  const result = await context.waitForNearbyPlayers(
    {
      minimum: options.minimum,
      radiusPx: options.radiusPx,
      timeoutMs: options.timeoutMs,
      pollIntervalMs: options.pollIntervalMs,
    },
    signal,
  );
  if (result.status !== "matched") {
    return { status: result.status, members: [] };
  }

  const members = result.players.slice(0, maximum).map(identityOf);
  context.checkpoint("party:captured", { members });
  return { status: "captured", members };
}

export async function waitForParty(
  context: BotContext,
  members: readonly PlayerIdentity[],
  options: WaitForPartyOptions,
  signal: AbortSignal,
): Promise<WaitForPartyResult> {
  if (members.length === 0) {
    throw new Error("Cannot wait for an empty party; capture members first.");
  }
  const minimum = options.minimum ?? members.length;
  const stableMs = options.stableMs ?? 500;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  assertPositiveInteger(minimum, "assembled party minimum");
  if (minimum > members.length) {
    throw new Error(`Party minimum ${minimum} exceeds ${members.length} captured member(s).`);
  }
  assertNonNegative(options.radiusPx, "party radius");
  assertPositive(options.timeoutMs, "party timeout");
  assertNonNegative(stableMs, "party stable duration");
  assertPositive(pollIntervalMs, "party poll interval");

  const reconciled = members.map((member) => ({ ...member }));
  const deadline = Date.now() + options.timeoutMs;
  let stableSince: number | undefined;
  let previousPresentSignature: string | undefined;
  let present: NearbyPlayer[] = [];

  while (!signal.aborted) {
    const tracked = await context.getNearbyPlayers();
    present = reconcileParty(reconciled, tracked).filter(
      (player) => player.distancePx <= options.radiusPx,
    );
    const presentSignature = present.map((player) => player.playerId).join(",");
    if (presentSignature !== previousPresentSignature) {
      context.checkpoint("party:presence", {
        present: present.map(identityOf),
        required: minimum,
      });
      previousPresentSignature = presentSignature;
      stableSince = undefined;
    }

    if (present.length >= minimum) {
      stableSince ??= Date.now();
      if (Date.now() - stableSince >= stableMs) {
        context.checkpoint("party:assembled", { present: present.map(identityOf) });
        return { status: "assembled", members: reconciled, present };
      }
    } else {
      stableSince = undefined;
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return { status: "timeout", members: reconciled, present };
    }
    await context.wait(Math.min(pollIntervalMs, remainingMs), signal);
  }

  return { status: "aborted", members: reconciled, present };
}

function reconcileParty(identities: PlayerIdentity[], players: NearbyPlayer[]): NearbyPlayer[] {
  const available = [...players];
  const present: NearbyPlayer[] = [];
  for (let index = 0; index < identities.length; index += 1) {
    const identity = identities[index]!;
    const player = resolveIdentity(identity, available);
    if (!player) continue;
    identities[index] = identityOf(player);
    present.push(player);
    available.splice(available.indexOf(player), 1);
  }
  return present;
}

function resolveIdentity(
  identity: PlayerIdentity,
  players: readonly NearbyPlayer[],
): NearbyPlayer | undefined {
  return (
    players.find((player) => player.playerId === identity.playerId) ??
    players.find((player) => identity.uuid.length > 0 && player.uuid === identity.uuid) ??
    players.find((player) => namesEqual(player.name, identity.name))
  );
}

function selectPlayer(
  players: NearbyPlayer[],
  selector: PlayerSelector | undefined,
): NearbyPlayer | undefined {
  if (!selector) return players[0];
  return players.find(
    (player) =>
      (selector.playerId === undefined || player.playerId === selector.playerId) &&
      (selector.uuid === undefined || player.uuid === selector.uuid) &&
      (selector.name === undefined || namesEqual(player.name, selector.name)),
  );
}

async function acquirePlayer(
  context: BotContext,
  selector: PlayerSelector | undefined,
  radiusPx: number,
  timeoutMs: number,
  pollIntervalMs: number,
  signal: AbortSignal,
): Promise<
  | { status: "matched"; player: NearbyPlayer }
  | { status: "timeout" | "aborted"; player?: undefined }
> {
  const deadline = Date.now() + timeoutMs;
  while (!signal.aborted) {
    const player = selectPlayer(await context.getNearbyPlayers(radiusPx), selector);
    if (player) return { status: "matched", player };
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return { status: "timeout" };
    await context.wait(Math.min(pollIntervalMs, remainingMs), signal);
  }
  return { status: "aborted" };
}

function identityOf(player: Pick<NearbyPlayer, "playerId" | "uuid" | "name">): PlayerIdentity {
  return { playerId: player.playerId, uuid: player.uuid, name: player.name };
}

function standoffPoint(
  follower: WorldPoint,
  target: WorldPoint,
  stopDistancePx: number,
): WorldPoint {
  const dx = follower.x - target.x;
  const dy = follower.y - target.y;
  const distance = Math.hypot(dx, dy);
  if (distance === 0 || stopDistancePx === 0) return { ...target };
  return {
    x: target.x + (dx / distance) * stopDistancePx,
    y: target.y + (dy / distance) * stopDistancePx,
  };
}

function validateFollowOptions(options: NormalizedFollowOptions): void {
  assertNonNegative(options.acquireRadiusPx, "follow acquire radius");
  assertPositive(options.acquireTimeoutMs, "follow acquire timeout");
  assertPositive(options.durationMs, "follow duration");
  assertNonNegative(options.stopDistancePx, "follow stop distance");
  assertNonNegative(options.resumeDistancePx, "follow resume distance");
  if (options.resumeDistancePx < options.stopDistancePx) {
    throw new Error("Follow resume distance cannot be smaller than stop distance.");
  }
  assertNonNegative(options.targetLossGraceMs, "follow target-loss grace");
  assertPositive(options.pollIntervalMs, "follow poll interval");
  assertPositive(options.moveTimeoutMs, "follow move timeout");
  if (
    options.target &&
    options.target.playerId === undefined &&
    options.target.uuid === undefined &&
    options.target.name === undefined
  ) {
    throw new Error("Follow target selector must contain playerId, uuid, or name.");
  }
}

function namesEqual(left: string, right: string): boolean {
  return left.localeCompare(right, undefined, { sensitivity: "accent" }) === 0;
}

function assertNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative number, got ${value}.`);
  }
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number, got ${value}.`);
  }
}

function assertPositiveInteger(value: number, label: string): void {
  assertPositive(value, label);
  if (!Number.isInteger(value)) {
    throw new Error(`${label} must be an integer, got ${value}.`);
  }
}
