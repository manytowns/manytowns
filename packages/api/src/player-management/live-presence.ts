import { NPC_UUID_PREFIX, playerUuidInRoom } from "../npc-body.ts";
import type { GameKickResult, GameRoomMonitor, GameRoomSnapshot } from "./game-admin.ts";

export interface GamePresenceSource {
  listRooms(): Promise<Readonly<Record<string, number>>>;
  watchRoom(roomId: string, onChange?: (snapshot: GameRoomSnapshot) => void): GameRoomMonitor;
  close(): void;
}

export interface LivePresenceRoom {
  roomUrl: string;
  connections: number;
}

export interface LivePresenceResult {
  status: "online" | "not-observed" | "warming" | "unavailable";
  rooms: readonly LivePresenceRoom[];
  observedAt: Date | null;
}

export interface PlayerLivePresence {
  presenceFor(userUuid: string): Promise<LivePresenceResult>;
  kick(userUuid: string, roomUrl: string, message?: string): Promise<GameKickResult>;
  /**
   * Whether the operator socket can answer occupancy questions at all right now.
   *
   * Deliberately separate from asking about a particular player. "Nobody is in
   * that room" and "we cannot see any room" produce the same `not-observed`-ish
   * silence at a call site that only asks about one user, and possession must
   * never read the second as the first. This lets an operator surface name the
   * outage instead of leaving it to look like a possession bug.
   */
  observationAvailable(): Promise<boolean>;
  close(): void;
}

export interface LivePresenceTrackerOptions {
  refreshIntervalMs?: number;
  maxRooms?: number;
  now?: () => number;
}

const DEFAULT_REFRESH_INTERVAL_MS = 5_000;
const DEFAULT_MAX_ROOMS = 256;

/**
 * Process-local occupancy coordinator for the game's pinned operator socket.
 *
 * Room discovery is count-only, so this class opens one identity-bearing monitor
 * for each observed active room. A missing player is deliberately reported as
 * `not-observed`, never as proof of offline status; callers retain the durable
 * room-access/heartbeat fallback alongside it.
 */
export class GameLivePresence implements PlayerLivePresence {
  private readonly source: GamePresenceSource;
  private readonly refreshIntervalMs: number;
  private readonly maxRooms: number;
  private readonly now: () => number;
  private readonly monitors = new Map<string, GameRoomMonitor>();
  private lastRefreshAt = 0;
  private lastRefreshSucceeded = false;
  private refreshInFlight?: Promise<void>;
  private closed = false;

  constructor(source: GamePresenceSource, options: LivePresenceTrackerOptions = {}) {
    this.source = source;
    this.refreshIntervalMs = boundedPositiveInteger(
      options.refreshIntervalMs,
      DEFAULT_REFRESH_INTERVAL_MS,
      60_000,
      "Presence refresh interval",
    );
    this.maxRooms = boundedPositiveInteger(
      options.maxRooms,
      DEFAULT_MAX_ROOMS,
      2_048,
      "Presence room limit",
    );
    this.now = options.now ?? (() => Date.now());
  }

  async presenceFor(userUuid: string): Promise<LivePresenceResult> {
    const normalizedUuid = requiredValue(userUuid, "Game user UUID");
    await this.refresh();
    const rooms: LivePresenceRoom[] = [];
    let connectedRooms = 0;
    let warmingRooms = 0;
    for (const [roomUrl, monitor] of this.monitors) {
      const snapshot = monitor.snapshot();
      if (snapshot.status === "connected") connectedRooms += 1;
      else if (snapshot.status === "connecting") warmingRooms += 1;
      const connections = snapshot.members
        .filter((member) => playerUuidInRoom(member.userUuid) === normalizedUuid)
        .reduce((total, member) => total + member.connections, 0);
      if (snapshot.status === "connected" && connections > 0) {
        rooms.push({ roomUrl, connections });
      }
    }
    rooms.sort((left, right) => left.roomUrl.localeCompare(right.roomUrl));
    if (rooms.length > 0) {
      return { status: "online", rooms, observedAt: new Date(this.now()) };
    }
    if (warmingRooms > 0 && connectedRooms === 0) {
      return { status: "warming", rooms: [], observedAt: null };
    }
    if (!this.lastRefreshSucceeded && connectedRooms === 0) {
      return { status: "unavailable", rooms: [], observedAt: null };
    }
    return { status: "not-observed", rooms: [], observedAt: null };
  }

  async observationAvailable(): Promise<boolean> {
    if (this.closed) return false;
    await this.refresh();
    return this.lastRefreshSucceeded;
  }

  async kick(userUuid: string, roomUrl: string, message?: string): Promise<GameKickResult> {
    const normalizedUuid = requiredValue(userUuid, "Game user UUID");
    const normalizedRoom = requiredValue(roomUrl, "Game room URL");
    await this.refresh();
    const monitor = this.monitors.get(normalizedRoom);
    if (!monitor) {
      return {
        status: "unconfirmed",
        roomId: normalizedRoom,
        userUuid: normalizedUuid,
        observedConnections: 0,
        reason: "not-observed-online",
      };
    }
    // The room only knows a browser-free NPC by its marked uuid.
    const npcUuid = `${NPC_UUID_PREFIX}${normalizedUuid}`;
    const isNpcBody = monitor.snapshot().members.some((member) => member.userUuid === npcUuid);
    const result = await monitor.kick(isNpcBody ? npcUuid : normalizedUuid, { message });
    return { ...result, userUuid: normalizedUuid };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.monitors.clear();
    this.source.close();
  }

  private async refresh(): Promise<void> {
    if (this.closed) return;
    const now = this.now();
    if (this.lastRefreshAt && now - this.lastRefreshAt < this.refreshIntervalMs) return;
    if (this.refreshInFlight) return this.refreshInFlight;
    this.refreshInFlight = this.refreshRooms(now).finally(() => {
      this.refreshInFlight = undefined;
    });
    return this.refreshInFlight;
  }

  private async refreshRooms(startedAt: number): Promise<void> {
    try {
      const roomCounts = await this.source.listRooms();
      const activeRooms = Object.entries(roomCounts)
        .filter(([, count]) => count > 0)
        .map(([roomUrl]) => roomUrl)
        .sort();
      if (activeRooms.length > this.maxRooms) {
        this.lastRefreshSucceeded = false;
        this.lastRefreshAt = startedAt;
        return;
      }
      const activeRoomSet = new Set(activeRooms);
      for (const [roomUrl, monitor] of this.monitors) {
        if (activeRoomSet.has(roomUrl)) continue;
        monitor.close();
        this.monitors.delete(roomUrl);
      }
      for (const roomUrl of activeRooms) {
        const existing = this.monitors.get(roomUrl);
        if (existing && !["closed", "error"].includes(existing.snapshot().status)) continue;
        this.monitors.delete(roomUrl);
        try {
          this.monitors.set(roomUrl, this.source.watchRoom(roomUrl));
        } catch {
          // One malformed/unavailable room must not poison other live snapshots.
        }
      }
      this.lastRefreshSucceeded = true;
    } catch {
      this.lastRefreshSucceeded = false;
    } finally {
      this.lastRefreshAt = startedAt;
    }
  }
}

function requiredValue(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 2_048 || /[\u0000-\u001f\u007f]/u.test(normalized)) {
    throw new Error(`${label} is invalid.`);
  }
  return normalized;
}

function boundedPositiveInteger(
  value: number | undefined,
  fallback: number,
  maximum: number,
  label: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${label} must be an integer from 1 through ${maximum}.`);
  }
  return value;
}
