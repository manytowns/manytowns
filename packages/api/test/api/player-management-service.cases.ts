import { describe, expect, it, vi } from "vitest";
import { and, eq, or, schema, sql, type Db } from "@manytowns/db";
import {
  AuthentikAdminError,
  type AuthentikAdminClient,
  type AuthentikSession,
  type AuthentikSourceConnection,
  type AuthentikUser,
  type AuthentikUserPatch,
} from "../../src/authentik/admin-client.ts";
import { lookGuide, lookGuides } from "../support/test-town.ts";
import type { PlayerLivePresence } from "../../src/player-management/live-presence.ts";
import {
  changeStaffCharacterAppearance,
  STAFF_APPEARANCE_AUDIT_ACTION,
} from "../../src/player-management/appearance.ts";
import { createPlayerManagementService } from "../../src/player-management/service.ts";
import {
  PlotClaimLifecycleError,
  type PrepareWorldPlotClaimRelease,
} from "../../src/plot-claim-lifecycle.ts";
import {
  authentikPlayerKey,
  PLAYER_NPC_CONFIRMATION,
  platformPlayerKey,
} from "../../src/player-management/types.ts";
import {
  findOrCreatePlayer,
  findOrCreatePlayerByIdentifier,
  IdentityReconciliationError,
} from "../../src/identity.ts";
import { db } from "../support/api-harness.ts";

const ROOM_URL = "https://play.example.test/_/global/player-management.wam";
const AUTHENTIK_DATE = "2026-07-22T12:00:00.000Z";

type PlayerRow = typeof schema.players.$inferSelect;

async function players(label: string) {
  const nonce = crypto.randomUUID();
  const [actor, target, ordinary] = await db
    .insert(schema.players)
    .values([
      {
        authentikSub: `${label}-actor-${nonce}`,
        email: `${label}-actor-${nonce}@example.test`,
        displayName: `${label} Actor`,
        isStaff: true,
        isGm: true,
      },
      {
        authentikSub: `${label}-target-${nonce}`,
        email: `${label}-target-${nonce}@example.test`,
        displayName: `${label} Target`,
      },
      {
        authentikSub: `${label}-ordinary-${nonce}`,
        email: `${label}-ordinary-${nonce}@example.test`,
        displayName: `${label} Ordinary`,
      },
    ])
    .returning();
  return { actor: actor!, target: target!, ordinary: ordinary! };
}

function authentikUser(
  player: PlayerRow | null,
  overrides: Partial<AuthentikUser> & Pick<AuthentikUser, "pk">,
): AuthentikUser {
  const { pk, ...rest } = overrides;
  const suffix = `${pk}-${crypto.randomUUID()}`;
  return {
    pk,
    username: player?.email ?? `authentik-${suffix}`,
    name: player?.displayName ?? `Authentik ${overrides.pk}`,
    isActive: true,
    lastLogin: null,
    dateJoined: AUTHENTIK_DATE,
    isSuperuser: false,
    email: player?.email ?? `authentik-${suffix}@example.test`,
    uid: player?.authentikSub ?? `authentik-sub-${suffix}`,
    path: "users",
    type: "external",
    uuid: crypto.randomUUID(),
    lastUpdated: AUTHENTIK_DATE,
    ...rest,
  };
}

function sourceConnection(
  userPk: number,
  pk: number,
  identifier: string,
): AuthentikSourceConnection {
  return {
    pk,
    userPk,
    sourcePk: crypto.randomUUID(),
    sourceSlug: "manytowns-mt-db",
    sourceName: "Example Sign-in",
    sourceComponent: "ak-source-oauth",
    sourceModel: "authentik_sources_oauth.oauthsource",
    identifier,
    created: AUTHENTIK_DATE,
    lastUpdated: AUTHENTIK_DATE,
  };
}

function authentikHarness(options: {
  users: AuthentikUser[];
  connections?: AuthentikSourceConnection[];
  sessions?: AuthentikSession[];
  failPatchUserPk?: number;
  afterDeleteUser?: (userPk: number) => Promise<void>;
}) {
  let users = options.users.map((user) => ({ ...user }));
  let connections = (options.connections ?? []).map((connection) => ({ ...connection }));
  let sessions = (options.sessions ?? []).map((session) => ({ ...session }));
  const mutations: Array<
    | { kind: "createUser"; username: string; email: string; name: string }
    | { kind: "patchUser"; pk: number; patch: AuthentikUserPatch }
    | { kind: "deleteUser"; pk: number }
    | { kind: "deleteSourceConnection"; pk: number }
    | { kind: "revokeUserSessions"; pk: number }
  > = [];
  const client: AuthentikAdminClient = {
    listUsers: vi.fn(async () => users.map((user) => ({ ...user }))),
    createUser: vi.fn(async (input) => {
      mutations.push({ kind: "createUser", ...input });
      const created: AuthentikUser = {
        pk: Math.max(0, ...users.map((user) => user.pk)) + 1,
        username: input.username,
        name: input.name,
        isActive: true,
        lastLogin: null,
        dateJoined: AUTHENTIK_DATE,
        isSuperuser: false,
        email: input.email,
        uid: `created-${crypto.randomUUID()}`,
        path: "users/staff",
        type: "internal",
        uuid: crypto.randomUUID(),
        lastUpdated: AUTHENTIK_DATE,
      };
      users.push(created);
      return { ...created };
    }),
    createNpcIdentity: vi.fn(async () => {
      throw new Error("NPC identity creation is outside this player-management harness.");
    }),
    getUser: vi.fn(async (userPk) => {
      const user = users.find((candidate) => candidate.pk === userPk);
      if (!user) throw new AuthentikAdminError("get user", "User not found.", 404);
      return { ...user };
    }),
    listSourceConnections: vi.fn(async (request = {}) =>
      connections
        .filter(
          (connection) => request.userPk === undefined || connection.userPk === request.userPk,
        )
        .map((connection) => ({ ...connection })),
    ),
    listSessions: vi.fn(async (userPk) =>
      sessions.filter((session) => session.userPk === userPk).map((session) => ({ ...session })),
    ),
    listAllSessions: vi.fn(async () => sessions.map((session) => ({ ...session }))),
    getSession: vi.fn(async (sessionUuid) => {
      const session = sessions.find((candidate) => candidate.uuid === sessionUuid);
      if (!session) {
        throw new AuthentikAdminError("read session", "No such session.", 404);
      }
      return { ...session };
    }),
    markNewManagedNpc: vi.fn(async (userPk) => {
      const user = users.find((candidate) => candidate.pk === userPk);
      if (!user) {
        throw new AuthentikAdminError("mark managed NPC", "No such user.", 404);
      }
      user.managedNpcMarker = "present";
      return { ...user };
    }),
    patchUser: vi.fn(async (userPk, patch) => {
      mutations.push({ kind: "patchUser", pk: userPk, patch: { ...patch } });
      if (options.failPatchUserPk === userPk) {
        throw new AuthentikAdminError("patch user", "Injected patch failure.", 500);
      }
      const index = users.findIndex((candidate) => candidate.pk === userPk);
      if (index < 0) throw new AuthentikAdminError("patch user", "User not found.", 404);
      const current = users[index]!;
      const updated = {
        ...current,
        ...(patch.email === undefined ? {} : { email: patch.email }),
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.isActive === undefined ? {} : { isActive: patch.isActive }),
        lastUpdated: AUTHENTIK_DATE,
      };
      users[index] = updated;
      return { ...updated };
    }),
    deleteUser: vi.fn(async (userPk) => {
      mutations.push({ kind: "deleteUser", pk: userPk });
      users = users.filter((candidate) => candidate.pk !== userPk);
      await options.afterDeleteUser?.(userPk);
    }),
    deleteSourceConnection: vi.fn(async (connectionPk) => {
      mutations.push({ kind: "deleteSourceConnection", pk: connectionPk });
      connections = connections.filter((candidate) => candidate.pk !== connectionPk);
    }),
    revokeUserSessions: vi.fn(async (userPk) => {
      mutations.push({ kind: "revokeUserSessions", pk: userPk });
      const deleted = sessions.filter((session) => session.userPk === userPk).length;
      sessions = sessions.filter((session) => session.userPk !== userPk);
      return deleted;
    }),
  };
  return {
    client,
    mutations,
    users: () => users,
    connections: () => connections,
    sessions: () => sessions,
  };
}

function completeAuthentikHarness(...players: PlayerRow[]) {
  return authentikHarness({
    users: players.map((player, index) => authentikUser(player, { pk: 30_001 + index })),
  });
}

const emptyWorldPlotRelease: PrepareWorldPlotClaimRelease = async () => async (_tx, input) => ({
  released: [],
  releasedAt: input.now ?? new Date(),
  furniturePolicy: "preserve",
});

function serviceOptions() {
  return {
    db,
    lookGuide,
    prepareWorldPlotClaims: emptyWorldPlotRelease,
  } as const;
}

function failTransactionAfterCallback(transactionNumber: number): Db {
  let observedTransactions = 0;
  return new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        observedTransactions += 1;
        if (observedTransactions !== transactionNumber) {
          return target.transaction(callback, config);
        }
        return target.transaction(async (tx) => {
          await callback(tx);
          throw new Error("injected_commit_failure_after_callback");
        }, config);
      };
    },
  }) as Db;
}

function commitTransactionThenFail(transactionNumber: number): Db {
  let observedTransactions = 0;
  return new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        const currentTransaction = ++observedTransactions;
        const result = await target.transaction(callback, config);
        if (currentTransaction === transactionNumber) {
          throw new Error("injected_commit_acknowledgement_lost");
        }
        return result;
      };
    },
  }) as Db;
}

function commitTransactionThenFailWithAuditLookupMiss(transactionNumber: number): Db {
  let observedTransactions = 0;
  let hideNextAuditLookup = false;
  const auditQuery = new Proxy(db.query.playerAdminAudit, {
    get(target, property) {
      if (property !== "findFirst") return Reflect.get(target, property, target);
      return (...args: Parameters<typeof target.findFirst>) => {
        if (hideNextAuditLookup) {
          hideNextAuditLookup = false;
          return Promise.resolve(undefined);
        }
        return Reflect.apply(target.findFirst, target, args);
      };
    },
  });
  const query = new Proxy(db.query, {
    get(target, property) {
      if (property === "playerAdminAudit") return auditQuery;
      return Reflect.get(target, property, target);
    },
  });
  return new Proxy(db, {
    get(target, property) {
      if (property === "query") return query;
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        const currentTransaction = ++observedTransactions;
        const result = await target.transaction(callback, config);
        if (currentTransaction === transactionNumber) {
          hideNextAuditLookup = true;
          throw new Error("injected_commit_acknowledgement_lost_with_audit_lookup_miss");
        }
        return result;
      };
    },
  }) as Db;
}

function pauseTransactionBeforeCallback(transactionNumber: number): {
  db: Db;
  entered: Promise<void>;
  release: () => void;
} {
  let observedTransactions = 0;
  let markEntered!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pausedDb = new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        observedTransactions += 1;
        if (observedTransactions === transactionNumber) {
          markEntered();
          await released;
        }
        return target.transaction(callback, config);
      };
    },
  }) as Db;
  return { db: pausedDb, entered, release };
}

function pauseTransactionAfterCommit(transactionNumber: number): {
  db: Db;
  committed: Promise<void>;
  release: () => void;
} {
  let observedTransactions = 0;
  let markCommitted!: () => void;
  let release!: () => void;
  const committed = new Promise<void>((resolve) => {
    markCommitted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pausedDb = new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        const currentTransaction = ++observedTransactions;
        const result = await target.transaction(callback, config);
        if (currentTransaction === transactionNumber) {
          markCommitted();
          await released;
        }
        return result;
      };
    },
  }) as Db;
  return { db: pausedDb, committed, release };
}

function pauseTransactionAfterCallback(transactionNumber: number): {
  db: Db;
  callbackCompleted: Promise<void>;
  release: () => void;
} {
  let observedTransactions = 0;
  let markCallbackCompleted!: () => void;
  let release!: () => void;
  const callbackCompleted = new Promise<void>((resolve) => {
    markCallbackCompleted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pausedDb = new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        const currentTransaction = ++observedTransactions;
        return target.transaction(async (tx) => {
          const result = await callback(tx);
          if (currentTransaction === transactionNumber) {
            markCallbackCompleted();
            await released;
          }
          return result;
        }, config);
      };
    },
  }) as Db;
  return { db: pausedDb, callbackCompleted, release };
}

function pauseTransactionInsideDatabase(transactionNumber: number): {
  db: Db;
  callbackEntered: Promise<number>;
  release: () => void;
} {
  let observedTransactions = 0;
  let markCallbackEntered!: (backendPid: number) => void;
  let markCallbackFailed!: (error: unknown) => void;
  let release!: () => void;
  const callbackEntered = new Promise<number>((resolve, reject) => {
    markCallbackEntered = resolve;
    markCallbackFailed = reject;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pausedDb = new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        const currentTransaction = ++observedTransactions;
        if (currentTransaction !== transactionNumber) {
          return target.transaction(callback, config);
        }
        try {
          return await target.transaction(async (tx) => {
            const result = await tx.execute<{ backendPid: number }>(sql`
              SELECT pg_backend_pid() AS "backendPid"
            `);
            const selectedBackendPid = result.rows[0]?.backendPid;
            if (
              typeof selectedBackendPid !== "number" ||
              !Number.isSafeInteger(selectedBackendPid) ||
              selectedBackendPid <= 0
            ) {
              throw new Error("test_transaction_backend_pid_unavailable");
            }
            markCallbackEntered(selectedBackendPid);
            await released;
            return callback(tx);
          }, config);
        } catch (error) {
          markCallbackFailed(error);
          throw error;
        }
      };
    },
  }) as Db;
  return { db: pausedDb, callbackEntered, release };
}

// A competing transaction can take longer than one second to reach PostgreSQL
// while the complete workspace test matrix is saturating the runner. Give it a
// bounded observation window while retaining the exact blocked-lock assertion.
const LOCK_WAIT_POLL_INTERVAL_MS = 20;
const LOCK_WAIT_TIMEOUT_MS = 10_000;
const LOCK_POLL_TEST_TIMEOUT_MS = 30_000;

async function waitForMutationPhase<T>(
  phase: Promise<T>,
  mutation: Promise<unknown>,
  phaseName: string,
  deadline: number,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      phase.then((value) => ({ kind: "phase" as const, value })),
      mutation.then(
        () => ({ kind: "mutation-settled" as const }),
        (error: unknown) => ({ kind: "mutation-rejected" as const, error }),
      ),
      new Promise<{ kind: "timeout" }>((resolve) => {
        timeout = setTimeout(
          () => resolve({ kind: "timeout" }),
          Math.max(0, deadline - Date.now()),
        );
      }),
    ]);
    if (outcome.kind === "phase") return outcome.value;
    if (outcome.kind === "mutation-rejected") throw outcome.error;
    throw new Error(
      outcome.kind === "mutation-settled"
        ? `${phaseName}_mutation_settled_before_phase`
        : `${phaseName}_timed_out`,
    );
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function waitForBlockedTransactionLock(): Promise<boolean> {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  for (;;) {
    const result = await db.execute<{ waiting: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_locks AS locks
        JOIN pg_stat_activity AS activity
          ON activity.pid = locks.pid
        WHERE locks.locktype = 'transactionid'
          AND NOT locks.granted
          AND activity.datname = current_database()
      ) AS waiting
    `);
    if (result.rows[0]?.waiting) return true;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(LOCK_WAIT_POLL_INTERVAL_MS, remainingMs)),
    );
  }
}

async function waitForBlockedTransactionLockByBackend(
  backendPid: number,
  deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS,
): Promise<boolean> {
  for (;;) {
    const result = await db.execute<{ waiting: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_locks AS locks
        WHERE locks.pid = ${backendPid}
          AND locks.locktype = 'transactionid'
          AND NOT locks.granted
      ) AS waiting
    `);
    if (result.rows[0]?.waiting) return true;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(LOCK_WAIT_POLL_INTERVAL_MS, remainingMs)),
    );
  }
}

function expectSingleCorrelatedAuditPair(
  rows: Array<{ correlationId: string | null; outcome: string }>,
): void {
  expect(rows.map((row) => row.outcome).sort()).toEqual(["requested", "succeeded"]);
  const correlationIds = new Set(rows.map((row) => row.correlationId));
  expect(correlationIds.size).toBe(1);
  expect([...correlationIds][0]).toEqual(expect.any(String));
}

async function expectStillPending(promise: Promise<unknown>): Promise<void> {
  const state = await Promise.race([
    promise.then(() => "settled"),
    new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 100)),
  ]);
  expect(state).toBe("pending");
}

export function registerPlayerManagementServiceCases() {
  describe("player management platform and identity mutations", () => {
    it("updates permissions atomically while blocking unauthorized, self, and pinned-admin demotions", async () => {
      const { actor, target, ordinary } = await players("permissions");
      const authentik = completeAuthentikHarness(actor, target, ordinary);
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
        platformAdminEmails: [target.email.toUpperCase()],
      });
      const targetKey = platformPlayerKey(target.id);

      await expect(
        service.updatePermissions({
          playerId: actor.id,
          targetKey,
          isStaff: true,
          isGm: true,
          isNpc: false,
          expectedUpdatedAt: target.updatedAt.toISOString(),
          reason: "Promote for event operations",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: true });

      await expect(
        service.updatePermissions({
          playerId: actor.id,
          targetKey: platformPlayerKey(actor.id),
          isStaff: true,
          isGm: false,
          isNpc: false,
          expectedUpdatedAt: actor.updatedAt.toISOString(),
          reason: "Self demotion attempt",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: false, statusCode: 403, title: "Self-demotion blocked" });
      await expect(
        service.updatePermissions({
          playerId: actor.id,
          targetKey,
          isStaff: false,
          isGm: false,
          isNpc: false,
          expectedUpdatedAt: target.updatedAt.toISOString(),
          reason: "Pinned demotion attempt",
          confirm: "",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 403,
        title: "Environment-pinned admin",
      });
      await expect(
        service.updatePermissions({
          playerId: ordinary.id,
          targetKey,
          isStaff: false,
          isGm: false,
          isNpc: false,
          expectedUpdatedAt: target.updatedAt.toISOString(),
          reason: "Unauthorized demotion attempt",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: false, statusCode: 403, title: "GM required" });

      const persisted = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(persisted).toMatchObject({ isStaff: true, isGm: true, isNpc: false });
      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "player.permissions.update"),
        ),
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorPlayerId: actor.id,
        outcome: "succeeded",
        before: { isStaff: false, isGm: false, isNpc: false },
        after: { isStaff: true, isGm: true, isNpc: false },
        reason: "Promote for event operations",
      });
    });

    it(
      "waits on the target player before locking a character for a staff appearance change",
      async () => {
        const { actor, target } = await players("appearance-lock-order");
        const [character] = await db
          .insert(schema.characters)
          .values({ playerId: target.id, name: "Appearance lock order" })
          .returning();
        let markPlayerLocked!: () => void;
        let releasePlayer!: () => void;
        const playerLocked = new Promise<void>((resolve) => {
          markPlayerLocked = resolve;
        });
        const playerReleased = new Promise<void>((resolve) => {
          releasePlayer = resolve;
        });
        const playerLock = db.transaction(async (tx) => {
          await tx
            .select({ id: schema.players.id })
            .from(schema.players)
            .where(eq(schema.players.id, target.id))
            .for("update");
          markPlayerLocked();
          await playerReleased;
        });
        await playerLocked;

        const mutation = changeStaffCharacterAppearance(db, {
          actorPlayerId: actor.id,
          characterId: character!.id,
          expectedTargetPlayerId: target.id,
          reason: "Verify the shared player-first lock order",
          change: { kind: "reset" },
        });
        try {
          expect(await waitForBlockedTransactionLock()).toBe(true);
          await expect(
            db.transaction(async (tx) => {
              const rows = await tx
                .select({ id: schema.characters.id })
                .from(schema.characters)
                .where(eq(schema.characters.id, character!.id))
                .for("update", { noWait: true });
              return rows[0]?.id;
            }),
          ).resolves.toBe(character!.id);
        } finally {
          releasePlayer();
          await playerLock;
        }
        await expect(mutation).resolves.toMatchObject({ ok: true });
      },
      LOCK_POLL_TEST_TIMEOUT_MS,
    );

    it("relaunches an NPC whose look staff change, and nobody else's", async () => {
      const { actor, target, ordinary } = await players("appearance-npc");
      const before = new Date("2026-08-15T11:00:00.000Z");
      const seed = async (playerId: string, key: string) => {
        await db.update(schema.players).set({ isNpc: true }).where(eq(schema.players.id, playerId));
        const [character] = await db
          .insert(schema.characters)
          .values({ playerId, name: key })
          .returning();
        await db.insert(schema.npcRuntimes).values({
          key,
          displayName: key,
          playerId,
          characterId: character!.id,
          roomPath: "/~/maps/millbrook.wam",
          scenarioKey: "wick",
          createdAt: before,
          updatedAt: before,
        });
        return character!.id;
      };
      const characterId = await seed(target.id, "look-changed");
      await seed(ordinary.id, "look-kept");

      await expect(
        changeStaffCharacterAppearance(db, {
          actorPlayerId: actor.id,
          characterId,
          expectedTargetPlayerId: target.id,
          reason: "Give the crier a look of their own",
          change: { kind: "reset" },
        }),
      ).resolves.toMatchObject({ ok: true });
      const updatedAt = async (key: string) =>
        (await db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) }))!
          .updatedAt;
      expect((await updatedAt("look-changed")).getTime()).toBeGreaterThan(before.getTime());
      expect(await updatedAt("look-kept")).toEqual(before);
    });

    it("resets appearance to the canonical default with GM reason and atomic audit", async () => {
      const { actor, target, ordinary } = await players("appearance-reset");
      const [character] = await db
        .insert(schema.characters)
        .values({ playerId: target.id, name: "Reset target" })
        .returning();
      lookGuides.set(character!.id, {
        bodyBase: "zombie",
        defaultTint: "pale_green",
        allowedTints: ["pale_green", "olive"],
        paletteClass: "reset-palette",
        markerBody: "undead_ribs",
      });
      const initialUpdatedAt = new Date("2026-08-15T14:00:00.000Z");
      await db.insert(schema.characterAppearance).values({
        characterId: character!.id,
        bodyBase: "human",
        bodyType: "female",
        skinTint: "black",
        layers: { hair: { stem: "hair_afro", color: "black" } },
        paletteClass: "custom",
        matchesPhysrep: false,
        markerBody: "undead",
        updatedAt: initialUpdatedAt,
      });
      const mutationAt = new Date("2026-08-15T15:00:00.000Z");
      const service = createPlayerManagementService({
        ...serviceOptions(),
        now: () => mutationAt,
      });
      const input = {
        targetKey: platformPlayerKey(target.id),
        characterId: character!.id,
        reason: "Remove an abusive appearance combination",
      };
      const before = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character!.id),
      });

      await expect(
        service.resetCharacterAppearance({ ...input, playerId: ordinary.id }),
      ).resolves.toMatchObject({ ok: false, statusCode: 403, title: "GM required" });
      await expect(
        service.resetCharacterAppearance({ ...input, playerId: actor.id, reason: "   " }),
      ).resolves.toMatchObject({ ok: false, statusCode: 400, title: "Reason required" });
      expect(
        await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, character!.id),
        }),
      ).toEqual(before);
      await expect(
        db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, target.id),
            eq(schema.playerAdminAudit.action, STAFF_APPEARANCE_AUDIT_ACTION),
          ),
        }),
      ).resolves.toHaveLength(0);

      await expect(
        service.resetCharacterAppearance({ ...input, playerId: actor.id }),
      ).resolves.toMatchObject({ ok: true, notice: "Appearance reset to default." });
      const reset = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character!.id),
      });
      expect(reset).toMatchObject({
        bodyBase: "zombie",
        bodyType: "male",
        skinTint: "pale_green",
        layers: {},
        paletteClass: "reset-palette",
        matchesPhysrep: true,
        markerBody: null,
        updatedAt: mutationAt,
      });
      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, STAFF_APPEARANCE_AUDIT_ACTION),
        ),
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorPlayerId: actor.id,
        targetAuthentikSub: target.authentikSub,
        outcome: "succeeded",
        reason: input.reason,
        before: {
          characterId: character!.id,
          changeKind: "reset",
          appearanceUpdatedAt: initialUpdatedAt.toISOString(),
        },
        after: {
          characterId: character!.id,
          changeKind: "reset",
          appearanceUpdatedAt: mutationAt.toISOString(),
        },
      });

      const queuedMutationTimes = [
        new Date("2026-08-15T16:00:00.000Z"),
        new Date("2026-08-15T13:00:00.000Z"),
      ];
      const concurrentResults = await Promise.all([
        changeStaffCharacterAppearance(db, {
          actorPlayerId: actor.id,
          characterId: character!.id,
          expectedTargetPlayerId: target.id,
          reason: "Concurrent reset A",
          change: { kind: "reset" },
          now: () => queuedMutationTimes.shift()!,
        }),
        changeStaffCharacterAppearance(db, {
          actorPlayerId: actor.id,
          characterId: character!.id,
          expectedTargetPlayerId: target.id,
          reason: "Concurrent reset B",
          change: { kind: "reset" },
          now: () => queuedMutationTimes.shift()!,
        }),
      ]);
      expect(concurrentResults).toEqual([
        expect.objectContaining({ ok: true }),
        expect.objectContaining({ ok: true }),
      ]);
      expect(queuedMutationTimes).toHaveLength(0);
      const concurrentReset = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character!.id),
      });
      expect(concurrentReset!.updatedAt.toISOString()).toBe("2026-08-15T16:00:00.001Z");
      const orderedAudits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, STAFF_APPEARANCE_AUDIT_ACTION),
        ),
        orderBy: (row, { desc }) => [desc(row.createdAt), desc(row.id)],
      });
      expect(orderedAudits).toHaveLength(3);
      const currentAudit = orderedAudits.find(
        (audit) =>
          (audit.after as { appearanceUpdatedAt?: string } | null)?.appearanceUpdatedAt ===
          concurrentReset!.updatedAt.toISOString(),
      );
      expect(currentAudit).toMatchObject({
        createdAt: new Date("2026-08-15T13:00:00.000Z"),
        after: { appearanceUpdatedAt: concurrentReset!.updatedAt.toISOString() },
      });
    });

    it("governs system actor status with confirmation, history context, and audit", async () => {
      const { actor, target, ordinary } = await players("npc-permissions");
      let mutationAt = new Date(target.updatedAt.getTime() + 60_000);
      const service = createPlayerManagementService({
        ...serviceOptions(),
        now: () => mutationAt,
      });
      const targetKey = platformPlayerKey(target.id);
      const olderReportAt = new Date(target.createdAt.getTime() + 1_000);
      const latestReportAt = new Date(target.createdAt.getTime() + 2_000);
      await db.insert(schema.conductReports).values([
        {
          reporterPlayerId: ordinary.id,
          subjectPlayerId: target.id,
          category: "harassment",
          body: "Earlier report used only to prove subject history.",
          createdAt: olderReportAt,
          updatedAt: olderReportAt,
        },
        {
          reporterPlayerId: actor.id,
          subjectPlayerId: target.id,
          category: "other",
          body: "Latest report used only to prove subject history.",
          createdAt: latestReportAt,
          updatedAt: latestReportAt,
        },
      ]);

      await expect(service.getPlayerDetail(targetKey)).resolves.toMatchObject({
        conductReportSubjectCount: 2,
        latestConductReportSubjectAt: latestReportAt.toISOString(),
      });

      const mutation = (
        overrides: {
          playerId?: string;
          reason?: string;
          expectedUpdatedAt?: string;
          confirm?: string;
          isNpc?: boolean;
        } = {},
      ) =>
        service.updatePermissions({
          playerId: overrides.playerId ?? actor.id,
          targetKey,
          isStaff: false,
          isGm: false,
          isNpc: overrides.isNpc ?? true,
          expectedUpdatedAt: overrides.expectedUpdatedAt ?? target.updatedAt.toISOString(),
          reason: overrides.reason ?? "Classify the automated guide account",
          confirm: overrides.confirm ?? PLAYER_NPC_CONFIRMATION,
        });

      await expect(mutation({ confirm: "BAN" })).resolves.toMatchObject({
        ok: false,
        statusCode: 400,
        title: "Confirmation required",
      });
      await expect(mutation({ reason: "   " })).resolves.toMatchObject({
        ok: false,
        statusCode: 400,
        title: "Invalid permission change",
      });
      await expect(mutation({ playerId: ordinary.id })).resolves.toMatchObject({
        ok: false,
        statusCode: 403,
        title: "GM required",
      });

      const unchanged = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(unchanged?.isNpc).toBe(false);
      expect(unchanged?.updatedAt.getTime()).toBe(target.updatedAt.getTime());
      await expect(
        db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, target.id),
            eq(schema.playerAdminAudit.action, "player.permissions.update"),
          ),
        }),
      ).resolves.toHaveLength(0);

      await expect(mutation()).resolves.toMatchObject({ ok: true });
      const marked = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(marked).toMatchObject({ isStaff: false, isGm: false, isNpc: true });
      const npcRoster = await service.listPlayers({ isNpc: "1", q: target.authentikSub });
      expect(npcRoster.items).toEqual([
        expect.objectContaining({
          isNpc: true,
          platform: expect.objectContaining({ id: target.id }),
        }),
      ]);

      await expect(
        mutation({ isNpc: false, expectedUpdatedAt: target.updatedAt.toISOString() }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 409,
        title: "Player changed",
      });
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, target.id) }),
      ).resolves.toMatchObject({ isNpc: true });

      const [boundCharacter] = await db
        .insert(schema.characters)
        .values({ playerId: target.id, name: "Wick" })
        .returning();
      const [boundRuntime] = await db
        .insert(schema.npcRuntimes)
        .values({
          key: `npc-permissions-${crypto.randomUUID()}`,
          displayName: "Wick",
          playerId: target.id,
          characterId: boundCharacter!.id,
          roomPath: "/~/maps/millbrook.wam",
          scenarioKey: "wick-gate",
        })
        .returning();
      await expect(
        mutation({
          isNpc: false,
          expectedUpdatedAt: marked!.updatedAt.toISOString(),
          reason: "Attempt demotion with a registered browser runtime",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 409,
        title: "NPC runtime still registered",
      });
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, target.id) }),
      ).resolves.toMatchObject({ isNpc: true });
      await db.delete(schema.npcRuntimes).where(eq(schema.npcRuntimes.id, boundRuntime!.id));

      mutationAt = new Date(mutationAt.getTime() + 60_000);
      await expect(
        mutation({
          isNpc: false,
          expectedUpdatedAt: marked!.updatedAt.toISOString(),
          reason: "Restore conduct-report eligibility",
        }),
      ).resolves.toMatchObject({ ok: true });
      const personRoster = await service.listPlayers({ isNpc: "0", q: target.authentikSub });
      expect(personRoster.items).toEqual([
        expect.objectContaining({
          isNpc: false,
          platform: expect.objectContaining({ id: target.id }),
        }),
      ]);

      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "player.permissions.update"),
        ),
      });
      expect(audits).toHaveLength(2);
      expect(audits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            before: { isStaff: false, isGm: false, isNpc: false },
            after: { isStaff: false, isGm: false, isNpc: true },
            reason: "Classify the automated guide account",
          }),
          expect.objectContaining({
            before: { isStaff: false, isGm: false, isNpc: true },
            after: { isStaff: false, isGm: false, isNpc: false },
            reason: "Restore conduct-report eligibility",
          }),
        ]),
      );
    });

    it("rechecks a matched Authentik email under the identity lock before demotion", async () => {
      const { actor, target, ordinary } = await players("permissions-authentik-pin-drift");
      const [promotedTarget] = await db
        .update(schema.players)
        .set({ isStaff: true, isGm: true })
        .where(eq(schema.players.id, target.id))
        .returning();
      const actorUser = authentikUser(actor, { pk: 30_101 });
      const initialTargetUser = authentikUser(promotedTarget!, { pk: 30_102 });
      const ordinaryUser = authentikUser(ordinary, { pk: 30_103 });
      const pinnedEmail = `pinned-${crypto.randomUUID()}@example.test`;
      const authentik = authentikHarness({
        users: [actorUser, initialTargetUser, ordinaryUser],
      });
      vi.mocked(authentik.client.listUsers)
        .mockResolvedValueOnce([actorUser, initialTargetUser, ordinaryUser])
        .mockResolvedValue([
          actorUser,
          {
            ...initialTargetUser,
            email: pinnedEmail,
            lastUpdated: "2026-07-22T12:01:00.000Z",
          },
          ordinaryUser,
        ]);
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
        platformAdminEmails: [pinnedEmail.toUpperCase()],
      });

      await expect(
        service.updatePermissions({
          playerId: actor.id,
          targetKey: platformPlayerKey(target.id),
          isStaff: false,
          isGm: false,
          isNpc: false,
          expectedUpdatedAt: promotedTarget!.updatedAt.toISOString(),
          reason: "Attempt demotion after cross-store email drift",
          confirm: "",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 403,
        title: "Environment-pinned admin",
      });

      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, target.id) }),
      ).resolves.toMatchObject({ isStaff: true, isGm: true });
      await expect(
        db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, target.id),
            eq(schema.playerAdminAudit.action, "player.permissions.update"),
          ),
        }),
      ).resolves.toHaveLength(0);
    });

    it("holds GM authority through identity, create, and permission mutation boundaries", async () => {
      const identityPlayers = await players("actor-lock-identity");
      const identityAuthentik = completeAuthentikHarness(
        identityPlayers.actor,
        identityPlayers.target,
      );
      const patchUser = vi.mocked(identityAuthentik.client.patchUser);
      const applyPatch = patchUser.getMockImplementation()!;
      let patchEntered!: () => void;
      let releasePatch!: () => void;
      const patchStarted = new Promise<void>((resolve) => {
        patchEntered = resolve;
      });
      const patchReleased = new Promise<void>((resolve) => {
        releasePatch = resolve;
      });
      patchUser.mockImplementationOnce(async (userPk, patch, signal) => {
        const result = await applyPatch(userPk, patch, signal);
        patchEntered();
        await patchReleased;
        return result;
      });
      const identityService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: identityAuthentik.client,
      });
      const identityMutation = identityService.updateIdentity({
        playerId: identityPlayers.actor.id,
        targetKey: authentikPlayerKey(30_002),
        email: `locked-${crypto.randomUUID()}@example.test`,
        displayName: "Locked Identity Update",
        reason: "Hold actor authority through identity update",
      });
      await patchStarted;
      const identityDemotion = db
        .update(schema.players)
        .set({ isGm: false })
        .where(eq(schema.players.id, identityPlayers.actor.id));
      await expectStillPending(identityDemotion);
      releasePatch();
      await expect(identityMutation).resolves.toMatchObject({ ok: true });
      await identityDemotion;

      const createPlayers = await players("actor-lock-create");
      const createAuthentik = completeAuthentikHarness(createPlayers.actor, createPlayers.target);
      const createUser = vi.mocked(createAuthentik.client.createUser);
      const applyCreate = createUser.getMockImplementation()!;
      let createEntered!: () => void;
      let releaseCreate!: () => void;
      const createStarted = new Promise<void>((resolve) => {
        createEntered = resolve;
      });
      const createReleased = new Promise<void>((resolve) => {
        releaseCreate = resolve;
      });
      createUser.mockImplementationOnce(async (input, signal) => {
        const result = await applyCreate(input, signal);
        createEntered();
        await createReleased;
        return result;
      });
      const createService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: createAuthentik.client,
      });
      const createMutation = createService.createIdentity({
        playerId: createPlayers.actor.id,
        username: `locked.${crypto.randomUUID()}`,
        email: `locked-create-${crypto.randomUUID()}@example.test`,
        displayName: "Locked Create",
        reason: "Hold actor authority through create",
        confirm: "CREATE",
      });
      await createStarted;
      const createDemotion = db
        .update(schema.players)
        .set({ isGm: false })
        .where(eq(schema.players.id, createPlayers.actor.id));
      await expectStillPending(createDemotion);
      releaseCreate();
      await expect(createMutation).resolves.toMatchObject({ ok: true });
      await createDemotion;

      const permissionPlayers = await players("actor-lock-permissions");
      const permissionAuthentik = completeAuthentikHarness(
        permissionPlayers.actor,
        permissionPlayers.target,
      );
      const listUsers = vi.mocked(permissionAuthentik.client.listUsers);
      const loadUsers = listUsers.getMockImplementation()!;
      let inventoryEntered!: () => void;
      let releaseInventory!: () => void;
      const inventoryStarted = new Promise<void>((resolve) => {
        inventoryEntered = resolve;
      });
      const inventoryReleased = new Promise<void>((resolve) => {
        releaseInventory = resolve;
      });
      let inventoryCalls = 0;
      listUsers.mockImplementation(async (signal) => {
        const result = await loadUsers(signal);
        inventoryCalls += 1;
        if (inventoryCalls === 2) {
          inventoryEntered();
          await inventoryReleased;
        }
        return result;
      });
      const permissionService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: permissionAuthentik.client,
      });
      const permissionMutation = permissionService.updatePermissions({
        playerId: permissionPlayers.actor.id,
        targetKey: platformPlayerKey(permissionPlayers.target.id),
        isStaff: true,
        isGm: false,
        isNpc: false,
        expectedUpdatedAt: permissionPlayers.target.updatedAt.toISOString(),
        reason: "Hold actor authority through permission update",
        confirm: "",
      });
      await inventoryStarted;
      const permissionDemotion = db
        .update(schema.players)
        .set({ isGm: false })
        .where(eq(schema.players.id, permissionPlayers.actor.id));
      await expectStillPending(permissionDemotion);
      releaseInventory();
      await expect(permissionMutation).resolves.toMatchObject({ ok: true });
      await permissionDemotion;
    });

    it("creates an Authentik identity only after recording its durable pending-user audit", async () => {
      const { actor } = await players("identity-create-audit");
      const authentik = authentikHarness({ users: [] });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      const nonce = crypto.randomUUID();
      const username = `staff-${nonce}`;
      const email = `staff-${nonce}@example.test`;

      await expect(
        service.createIdentity({
          playerId: actor.id,
          username,
          email,
          displayName: "New Staff Member",
          reason: "Provision approved staff identity",
          confirm: "CREATE",
        }),
      ).resolves.toMatchObject({ ok: true });

      expect(authentik.mutations).toEqual([
        { kind: "createUser", username, email, name: "New Staff Member" },
      ]);
      const audit = await db.query.playerAdminAudit.findMany({
        where: eq(schema.playerAdminAudit.targetAuthentikSub, `pending-user:${username}`),
      });
      expect(audit.map((row) => row.outcome)).toEqual(["requested"]);
      expect(audit.every((row) => row.action === "authentik.user.create")).toBe(true);
      const created = authentik.users().find((user) => user.username === username);
      expect(created).toBeDefined();
      await expect(service.getPlayerDetail(authentikPlayerKey(created!.pk))).resolves.toMatchObject(
        {
          audit: expect.arrayContaining([
            expect.objectContaining({ action: "authentik.user.create", outcome: "requested" }),
            expect.objectContaining({ action: "authentik.user.create", outcome: "succeeded" }),
          ]),
        },
      );
    });

    it("serializes concurrent identity edits and keeps Authentik and platform anchors aligned", async () => {
      const { actor, target } = await players("identity-update-race");
      const user = authentikUser(target, { pk: 10_091 });
      const authentik = authentikHarness({ users: [user] });
      const firstService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      const secondService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      const first = {
        email: `first-${crypto.randomUUID()}@example.test`,
        displayName: "First Serialized Edit",
      };
      const second = {
        email: `second-${crypto.randomUUID()}@example.test`,
        displayName: "Second Serialized Edit",
      };

      const results = await Promise.all([
        firstService.updateIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(user.pk),
          ...first,
          reason: "Concurrent edit one",
        }),
        secondService.updateIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(user.pk),
          ...second,
          reason: "Concurrent edit two",
        }),
      ]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([
        expect.objectContaining({ ok: false, statusCode: 409, title: "Identity changed" }),
      ]);

      const persisted = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      const upstream = authentik.users().find((candidate) => candidate.pk === user.pk);
      expect(upstream).toBeDefined();
      expect(persisted?.email).toBe(upstream?.email);
      expect(persisted?.displayName).toBe(upstream?.name);
      expect([first, second]).toContainEqual({
        email: persisted?.email,
        displayName: persisted?.displayName,
      });
      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "authentik.user.update"),
        ),
      });
      expect(audits.filter((row) => row.outcome === "requested")).toHaveLength(2);
      expect(audits.filter((row) => row.outcome === "succeeded")).toHaveLength(1);
      expect(audits.filter((row) => row.outcome === "failed")).toHaveLength(1);
      expect(audits.find((row) => row.outcome === "failed")?.after).toMatchObject({
        errorCode: "identity_revision_changed",
      });
    });

    it("commits an Authentik success audit before a later identity mutation can overtake it", async () => {
      const { actor, target } = await players("identity-update-audit-order");
      const user = authentikUser(target, { pk: 10_099 });
      const authentik = authentikHarness({ users: [user] });
      const paused = pauseTransactionAfterCommit(1);
      const firstService = createPlayerManagementService({
        ...serviceOptions(),
        db: paused.db,
        authentik: authentik.client,
      });
      const secondService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      const firstReason = `First ordered identity edit ${crypto.randomUUID()}`;
      const secondReason = `Second ordered identity edit ${crypto.randomUUID()}`;
      const firstMutation = firstService.updateIdentity({
        playerId: actor.id,
        targetKey: authentikPlayerKey(user.pk),
        email: `first-ordered-${crypto.randomUUID()}@example.test`,
        displayName: "First Ordered Edit",
        reason: firstReason,
      });

      await paused.committed;
      try {
        await expect(
          secondService.updateIdentity({
            playerId: actor.id,
            targetKey: authentikPlayerKey(user.pk),
            email: `second-ordered-${crypto.randomUUID()}@example.test`,
            displayName: "Second Ordered Edit",
            reason: secondReason,
          }),
        ).resolves.toMatchObject({ ok: true });
      } finally {
        paused.release();
      }
      await expect(firstMutation).resolves.toMatchObject({ ok: true });

      const succeeded = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "authentik.user.update"),
          eq(schema.playerAdminAudit.outcome, "succeeded"),
          or(
            eq(schema.playerAdminAudit.reason, firstReason),
            eq(schema.playerAdminAudit.reason, secondReason),
          ),
        ),
        orderBy: (entry, { asc }) => [asc(entry.id)],
      });
      expect(succeeded.map((row) => row.reason)).toEqual([firstReason, secondReason]);
    });

    it("keeps a queued JIT login blocked after an upstream identity deletion", async () => {
      const { actor } = await players("identity-delete-jit-race");
      const orphan = authentikUser(null, { pk: 10_092 });
      let confirmDeleteStarted!: () => void;
      let releaseDelete!: () => void;
      const deleteStarted = new Promise<void>((resolve) => {
        confirmDeleteStarted = resolve;
      });
      const deleteRelease = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });
      const authentik = authentikHarness({
        users: [orphan],
        afterDeleteUser: async (userPk) => {
          if (userPk !== orphan.pk) return;
          confirmDeleteStarted();
          await deleteRelease;
        },
      });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      const deletion = service.deleteIdentity({
        playerId: actor.id,
        targetKey: authentikPlayerKey(orphan.pk),
        reason: "Delete source-only duplicate",
        confirm: "DELETE",
      });
      await deleteStarted;
      const queuedLogin = findOrCreatePlayer(db, {
        sub: orphan.uid,
        email: orphan.email,
        username: orphan.username,
        outsideId: null,
      });
      const queuedLoginRejected = expect(queuedLogin).rejects.toBeInstanceOf(
        IdentityReconciliationError,
      );
      releaseDelete();

      await expect(deletion).resolves.toMatchObject({ ok: true });
      await queuedLoginRejected;
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.authentikSub, orphan.uid) }),
      ).resolves.toBeUndefined();
    });

    it("audits Authentik updates, activation, session revocation, and and source unlink", async () => {
      const { actor, target } = await players("authentik-mutations");
      const user = authentikUser(target, { pk: 10_101 });
      const connection = sourceConnection(user.pk, 20_101, "guild:9000000");
      const sessions: AuthentikSession[] = [
        {
          uuid: crypto.randomUUID(),
          current: false,
          userPk: user.pk,
          lastIp: "192.0.2.10",
          lastUserAgent: "test browser",
          lastUsed: AUTHENTIK_DATE,
          expires: "2026-07-23T12:00:00.000Z",
        },
        {
          uuid: crypto.randomUUID(),
          current: false,
          userPk: user.pk,
          lastIp: "192.0.2.11",
          lastUserAgent: "test phone",
          lastUsed: AUTHENTIK_DATE,
          expires: "2026-07-23T12:00:00.000Z",
        },
      ];
      const authentik = authentikHarness({ users: [user], connections: [connection], sessions });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      const targetKey = authentikPlayerKey(user.pk);
      const changedEmail = `IDENTITY-${crypto.randomUUID()}@Example.Test`;
      const canonicalEmail = changedEmail.toLowerCase();

      await expect(
        service.updateIdentity({
          playerId: actor.id,
          targetKey,
          email: changedEmail,
          displayName: "  Canonical Player  ",
          reason: "Correct canonical identity",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        service.setIdentityActive({
          playerId: actor.id,
          targetKey,
          active: false,
          reason: "Temporarily deactivate login",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({ ok: true });
      const afterDeactivation = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(afterDeactivation).toMatchObject({
        identityActive: false,
        roomTokenVersion: 1,
        roomTokenReauthRequired: true,
      });
      expect(afterDeactivation?.roomTokenReauthAfter).toBeInstanceOf(Date);
      await expect(
        service.revokeSessions({
          playerId: actor.id,
          targetKey,
          reason: "Revoke active sessions",
          confirm: "REVOKE",
        }),
      ).resolves.toMatchObject({ ok: true, notice: "2 session(s) revoked." });
      const afterRevocation = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(afterRevocation).toMatchObject({
        identityActive: false,
        roomTokenVersion: 2,
        roomTokenReauthRequired: true,
      });
      expect(afterRevocation?.roomTokenReauthAfter).toBeInstanceOf(Date);
      await expect(
        service.setIdentityActive({
          playerId: actor.id,
          targetKey,
          active: true,
          reason: "Restore login after review",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: true });
      const afterReactivation = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(afterReactivation).toMatchObject({
        identityActive: true,
        roomTokenVersion: 3,
        roomTokenReauthRequired: true,
      });
      expect(afterReactivation?.roomTokenReauthAfter).toBeInstanceOf(Date);
      await expect(
        service.unlinkSource({
          playerId: actor.id,
          targetKey,
          connectionPk: connection.pk,
          reason: "Remove stale login method",
          confirm: "UNLINK",
        }),
      ).resolves.toMatchObject({ ok: true });

      expect(authentik.mutations).toEqual([
        {
          kind: "patchUser",
          pk: user.pk,
          patch: { email: canonicalEmail, name: "Canonical Player" },
        },
        { kind: "patchUser", pk: user.pk, patch: { isActive: false } },
        { kind: "revokeUserSessions", pk: user.pk },
        { kind: "patchUser", pk: user.pk, patch: { isActive: true } },
        { kind: "deleteSourceConnection", pk: connection.pk },
      ]);
      expect(authentik.users()[0]).toMatchObject({
        email: canonicalEmail,
        name: "Canonical Player",
        isActive: true,
      });
      expect(authentik.sessions()).toHaveLength(0);
      expect(authentik.connections()).toHaveLength(0);
      const persisted = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(persisted).toMatchObject({
        email: canonicalEmail,
        displayName: "Canonical Player",
        identityActive: true,
        roomTokenVersion: 3,
        roomTokenReauthRequired: true,
      });
      const audits = await db.query.playerAdminAudit.findMany({
        where: eq(schema.playerAdminAudit.targetPlayerId, target.id),
      });
      expect(
        audits
          .filter(
            (row) =>
              row.action.startsWith("authentik.") &&
              (row.after as { authorityLinearized?: boolean } | null)?.authorityLinearized !== true,
          )
          .map((row) => `${row.action}:${row.outcome}`)
          .sort(),
      ).toEqual(
        [
          "authentik.user.update",
          "authentik.user.deactivate",
          "authentik.sessions.revoke",
          "authentik.user.activate",
          "authentik.source.unlink",
        ]
          .flatMap((action) => [`${action}:requested`, `${action}:succeeded`])
          .sort(),
      );
      expect(
        audits
          .filter(
            (row) =>
              (row.after as { authorityLinearized?: boolean } | null)?.authorityLinearized === true,
          )
          .map((row) => row.action)
          .sort(),
      ).toEqual(["authentik.sessions.revoke", "authentik.user.deactivate"]);
    });

    it("requires authentication newer than the completed session revocation", async () => {
      const { actor, target } = await players("session-revoke-freshness");
      const user = authentikUser(target, { pk: 10_150 });
      const authentik = authentikHarness({ users: [user] });
      let clock = Date.parse("2026-07-22T16:00:00.000Z");
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
        now: () => {
          const value = new Date(clock);
          clock += 10_000;
          return value;
        },
      });

      await expect(
        service.revokeSessions({
          playerId: actor.id,
          targetKey: authentikPlayerKey(user.pk),
          reason: "Exercise the completed revocation freshness boundary",
          confirm: "REVOKE",
        }),
      ).resolves.toMatchObject({ ok: true });

      const rows = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "authentik.sessions.revoke"),
        ),
      });
      const marker = rows.find(
        (row) =>
          row.outcome === "requested" &&
          (row.after as { authorityLinearized?: boolean } | null)?.authorityLinearized === true,
      );
      const terminal = rows.find((row) => row.outcome === "succeeded");
      const cutoffText = (terminal?.after as { reauthAfter?: unknown } | null)?.reauthAfter;
      expect(marker).toBeDefined();
      expect(typeof cutoffText).toBe("string");
      const cutoff = new Date(cutoffText as string);
      expect(cutoff.getTime()).toBeGreaterThan(marker!.createdAt.getTime());

      const duringRemoteRevoke = new Date(
        marker!.createdAt.getTime() + (cutoff.getTime() - marker!.createdAt.getTime()) / 2,
      );
      await expect(
        findOrCreatePlayer(db, {
          sub: user.uid,
          email: user.email,
          username: user.username,
          outsideId: null,
          authenticatedAt: duringRemoteRevoke,
        }),
      ).rejects.toBeInstanceOf(IdentityReconciliationError);

      await expect(
        findOrCreatePlayer(db, {
          sub: user.uid,
          email: user.email,
          username: user.username,
          outsideId: null,
          authenticatedAt: new Date(cutoff.getTime() + 1_000),
        }),
      ).resolves.toMatchObject({ id: target.id });
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, target.id) }),
      ).resolves.toMatchObject({ roomTokenReauthRequired: false, roomTokenReauthAfter: null });
    });

    it("keeps the committed revoke cutoff after its commit acknowledgement is lost", async () => {
      const { actor, target } = await players("session-revoke-commit-ack-lost");
      const user = authentikUser(target, { pk: 10_149 });
      const authentik = authentikHarness({ users: [user] });
      let clock = Date.parse("2026-07-22T17:00:00.000Z");
      const service = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFail(2),
        authentik: authentik.client,
        now: () => {
          const value = new Date(clock);
          clock += 10_000;
          return value;
        },
      });

      await expect(
        service.revokeSessions({
          playerId: actor.id,
          targetKey: authentikPlayerKey(user.pk),
          reason: "Lose acknowledgement after the completed revoke commits",
          confirm: "REVOKE",
        }),
      ).resolves.toMatchObject({
        ok: true,
      });
      expect(authentik.mutations).toEqual([{ kind: "revokeUserSessions", pk: user.pk }]);

      const rows = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "authentik.sessions.revoke"),
        ),
      });
      expect(rows.map((row) => row.outcome).sort()).toEqual([
        "requested",
        "requested",
        "succeeded",
      ]);
      expect(new Set(rows.map((row) => row.correlationId)).size).toBe(1);
      const marker = rows.find(
        (row) =>
          row.outcome === "requested" &&
          (row.after as { authorityLinearized?: boolean } | null)?.authorityLinearized === true,
      );
      const succeeded = rows.find((row) => row.outcome === "succeeded");
      const cutoffText = (succeeded?.after as { reauthAfter?: unknown } | null)?.reauthAfter;
      expect(marker).toBeDefined();
      expect(typeof cutoffText).toBe("string");
      const cutoff = new Date(cutoffText as string);
      const duringRemoteRevoke = new Date(
        marker!.createdAt.getTime() + (cutoff.getTime() - marker!.createdAt.getTime()) / 2,
      );

      await expect(
        findOrCreatePlayer(db, {
          sub: user.uid,
          email: user.email,
          username: user.username,
          outsideId: null,
          authenticatedAt: duringRemoteRevoke,
        }),
      ).rejects.toBeInstanceOf(IdentityReconciliationError);
      await expect(
        findOrCreatePlayer(db, {
          sub: user.uid,
          email: user.email,
          username: user.username,
          outsideId: null,
          authenticatedAt: new Date(cutoff.getTime() + 1_000),
        }),
      ).resolves.toMatchObject({ id: target.id });
    });

    it("fails closed and audits an unconfirmed Authentik mutation as a critical partial", async () => {
      const { actor, target } = await players("authentik-unconfirmed-mutation");
      const user = authentikUser(target, { pk: 10_151 });
      const authentik = authentikHarness({ users: [user] });
      vi.mocked(authentik.client.patchUser).mockRejectedValueOnce(
        new AuthentikAdminError(
          "update user",
          "Authentik update user network request failed.",
          null,
        ),
      );
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      await expect(
        service.setIdentityActive({
          playerId: actor.id,
          targetKey: authentikPlayerKey(user.pk),
          active: false,
          reason: "Exercise an ambiguous upstream response",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 502,
        title: "Change only partly applied",
        partial: true,
      });
      const persisted = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(persisted).toMatchObject({
        identityActive: false,
        roomTokenVersion: 1,
        roomTokenReauthRequired: true,
      });
      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "authentik.user.deactivate"),
        ),
      });
      expect(audit.map((row) => row.outcome).sort()).toEqual(["failed", "requested", "requested"]);
      expect(new Set(audit.map((row) => row.correlationId)).size).toBe(1);
      expect(audit.find((row) => row.outcome === "failed")?.after).toMatchObject({
        errorCode: "partial_external_write",
        appliedSteps: [
          "platform-session-authority-invalidated",
          "authentik-mutation-outcome-unconfirmed",
        ],
      });
    });

    it("keeps local session authority fail-closed when a confirmed Authentik write loses its commit outcome", async () => {
      const deactivationPlayers = await players("deactivation-commit-uncertain");
      const deactivationUser = authentikUser(deactivationPlayers.target, { pk: 10_156 });
      const deactivationAuthentik = authentikHarness({ users: [deactivationUser] });
      const deactivationService = createPlayerManagementService({
        ...serviceOptions(),
        db: failTransactionAfterCallback(2),
        authentik: deactivationAuthentik.client,
      });

      await expect(
        deactivationService.setIdentityActive({
          playerId: deactivationPlayers.actor.id,
          targetKey: authentikPlayerKey(deactivationUser.pk),
          active: false,
          reason: "Exercise uncertain commit after deactivation",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 503,
        title: "Change outcome unconfirmed",
        partial: true,
      });
      expect(deactivationAuthentik.users()[0]?.isActive).toBe(false);
      await expect(
        db.query.players.findFirst({
          where: eq(schema.players.id, deactivationPlayers.target.id),
        }),
      ).resolves.toMatchObject({
        identityActive: false,
        roomTokenVersion: 1,
        roomTokenReauthRequired: true,
      });
      const deactivationAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, deactivationPlayers.target.id),
          eq(schema.playerAdminAudit.action, "authentik.user.deactivate"),
        ),
      });
      expect(deactivationAudit.map((row) => row.outcome).sort()).toEqual([
        "requested",
        "requested",
      ]);

      const revocationPlayers = await players("revocation-commit-uncertain");
      const revocationUser = authentikUser(revocationPlayers.target, { pk: 10_157 });
      const revocationSession: AuthentikSession = {
        uuid: crypto.randomUUID(),
        current: false,
        userPk: revocationUser.pk,
        lastIp: "192.0.2.20",
        lastUserAgent: "test browser",
        lastUsed: AUTHENTIK_DATE,
        expires: "2026-07-23T12:00:00.000Z",
      };
      const revocationAuthentik = authentikHarness({
        users: [revocationUser],
        sessions: [revocationSession],
      });
      const revocationService = createPlayerManagementService({
        ...serviceOptions(),
        db: failTransactionAfterCallback(2),
        authentik: revocationAuthentik.client,
      });

      await expect(
        revocationService.revokeSessions({
          playerId: revocationPlayers.actor.id,
          targetKey: authentikPlayerKey(revocationUser.pk),
          reason: "Exercise uncertain commit after session revocation",
          confirm: "REVOKE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 503,
        title: "Change outcome unconfirmed",
        partial: true,
      });
      expect(revocationAuthentik.sessions()).toHaveLength(0);
      const revocationHold = await db.query.players.findFirst({
        where: eq(schema.players.id, revocationPlayers.target.id),
      });
      expect(revocationHold).toMatchObject({
        roomTokenVersion: 1,
        roomTokenReauthRequired: true,
      });
      expect(revocationHold?.roomTokenReauthAfter?.toISOString()).toBe("9999-12-31T23:59:59.999Z");
      const revocationAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, revocationPlayers.target.id),
          eq(schema.playerAdminAudit.action, "authentik.sessions.revoke"),
        ),
      });
      expect(revocationAudit.map((row) => row.outcome).sort()).toEqual(["requested", "requested"]);
    });

    it("distinguishes a lost first-commit acknowledgement from a rolled-back invalidation", async () => {
      const committedPlayers = await players("first-invalidation-commit-ack-lost");
      const committedUser = authentikUser(committedPlayers.target, { pk: 10_162 });
      const committedAuthentik = authentikHarness({ users: [committedUser] });
      const committedService = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFail(1),
        authentik: committedAuthentik.client,
      });

      await expect(
        committedService.setIdentityActive({
          playerId: committedPlayers.actor.id,
          targetKey: authentikPlayerKey(committedUser.pk),
          active: false,
          reason: "Lose the commit acknowledgement after the authority marker",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        title: "Change only partly applied",
        partial: true,
      });
      expect(committedAuthentik.mutations).toEqual([]);
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, committedPlayers.target.id) }),
      ).resolves.toMatchObject({
        identityActive: false,
        roomTokenVersion: 1,
      });
      const committedAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, committedPlayers.target.id),
          eq(schema.playerAdminAudit.action, "authentik.user.deactivate"),
        ),
      });
      expect(committedAudit.find((row) => row.outcome === "failed")?.after).toMatchObject({
        appliedSteps: ["platform-session-authority-invalidated"],
      });
      await expect(
        findOrCreatePlayerByIdentifier(db, committedPlayers.target.email),
      ).rejects.toBeInstanceOf(IdentityReconciliationError);

      const rolledBackPlayers = await players("first-invalidation-rolled-back");
      const rolledBackUser = authentikUser(rolledBackPlayers.target, { pk: 10_163 });
      const rolledBackAuthentik = authentikHarness({ users: [rolledBackUser] });
      const rolledBackService = createPlayerManagementService({
        ...serviceOptions(),
        db: failTransactionAfterCallback(1),
        authentik: rolledBackAuthentik.client,
      });

      await expect(
        rolledBackService.setIdentityActive({
          playerId: rolledBackPlayers.actor.id,
          targetKey: authentikPlayerKey(rolledBackUser.pk),
          active: false,
          reason: "Roll back before the authority marker commits",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        title: "External change failed",
      });
      expect(rolledBackAuthentik.mutations).toEqual([]);
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, rolledBackPlayers.target.id) }),
      ).resolves.toMatchObject({
        identityActive: true,
        roomTokenVersion: 0,
      });
      const rolledBackAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, rolledBackPlayers.target.id),
          eq(schema.playerAdminAudit.action, "authentik.user.deactivate"),
        ),
      });
      expect(rolledBackAudit).toHaveLength(2);
      expect(rolledBackAudit.find((row) => row.outcome === "failed")?.after).not.toHaveProperty(
        "appliedSteps",
      );
      await expect(
        findOrCreatePlayerByIdentifier(db, rolledBackPlayers.target.email),
      ).resolves.toMatchObject({ id: rolledBackPlayers.target.id });
    });

    it("does not let a deactivation overtake an activation during the precommit lock gap", async () => {
      const { actor, target } = await players("deactivation-activation-lock-gap");
      const user = authentikUser(target, { pk: 10_158 });
      const authentik = authentikHarness({ users: [user] });
      const paused = pauseTransactionBeforeCallback(2);
      const deactivationService = createPlayerManagementService({
        ...serviceOptions(),
        db: paused.db,
        authentik: authentik.client,
      });
      const activationService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      const deactivation = deactivationService.setIdentityActive({
        playerId: actor.id,
        targetKey: authentikPlayerKey(user.pk),
        active: false,
        reason: "Pause after the durable deactivation hold",
        confirm: "DEACTIVATE",
      });
      await paused.entered;
      await expect(
        activationService.setIdentityActive({
          playerId: actor.id,
          targetKey: authentikPlayerKey(user.pk),
          active: true,
          reason: "Activation wins during the lock gap",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: true });
      paused.release();

      await expect(deactivation).resolves.toMatchObject({
        ok: false,
        statusCode: 502,
        title: "Change only partly applied",
        partial: true,
      });
      expect(authentik.users()[0]?.isActive).toBe(true);
      expect(authentik.mutations).toEqual([
        { kind: "patchUser", pk: user.pk, patch: { isActive: true } },
      ]);
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, target.id) }),
      ).resolves.toMatchObject({
        identityActive: true,
        roomTokenVersion: 2,
        roomTokenReauthRequired: true,
      });
      await expect(findOrCreatePlayerByIdentifier(db, target.email)).resolves.toMatchObject({
        id: target.id,
      });
      const authorityRows = await db.query.playerAdminAudit.findMany({
        where: or(
          and(
            eq(schema.playerAdminAudit.action, "authentik.user.deactivate"),
            eq(schema.playerAdminAudit.targetPlayerId, target.id),
          ),
          and(
            eq(schema.playerAdminAudit.action, "authentik.user.activate"),
            eq(schema.playerAdminAudit.targetPlayerId, target.id),
          ),
        ),
        orderBy: (row, { asc }) => [asc(row.id)],
      });
      const markerIndex = authorityRows.findIndex(
        (row) =>
          (row.after as { authorityLinearized?: boolean } | null)?.authorityLinearized === true,
      );
      const activationIndex = authorityRows.findIndex(
        (row) => row.action === "authentik.user.activate" && row.outcome === "succeeded",
      );
      const delayedFailureIndex = authorityRows.findIndex(
        (row) => row.action === "authentik.user.deactivate" && row.outcome === "failed",
      );
      expect(markerIndex).toBeGreaterThanOrEqual(0);
      expect(activationIndex).toBeGreaterThan(markerIndex);
      expect(delayedFailureIndex).toBeGreaterThan(activationIndex);
    });

    it("does not create a deletion tombstone when locked Authentik revalidation times out", async () => {
      const { actor } = await players("delete-read-timeout");
      const orphan = authentikUser(null, { pk: 10_152 });
      const authentik = authentikHarness({ users: [orphan] });
      vi.mocked(authentik.client.getUser)
        .mockResolvedValueOnce({ ...orphan })
        .mockRejectedValueOnce(
          new AuthentikAdminError("read user", "Authentik read user network request failed."),
        );
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      await expect(
        service.deleteIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(orphan.pk),
          reason: "Exercise a pre-delete read timeout",
          confirm: "DELETE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 502,
        title: "Authentik change failed",
      });
      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetAuthentikSub, orphan.uid),
          eq(schema.playerAdminAudit.action, "authentik.user.delete"),
        ),
      });
      expect(audit.map((row) => row.outcome).sort()).toEqual(["failed", "requested"]);
      expect(audit.find((row) => row.outcome === "failed")?.after).not.toHaveProperty(
        "appliedSteps",
      );
      await expect(
        findOrCreatePlayer(db, {
          sub: orphan.uid,
          email: orphan.email,
          username: orphan.username,
          outsideId: null,
        }),
      ).resolves.toMatchObject({ authentikSub: orphan.uid });
    });

    it("keeps a deletion tombstone when a gateway 503 follows an applied delete", async () => {
      const { actor } = await players("delete-gateway-commit-ambiguous");
      const orphan = authentikUser(null, { pk: 10_159 });
      const authentik = authentikHarness({ users: [orphan] });
      const deleteUser = vi.mocked(authentik.client.deleteUser);
      const applyDelete = deleteUser.getMockImplementation()!;
      deleteUser.mockImplementationOnce(async (userPk, signal) => {
        await applyDelete(userPk, signal);
        throw new AuthentikAdminError(
          "delete user",
          "Authentik delete user failed with HTTP 503.",
          503,
        );
      });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      await expect(
        service.deleteIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(orphan.pk),
          reason: "Exercise an ambiguous gateway response after delete",
          confirm: "DELETE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 502,
        title: "Change only partly applied",
        partial: true,
      });
      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetAuthentikSub, orphan.uid),
          eq(schema.playerAdminAudit.action, "authentik.user.delete"),
        ),
      });
      expect(audit.find((row) => row.outcome === "failed")?.after).toMatchObject({
        appliedSteps: ["delete-user-outcome-unconfirmed"],
      });
      await expect(findOrCreatePlayerByIdentifier(db, orphan.email)).rejects.toBeInstanceOf(
        IdentityReconciliationError,
      );
    });

    it("keeps Authentik-only deactivation and revocation authoritative across game JIT", async () => {
      const { actor } = await players("source-only-session-authority");
      const deactivated = authentikUser(null, { pk: 10_153 });
      const revoked = authentikUser(null, { pk: 10_154 });
      const authentik = authentikHarness({ users: [deactivated, revoked] });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      await expect(
        service.setIdentityActive({
          playerId: actor.id,
          targetKey: authentikPlayerKey(deactivated.pk),
          active: false,
          reason: "Deactivate source-only identity",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(findOrCreatePlayerByIdentifier(db, deactivated.email)).rejects.toBeInstanceOf(
        IdentityReconciliationError,
      );
      await expect(
        service.setIdentityActive({
          playerId: actor.id,
          targetKey: authentikPlayerKey(deactivated.pk),
          active: true,
          reason: "Restore source-only identity",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(findOrCreatePlayerByIdentifier(db, deactivated.email)).resolves.toMatchObject({
        email: deactivated.email,
      });

      await expect(
        service.revokeSessions({
          playerId: actor.id,
          targetKey: authentikPlayerKey(revoked.pk),
          reason: "Revoke source-only sessions",
          confirm: "REVOKE",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(findOrCreatePlayerByIdentifier(db, revoked.email)).rejects.toBeInstanceOf(
        IdentityReconciliationError,
      );
      const freshAuth = new Date(Date.now() + 60_000);
      await expect(
        findOrCreatePlayer(db, {
          sub: revoked.uid,
          email: revoked.email,
          username: revoked.username,
          outsideId: null,
          authenticatedAt: freshAuth,
        }),
      ).resolves.toMatchObject({ authentikSub: revoked.uid });
      await expect(findOrCreatePlayerByIdentifier(db, revoked.email)).resolves.toMatchObject({
        authentikSub: revoked.uid,
      });
    });

    it("orders source-only authority by locked audit ids despite inverted process clocks", async () => {
      const runOppositeActions = async (input: {
        fixture: string;
        userPk: number;
        firstActive: boolean;
        secondActive: boolean;
      }) => {
        const { actor } = await players(input.fixture);
        const user = authentikUser(null, {
          pk: input.userPk,
          isActive: !input.firstActive,
        });
        const authentik = authentikHarness({ users: [user] });
        const patchUser = vi.mocked(authentik.client.patchUser);
        const applyPatch = patchUser.getMockImplementation()!;
        let markPatched!: () => void;
        let releasePatch!: () => void;
        const patched = new Promise<void>((resolve) => {
          markPatched = resolve;
        });
        const released = new Promise<void>((resolve) => {
          releasePatch = resolve;
        });
        let patchCount = 0;
        patchUser.mockImplementation(async (userPk, patch, signal) => {
          const result = await applyPatch(userPk, patch, signal);
          patchCount += 1;
          if (patchCount === 1) {
            markPatched();
            await released;
          }
          return result;
        });
        const firstService = createPlayerManagementService({
          ...serviceOptions(),
          authentik: authentik.client,
          now: () => new Date("2035-01-01T00:00:00.000Z"),
        });
        const secondService = createPlayerManagementService({
          ...serviceOptions(),
          authentik: authentik.client,
          now: () => new Date("2025-01-01T00:00:00.000Z"),
        });
        const targetKey = authentikPlayerKey(user.pk);
        const first = firstService.setIdentityActive({
          playerId: actor.id,
          targetKey,
          active: input.firstActive,
          reason: "First source-only authority action",
          confirm: input.firstActive ? "" : "DEACTIVATE",
        });
        await patched;
        const second = secondService.setIdentityActive({
          playerId: actor.id,
          targetKey,
          active: input.secondActive,
          reason: "Second source-only authority action",
          confirm: input.secondActive ? "" : "DEACTIVATE",
        });
        await expectStillPending(second);
        releasePatch();
        await expect(first).resolves.toMatchObject({ ok: true });
        await expect(second).resolves.toMatchObject({ ok: true });

        const terminals = await db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetAuthentikSub, user.uid),
            eq(schema.playerAdminAudit.outcome, "succeeded"),
          ),
          orderBy: (row, { asc }) => [asc(row.id)],
        });
        expect(terminals.map((row) => row.action)).toEqual([
          input.firstActive ? "authentik.user.activate" : "authentik.user.deactivate",
          input.secondActive ? "authentik.user.activate" : "authentik.user.deactivate",
        ]);
        expect(terminals[0]!.createdAt.getTime()).toBeGreaterThan(
          terminals[1]!.createdAt.getTime(),
        );
        return user;
      };

      const activated = await runOppositeActions({
        fixture: "source-only-deactivate-then-activate",
        userPk: 10_160,
        firstActive: false,
        secondActive: true,
      });
      await expect(findOrCreatePlayerByIdentifier(db, activated.email)).resolves.toMatchObject({
        authentikSub: activated.email,
      });

      const deactivated = await runOppositeActions({
        fixture: "source-only-activate-then-deactivate",
        userPk: 10_161,
        firstActive: true,
        secondActive: false,
      });
      await expect(findOrCreatePlayerByIdentifier(db, deactivated.email)).rejects.toBeInstanceOf(
        IdentityReconciliationError,
      );
    });

    it("does not apply a duplicate's administrative hold to a same-email survivor", async () => {
      const { actor, target } = await players("same-email-session-authority");
      const duplicate = authentikUser(null, {
        pk: 10_155,
        email: target.email,
      });
      const authentik = authentikHarness({ users: [duplicate] });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      await expect(
        service.setIdentityActive({
          playerId: actor.id,
          targetKey: authentikPlayerKey(duplicate.pk),
          active: false,
          reason: "Deactivate same-email duplicate",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({ ok: true });

      await expect(findOrCreatePlayerByIdentifier(db, target.email)).resolves.toMatchObject({
        id: target.id,
        authentikSub: target.authentikSub,
      });
      await expect(
        findOrCreatePlayer(db, {
          sub: duplicate.uid,
          email: duplicate.email,
          username: duplicate.username,
          outsideId: null,
        }),
      ).rejects.toBeInstanceOf(IdentityReconciliationError);

      await expect(
        service.setIdentityActive({
          playerId: actor.id,
          targetKey: authentikPlayerKey(duplicate.pk),
          active: true,
          reason: "Restore same-email duplicate before revoke check",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        service.revokeSessions({
          playerId: actor.id,
          targetKey: authentikPlayerKey(duplicate.pk),
          reason: "Revoke same-email duplicate sessions",
          confirm: "REVOKE",
        }),
      ).resolves.toMatchObject({ ok: true });

      await expect(findOrCreatePlayerByIdentifier(db, target.email)).resolves.toMatchObject({
        id: target.id,
        authentikSub: target.authentikSub,
      });
      await expect(
        findOrCreatePlayer(db, {
          sub: duplicate.uid,
          email: duplicate.email,
          username: duplicate.username,
          outsideId: null,
        }),
      ).rejects.toBeInstanceOf(IdentityReconciliationError);
    });

    it("deletes only zero-data identities and excludes protected Authentik accounts from mutations", async () => {
      const { actor, target } = await players("identity-delete");
      const platformUser = authentikUser(target, { pk: 10_201 });
      const orphan = authentikUser(null, { pk: 10_202 });
      const serviceAccount = authentikUser(target, {
        pk: 10_203,
        type: "service_account",
      });
      const akadmin = authentikUser(null, {
        pk: 10_204,
        username: "akadmin",
      });

      const authentik = authentikHarness({ users: [platformUser, orphan] });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      await expect(
        service.deleteIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(platformUser.pk),
          reason: "Unsafe platform identity delete",
          confirm: "DELETE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 409,
        title: "Identity has platform data",
      });
      await expect(
        service.deleteIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(orphan.pk),
          reason: "Remove duplicate login",
          confirm: "delete",
        }),
      ).resolves.toMatchObject({ ok: false, statusCode: 400 });
      await expect(
        service.deleteIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(orphan.pk),
          reason: "Remove duplicate login",
          confirm: "DELETE",
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(authentik.mutations).toEqual([{ kind: "deleteUser", pk: orphan.pk }]);
      expect(authentik.users().map((user) => user.pk)).toEqual([platformUser.pk]);
      const deleteAudit = await db.query.playerAdminAudit.findMany({
        where: eq(schema.playerAdminAudit.targetAuthentikSub, orphan.uid),
      });
      expect(deleteAudit.map((row) => row.outcome).sort()).toEqual(["requested", "succeeded"]);

      const protectedAuthentik = authentikHarness({ users: [serviceAccount, akadmin] });
      const protectedService = createPlayerManagementService({
        ...serviceOptions(),
        authentik: protectedAuthentik.client,
      });
      const roster = await protectedService.listPlayers({});
      expect(roster.items.some((item) => item.authentik?.pk === serviceAccount.pk)).toBe(false);
      expect(roster.items.some((item) => item.authentik?.pk === akadmin.pk)).toBe(false);
      await expect(
        protectedService.setIdentityActive({
          playerId: actor.id,
          targetKey: authentikPlayerKey(serviceAccount.pk),
          active: false,
          reason: "Must stay protected",
          confirm: "DEACTIVATE",
        }),
      ).resolves.toMatchObject({ ok: false, statusCode: 404 });
      await expect(
        protectedService.deleteIdentity({
          playerId: actor.id,
          targetKey: authentikPlayerKey(akadmin.pk),
          reason: "Must stay protected",
          confirm: "DELETE",
        }),
      ).resolves.toMatchObject({ ok: false, statusCode: 404 });
      expect(protectedAuthentik.mutations).toHaveLength(0);
    });

    it("rejects a data-bearing duplicate and performs a valid merge in explicit destructive order", async () => {
      const { actor, target, ordinary } = await players("identity-merge");
      const survivor = authentikUser(target, { pk: 10_301 });
      const dataBearingDuplicate = authentikUser(ordinary, { pk: 10_302 });
      const duplicate = authentikUser(null, { pk: 10_303 });
      const connection = sourceConnection(duplicate.pk, 20_303, "mt:303");
      const authentik = authentikHarness({
        users: [survivor, dataBearingDuplicate, duplicate],
        connections: [connection],
      });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      const canonicalEmail = `merged-${crypto.randomUUID()}@example.test`;

      await expect(
        service.mergeDuplicate({
          playerId: actor.id,
          survivorKey: authentikPlayerKey(survivor.pk),
          duplicateKey: authentikPlayerKey(dataBearingDuplicate.pk),
          email: canonicalEmail,
          reason: "Unsafe merge attempt",
          confirm: "MERGE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 409,
        title: "Duplicate has platform data",
      });
      expect(authentik.mutations).toHaveLength(0);

      await expect(
        service.mergeDuplicate({
          playerId: actor.id,
          survivorKey: authentikPlayerKey(survivor.pk),
          duplicateKey: authentikPlayerKey(duplicate.pk),
          email: canonicalEmail.toUpperCase(),
          reason: "Merge zero-data duplicate",
          confirm: "MERGE",
        }),
      ).resolves.toMatchObject({
        ok: true,
        redirectKey: authentikPlayerKey(survivor.pk),
      });
      expect(authentik.mutations).toEqual([
        { kind: "deleteSourceConnection", pk: connection.pk },
        { kind: "deleteUser", pk: duplicate.pk },
        { kind: "patchUser", pk: survivor.pk, patch: { email: canonicalEmail } },
      ]);
      expect(authentik.users().find((user) => user.pk === survivor.pk)?.email).toBe(canonicalEmail);
      expect(authentik.users().some((user) => user.pk === duplicate.pk)).toBe(false);
      const persisted = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(persisted?.email).toBe(canonicalEmail);
      const audit = await db.query.playerAdminAudit.findMany({
        where: eq(schema.playerAdminAudit.targetAuthentikSub, duplicate.uid),
      });
      expect(audit.map((row) => row.outcome).sort()).toEqual(["requested", "succeeded"]);
      expect(audit.find((row) => row.outcome === "succeeded")?.after).toMatchObject({
        survivorUserPk: survivor.pk,
        email: canonicalEmail,
        appliedSteps: [
          `source-connection-${connection.pk}-deleted`,
          "duplicate-user-deleted",
          "survivor-email-updated",
          "platform-email-updated",
        ],
      });
    });

    it("rejects a merge when a third Authentik identity owns the canonical email", async () => {
      const { actor, target } = await players("identity-merge-third-owner");
      const survivor = authentikUser(target, { pk: 10_351 });
      const duplicate = authentikUser(null, { pk: 10_352 });
      const thirdOwner = authentikUser(null, {
        pk: 10_353,
        email: `third-owner-${crypto.randomUUID()}@example.test`,
      });
      const authentik = authentikHarness({ users: [survivor, duplicate, thirdOwner] });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      await expect(
        service.mergeDuplicate({
          playerId: actor.id,
          survivorKey: authentikPlayerKey(survivor.pk),
          duplicateKey: authentikPlayerKey(duplicate.pk),
          email: thirdOwner.email,
          reason: "Exercise three-identity collision guard",
          confirm: "MERGE",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 409,
        title: "Canonical email has another owner",
      });
      expect(authentik.mutations).toHaveLength(0);
      expect(
        authentik
          .users()
          .map((user) => user.pk)
          .sort(),
      ).toEqual([survivor.pk, duplicate.pk, thirdOwner.pk].sort());
    });

    it("keeps a queued duplicate login blocked after merge deletes its upstream user", async () => {
      const { actor, target } = await players("identity-merge-jit-race");
      const survivor = authentikUser(target, { pk: 10_361 });
      const duplicate = authentikUser(null, { pk: 10_362 });
      let confirmDeleteStarted!: () => void;
      let releaseDelete!: () => void;
      const deleteStarted = new Promise<void>((resolve) => {
        confirmDeleteStarted = resolve;
      });
      const deleteRelease = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });
      const authentik = authentikHarness({
        users: [survivor, duplicate],
        afterDeleteUser: async (userPk) => {
          if (userPk !== duplicate.pk) return;
          confirmDeleteStarted();
          await deleteRelease;
        },
      });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });

      const merge = service.mergeDuplicate({
        playerId: actor.id,
        survivorKey: authentikPlayerKey(survivor.pk),
        duplicateKey: authentikPlayerKey(duplicate.pk),
        email: survivor.email,
        reason: "Merge duplicate while a stale login queues",
        confirm: "MERGE",
      });
      await deleteStarted;
      const queuedLogin = findOrCreatePlayer(db, {
        sub: duplicate.uid,
        email: duplicate.email,
        username: duplicate.username,
        outsideId: null,
      });
      const queuedLoginRejected = expect(queuedLogin).rejects.toBeInstanceOf(
        IdentityReconciliationError,
      );
      releaseDelete();

      await expect(merge).resolves.toMatchObject({ ok: true });
      await queuedLoginRejected;
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.authentikSub, duplicate.uid) }),
      ).resolves.toBeUndefined();
    });

    it("surfaces and audits the exact completed steps when a duplicate merge stops partway", async () => {
      const { actor, target } = await players("identity-merge-partial");
      const survivor = authentikUser(target, { pk: 10_401 });
      const duplicate = authentikUser(null, { pk: 10_402 });
      const connection = sourceConnection(duplicate.pk, 20_402, "mt:402");
      const authentik = authentikHarness({
        users: [survivor, duplicate],
        connections: [connection],
        failPatchUserPk: survivor.pk,
      });
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
      });
      const canonicalEmail = `partial-${crypto.randomUUID()}@example.test`;

      await expect(
        service.mergeDuplicate({
          playerId: actor.id,
          survivorKey: authentikPlayerKey(survivor.pk),
          duplicateKey: authentikPlayerKey(duplicate.pk),
          email: canonicalEmail,
          reason: "Exercise partial merge recovery",
          confirm: "MERGE",
        }),
      ).resolves.toMatchObject({ ok: false, statusCode: 502, partial: true });
      expect(authentik.mutations).toEqual([
        { kind: "deleteSourceConnection", pk: connection.pk },
        { kind: "deleteUser", pk: duplicate.pk },
        { kind: "patchUser", pk: survivor.pk, patch: { email: canonicalEmail } },
      ]);
      expect(authentik.users().some((user) => user.pk === duplicate.pk)).toBe(false);
      const persisted = await db.query.players.findFirst({
        where: eq(schema.players.id, target.id),
      });
      expect(persisted?.email).toBe(target.email);
      const audit = await db.query.playerAdminAudit.findMany({
        where: eq(schema.playerAdminAudit.targetAuthentikSub, duplicate.uid),
      });
      expect(audit.map((row) => row.outcome).sort()).toEqual(["failed", "requested"]);
      expect(audit.find((row) => row.outcome === "failed")?.after).toMatchObject({
        errorCode: "partial_external_write",
        appliedSteps: [`source-connection-${connection.pk}-deleted`, "duplicate-user-deleted"],
      });
      await expect(
        findOrCreatePlayer(db, {
          sub: duplicate.uid,
          email: duplicate.email,
          username: duplicate.username,
          outsideId: null,
        }),
      ).rejects.toBeInstanceOf(IdentityReconciliationError);
    });
  });

  describe("player management live orchestration", () => {
    it("filters system actors and keeps a confirmed NPC ban on the one enforcement path", async () => {
      const { actor, target, ordinary } = await players("npc-roster-ban");
      await db.update(schema.players).set({ isNpc: true }).where(eq(schema.players.id, target.id));
      const service = createPlayerManagementService(serviceOptions());

      const npcRoster = await service.listPlayers({ isNpc: "1", q: target.authentikSub });
      expect(npcRoster.items).toEqual([
        expect.objectContaining({
          isNpc: true,
          platform: expect.objectContaining({ id: target.id }),
        }),
      ]);
      expect(npcRoster.items.every((item) => item.isNpc)).toBe(true);

      const personRoster = await service.listPlayers({ isNpc: "0", q: target.authentikSub });
      expect(personRoster.items.some((item) => item.platform?.id === target.id)).toBe(false);
      const ordinaryRoster = await service.listPlayers({ isNpc: "0", q: ordinary.authentikSub });
      expect(ordinaryRoster.items.some((item) => item.platform?.id === ordinary.id)).toBe(true);

      await expect(
        service.banPlayer({
          playerId: actor.id,
          targetKey: platformPlayerKey(target.id),
          scope: "world",
          roomUrl: null,
          expiresAt: null,
          reason: "Intentional emergency NPC stop",
          confirm: "BAN",
        }),
      ).resolves.toMatchObject({ ok: true });

      await expect(
        db.query.playerBans.findFirst({
          where: and(
            eq(schema.playerBans.playerId, target.id),
            eq(schema.playerBans.reason, "Intentional emergency NPC stop"),
          ),
        }),
      ).resolves.toBeDefined();
      await expect(
        db.query.playerAdminAudit.findFirst({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, target.id),
            eq(schema.playerAdminAudit.action, "player.ban"),
            eq(schema.playerAdminAudit.outcome, "succeeded"),
          ),
        }),
      ).resolves.toBeDefined();
    });

    it("keeps kicks and bans available when Authentik inventory fails", async () => {
      const { actor, target, ordinary } = await players("optional-auth-error");
      const authentik = completeAuthentikHarness(actor, target, ordinary);
      vi.mocked(authentik.client.listUsers).mockRejectedValue(
        new AuthentikAdminError("list users", "Authentik inventory unavailable."),
      );
      const livePresence: PlayerLivePresence = {
        observationAvailable: vi.fn(async () => true),
        presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
          status: "online",
          rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
          observedAt: new Date(),
        })),
        kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => ({
          status: "confirmed",
          roomId: roomUrl,
          userUuid,
          observedConnections: 0,
        })),
        close: vi.fn<PlayerLivePresence["close"]>(),
      };
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
        livePresence,
      });
      const targetKey = platformPlayerKey(target.id);

      await expect(service.getPlayerDetail(targetKey)).resolves.toMatchObject({
        protectedIdentity: false,
        sessionsAvailability: "error",
      });
      await expect(
        service.updatePermissions({
          playerId: actor.id,
          targetKey,
          isStaff: true,
          isGm: false,
          isNpc: false,
          expectedUpdatedAt: target.updatedAt.toISOString(),
          reason: "Failed optional inventory must not block platform permissions",
          confirm: "",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        service.kickPlayer({
          playerId: actor.id,
          targetKey,
          roomUrl: ROOM_URL,
          reason: "Optional identity inventory is unrelated to live moderation",
          confirm: "KICK",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        service.banPlayer({
          playerId: actor.id,
          targetKey,
          scope: "world",
          roomUrl: null,
          expiresAt: null,
          reason: "Optional identity inventory is unrelated to platform bans",
          confirm: "BAN",
        }),
      ).resolves.toMatchObject({ ok: true });
      const ban = await db.query.playerBans.findFirst({
        where: and(
          eq(schema.playerBans.playerId, target.id),
          eq(schema.playerBans.reason, "Optional identity inventory is unrelated to platform bans"),
        ),
      });
      await expect(
        service.unbanPlayer({
          playerId: actor.id,
          targetKey,
          banId: ban!.id,
          reason: "Lift optional-auth regression ban",
          confirm: "UNBAN",
        }),
      ).resolves.toMatchObject({ ok: true });

      expect(livePresence.kick).toHaveBeenCalledOnce();
    });

    it("rechecks live presence, records an unconfirmed kick, and applies the room-ban fallback", async () => {
      const { actor, target, ordinary } = await players("kick");
      const authentik = completeAuthentikHarness(actor, target, ordinary);
      const livePresence: PlayerLivePresence = {
        observationAvailable: vi.fn(async () => true),
        presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
          status: "online",
          rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
          observedAt: new Date(),
        })),
        kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => ({
          status: "unconfirmed",
          roomId: roomUrl,
          userUuid,
          observedConnections: 1,
          reason: "timeout",
        })),
        close: vi.fn<PlayerLivePresence["close"]>(),
      };
      const service = createPlayerManagementService({
        ...serviceOptions(),
        authentik: authentik.client,
        livePresence,
      });
      const reason = "x".repeat(2_000);

      const result = await service.kickPlayer({
        playerId: actor.id,
        targetKey: platformPlayerKey(target.id),
        roomUrl: ROOM_URL,
        reason,
        confirm: "KICK",
      });
      expect(result).toMatchObject({ ok: true });
      expect(result.ok && result.notice).toContain("next room transition");

      const [ban] = await db
        .select()
        .from(schema.playerBans)
        .where(eq(schema.playerBans.playerId, target.id));
      expect(ban).toMatchObject({ scope: "room", roomUrl: ROOM_URL, reason });
      const audit = await db.query.playerAdminAudit.findMany({
        where: eq(schema.playerAdminAudit.targetPlayerId, target.id),
      });
      expect(audit.map((row) => `${row.action}:${row.outcome}`).sort()).toEqual([
        "game.player.kick:requested",
        "game.player.kick:succeeded",
        "player.ban:succeeded",
      ]);

      const forbidden = await service.kickPlayer({
        playerId: ordinary.id,
        targetKey: platformPlayerKey(target.id),
        roomUrl: ROOM_URL,
        reason: "unauthorized",
        confirm: "KICK",
      });
      expect(forbidden).toMatchObject({ ok: false, statusCode: 403 });
      expect(target.gameUserUuid).toBe(target.authentikSub);
      expect(livePresence.kick).toHaveBeenCalledExactlyOnceWith(
        target.gameUserUuid,
        ROOM_URL,
        reason,
      );
    });

    it("keeps a live kick bound to the durable game identity while Authentik converges", async () => {
      const { actor, target } = await players("kick-target-identity-race");
      const originalGameUserUuid = target.gameUserUuid;
      const transactionPause = pauseTransactionBeforeCallback(1);
      const livePresence: PlayerLivePresence = {
        observationAvailable: vi.fn(async () => true),
        presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
          status: "online",
          rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
          observedAt: new Date(),
        })),
        kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => ({
          status: "confirmed",
          roomId: roomUrl,
          userUuid,
          observedConnections: 1,
        })),
        close: vi.fn<PlayerLivePresence["close"]>(),
      };
      const service = createPlayerManagementService({
        ...serviceOptions(),
        db: transactionPause.db,
        livePresence,
      });
      const reason = "Keep a kick bound to the stable game identity";
      const mutation = service.kickPlayer({
        playerId: actor.id,
        targetKey: platformPlayerKey(target.id),
        roomUrl: ROOM_URL,
        reason,
        confirm: "KICK",
      });

      await transactionPause.entered;
      try {
        await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT set_config(
              'manytowns.authentik_sub_reconciliation_protocol',
              'preserve-game-user-uuid@1',
              true
            )`,
          );
          await tx
            .update(schema.players)
            .set({ authentikSub: `canonical-kick-sub-${crypto.randomUUID()}` })
            .where(eq(schema.players.id, target.id));
        });
      } finally {
        transactionPause.release();
      }

      await expect(mutation).resolves.toMatchObject({ ok: true });
      expect(livePresence.presenceFor).toHaveBeenCalledWith(originalGameUserUuid);
      expect(livePresence.kick).toHaveBeenCalledExactlyOnceWith(
        originalGameUserUuid,
        ROOM_URL,
        reason,
      );

      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "game.player.kick"),
          eq(schema.playerAdminAudit.reason, reason),
        ),
      });
      expect(audit.map((row) => row.outcome).sort()).toEqual(["requested", "succeeded"]);
      expect(new Set(audit.map((row) => row.correlationId)).size).toBe(1);
      expect(audit[0]?.correlationId).toEqual(expect.any(String));
    });

    it("reports a confirmed kick outcome as unconfirmed when its terminal transaction rolls back", async () => {
      const { actor, target } = await players("kick-terminal-audit-failure");
      const livePresence: PlayerLivePresence = {
        observationAvailable: vi.fn(async () => true),
        presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
          status: "online",
          rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
          observedAt: new Date(),
        })),
        kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => ({
          status: "confirmed",
          roomId: roomUrl,
          userUuid,
          observedConnections: 0,
        })),
        close: vi.fn<PlayerLivePresence["close"]>(),
      };
      const service = createPlayerManagementService({
        ...serviceOptions(),
        db: failTransactionAfterCallback(1),
        livePresence,
      });

      await expect(
        service.kickPlayer({
          playerId: actor.id,
          targetKey: platformPlayerKey(target.id),
          roomUrl: ROOM_URL,
          reason: "Exercise terminal audit rollback after a confirmed kick",
          confirm: "KICK",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 503,
        title: "Change outcome unconfirmed",
        partial: true,
        message:
          "The terminal success audit was written, but its transaction commit was not yet visible during reconciliation. Stop and reconcile before retrying.",
      });
      expect(livePresence.kick).toHaveBeenCalledOnce();

      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "game.player.kick"),
        ),
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        correlationId: expect.any(String),
        outcome: "requested",
      });
    });

    it("fails world bans closed without housing lifecycle wiring while leaving room bans available", async () => {
      const { actor, target } = await players("ban-housing-required");
      const service = createPlayerManagementService({
        ...serviceOptions(),
        prepareWorldPlotClaims: undefined,
      });
      const targetKey = platformPlayerKey(target.id);

      const world = await service.banPlayer({
        playerId: actor.id,
        targetKey,
        scope: "world",
        roomUrl: null,
        expiresAt: null,
        reason: "World ban must not bypass housing release",
        confirm: "BAN",
      });
      expect(world).toEqual({
        ok: false,
        statusCode: 503,
        title: "Property release unavailable",
        message:
          "The world ban was not applied because the property lifecycle is unavailable. Check service configuration before retrying.",
      });

      const room = await service.banPlayer({
        playerId: actor.id,
        targetKey,
        scope: "room",
        roomUrl: ROOM_URL,
        expiresAt: null,
        reason: "Room ban remains non-evicting",
        confirm: "BAN",
      });
      expect(room).toMatchObject({ ok: true });
      const bans = await db.query.playerBans.findMany({
        where: eq(schema.playerBans.playerId, target.id),
      });
      expect(bans.map((ban) => ban.scope)).toEqual(["room"]);
    });

    it.each([
      ["changed", "claim_owner_changed", 409, 409, "Property ownership changed"],
      ["unavailable", "plot_release_unavailable", 503, 503, "Property release unavailable"],
    ])(
      "maps a %s world-ban housing failure without exposing internals",
      async (_label, code, lifecycleStatus, expectedStatus, expectedTitle) => {
        const { actor, target } = await players(`ban-housing-${code}`);
        const sensitive = `private-map-detail-${crypto.randomUUID()}`;
        const service = createPlayerManagementService({
          ...serviceOptions(),
          prepareWorldPlotClaims: async () => {
            throw new PlotClaimLifecycleError(code, lifecycleStatus, sensitive);
          },
        });

        const result = await service.banPlayer({
          playerId: actor.id,
          targetKey: platformPlayerKey(target.id),
          scope: "world",
          roomUrl: null,
          expiresAt: null,
          reason: "Exercise safe housing failure mapping",
          confirm: "BAN",
        });

        expect(result).toMatchObject({
          ok: false,
          statusCode: expectedStatus,
          title: expectedTitle,
        });
        expect(JSON.stringify(result)).not.toContain(sensitive);
        expect(
          await db.query.playerBans.findFirst({
            where: and(
              eq(schema.playerBans.playerId, target.id),
              eq(schema.playerBans.reason, "Exercise safe housing failure mapping"),
            ),
          }),
        ).toBeUndefined();
      },
    );

    it("reconciles committed local ban and lift audits after their commit acknowledgement is lost", async () => {
      const banPlayers = await players("ban-commit-ack-lost");
      const banReason = "Reconcile a committed ban after acknowledgement loss";
      const banService = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFail(1),
      });

      await expect(
        banService.banPlayer({
          playerId: banPlayers.actor.id,
          targetKey: platformPlayerKey(banPlayers.target.id),
          scope: "room",
          roomUrl: ROOM_URL,
          expiresAt: null,
          reason: banReason,
          confirm: "BAN",
        }),
      ).resolves.toMatchObject({ ok: true });
      const committedBans = await db.query.playerBans.findMany({
        where: and(
          eq(schema.playerBans.playerId, banPlayers.target.id),
          eq(schema.playerBans.reason, banReason),
        ),
      });
      expect(committedBans).toHaveLength(1);
      const banAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, banPlayers.target.id),
          eq(schema.playerAdminAudit.action, "player.ban"),
          eq(schema.playerAdminAudit.reason, banReason),
        ),
      });
      expect(banAudit).toHaveLength(1);
      expect(banAudit[0]).toMatchObject({
        correlationId: expect.any(String),
        outcome: "succeeded",
        after: { banId: committedBans[0]!.id },
      });

      const liftPlayers = await players("lift-commit-ack-lost");
      const setupService = createPlayerManagementService(serviceOptions());
      const setupReason = "Create the ban used by the lost lift acknowledgement test";
      await expect(
        setupService.banPlayer({
          playerId: liftPlayers.actor.id,
          targetKey: platformPlayerKey(liftPlayers.target.id),
          scope: "room",
          roomUrl: ROOM_URL,
          expiresAt: null,
          reason: setupReason,
          confirm: "BAN",
        }),
      ).resolves.toMatchObject({ ok: true });
      const activeBan = await db.query.playerBans.findFirst({
        where: and(
          eq(schema.playerBans.playerId, liftPlayers.target.id),
          eq(schema.playerBans.reason, setupReason),
        ),
      });
      const liftReason = "Reconcile a committed lift after acknowledgement loss";
      const liftService = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFail(1),
      });

      await expect(
        liftService.unbanPlayer({
          playerId: liftPlayers.actor.id,
          targetKey: platformPlayerKey(liftPlayers.target.id),
          banId: activeBan!.id,
          reason: liftReason,
          confirm: "UNBAN",
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        db.query.playerBans.findFirst({ where: eq(schema.playerBans.id, activeBan!.id) }),
      ).resolves.toMatchObject({ liftedAt: expect.any(Date) });
      const liftAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, liftPlayers.target.id),
          eq(schema.playerAdminAudit.action, "player.unban"),
          eq(schema.playerAdminAudit.reason, liftReason),
        ),
      });
      expect(liftAudit).toHaveLength(1);
      expect(liftAudit[0]).toMatchObject({
        correlationId: expect.any(String),
        outcome: "succeeded",
        after: { banId: activeBan!.id },
      });
    });

    it("reports committed local moderation as unconfirmed when its success audit lookup misses", async () => {
      const banPlayers = await players("ban-commit-ack-audit-miss");
      const banReason = "Hide the committed ban audit during reconciliation";
      const banService = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFailWithAuditLookupMiss(1),
      });

      await expect(
        banService.banPlayer({
          playerId: banPlayers.actor.id,
          targetKey: platformPlayerKey(banPlayers.target.id),
          scope: "room",
          roomUrl: ROOM_URL,
          expiresAt: null,
          reason: banReason,
          confirm: "BAN",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 503,
        title: "Ban outcome unconfirmed",
        partial: true,
      });
      const committedBans = await db.query.playerBans.findMany({
        where: and(
          eq(schema.playerBans.playerId, banPlayers.target.id),
          eq(schema.playerBans.reason, banReason),
        ),
      });
      expect(committedBans).toHaveLength(1);
      const banAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, banPlayers.target.id),
          eq(schema.playerAdminAudit.action, "player.ban"),
          eq(schema.playerAdminAudit.reason, banReason),
        ),
      });
      expect(banAudit).toHaveLength(1);
      expect(banAudit[0]).toMatchObject({
        correlationId: expect.any(String),
        outcome: "succeeded",
        after: { banId: committedBans[0]!.id },
      });

      const liftPlayers = await players("lift-commit-ack-audit-miss");
      const setupReason = "Create the ban used by the hidden lift audit test";
      const setupService = createPlayerManagementService(serviceOptions());
      await expect(
        setupService.banPlayer({
          playerId: liftPlayers.actor.id,
          targetKey: platformPlayerKey(liftPlayers.target.id),
          scope: "room",
          roomUrl: ROOM_URL,
          expiresAt: null,
          reason: setupReason,
          confirm: "BAN",
        }),
      ).resolves.toMatchObject({ ok: true });
      const activeBan = await db.query.playerBans.findFirst({
        where: and(
          eq(schema.playerBans.playerId, liftPlayers.target.id),
          eq(schema.playerBans.reason, setupReason),
        ),
      });
      const liftReason = "Hide the committed lift audit during reconciliation";
      const liftService = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFailWithAuditLookupMiss(1),
      });

      await expect(
        liftService.unbanPlayer({
          playerId: liftPlayers.actor.id,
          targetKey: platformPlayerKey(liftPlayers.target.id),
          banId: activeBan!.id,
          reason: liftReason,
          confirm: "UNBAN",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 503,
        title: "Ban lift outcome unconfirmed",
        partial: true,
      });
      await expect(
        db.query.playerBans.findFirst({ where: eq(schema.playerBans.id, activeBan!.id) }),
      ).resolves.toMatchObject({ liftedAt: expect.any(Date) });
      const liftAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, liftPlayers.target.id),
          eq(schema.playerAdminAudit.action, "player.unban"),
          eq(schema.playerAdminAudit.reason, liftReason),
        ),
      });
      expect(liftAudit).toHaveLength(1);
      expect(liftAudit[0]).toMatchObject({
        correlationId: expect.any(String),
        outcome: "succeeded",
        after: { banId: activeBan!.id },
      });
    });

    it("does not append a failed kick audit when post-commit reconciliation cannot see success", async () => {
      const { actor, target } = await players("kick-commit-ack-audit-miss");
      const reason = "Hide the committed kick audit during reconciliation";
      const livePresence: PlayerLivePresence = {
        observationAvailable: vi.fn(async () => true),
        presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
          status: "online",
          rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
          observedAt: new Date(),
        })),
        kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => ({
          status: "confirmed",
          roomId: roomUrl,
          userUuid,
          observedConnections: 1,
        })),
        close: vi.fn<PlayerLivePresence["close"]>(),
      };
      const service = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFailWithAuditLookupMiss(1),
        livePresence,
      });

      await expect(
        service.kickPlayer({
          playerId: actor.id,
          targetKey: platformPlayerKey(target.id),
          roomUrl: ROOM_URL,
          reason,
          confirm: "KICK",
        }),
      ).resolves.toMatchObject({
        ok: false,
        statusCode: 503,
        title: "Change outcome unconfirmed",
        partial: true,
      });
      expect(livePresence.kick).toHaveBeenCalledOnce();

      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.action, "game.player.kick"),
          eq(schema.playerAdminAudit.reason, reason),
        ),
      });
      expectSingleCorrelatedAuditPair(audit);
    });

    it("reconciles a committed unconfirmed-kick fallback without duplicating its ban or audits", async () => {
      const { actor, target } = await players("kick-fallback-commit-ack-lost");
      const reason = "Reconcile the committed fallback after acknowledgement loss";
      const livePresence: PlayerLivePresence = {
        observationAvailable: vi.fn(async () => true),
        presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
          status: "online",
          rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
          observedAt: new Date(),
        })),
        kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => ({
          status: "unconfirmed",
          roomId: roomUrl,
          userUuid,
          observedConnections: 1,
          reason: "timeout",
        })),
        close: vi.fn<PlayerLivePresence["close"]>(),
      };
      const service = createPlayerManagementService({
        ...serviceOptions(),
        db: commitTransactionThenFail(1),
        livePresence,
      });

      const result = await service.kickPlayer({
        playerId: actor.id,
        targetKey: platformPlayerKey(target.id),
        roomUrl: ROOM_URL,
        reason,
        confirm: "KICK",
      });
      expect(result).toMatchObject({ ok: true });
      expect(result.ok && result.notice).toContain("next room transition");
      expect(livePresence.kick).toHaveBeenCalledOnce();

      const fallbackBans = await db.query.playerBans.findMany({
        where: and(eq(schema.playerBans.playerId, target.id), eq(schema.playerBans.reason, reason)),
      });
      expect(fallbackBans).toHaveLength(1);
      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target.id),
          eq(schema.playerAdminAudit.reason, reason),
          or(
            eq(schema.playerAdminAudit.action, "player.ban"),
            eq(schema.playerAdminAudit.action, "game.player.kick"),
          ),
        ),
      });
      expect(audit.map((row) => `${row.action}:${row.outcome}`).sort()).toEqual([
        "game.player.kick:requested",
        "game.player.kick:succeeded",
        "player.ban:succeeded",
      ]);
      const correlationIds = new Set(audit.map((row) => row.correlationId));
      expect(correlationIds.size).toBe(1);
      expect([...correlationIds][0]).toEqual(expect.any(String));
      expect(
        audit.find((row) => row.action === "player.ban" && row.outcome === "succeeded")?.after,
      ).toMatchObject({ banId: fallbackBans[0]!.id });
    });

    it(
      "holds moderator authority through ban, lift, and live-kick mutation boundaries",
      { timeout: LOCK_POLL_TEST_TIMEOUT_MS },
      async () => {
        const banPlayers = await players("moderator-lock-ban");
        const banPause = pauseTransactionAfterCallback(1);
        const banService = createPlayerManagementService({
          ...serviceOptions(),
          db: banPause.db,
        });
        const banReason = "Hold moderator authority through ban commit";
        const banMutation = banService.banPlayer({
          playerId: banPlayers.actor.id,
          targetKey: platformPlayerKey(banPlayers.target.id),
          scope: "room",
          roomUrl: ROOM_URL,
          expiresAt: null,
          reason: banReason,
          confirm: "BAN",
        });
        await banPause.callbackCompleted;
        const banDemotion = db
          .update(schema.players)
          .set({ isStaff: false, isGm: false })
          .where(eq(schema.players.id, banPlayers.actor.id))
          .execute();
        try {
          expect(await waitForBlockedTransactionLock()).toBe(true);
          await expectStillPending(banDemotion);
        } finally {
          banPause.release();
        }
        await expect(banMutation).resolves.toMatchObject({ ok: true });
        await banDemotion;
        const banAudit = await db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, banPlayers.target.id),
            eq(schema.playerAdminAudit.action, "player.ban"),
            eq(schema.playerAdminAudit.reason, banReason),
          ),
        });
        expect(banAudit).toHaveLength(1);
        expect(banAudit[0]).toMatchObject({
          correlationId: expect.any(String),
          outcome: "succeeded",
        });

        const liftPlayers = await players("moderator-lock-lift");
        const setupService = createPlayerManagementService(serviceOptions());
        const banResult = await setupService.banPlayer({
          playerId: liftPlayers.actor.id,
          targetKey: platformPlayerKey(liftPlayers.target.id),
          scope: "room",
          roomUrl: ROOM_URL,
          expiresAt: null,
          reason: "Create ban for lift authority test",
          confirm: "BAN",
        });
        expect(banResult).toMatchObject({ ok: true });
        const existingBan = await db.query.playerBans.findFirst({
          where: and(
            eq(schema.playerBans.playerId, liftPlayers.target.id),
            eq(schema.playerBans.reason, "Create ban for lift authority test"),
          ),
        });
        const liftReason = "Hold moderator authority through lift commit";
        const liftPause = pauseTransactionAfterCallback(1);
        const liftService = createPlayerManagementService({
          ...serviceOptions(),
          db: liftPause.db,
        });
        const liftMutation = liftService.unbanPlayer({
          playerId: liftPlayers.actor.id,
          targetKey: platformPlayerKey(liftPlayers.target.id),
          banId: existingBan!.id,
          reason: liftReason,
          confirm: "UNBAN",
        });
        await liftPause.callbackCompleted;
        const liftDemotion = db
          .update(schema.players)
          .set({ isStaff: false, isGm: false })
          .where(eq(schema.players.id, liftPlayers.actor.id))
          .execute();
        try {
          expect(await waitForBlockedTransactionLock()).toBe(true);
          await expectStillPending(liftDemotion);
        } finally {
          liftPause.release();
        }
        await expect(liftMutation).resolves.toMatchObject({ ok: true });
        await liftDemotion;
        const liftAudit = await db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, liftPlayers.target.id),
            eq(schema.playerAdminAudit.action, "player.unban"),
            eq(schema.playerAdminAudit.reason, liftReason),
          ),
        });
        expect(liftAudit).toHaveLength(1);
        expect(liftAudit[0]).toMatchObject({
          correlationId: expect.any(String),
          outcome: "succeeded",
        });

        const kickPlayers = await players("moderator-lock-kick");
        const livePresence: PlayerLivePresence = {
          observationAvailable: vi.fn(async () => true),
          presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
            status: "online",
            rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
            observedAt: new Date(),
          })),
          kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => {
            return {
              status: "confirmed",
              roomId: roomUrl,
              userUuid,
              observedConnections: 1,
            };
          }),
          close: vi.fn<PlayerLivePresence["close"]>(),
        };
        const kickPause = pauseTransactionAfterCallback(1);
        const kickService = createPlayerManagementService({
          ...serviceOptions(),
          db: kickPause.db,
          livePresence,
        });
        const kickReason = "Hold moderator authority through live kick";
        const kickMutation = kickService.kickPlayer({
          playerId: kickPlayers.actor.id,
          targetKey: platformPlayerKey(kickPlayers.target.id),
          roomUrl: ROOM_URL,
          reason: kickReason,
          confirm: "KICK",
        });
        await kickPause.callbackCompleted;
        const kickDemotion = db
          .update(schema.players)
          .set({ isStaff: false, isGm: false })
          .where(eq(schema.players.id, kickPlayers.actor.id))
          .execute();
        try {
          expect(await waitForBlockedTransactionLock()).toBe(true);
          await expectStillPending(kickDemotion);
        } finally {
          kickPause.release();
        }
        await expect(kickMutation).resolves.toMatchObject({ ok: true });
        await kickDemotion;
        expect(livePresence.kick).toHaveBeenCalledOnce();
        const kickAudit = await db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, kickPlayers.target.id),
            eq(schema.playerAdminAudit.action, "game.player.kick"),
            eq(schema.playerAdminAudit.reason, kickReason),
          ),
        });
        expectSingleCorrelatedAuditPair(kickAudit);
      },
    );

    it(
      "serializes concurrent A-to-B and B-to-A moderation through ordered player-row locks",
      { timeout: LOCK_POLL_TEST_TIMEOUT_MS },
      async () => {
        const { actor: first, target: second } = await players("cross-moderation-lock-order");
        await db
          .update(schema.players)
          .set({ isStaff: true, isGm: true })
          .where(eq(schema.players.id, second.id));
        const entered: Array<Promise<void>> = [];
        const releases: Array<Promise<void>> = [];
        const markEntered: Array<() => void> = [];
        const release: Array<() => void> = [];
        for (let index = 0; index < 2; index += 1) {
          entered.push(
            new Promise<void>((resolve) => {
              markEntered[index] = resolve;
            }),
          );
          releases.push(
            new Promise<void>((resolve) => {
              release[index] = resolve;
            }),
          );
        }
        let operationCount = 0;
        const livePresence: PlayerLivePresence = {
          observationAvailable: vi.fn(async () => true),
          presenceFor: vi.fn<PlayerLivePresence["presenceFor"]>(async () => ({
            status: "online",
            rooms: [{ roomUrl: ROOM_URL, connections: 1 }],
            observedAt: new Date(),
          })),
          kick: vi.fn<PlayerLivePresence["kick"]>(async (userUuid, roomUrl) => {
            const index = operationCount++;
            markEntered[index]!();
            await releases[index];
            return {
              status: "confirmed",
              roomId: roomUrl,
              userUuid,
              observedConnections: 1,
            };
          }),
          close: vi.fn<PlayerLivePresence["close"]>(),
        };
        const service = createPlayerManagementService({
          ...serviceOptions(),
          livePresence,
        });
        const secondTransaction = pauseTransactionInsideDatabase(1);
        const secondService = createPlayerManagementService({
          ...serviceOptions(),
          db: secondTransaction.db,
          livePresence,
        });
        const firstReason = "A moderates B under the ordered player lock";
        const secondReason = "B moderates A under the ordered player lock";
        // Commit the second request audit, then pause its operation transaction
        // before row locking. Starting it after the first operation holds the
        // player rows would test the audit foreign key wait instead.
        const lockSequenceDeadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
        const secondMutation = secondService.kickPlayer({
          playerId: second.id,
          targetKey: platformPlayerKey(first.id),
          roomUrl: ROOM_URL,
          reason: secondReason,
          confirm: "KICK",
        });
        let firstMutation: ReturnType<typeof service.kickPlayer> | undefined;

        try {
          const secondBackendPid = await waitForMutationPhase(
            secondTransaction.callbackEntered,
            secondMutation,
            "second_operation_transaction",
            lockSequenceDeadline,
          );
          firstMutation = service.kickPlayer({
            playerId: first.id,
            targetKey: platformPlayerKey(second.id),
            roomUrl: ROOM_URL,
            reason: firstReason,
            confirm: "KICK",
          });
          await waitForMutationPhase(
            entered[0]!,
            firstMutation,
            "first_kick",
            lockSequenceDeadline,
          );
          expect(livePresence.kick).toHaveBeenCalledTimes(1);
          secondTransaction.release();
          expect(
            await waitForBlockedTransactionLockByBackend(secondBackendPid, lockSequenceDeadline),
          ).toBe(true);
          await expectStillPending(entered[1]!);
          release[0]!();
          await waitForMutationPhase(
            entered[1]!,
            secondMutation,
            "second_kick",
            lockSequenceDeadline,
          );
          release[1]!();
          await expect(Promise.all([firstMutation, secondMutation])).resolves.toEqual([
            expect.objectContaining({ ok: true }),
            expect.objectContaining({ ok: true }),
          ]);
          expect(livePresence.kick).toHaveBeenCalledTimes(2);

          for (const [targetPlayerId, reason] of [
            [second.id, firstReason],
            [first.id, secondReason],
          ] as const) {
            const audit = await db.query.playerAdminAudit.findMany({
              where: and(
                eq(schema.playerAdminAudit.targetPlayerId, targetPlayerId),
                eq(schema.playerAdminAudit.action, "game.player.kick"),
                eq(schema.playerAdminAudit.reason, reason),
              ),
            });
            expectSingleCorrelatedAuditPair(audit);
          }
        } finally {
          secondTransaction.release();
          release[0]!();
          release[1]!();
          await Promise.allSettled([secondMutation, ...(firstMutation ? [firstMutation] : [])]);
        }
      },
    );

    it("projects the global report queue and merge audit without exposing unknown JSON", async () => {
      const { actor, target } = await players("report-visibility");
      const firstReason = `Visible report ${crypto.randomUUID()}`;
      const orphanReason = `Deleted-target report ${crypto.randomUUID()}`;
      const deletedSub = `deleted-duplicate-${crypto.randomUUID()}`;
      await db.insert(schema.playerAdminAudit).values([
        {
          actorPlayerId: actor.id,
          targetPlayerId: target.id,
          targetAuthentikSub: target.authentikSub,
          action: "wa.player_report",
          outcome: "succeeded",
          before: null,
          after: {
            roomUrl: ROOM_URL,
            mtAuthToken: "must-never-be-projected",
          },
          reason: firstReason,
          createdAt: new Date("2026-07-22T14:00:00.000Z"),
        },
        {
          actorPlayerId: actor.id,
          targetPlayerId: null,
          targetAuthentikSub: deletedSub,
          action: "wa.player_report",
          outcome: "succeeded",
          before: null,
          after: { roomUrl: ROOM_URL },
          reason: orphanReason,
          createdAt: new Date("2026-07-22T14:01:00.000Z"),
        },
        {
          actorPlayerId: actor.id,
          targetPlayerId: null,
          targetAuthentikSub: deletedSub,
          action: "authentik.user.merge_duplicate",
          outcome: "failed",
          before: {
            survivor: {
              userPk: 22_001,
              authentikSub: target.authentikSub,
              email: target.email,
              displayName: target.displayName,
              mtAuthToken: "also-must-never-be-projected",
            },
            duplicate: { userPk: 22_002, authentikSub: deletedSub },
          },
          after: {
            errorCode: "partial_external_write",
            appliedSteps: [
              "source-connection-31-deleted",
              "duplicate-user-deleted",
              "unsafe step with spaces",
            ],
            encryptedToken: "must-never-be-projected",
          },
          reason: "Repair split identity",
          createdAt: new Date("2026-07-22T14:02:00.000Z"),
        },
      ]);
      const service = createPlayerManagementService(serviceOptions());

      const reports = await service.listReports();
      const visible = reports.items.find((report) => report.reason === firstReason);
      const orphaned = reports.items.find((report) => report.reason === orphanReason);
      expect(visible).toMatchObject({
        reporterPlayerId: actor.id,
        reporterDisplayName: actor.displayName,
        targetPlayerId: target.id,
        targetDisplayName: target.displayName,
        targetKey: platformPlayerKey(target.id),
        roomUrl: ROOM_URL,
      });
      expect(orphaned).toMatchObject({
        targetPlayerId: null,
        targetAuthentikSub: deletedSub,
        targetDisplayName: null,
        targetKey: null,
      });
      expect(JSON.stringify(reports)).not.toContain("must-never-be-projected");

      const detail = await service.getPlayerDetail(platformPlayerKey(target.id));
      const mergeAudit = detail?.audit.find(
        (entry) => entry.action === "authentik.user.merge_duplicate",
      );
      expect(mergeAudit).toMatchObject({
        actorPlayerId: actor.id,
        actorDisplayName: actor.displayName,
        reason: "Repair split identity",
      });
      expect(mergeAudit?.beforeSummary).toContain(
        `Survivor: user 22001 · ${target.authentikSub} · ${target.email} · ${target.displayName}`,
      );
      expect(mergeAudit?.afterSummary).toContain(
        "Applied steps: source-connection-31-deleted, duplicate-user-deleted",
      );
      expect(JSON.stringify(mergeAudit)).not.toContain("must-never-be-projected");
      expect(JSON.stringify(mergeAudit)).not.toContain("unsafe step with spaces");
    });
  });
}
