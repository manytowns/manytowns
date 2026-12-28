import { describe, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import {
  createNpcRuntimeAdminService,
  normalizeNpcRuntimeRoomPath,
  npcRuntimeKeyForDisplayName,
} from "./npc-runtimes.ts";

describe("NPC runtime manager service", () => {
  it("derives stable plumbing keys from the human display name", () => {
    expect(npcRuntimeKeyForDisplayName("  Marché Crier  ")).toBe("marche-crier");
    expect(npcRuntimeKeyForDisplayName("Market---Crier")).toBe("market-crier");
    expect(npcRuntimeKeyForDisplayName("***")).toBeNull();
    expect(npcRuntimeKeyForDisplayName("a".repeat(120))).toBe("a".repeat(100));
  });

  it("normalizes only the exact game room prefix into a canonical registry path", () => {
    expect(normalizeNpcRuntimeRoomPath("/~/maps/town/gate.wam")).toBe("maps/town/gate.wam");
    expect(normalizeNpcRuntimeRoomPath("maps/town/gate.wam")).toBe("maps/town/gate.wam");
    expect(normalizeNpcRuntimeRoomPath("/maps/town/gate.wam")).toBeNull();
    expect(normalizeNpcRuntimeRoomPath("/~/maps/../secret.wam")).toBeNull();
    expect(normalizeNpcRuntimeRoomPath("https://example.test/maps/town/gate.wam")).toBeNull();
  });

  it("projects the character link and persisted runtime status fields", async () => {
    const rows = [
      {
        key: "wick",
        characterId: crypto.randomUUID(),
        lastError: "timeout",
        authentikSub: "sub-wick",
        supervisorSessionUuid: null,
      },
    ];
    const orderBy = vi.fn(async (..._columns: unknown[]) => rows);
    const innerJoin = vi.fn((_table: unknown, _condition: unknown) => ({ orderBy }));
    const from = vi.fn((_table: unknown) => ({ innerJoin }));
    const select = vi.fn((_columns: unknown) => ({ from }));
    const db = { select } as unknown as Db;

    const result = await createNpcRuntimeAdminService(db).listRuntimes();

    // Identity plumbing feeds the session check and then stops here; the duty
    // board is never handed an Authentik subject or session id to render.
    expect(result).toEqual(
      [{ key: "wick", characterId: rows[0]!.characterId, lastError: "timeout" }].map((row) => ({
        ...row,
        identitySessionState: "unavailable",
      })),
    );
    expect(Object.keys(select.mock.calls[0]![0] as object)).toEqual([
      "authentikSub",
      "key",
      "displayName",
      "characterId",
      "roomPath",
      "scenarioKey",
      "scheduleWindow",
      "summonStartsAt",
      "summonEndsAt",
      "summonRestoresEnabled",
      "hasAppearance",
      "stationX",
      "stationY",
      "stationFacing",
      "summonedByPlayerId",
      "summonedByDisplayName",
      "possessedByPlayerId",
      "possessedByDisplayName",
      "possessionStartedAt",
      "possessionExpiresAt",
      "possessionReason",
      "supervisorSessionUuid",
      "requireAudience",
      "speechGapSeconds",
      "startOffsetSeconds",
      "enabled",
      "state",
      "lastHeartbeatAt",
      "lastError",
      "restartCount",
      "updatedAt",
    ]);
    expect(innerJoin).toHaveBeenCalledOnce();
    expect(orderBy.mock.calls[0]).toHaveLength(2);
  });

  it("offers only one exact active room registration for each summon candidate", async () => {
    const runtimes = [
      { key: "wick", displayName: "Wick", roomPath: "/~/maps/town/gate.wam" },
      { key: "lookout", displayName: "Lookout", roomPath: "maps/town/wall.wam" },
      { key: "invalid", displayName: "Invalid", roomPath: "/maps/town/gate.wam" },
    ];
    const rooms = [
      { id: crypto.randomUUID(), path: "maps/town/gate.wam" },
      { id: crypto.randomUUID(), path: "maps/town/wall.wam" },
      { id: crypto.randomUUID(), path: "maps/town/wall.wam" },
    ];
    const runtimeOrderBy = vi.fn(async () => runtimes);
    const activeRoomWhere = vi.fn(async () => rooms);
    const select = vi
      .fn()
      .mockImplementationOnce(() => ({ from: () => ({ orderBy: runtimeOrderBy }) }))
      .mockImplementationOnce(() => ({ from: () => ({ where: activeRoomWhere }) }));
    const db = { select } as unknown as Db;

    const result = await createNpcRuntimeAdminService(db).listSummonCandidates();

    expect(result).toEqual([
      { ...runtimes[0], room: rooms[0] },
      { ...runtimes[1], room: null },
      { ...runtimes[2], room: null },
    ]);
    expect(runtimeOrderBy.mock.calls[0]).toHaveLength(2);
    expect(activeRoomWhere).toHaveBeenCalledOnce();
  });

  it("reports identity provisioning availability and refuses create when absent", async () => {
    const service = createNpcRuntimeAdminService({} as Db);

    expect(service.identityCreationAvailable).toBe(false);
    await expect(
      service.createNpc(
        {
          displayName: "Market Crier",
          roomPath: "/~/maps/millbrook.wam",
          scenarioKey: "wick-gate",
          scheduleWindow: null,
          requireAudience: true,
          speechGapSeconds: null,
          startOffsetSeconds: null,
        },
        crypto.randomUUID(),
      ),
    ).resolves.toEqual({ kind: "identity-unavailable" });
  });

  it.each([
    // [flag on the row, enabled on the row, what the new summon must record]
    ["a spent restore over a now-off-duty NPC", false, false, true],
    ["a staff-enabled NPC mid-summon", false, true, false],
  ] as const)(
    "computes the off-duty restore for %s from the duty baseline",
    async (_label, priorFlag, priorEnabled, expected) => {
      const runtimeRoomPath = "/~/maps/town/gate.wam";
      const roomId = crypto.randomUUID();
      const actorPlayerId = crypto.randomUUID();
      const select = vi
        .fn()
        .mockImplementationOnce(() => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  roomPath: runtimeRoomPath,
                  summonStartsAt: new Date("2026-08-15T10:00:00.000Z"),
                  summonEndsAt: new Date("2026-08-15T11:00:00.000Z"),
                  summonedByPlayerId: crypto.randomUUID(),
                  summonRestoresEnabled: priorFlag,
                  enabled: priorEnabled,
                  possessedByPlayerId: null,
                },
              ],
            }),
          }),
        }))
        .mockImplementationOnce(() => ({
          from: () => ({ where: () => ({ limit: async () => [{ id: roomId }] }) }),
        }))
        .mockImplementationOnce(() => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: actorPlayerId,
                  isGm: true,
                  isStaff: false,
                  currentTime: new Date("2026-08-15T16:00:00.000Z"),
                },
              ],
            }),
          }),
        }));
      const returning = vi.fn(async () => [{ key: "wick" }]);
      const where = vi.fn((_condition: unknown) => ({ returning }));
      const set = vi.fn((_values: unknown) => ({ where }));
      const update = vi.fn((_table: unknown) => ({ set }));
      const execute = vi.fn(async () => undefined);
      const tx = { execute, select, update };
      const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
        callback(tx),
      );
      const db = { transaction } as unknown as Db;

      await expect(
        createNpcRuntimeAdminService(db).summonNpc({
          key: "wick",
          expectedRuntimeRoomPath: runtimeRoomPath,
          expectedRoomId: roomId,
          stationX: 10,
          stationY: 8,
          stationFacing: "north",
          durationMinutes: 30,
          actorPlayerId,
        }),
      ).resolves.toBe("summoned");
      expect(set.mock.calls[0]![0]).toMatchObject({ summonRestoresEnabled: expected });
    },
  );

  it("atomically writes the absolute summon station, attribution, and desired enablement", async () => {
    const runtimeRoomPath = "/~/maps/town/gate.wam";
    const roomId = crypto.randomUUID();
    const actorPlayerId = crypto.randomUUID();
    const select = vi
      .fn()
      .mockImplementationOnce(() => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                roomPath: runtimeRoomPath,
                summonStartsAt: null,
                summonEndsAt: null,
                summonedByPlayerId: null,
                summonRestoresEnabled: null,
                enabled: false,
                possessedByPlayerId: null,
              },
            ],
          }),
        }),
      }))
      .mockImplementationOnce(() => ({
        from: () => ({ where: () => ({ limit: async () => [{ id: roomId }] }) }),
      }))
      .mockImplementationOnce(() => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: actorPlayerId,
                isGm: false,
                isStaff: true,
                currentTime: new Date("2026-08-15T16:00:00.000Z"),
              },
            ],
          }),
        }),
      }));
    const returning = vi.fn(async () => [{ key: "wick" }]);
    const where = vi.fn((_condition: unknown) => ({ returning }));
    const set = vi.fn((_values: unknown) => ({ where }));
    const update = vi.fn((_table: unknown) => ({ set }));
    const execute = vi.fn(async () => undefined);
    const tx = { execute, select, update };
    const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );
    const db = { transaction } as unknown as Db;

    const result = await createNpcRuntimeAdminService(db).summonNpc({
      key: "wick",
      expectedRuntimeRoomPath: runtimeRoomPath,
      expectedRoomId: roomId,
      stationX: 10,
      stationY: 8,
      stationFacing: "north",
      durationMinutes: 30,
      actorPlayerId,
    });

    expect(result).toBe("summoned");
    expect(execute).toHaveBeenCalledTimes(3);
    // scheduleWindow is deliberately absent: a summon overlays the shift, it
    // never rewrites it. Writing the schedule here is the old bug.
    expect(Object.keys(set.mock.calls[0]![0] as object).sort()).toEqual([
      "enabled",
      "lastError",
      "restartCount",
      "state",
      "stationFacing",
      "stationX",
      "stationY",
      "summonEndsAt",
      "summonRestoresEnabled",
      "summonStartsAt",
      "summonedByPlayerId",
      "updatedAt",
    ]);
    expect(set.mock.calls[0]![0]).toMatchObject({
      summonStartsAt: new Date("2026-08-15T16:00:00.000Z"),
      summonEndsAt: new Date("2026-08-15T16:30:00.000Z"),
      // The NPC was off duty, so this summon owes it an off-duty restore.
      summonRestoresEnabled: true,
      stationX: 10,
      stationY: 8,
      stationFacing: "north",
      summonedByPlayerId: actorPlayerId,
      enabled: true,
      state: "stopped",
      lastError: null,
      restartCount: 0,
    });
    expect(where).toHaveBeenCalledOnce();
  });

  it.each([
    ["original summoner", false, true, true, "summoned"],
    ["unrelated non-GM", false, true, false, "forbidden"],
    ["GM", true, false, false, "summoned"],
    ["demoted summoner", false, false, true, "actor-unavailable"],
  ] as const)(
    "lets the %s replace an active summon without bypassing attribution",
    async (_label, isGm, isStaff, isSummoner, expected) => {
      const runtimeRoomPath = "/~/maps/town/gate.wam";
      const roomId = crypto.randomUUID();
      const summonerPlayerId = crypto.randomUUID();
      const actorPlayerId = isSummoner ? summonerPlayerId : crypto.randomUUID();
      const select = vi
        .fn()
        .mockImplementationOnce(() => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  roomPath: runtimeRoomPath,
                  summonStartsAt: new Date("2026-08-15T16:00:00.500Z"),
                  summonEndsAt: new Date("2026-08-15T17:00:00.000Z"),
                  summonedByPlayerId: summonerPlayerId,
                  summonRestoresEnabled: true,
                  enabled: true,
                  possessedByPlayerId: null,
                },
              ],
            }),
          }),
        }))
        .mockImplementationOnce(() => ({
          from: () => ({ where: () => ({ limit: async () => [{ id: roomId }] }) }),
        }))
        .mockImplementationOnce(() => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: actorPlayerId,
                  isGm,
                  isStaff,
                  currentTime: new Date("2026-08-15T16:00:01.000Z"),
                },
              ],
            }),
          }),
        }));
      const returning = vi.fn(async () => [{ key: "wick" }]);
      const where = vi.fn((_condition: unknown) => ({ returning }));
      const set = vi.fn((_values: unknown) => ({ where }));
      const update = vi.fn((_table: unknown) => ({ set }));
      const execute = vi.fn(async () => undefined);
      const tx = { execute, select, update };
      const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
        callback(tx),
      );
      const db = { transaction } as unknown as Db;

      await expect(
        createNpcRuntimeAdminService(db).summonNpc({
          key: "wick",
          expectedRuntimeRoomPath: runtimeRoomPath,
          expectedRoomId: roomId,
          stationX: 10,
          stationY: 8,
          stationFacing: "north",
          durationMinutes: 30,
          actorPlayerId,
        }),
      ).resolves.toBe(expected);
      if (expected === "summoned") {
        expect(update).toHaveBeenCalledOnce();
        // The replacement inherits the pending off-duty restore: enabled=true
        // is the PRIOR summon's doing, not what the NPC was before it.
        expect(set.mock.calls[0]![0]).toMatchObject({
          summonedByPlayerId: actorPlayerId,
          summonRestoresEnabled: true,
        });
      } else {
        expect(update).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["summoner", false, true, true, "2026-08-15T16:20:00.000Z", "dismissed"],
    ["unrelated non-GM", false, true, false, "2026-08-15T16:20:00.000Z", "forbidden"],
    ["GM", true, false, false, "2026-08-15T16:20:00.000Z", "dismissed"],
    ["demoted summoner", false, false, true, "2026-08-15T16:20:00.000Z", "forbidden"],
    ["summoner at the inclusive start", false, true, true, "2026-08-15T16:00:00.000Z", "dismissed"],
  ] as const)(
    "allows the %s dismissal authority and preserves the original absolute start",
    async (_label, isGm, isStaff, isSummoner, nowIso, expected) => {
      const summonerPlayerId = crypto.randomUUID();
      const actorPlayerId = isSummoner ? summonerPlayerId : crypto.randomUUID();
      const select = vi
        .fn()
        .mockImplementationOnce(() => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  summonStartsAt: new Date("2026-08-15T16:00:00.000Z"),
                  summonEndsAt: new Date("2026-08-15T17:00:00.000Z"),
                  summonedByPlayerId: summonerPlayerId,
                  possessedByPlayerId: null,
                },
              ],
            }),
          }),
        }))
        .mockImplementationOnce(() => ({
          from: () => ({
            where: () => ({ limit: async () => [{ isGm, isStaff }] }),
          }),
        }));
      const returning = vi.fn(async () => [{ key: "wick" }]);
      const where = vi.fn((_condition: unknown) => ({ returning }));
      const set = vi.fn((_values: unknown) => ({ where }));
      const update = vi.fn((_table: unknown) => ({ set }));
      const execute = vi.fn(async () => undefined);
      const tx = { execute, select, update };
      const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
        callback(tx),
      );
      const db = { transaction } as unknown as Db;
      const now = new Date(nowIso);

      await expect(
        createNpcRuntimeAdminService(db).dismissSummon("wick", actorPlayerId, now),
      ).resolves.toBe(expected);
      if (expected === "dismissed") {
        expect(set).toHaveBeenCalledOnce();
        // Only the end moves. The start is the record of when this NPC was
        // posted and by whom, and a dismissal is not a reason to lose it.
        expect(set.mock.calls[0]![0]).toMatchObject({
          summonEndsAt: new Date(
            nowIso === "2026-08-15T16:00:00.000Z" ? "2026-08-15T16:00:00.001Z" : nowIso,
          ),
        });
        expect(set.mock.calls[0]![0]).not.toHaveProperty("summonStartsAt");
      } else {
        expect(update).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["cleared", [{ key: "wick" }], undefined],
    ["not-failed", [], [{ key: "wick" }]],
    ["not-found", [], []],
  ] as const)(
    "clearFailure reports %s and only ever touches updatedAt",
    async (expected, updated, selected) => {
      const returning = vi.fn(async () => [...updated]);
      const where = vi.fn((_condition: unknown) => ({ returning }));
      const set = vi.fn((_values: unknown) => ({ where }));
      const update = vi.fn((_table: unknown) => ({ set }));
      const limit = vi.fn(async () => [...(selected ?? [])]);
      const select = vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) }));
      const db = { update, select } as unknown as Db;

      await expect(createNpcRuntimeAdminService(db).clearFailure("wick")).resolves.toBe(expected);
      // Durable: the API writes the reset itself so a supervisor restart
      // cannot lose a clear it already confirmed to the staffer.
      expect(Object.keys(set.mock.calls[0]![0] as object).sort()).toEqual([
        "lastError",
        "restartCount",
        "state",
        "updatedAt",
      ]);
      expect(set.mock.calls[0]![0]).toMatchObject({
        state: "stopped",
        lastError: null,
        restartCount: 0,
      });
      if (expected === "cleared") {
        expect(select).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["moved", { possessedByPlayerId: null, summonEndsAt: null, state: "stopped" }],
    ["possessed", { possessedByPlayerId: "director", summonEndsAt: null, state: "stopped" }],
    [
      "summoned",
      { possessedByPlayerId: null, summonEndsAt: new Date(Date.now() + 60_000), state: "stopped" },
    ],
    ["not-stopped", { possessedByPlayerId: null, summonEndsAt: null, state: "running" }],
  ] as const)(
    "moveNpc reports %s and only writes when the ground is safe to move",
    async (expected, rowState) => {
      const runtimeRow = {
        key: "wick",
        displayName: "Wick",
        roomPath: "/~/maps/town/gate.wam",
        scenarioKey: "wick-gate",
        characterId: crypto.randomUUID(),
        authentikSub: "sub-wick",
        ...rowState,
      };
      const actorPlayerId = crypto.randomUUID();
      const select = vi
        .fn()
        .mockImplementationOnce(() => ({
          from: () => ({
            innerJoin: () => ({ where: () => ({ limit: async () => [runtimeRow] }) }),
          }),
        }))
        .mockImplementationOnce(() => ({
          from: () => ({ where: () => ({ limit: async () => [{ isGm: true }] }) }),
        }))
        // The rename dedup lookup: no other runtime holds the name.
        .mockImplementationOnce(() => ({
          from: () => ({ where: () => ({ limit: async () => [] }) }),
        }));
      const characterWhere = vi.fn(async () => undefined);
      const runtimeWhere = vi.fn(async () => undefined);
      const sets: unknown[] = [];
      const update = vi.fn(() => ({
        set: (values: unknown) => {
          sets.push(values);
          return { where: sets.length === 1 ? characterWhere : runtimeWhere };
        },
      }));
      const audits: unknown[] = [];
      const insert = vi.fn(() => ({
        values: async (value: unknown) => {
          audits.push(value);
        },
      }));
      const execute = vi.fn(async () => undefined);
      const tx = { execute, select, update, insert };
      const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
        callback(tx),
      );
      const db = { transaction } as unknown as Db;

      const result = await createNpcRuntimeAdminService(db).moveNpc({
        key: "wick",
        displayName: "Warden",
        roomPath: "/~/maps/millbrook.wam",
        scenarioKey: "market-crier",
        reason: "moving the scene",
        actorPlayerId,
      });

      expect(result.kind).toBe(expected);
      if (expected === "moved") {
        // All THREE naming surfaces move together — character (world), player
        // (console), runtime (board) — and the audit says why.
        expect(sets[0]).toMatchObject({ name: "Warden" });
        expect(sets[1]).toMatchObject({ displayName: "Warden" });
        expect(sets[2]).toMatchObject({
          displayName: "Warden",
          roomPath: "/~/maps/millbrook.wam",
          scenarioKey: "market-crier",
        });
        expect(audits[0]).toMatchObject({
          action: "npc.runtime.move",
          reason: "moving the scene",
          targetAuthentikSub: "sub-wick",
          before: { roomPath: "/~/maps/town/gate.wam" },
          after: { roomPath: "/~/maps/millbrook.wam" },
        });
      } else {
        expect(update).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
      }
    },
  );

  it("updates only desired enablement and updatedAt, preserving supervisor status fields", async () => {
    const returning = vi.fn(async (_columns: unknown) => [{ key: "wick" }]);
    const where = vi.fn((_condition: unknown) => ({ returning }));
    const set = vi.fn((_values: unknown) => ({ where }));
    const update = vi.fn((_table: unknown) => ({ set }));
    const db = { update } as unknown as Db;

    const found = await createNpcRuntimeAdminService(db).setEnabled("wick", false);

    expect(found).toBe(true);
    // summonRestoresEnabled rides along as a CASE that cancels a pending
    // off-duty restore: a human's explicit duty choice outranks the summon's
    // bookkeeping, and the CASE keeps the all-or-none group intact.
    expect(Object.keys(set.mock.calls[0]![0] as object).sort()).toEqual([
      "enabled",
      "summonRestoresEnabled",
      "updatedAt",
    ]);
    expect(set.mock.calls[0]![0]).toMatchObject({ enabled: false });
  });

  it("reports a missing runtime when desired-state update returns nothing", async () => {
    const returning = vi.fn(async (_columns: unknown) => []);
    const where = vi.fn((_condition: unknown) => ({ returning }));
    const set = vi.fn((_values: unknown) => ({ where }));
    const update = vi.fn((_table: unknown) => ({ set }));
    const db = { update } as unknown as Db;

    await expect(createNpcRuntimeAdminService(db).setEnabled("missing", true)).resolves.toBe(false);
  });

  it("adjusts only schedule configuration and updatedAt", async () => {
    const returning = vi.fn(async (_columns: unknown) => [{ key: "wick" }]);
    const where = vi.fn((_condition: unknown) => ({ returning }));
    const set = vi.fn((_values: unknown) => ({ where }));
    const update = vi.fn((_table: unknown) => ({ set }));
    const db = { update } as unknown as Db;
    const scheduleWindow = { kind: "daily" as const, startTime: "22:00", endTime: "02:00" };

    const found = await createNpcRuntimeAdminService(db).setScheduleWindow("wick", scheduleWindow);

    expect(found).toBe(true);
    expect(Object.keys(set.mock.calls[0]![0] as object).sort()).toEqual([
      "scheduleWindow",
      "updatedAt",
    ]);
    expect(set.mock.calls[0]![0]).toMatchObject({ scheduleWindow });
    expect(where).toHaveBeenCalledOnce();
  });

  it("atomically adjusts only cadence configuration and updatedAt", async () => {
    const returning = vi.fn(async (_columns: unknown) => [{ key: "wick" }]);
    const where = vi.fn((_condition: unknown) => ({ returning }));
    const set = vi.fn((_values: unknown) => ({ where }));
    const update = vi.fn((_table: unknown) => ({ set }));
    const db = { update } as unknown as Db;
    const cadence = {
      requireAudience: false,
      speechGapSeconds: 12,
      startOffsetSeconds: null,
    };

    const found = await createNpcRuntimeAdminService(db).setCadence("wick", cadence);

    expect(found).toBe(true);
    expect(Object.keys(set.mock.calls[0]![0] as object).sort()).toEqual([
      "requireAudience",
      "speechGapSeconds",
      "startOffsetSeconds",
      "updatedAt",
    ]);
    expect(set.mock.calls[0]![0]).toMatchObject(cadence);
    expect(where).toHaveBeenCalledOnce();
  });
});
