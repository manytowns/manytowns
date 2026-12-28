import type { Db } from "@manytowns/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthentikSourceConnection, AuthentikUser } from "../../authentik/admin-client.ts";
import {
  createNpcReadinessReader,
  loadNpcReadinessDb,
  type NpcReadinessDbSnapshot,
  type NpcReadinessIdentityClient,
} from "./npc-readiness-service.ts";
import { setOutsideIdentity } from "../../outside-identity.ts";
import { guildIdentity } from "../../../test/support/outside-identity.ts";

const observedAt = new Date("2026-08-17T16:00:00.000Z");
setOutsideIdentity({ ...guildIdentity, ofCharacter: ({ notes }) => notes });

const localPlayerId = "11111111-1111-4111-8111-111111111111";
const guildPlayerId = "22222222-2222-4222-8222-222222222222";

function user(pk: number, uid: string, uuid: string = crypto.randomUUID()): AuthentikUser {
  return {
    pk,
    username: `npc-${pk}`,
    name: `NPC ${pk}`,
    isActive: true,
    lastLogin: null,
    dateJoined: "2026-08-17T12:00:00.000Z",
    isSuperuser: false,
    email: "",
    uid,
    path: "users",
    type: "internal",
    uuid,
    lastUpdated: "2026-08-17T12:00:00.000Z",
  };
}

function sourceConnection(userPk: number): AuthentikSourceConnection {
  return {
    pk: userPk + 1_000,
    userPk,
    sourcePk: crypto.randomUUID(),
    sourceSlug: "guild-accounts",
    sourceName: "Guild accounts",
    sourceComponent: "ak-source-oauth",
    sourceModel: "authentik_sources_oauth.oauthsource",
    identifier: `guild:${userPk}`,
    created: "2026-08-17T12:00:00.000Z",
    lastUpdated: "2026-08-17T12:00:00.000Z",
  };
}

function snapshot(): NpcReadinessDbSnapshot {
  return {
    players: [
      {
        id: localPlayerId,
        displayName: "Local Guide",
        isNpc: true,
        authentikSub: "local-sub",
      },
      {
        id: guildPlayerId,
        displayName: "Wick",
        isNpc: true,
        authentikSub: "guild-uuid",
      },
    ],
    runtimes: [],
    outsidePlayerIds: [guildPlayerId],
    selectedPlayerIds: [localPlayerId, guildPlayerId],
    appearancePlayerIds: [localPlayerId, guildPlayerId],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("NPC readiness reader", () => {
  it("reports presence observation as unavailable when there is no probe at all", async () => {
    // No operator socket configured is the same answer as a broken one: we
    // cannot see the rooms. Defaulting to "available" here would assert an
    // observation nobody made.
    const read = createNpcReadinessReader({ loadDb: async () => snapshot() });

    await expect(read(observedAt)).resolves.toMatchObject({
      presenceObservation: "unavailable",
    });
  });

  it("reports a failing or refusing presence probe as unavailable, never as available", async () => {
    for (const observationAvailable of [
      vi.fn(async () => false),
      vi.fn(async () => {
        throw new Error("admin socket refused");
      }),
    ]) {
      const read = createNpcReadinessReader({
        loadDb: async () => snapshot(),
        presence: { observationAvailable } as { observationAvailable: () => Promise<boolean> },
      });
      await expect(read(observedAt)).resolves.toMatchObject({
        presenceObservation: "unavailable",
      });
      expect(observationAvailable).toHaveBeenCalledOnce();
    }

    const healthy = createNpcReadinessReader({
      loadDb: async () => snapshot(),
      presence: { observationAvailable: async () => true },
    });
    await expect(healthy(observedAt)).resolves.toMatchObject({
      presenceObservation: "available",
    });
  });

  it("matches Authentik users by UID or UUID and maps source connections by user PK", async () => {
    const localUser = user(10, "local-sub");
    const guildUser = user(20, "different-uid", "guild-uuid");
    const authentik: NpcReadinessIdentityClient = {
      listUsers: vi.fn(async () => [localUser, guildUser]),
      listSourceConnections: vi.fn(async () => [sourceConnection(guildUser.pk)]),
    };
    const read = createNpcReadinessReader({ loadDb: async () => snapshot(), authentik });

    const result = await read(observedAt);

    expect(result.identityInventory).toBe("available");
    expect(result.findings.map((finding) => finding.code)).toEqual([
      "human-account-marked-npc",
      "no-runtime",
      "no-runtime",
    ]);
  });

  it("caches successful identity inventory until the injected TTL expires", async () => {
    let currentTime = 1_000;
    const listUsers = vi.fn(async () => [user(10, "local-sub")]);
    const listSourceConnections = vi.fn(async () => [] as AuthentikSourceConnection[]);
    const read = createNpcReadinessReader({
      loadDb: async () => snapshot(),
      authentik: { listUsers, listSourceConnections },
      now: () => currentTime,
      identityTtlMs: 100,
    });

    await read(observedAt);
    currentTime = 1_099;
    await read(observedAt);
    expect(listUsers).toHaveBeenCalledOnce();
    expect(listSourceConnections).toHaveBeenCalledOnce();

    currentTime = 1_100;
    await read(observedAt);
    expect(listUsers).toHaveBeenCalledTimes(2);
    expect(listSourceConnections).toHaveBeenCalledTimes(2);
  });

  it("can invalidate identity inventory after this service provisions an account", async () => {
    const listUsers = vi.fn(async () => [user(10, "local-sub")]);
    const listSourceConnections = vi.fn(async () => [] as AuthentikSourceConnection[]);
    const read = createNpcReadinessReader({
      loadDb: async () => snapshot(),
      authentik: { listUsers, listSourceConnections },
    });

    await read(observedAt);
    await read(observedAt);
    expect(listUsers).toHaveBeenCalledOnce();

    read.invalidateIdentity();
    await read(observedAt);
    expect(listUsers).toHaveBeenCalledTimes(2);
    expect(listSourceConnections).toHaveBeenCalledTimes(2);
  });

  it("does not join or recache an older identity load after invalidation", async () => {
    let releaseOlder: (() => void) | undefined;
    const olderGate = new Promise<void>((resolve) => {
      releaseOlder = resolve;
    });
    const listUsers = vi
      .fn<NpcReadinessIdentityClient["listUsers"]>()
      .mockImplementationOnce(async () => {
        await olderGate;
        return [];
      })
      .mockImplementationOnce(async () => [user(20, "different-uid", "guild-uuid")]);
    const listSourceConnections = vi.fn(async () => [sourceConnection(20)]);
    const read = createNpcReadinessReader({
      loadDb: async () => snapshot(),
      authentik: { listUsers, listSourceConnections },
    });

    const olderRead = read(observedAt);
    expect(listUsers).toHaveBeenCalledOnce();
    read.invalidateIdentity();

    const freshRead = await read(observedAt);
    expect(listUsers).toHaveBeenCalledTimes(2);
    expect(freshRead.findings.some((finding) => finding.code === "human-account-marked-npc")).toBe(
      true,
    );

    releaseOlder?.();
    await olderRead;
    const cachedFreshRead = await read(observedAt);
    expect(listUsers).toHaveBeenCalledTimes(2);
    expect(
      cachedFreshRead.findings.some((finding) => finding.code === "human-account-marked-npc"),
    ).toBe(true);
  });

  it("caches identity failures for the same TTL, then retries", async () => {
    let currentTime = 2_000;
    let unavailable = true;
    const listUsers = vi.fn(async () => {
      if (unavailable) throw new Error("offline");
      return [user(20, "different-uid", "guild-uuid")];
    });
    const listSourceConnections = vi.fn(async () => [sourceConnection(20)]);
    const read = createNpcReadinessReader({
      loadDb: async () => snapshot(),
      authentik: { listUsers, listSourceConnections },
      now: () => currentTime,
      identityTtlMs: 100,
    });

    await expect(read(observedAt)).resolves.toMatchObject({ identityInventory: "unknown" });
    unavailable = false;
    currentTime = 2_099;
    await expect(read(observedAt)).resolves.toMatchObject({ identityInventory: "unknown" });
    expect(listUsers).toHaveBeenCalledOnce();

    currentTime = 2_100;
    const recovered = await read(observedAt);
    expect(recovered.identityInventory).toBe("available");
    expect(recovered.findings.some((finding) => finding.code === "human-account-marked-npc")).toBe(
      true,
    );
    expect(listUsers).toHaveBeenCalledTimes(2);
  });

  it("collapses concurrent identity cache misses", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listUsers = vi.fn(async () => {
      await gate;
      return [user(10, "local-sub")];
    });
    const listSourceConnections = vi.fn(async () => {
      await gate;
      return [] as AuthentikSourceConnection[];
    });
    const read = createNpcReadinessReader({
      loadDb: async () => snapshot(),
      authentik: { listUsers, listSourceConnections },
    });

    const first = read(observedAt);
    const second = read(observedAt);
    expect(listUsers).toHaveBeenCalledOnce();
    expect(listSourceConnections).toHaveBeenCalledOnce();
    release?.();
    await Promise.all([first, second]);
  });

  it("bounds a hanging identity inventory, aborts it, and returns unknown", async () => {
    vi.useFakeTimers();
    let usersSignal: AbortSignal | undefined;
    let connectionsSignal: AbortSignal | undefined;
    const listUsers = vi.fn((signal?: AbortSignal) => {
      usersSignal = signal;
      return new Promise<AuthentikUser[]>(() => undefined);
    });
    const listSourceConnections = vi.fn((options?: { signal?: AbortSignal }) => {
      connectionsSignal = options?.signal;
      return new Promise<AuthentikSourceConnection[]>(() => undefined);
    });
    const read = createNpcReadinessReader({
      loadDb: async () => snapshot(),
      authentik: { listUsers, listSourceConnections },
      identityTimeoutMs: 25,
    });

    const resultPromise = read(observedAt);
    await vi.advanceTimersByTimeAsync(25);

    await expect(resultPromise).resolves.toEqual({
      identityInventory: "unknown",
      // No probe was supplied, so occupancy is equally unobservable here.
      presenceObservation: "unavailable",
      findings: expect.arrayContaining([
        expect.objectContaining({ code: "no-runtime", severity: "info" }),
      ]),
    });
    expect(usersSignal?.aborted).toBe(true);
    expect(connectionsSignal?.aborted).toBe(true);
  });
});

describe("NPC readiness DB projection", () => {
  it("reads only NPC players, runtime status, and Guild-backed character ownership", async () => {
    const players = [
      {
        id: localPlayerId,
        displayName: "Local Guide",
        isNpc: true,
        authentikSub: "local-sub",
      },
    ];
    const runtimes = [{ key: "local-guide", playerId: localPlayerId }];
    const characters = [
      { playerId: localPlayerId, notes: "guild 1" },
      { playerId: localPlayerId, notes: "guild 2" },
      { playerId: "not-from-the-guild", notes: null },
    ];
    const selections = [{ playerId: localPlayerId }];
    const appearances = [{ playerId: localPlayerId }];
    const playerOrderBy = vi.fn(async () => players);
    const runtimeOrderBy = vi.fn(async () => runtimes);
    const select = vi
      .fn()
      .mockImplementationOnce(() => ({
        from: () => ({ where: () => ({ orderBy: playerOrderBy }) }),
      }))
      // The two door requirements: a character selection and an appearance.
      .mockImplementationOnce(() => ({ from: async () => selections }))
      .mockImplementationOnce(() => ({ from: () => ({ innerJoin: async () => appearances }) }))
      .mockImplementationOnce(() => ({ from: () => ({ orderBy: runtimeOrderBy }) }));
    const query = { characters: { findMany: async () => characters } };

    const result = await loadNpcReadinessDb({ select, query } as unknown as Db);

    expect(result).toEqual({
      players,
      runtimes,
      outsidePlayerIds: [localPlayerId],
      selectedPlayerIds: [localPlayerId],
      appearancePlayerIds: [localPlayerId],
    });
    expect(Object.keys(select.mock.calls[0]![0] as object)).toEqual([
      "id",
      "displayName",
      "isNpc",
      "authentikSub",
    ]);
    expect(Object.keys(select.mock.calls[3]![0] as object)).toEqual([
      "key",
      "displayName",
      "playerId",
      "enabled",
      "summonWindow",
      "summonRestoresEnabled",
      "scheduleWindow",
      "state",
      "lastHeartbeatAt",
      "lastError",
      "restartCount",
    ]);
  });
});
