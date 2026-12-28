import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  GameAdminClient,
  createGameAdminRoomJwt,
  type GameAdminSocket,
} from "../src/player-management/game-admin.ts";

const ROOM = "https://play.example.test/~/maps/demo/mainstreet.wam";
const SOCKET_TOKEN = "test-admin-socket-signing-token-000000000001";

class FakeSocket implements GameAdminSocket {
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const listeners = this.listeners.get(type) ?? new Set<(event: unknown) => void>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", {});
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  message(value: unknown): void {
    this.emit("message", { data: JSON.stringify(value) });
  }

  fail(): void {
    this.emit("error", {});
  }

  private emit(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

function clientWithSocket(socket: FakeSocket, now = 1_720_000_000_000) {
  return new GameAdminClient(
    {
      httpUrl: "http://play:3000",
      webSocketUrl: "ws://play:3001/ws/admin/rooms",
      adminApiToken: "test-admin-api-token-000000000000000001",
      adminSocketsToken: SOCKET_TOKEN,
    },
    { webSocketFactory: () => socket, now: () => now },
  );
}

function parseSent(socket: FakeSocket, index: number): Record<string, unknown> {
  return JSON.parse(socket.sent[index]!) as Record<string, unknown>;
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const [, payload] = token.split(".");
  return JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<string, unknown>;
}

describe("game server admin client", () => {
  it("signs a short-lived JWT authorized for exactly one room", () => {
    const now = 1_720_000_000_000;
    const token = createGameAdminRoomJwt(ROOM, SOCKET_TOKEN, now);
    const [header, payload, signature] = token.split(".");
    expect(decodeJwtPayload(token)).toEqual({
      authorizedRoomIds: [ROOM],
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 30,
    });
    expect(signature).toBe(
      createHmac("sha256", SOCKET_TOKEN).update(`${header}.${payload}`).digest("base64url"),
    );
  });

  it("uses one socket per room and tracks duplicate tabs as exact connection counts", () => {
    const socket = new FakeSocket();
    const snapshots: unknown[] = [];
    const client = clientWithSocket(socket);
    const monitor = client.watchRoom(ROOM, (snapshot) => snapshots.push(snapshot));
    expect(() => client.watchRoom(ROOM)).toThrow("already owns room");

    socket.open();
    expect(parseSent(socket, 0)).toMatchObject({ event: "listen", roomIds: [ROOM] });
    socket.message({
      type: "MemberJoin",
      data: { uuid: "stable-sub", name: "Rook", ipAddress: "192.0.2.42", roomId: ROOM },
    });
    socket.message({
      type: "MemberJoin",
      data: { uuid: "stable-sub", name: "Rook", ipAddress: "192.0.2.43", roomId: ROOM },
    });
    expect(monitor.snapshot().members).toEqual([
      { userUuid: "stable-sub", name: "Rook", connections: 2 },
    ]);
    expect(JSON.stringify(snapshots)).not.toContain("192.0.2");
    expect(JSON.stringify(snapshots)).not.toContain("ipAddress");

    socket.message({ type: "MemberLeave", data: { uuid: "stable-sub" } });
    expect(monitor.snapshot().members[0]?.connections).toBe(1);
    socket.message({ type: "MemberLeave", data: { uuid: "stable-sub" } });
    expect(monitor.snapshot().members).toEqual([]);
  });

  it("confirms a live removal only after the final observed connection leaves", async () => {
    const socket = new FakeSocket();
    const monitor = clientWithSocket(socket).watchRoom(ROOM);
    socket.open();
    for (let index = 0; index < 2; index += 1) {
      socket.message({
        type: "MemberJoin",
        data: { uuid: "stable-sub", name: "Rook", ipAddress: "discarded", roomId: ROOM },
      });
    }

    let settled = false;
    const resultPromise = monitor
      .kick("stable-sub", { message: "Removed by a GM.", confirmationTimeoutMs: 100 })
      .then((result) => {
        settled = true;
        return result;
      });
    const command = parseSent(socket, 1);
    expect(command).toMatchObject({
      event: "user-message",
      world: "demo",
      message: { type: "banned", userUuid: "stable-sub", message: "Removed by a GM." },
    });
    expect(decodeJwtPayload(command.jwt as string).authorizedRoomIds).toEqual([ROOM]);

    socket.message({ type: "MemberLeave", data: { uuid: "stable-sub" } });
    await Promise.resolve();
    expect(settled).toBe(false);
    socket.message({ type: "MemberLeave", data: { uuid: "stable-sub" } });
    await expect(resultPromise).resolves.toEqual({
      status: "confirmed",
      roomId: ROOM,
      userUuid: "stable-sub",
      observedConnections: 2,
    });
  });

  it("reports honest unconfirmed outcomes for timeout and socket loss", async () => {
    const timeoutSocket = new FakeSocket();
    const timeoutMonitor = clientWithSocket(timeoutSocket).watchRoom(ROOM);
    timeoutSocket.open();
    timeoutSocket.message({
      type: "MemberJoin",
      data: { uuid: "timeout-user", name: "Ash", ipAddress: "discarded", roomId: ROOM },
    });
    await expect(
      timeoutMonitor.kick("timeout-user", { confirmationTimeoutMs: 2 }),
    ).resolves.toMatchObject({ status: "unconfirmed", reason: "timeout" });

    const closedSocket = new FakeSocket();
    const closedMonitor = clientWithSocket(closedSocket).watchRoom(ROOM);
    closedSocket.open();
    closedSocket.message({
      type: "MemberJoin",
      data: { uuid: "closed-user", name: "Ash", ipAddress: "discarded", roomId: ROOM },
    });
    const pending = closedMonitor.kick("closed-user", { confirmationTimeoutMs: 100 });
    closedSocket.close();
    await expect(pending).resolves.toMatchObject({
      status: "unconfirmed",
      reason: "socket-closed",
    });
  });

  it("uses the raw HTTP admin token and rejects malformed room counts", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ [ROOM]: 3 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ [ROOM]: -1 }), { status: 200 }));
    const client = new GameAdminClient(
      {
        httpUrl: "http://play:3000",
        webSocketUrl: "ws://play:3001/ws/admin/rooms",
        adminApiToken: "raw-admin-token-00000000000000000001",
        adminSocketsToken: SOCKET_TOKEN,
      },
      { fetch, webSocketFactory: () => new FakeSocket() },
    );
    await expect(client.listRooms()).resolves.toEqual({ [ROOM]: 3 });
    expect(fetch).toHaveBeenCalledWith("http://play:3000/rooms", {
      headers: { authorization: "raw-admin-token-00000000000000000001" },
      signal: expect.any(AbortSignal),
    });
    await expect(client.listRooms()).rejects.toThrow("invalid count");
  });

  it("aborts and rejects when room discovery stalls before headers or during the body", async () => {
    vi.useFakeTimers();
    try {
      let headerSignal: AbortSignal | undefined;
      const headerFetch = vi.fn<typeof globalThis.fetch>((_input, init) => {
        headerSignal = init?.signal as AbortSignal;
        return new Promise<Response>(() => undefined);
      });
      const headerClient = new GameAdminClient(
        {
          httpUrl: "http://play:3000",
          webSocketUrl: "ws://play:3001/ws/admin/rooms",
          adminApiToken: "raw-admin-token-00000000000000000001",
          adminSocketsToken: SOCKET_TOKEN,
        },
        {
          fetch: headerFetch,
          webSocketFactory: () => new FakeSocket(),
          requestTimeoutMs: 250,
        },
      );
      const headerFailure = expect(headerClient.listRooms()).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(250);
      await headerFailure;
      expect(headerSignal?.aborted).toBe(true);

      let bodySignal: AbortSignal | undefined;
      const bodyFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
        bodySignal = init?.signal as AbortSignal;
        return {
          ok: true,
          status: 200,
          json: () => new Promise<unknown>(() => undefined),
        } as Response;
      });
      const bodyClient = new GameAdminClient(
        {
          httpUrl: "http://play:3000",
          webSocketUrl: "ws://play:3001/ws/admin/rooms",
          adminApiToken: "raw-admin-token-00000000000000000001",
          adminSocketsToken: SOCKET_TOKEN,
        },
        {
          fetch: bodyFetch,
          webSocketFactory: () => new FakeSocket(),
          requestTimeoutMs: 250,
        },
      );
      const bodyFailure = expect(bodyClient.listRooms()).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(250);
      await bodyFailure;
      expect(bodySignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
