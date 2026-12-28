import { createHmac } from "node:crypto";

export interface GameAdminClientConfig {
  /** Play's internal HTTP origin. Admin endpoints are rooted at this origin. */
  httpUrl: string;
  /** Exact internal admin WebSocket URL, ending in /ws/admin/rooms. */
  webSocketUrl: string;
  /** Raw token accepted by Play's HTTP admin endpoints (no Bearer prefix). */
  adminApiToken: string;
  /** Independent HS256 authority for the admin room WebSocket. */
  adminSocketsToken: string;
}

export type GameRoomMonitorStatus = "connecting" | "connected" | "error" | "closed";

export interface GameRoomMember {
  userUuid: string;
  name: string;
  /** The game emits one join/leave event per connected tab. */
  connections: number;
}

export interface GameRoomSnapshot {
  roomId: string;
  status: GameRoomMonitorStatus;
  members: readonly GameRoomMember[];
}

export type GameKickResult =
  | {
      status: "confirmed";
      roomId: string;
      userUuid: string;
      observedConnections: number;
    }
  | {
      status: "unconfirmed";
      roomId: string;
      userUuid: string;
      observedConnections: number;
      reason:
        | "not-observed-online"
        | "socket-not-connected"
        | "socket-closed"
        | "send-failed"
        | "timeout";
    };

export interface GameRoomMonitor {
  readonly roomId: string;
  snapshot(): GameRoomSnapshot;
  kick(
    userUuid: string,
    options?: { message?: string; confirmationTimeoutMs?: number },
  ): Promise<GameKickResult>;
  close(): void;
}

type GameSocketEvent = "open" | "message" | "error" | "close";

export interface GameAdminSocket {
  readonly readyState: number;
  addEventListener(type: GameSocketEvent, listener: (event: unknown) => void): void;
  removeEventListener(type: GameSocketEvent, listener: (event: unknown) => void): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type GameAdminSocketFactory = (url: string) => GameAdminSocket;

export interface GameAdminClientDependencies {
  fetch?: typeof globalThis.fetch;
  webSocketFactory?: GameAdminSocketFactory;
  now?: () => number;
  requestTimeoutMs?: number;
}

interface KickWaiter {
  observedConnections: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: GameKickResult) => void;
}

const ADMIN_SOCKET_JWT_TTL_MS = 30_000;
const DEFAULT_KICK_CONFIRMATION_TIMEOUT_MS = 5_000;
const DEFAULT_HTTP_REQUEST_TIMEOUT_MS = 5_000;

/**
 * Narrow adapter for the game server's operator surfaces.
 *
 * A monitor owns exactly one WebSocket and exactly one room. This is deliberate:
 * the MemberLeave payload omits roomId, so multiplexing rooms would make
 * leave events ambiguous. Raw events and their IP address field never escape this
 * module.
 */
export class GameAdminClient {
  private readonly config: GameAdminClientConfig;
  private readonly fetch: typeof globalThis.fetch;
  private readonly webSocketFactory: GameAdminSocketFactory;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly monitors = new Map<string, GameRoomMonitorImpl>();

  constructor(config: GameAdminClientConfig, deps: GameAdminClientDependencies = {}) {
    this.config = config;
    this.fetch = deps.fetch ?? globalThis.fetch;
    this.webSocketFactory =
      deps.webSocketFactory ??
      ((url) => new globalThis.WebSocket(url) as unknown as GameAdminSocket);
    this.now = deps.now ?? (() => Date.now());
    this.requestTimeoutMs = boundedPositiveInteger(
      deps.requestTimeoutMs,
      DEFAULT_HTTP_REQUEST_TIMEOUT_MS,
      60_000,
      "Game admin HTTP request timeout",
    );
  }

  /** Count-only discovery. The endpoint cannot identify which player occupies a room. */
  async listRooms(): Promise<Readonly<Record<string, number>>> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error("Game room count request timed out."));
      }, this.requestTimeoutMs);
    });
    try {
      const response = await Promise.race([
        this.fetch(`${this.config.httpUrl}/rooms`, {
          headers: { authorization: this.config.adminApiToken },
          signal: controller.signal,
        }),
        timedOut,
      ]);
      if (!response.ok) {
        throw new Error(`Game room count request failed (${response.status}).`);
      }
      const value: unknown = await Promise.race([response.json(), timedOut]);
      if (!isRecord(value)) throw new Error("Game room count response is not an object.");

      const rooms: Record<string, number> = Object.create(null) as Record<string, number>;
      for (const [roomId, count] of Object.entries(value)) {
        assertRoomId(roomId);
        if (!Number.isSafeInteger(count) || (count as number) < 0) {
          throw new Error("Game room count response contains an invalid count.");
        }
        rooms[roomId] = count as number;
      }
      return Object.freeze(rooms);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  watchRoom(
    roomId: string,
    onChange: (snapshot: GameRoomSnapshot) => void = () => undefined,
  ): GameRoomMonitor {
    assertRoomId(roomId);
    if (this.monitors.has(roomId)) {
      throw new Error(`A game admin monitor already owns room ${roomId}.`);
    }
    const monitor = new GameRoomMonitorImpl({
      roomId,
      socket: this.webSocketFactory(this.config.webSocketUrl),
      adminSocketsToken: this.config.adminSocketsToken,
      now: this.now,
      onChange,
      onClosed: () => this.monitors.delete(roomId),
    });
    this.monitors.set(roomId, monitor);
    return monitor;
  }

  close(): void {
    for (const monitor of [...this.monitors.values()]) monitor.close();
    this.monitors.clear();
  }
}

class GameRoomMonitorImpl implements GameRoomMonitor {
  readonly roomId: string;
  private readonly socket: GameAdminSocket;
  private readonly adminSocketsToken: string;
  private readonly now: () => number;
  private readonly onChange: (snapshot: GameRoomSnapshot) => void;
  private readonly onClosed: () => void;
  private readonly members = new Map<string, { name: string; connections: number }>();
  private readonly kickWaiters = new Map<string, Set<KickWaiter>>();
  private status: GameRoomMonitorStatus = "connecting";
  private finished = false;

  private readonly handleOpenEvent = () => this.handleOpen();
  private readonly handleMessageEvent = (event: unknown) => this.handleMessage(event);
  private readonly handleErrorEvent = () => this.handleSocketFailure("error");
  private readonly handleCloseEvent = () => this.handleSocketFailure("closed");

  constructor(args: {
    roomId: string;
    socket: GameAdminSocket;
    adminSocketsToken: string;
    now: () => number;
    onChange: (snapshot: GameRoomSnapshot) => void;
    onClosed: () => void;
  }) {
    this.roomId = args.roomId;
    this.socket = args.socket;
    this.adminSocketsToken = args.adminSocketsToken;
    this.now = args.now;
    this.onChange = args.onChange;
    this.onClosed = args.onClosed;
    this.socket.addEventListener("open", this.handleOpenEvent);
    this.socket.addEventListener("message", this.handleMessageEvent);
    this.socket.addEventListener("error", this.handleErrorEvent);
    this.socket.addEventListener("close", this.handleCloseEvent);
    this.emitSnapshot();
    if (this.socket.readyState === 1) queueMicrotask(this.handleOpenEvent);
  }

  snapshot(): GameRoomSnapshot {
    const members = [...this.members.entries()]
      .map(([userUuid, member]) => ({
        userUuid,
        name: member.name,
        connections: member.connections,
      }))
      .sort((left, right) => left.userUuid.localeCompare(right.userUuid));
    return Object.freeze({
      roomId: this.roomId,
      status: this.status,
      members: Object.freeze(members),
    });
  }

  kick(
    userUuid: string,
    options: { message?: string; confirmationTimeoutMs?: number } = {},
  ): Promise<GameKickResult> {
    const normalizedUuid = userUuid.trim();
    if (!normalizedUuid) throw new Error("A game user UUID is required.");
    const observedConnections = this.members.get(normalizedUuid)?.connections ?? 0;
    if (this.status !== "connected") {
      return Promise.resolve({
        status: "unconfirmed",
        roomId: this.roomId,
        userUuid: normalizedUuid,
        observedConnections,
        reason: "socket-not-connected",
      });
    }
    if (observedConnections === 0) {
      return Promise.resolve({
        status: "unconfirmed",
        roomId: this.roomId,
        userUuid: normalizedUuid,
        observedConnections,
        reason: "not-observed-online",
      });
    }

    const confirmationTimeoutMs = boundedTimeout(
      options.confirmationTimeoutMs,
      DEFAULT_KICK_CONFIRMATION_TIMEOUT_MS,
    );
    return new Promise<GameKickResult>((resolve) => {
      const timer = setTimeout(() => {
        this.finishKickWaiter(normalizedUuid, waiter, {
          status: "unconfirmed",
          roomId: this.roomId,
          userUuid: normalizedUuid,
          observedConnections,
          reason: "timeout",
        });
      }, confirmationTimeoutMs);
      timer.unref();
      const waiter: KickWaiter = { observedConnections, timer, resolve };
      const waiters = this.kickWaiters.get(normalizedUuid) ?? new Set<KickWaiter>();
      waiters.add(waiter);
      this.kickWaiters.set(normalizedUuid, waiters);

      try {
        this.socket.send(
          JSON.stringify({
            event: "user-message",
            world: gameWorldSegment(this.roomId),
            jwt: createGameAdminRoomJwt(this.roomId, this.adminSocketsToken, this.now()),
            message: {
              type: "banned",
              userUuid: normalizedUuid,
              message: options.message?.trim() || "You were removed from the room by staff.",
            },
          }),
        );
      } catch {
        this.finishKickWaiter(normalizedUuid, waiter, {
          status: "unconfirmed",
          roomId: this.roomId,
          userUuid: normalizedUuid,
          observedConnections,
          reason: "send-failed",
        });
      }
    });
  }

  close(): void {
    if (this.finished) return;
    this.socket.close(1000, "room monitor closed");
    this.handleSocketFailure("closed");
  }

  private handleOpen(): void {
    if (this.finished || this.status === "connected") return;
    try {
      this.socket.send(
        JSON.stringify({
          event: "listen",
          roomIds: [this.roomId],
          jwt: createGameAdminRoomJwt(this.roomId, this.adminSocketsToken, this.now()),
        }),
      );
      this.status = "connected";
      this.emitSnapshot();
    } catch {
      this.handleSocketFailure("error");
    }
  }

  private handleMessage(event: unknown): void {
    if (this.finished) return;
    const text = socketMessageText(event);
    if (text === undefined) return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.handleSocketFailure("error");
      return;
    }
    if (!isRecord(message) || !isRecord(message.data)) return;

    if (message.type === "MemberJoin") {
      const { uuid, name, roomId } = message.data;
      if (typeof uuid !== "string" || !uuid || typeof name !== "string" || roomId !== this.roomId) {
        this.handleSocketFailure("error");
        return;
      }
      const member = this.members.get(uuid);
      this.members.set(uuid, {
        name,
        connections: (member?.connections ?? 0) + 1,
      });
      this.emitSnapshot();
      return;
    }

    if (message.type === "MemberLeave") {
      const { uuid } = message.data;
      if (typeof uuid !== "string" || !uuid) {
        this.handleSocketFailure("error");
        return;
      }
      const member = this.members.get(uuid);
      if (!member) return;
      if (member.connections > 1) {
        this.members.set(uuid, { ...member, connections: member.connections - 1 });
      } else {
        this.members.delete(uuid);
        this.confirmKickWaiters(uuid);
      }
      this.emitSnapshot();
      return;
    }

    if (message.type === "Error") this.handleSocketFailure("error");
  }

  private handleSocketFailure(status: "error" | "closed"): void {
    if (this.finished) return;
    this.finished = true;
    this.status = status;
    this.detachSocketListeners();
    for (const [userUuid, waiters] of this.kickWaiters) {
      for (const waiter of [...waiters]) {
        this.finishKickWaiter(userUuid, waiter, {
          status: "unconfirmed",
          roomId: this.roomId,
          userUuid,
          observedConnections: waiter.observedConnections,
          reason: "socket-closed",
        });
      }
    }
    this.emitSnapshot();
    this.onClosed();
  }

  private confirmKickWaiters(userUuid: string): void {
    const waiters = this.kickWaiters.get(userUuid);
    if (!waiters) return;
    for (const waiter of [...waiters]) {
      this.finishKickWaiter(userUuid, waiter, {
        status: "confirmed",
        roomId: this.roomId,
        userUuid,
        observedConnections: waiter.observedConnections,
      });
    }
  }

  private finishKickWaiter(userUuid: string, waiter: KickWaiter, result: GameKickResult): void {
    const waiters = this.kickWaiters.get(userUuid);
    if (!waiters?.delete(waiter)) return;
    if (waiters.size === 0) this.kickWaiters.delete(userUuid);
    clearTimeout(waiter.timer);
    waiter.resolve(result);
  }

  private emitSnapshot(): void {
    this.onChange(this.snapshot());
  }

  private detachSocketListeners(): void {
    this.socket.removeEventListener("open", this.handleOpenEvent);
    this.socket.removeEventListener("message", this.handleMessageEvent);
    this.socket.removeEventListener("error", this.handleErrorEvent);
    this.socket.removeEventListener("close", this.handleCloseEvent);
  }
}

export function createGameAdminRoomJwt(roomId: string, secret: string, now = Date.now()): string {
  assertRoomId(roomId);
  if (!secret) throw new Error("ADMIN_SOCKETS_TOKEN is required.");
  const issuedAt = Math.floor(now / 1000);
  const header = encodeJwtPart({ alg: "HS256", typ: "JWT" });
  const payload = encodeJwtPart({
    authorizedRoomIds: [roomId],
    iat: issuedAt,
    exp: Math.floor((now + ADMIN_SOCKET_JWT_TTL_MS) / 1000),
  });
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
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

export function gameWorldSegment(roomId: string): string {
  assertRoomId(roomId);
  const segment = roomId.split("/")[5];
  if (!segment) {
    throw new Error("Game room URL has no world segment.");
  }
  return segment;
}

function assertRoomId(roomId: string): void {
  let parsed: URL;
  try {
    parsed = new URL(roomId);
  } catch {
    throw new Error("Game room ID must be an absolute URL.");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Game room ID must be an HTTP(S) URL without credentials.");
  }
}

function encodeJwtPart(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function boundedTimeout(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > 60_000) {
    throw new Error(
      "Kick confirmation timeout must be an integer from 1 through 60000 milliseconds.",
    );
  }
  return value;
}

function socketMessageText(event: unknown): string | undefined {
  if (!isRecord(event)) return undefined;
  const data = event.data;
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
