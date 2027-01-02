import { randomUUID } from "node:crypto";
import { and, eq, schema, type Db } from "@manytowns/db";
import { describe, expect, it, vi } from "vitest";
import {
  AuthentikAdminError,
  AUTHENTIK_NPC_MARKER_ATTRIBUTE,
  createAuthentikAdminClient,
  PLAYER_MANAGEMENT_SERVICE_ACCOUNT,
  type AuthentikAdminClient,
  type AuthentikSourceConnection,
  type AuthentikUser,
} from "../../src/authentik/admin-client.ts";
import { findOrCreatePlayerByIdentifier } from "../../src/identity.ts";
import { getCatalog, isWearableBy } from "../../src/lpc-catalog.ts";
import { createPlayerManagementService } from "../../src/player-management/service.ts";
import { renderPlayerRoster } from "../../src/routes/manager/players-page.ts";
import {
  createNpcRuntimeAdminService,
  npcRuntimeKeyForDisplayName,
  type NpcRuntimeCreateInput,
  type NpcRuntimeIdentityAdmin,
} from "../../src/routes/manager/npc-runtimes.ts";
import { createNpcRuntimeSupervisorService } from "../../src/routes/npc-runtimes.ts";
import { signRoomToken } from "../../src/room-token.ts";
import { app, config, db } from "../support/api-harness.ts";

const AUTHENTIK_DATE = "2026-08-15T12:00:00.000Z";
const NPC_SERVICE_ACCOUNT_ATTRIBUTES = { "goauthentik.io/user/token-expires": false };

function nonce(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12);
}

function uniqueDisplayName(prefix: string): string {
  return `${prefix} ${nonce()}`;
}

function inputFor(
  displayName: string,
  overrides: Partial<Omit<NpcRuntimeCreateInput, "displayName">> = {},
): NpcRuntimeCreateInput {
  const key = npcRuntimeKeyForDisplayName(displayName);
  if (!key) throw new Error("test display name did not produce an NPC key");
  return {
    displayName,
    roomPath: `maps/npc-tests/${key}.wam`,
    scenarioKey: "wick-gate",
    ...overrides,
    scheduleWindow: overrides.scheduleWindow ?? null,
    requireAudience: overrides.requireAudience ?? true,
    speechGapSeconds: overrides.speechGapSeconds ?? null,
    startOffsetSeconds: overrides.startOffsetSeconds ?? null,
  };
}

function authentikUser(
  input: Pick<AuthentikUser, "pk" | "username" | "uid"> & Partial<AuthentikUser>,
): AuthentikUser {
  return {
    pk: input.pk,
    username: input.username,
    name: input.name ?? input.username,
    isActive: input.isActive ?? true,
    lastLogin: input.lastLogin ?? null,
    dateJoined: input.dateJoined ?? AUTHENTIK_DATE,
    isSuperuser: input.isSuperuser ?? false,
    email: input.email ?? "",
    uid: input.uid,
    path: input.path ?? "users",
    type: input.type ?? "internal",
    uuid: input.uuid ?? randomUUID(),
    lastUpdated: input.lastUpdated ?? AUTHENTIK_DATE,
    ...(input.sourceEmail === undefined ? {} : { sourceEmail: input.sourceEmail }),
  };
}

function fakeAuthentik(
  options: {
    users?: AuthentikUser[];
    createdUid?: string;
    acceptCreateThenStatus?: number | null;
    beforeDelete?: (userPk: number) => void | Promise<void>;
  } = {},
) {
  let users = (options.users ?? []).map((user) => ({ ...user }));
  let nextPk = Math.max(800_000, ...users.map((user) => user.pk)) + 1;
  let createdUser: AuthentikUser | undefined;
  const accountOwners = new Set<number>();
  const createdUid = options.createdUid ?? `npc-auth-${nonce()}`;
  const listUsers = vi.fn<NpcRuntimeIdentityAdmin["listUsers"]>(async () =>
    users.map((user) => ({ ...user })),
  );
  const createNpcIdentity = vi.fn<NpcRuntimeIdentityAdmin["createNpcIdentity"]>(async (input) => {
    const created = authentikUser({
      pk: nextPk++,
      username: input.username,
      name: input.username,
      email: "",
      uid: createdUid,
      path: "goauthentik.io/service-accounts",
      type: "service_account",
    });
    createdUser = created;
    users.push(created);
    accountOwners.add(created.pk);
    if (options.acceptCreateThenStatus !== undefined) {
      throw new AuthentikAdminError(
        "create user",
        "Authentik accepted the user but did not confirm the response.",
        options.acceptCreateThenStatus,
      );
    }
    return { ...created };
  });
  const deleteUser = vi.fn<NpcRuntimeIdentityAdmin["deleteUser"]>(async (userPk) => {
    await options.beforeDelete?.(userPk);
    users = users.filter((user) => user.pk !== userPk);
    accountOwners.delete(userPk);
  });
  const listSourceConnections = vi.fn<AuthentikAdminClient["listSourceConnections"]>(
    async () => [] as AuthentikSourceConnection[],
  );
  // Possession's reads and revocations share the one client but play no part in
  // creation. They refuse rather than return empty, so a creation path that
  // started depending on them would fail loudly here.
  const unusedByCreation = (operation: string) => async () => {
    throw new Error(`NPC creation must not call ${operation}.`);
  };
  const client = {
    listUsers,
    createNpcIdentity,
    deleteUser,
    listSourceConnections,
    getUser: vi.fn<AuthentikAdminClient["getUser"]>(unusedByCreation("getUser")),
    listAllSessions: vi.fn<AuthentikAdminClient["listAllSessions"]>(
      unusedByCreation("listAllSessions"),
    ),
    listSessions: vi.fn<AuthentikAdminClient["listSessions"]>(unusedByCreation("listSessions")),
    revokeUserSessions: vi.fn<AuthentikAdminClient["revokeUserSessions"]>(
      unusedByCreation("revokeUserSessions"),
    ),
  } satisfies NpcRuntimeIdentityAdmin & Pick<AuthentikAdminClient, "listSourceConnections">;
  return {
    client,
    createdUid,
    createdUser: () => (createdUser ? { ...createdUser } : undefined),
    accountOwners: () => [...accountOwners],
    users: () => users.map((user) => ({ ...user })),
  };
}

/** Synthetic HTTP contract fixture, not genuine-account acceptance evidence. */
function creationHttpFixture(
  options: {
    users?: AuthentikUser[];
    createdAttributes?: Record<string, unknown>;
    attributesBeforeMarker?: Record<string, unknown>;
    markerFailure?: "denied" | "response-lost" | "missing-marker";
    beforeMarker?: (user: AuthentikUser) => Promise<void>;
  } = {},
) {
  type FixtureUser = AuthentikUser & { attributes: Record<string, unknown> };
  const users = new Map<number, FixtureUser>(
    (options.users ?? []).map((user) => [user.pk, { ...user, attributes: {} }]),
  );
  let nextPk = Math.max(880_000, ...users.keys());
  const created: FixtureUser[] = [];
  const detailReads = new Map<number, number>();
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const wireUser = (user: FixtureUser) => ({
    pk: user.pk,
    username: user.username,
    name: user.name,
    email: user.email,
    uid: user.uid,
    uuid: user.uuid,
    type: user.type,
    path: user.path,
    is_active: user.isActive,
    is_superuser: user.isSuperuser,
    last_login: user.lastLogin,
    date_joined: user.dateJoined,
    last_updated: user.lastUpdated,
    attributes: user.attributes,
  });
  const page = (results: unknown[]) =>
    json({ pagination: { current: 1, total_pages: 1 }, results });
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    if (path === "/api/v3/core/users/me/" && method === "GET") {
      return json({
        user: {
          username: PLAYER_MANAGEMENT_SERVICE_ACCOUNT,
          type: "service_account",
          is_superuser: false,
        },
        original: null,
      });
    }
    if (path === "/api/v3/core/users/" && method === "GET") {
      return page([...users.values()].map(wireUser));
    }
    if (path === "/api/v3/core/authenticated_sessions/" && method === "GET") {
      return page([]);
    }
    if (path === "/api/v3/core/users/service_account/" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { name: string };
      expect(body).toEqual({ name: body.name, create_group: false, expiring: false });
      const user: FixtureUser = {
        ...authentikUser({
          pk: ++nextPk,
          username: body.name,
          uid: `npc-http-${nonce()}`,
          type: "service_account",
          path: "goauthentik.io/service-accounts",
        }),
        attributes: { ...(options.createdAttributes ?? NPC_SERVICE_ACCOUNT_ATTRIBUTES) },
      };
      created.push(user);
      users.set(user.pk, user);
      return json({
        username: user.username,
        user_pk: user.pk,
        user_uid: user.uid,
        token: "synthetic-one-time-key-not-returned",
      });
    }
    const detail = /^\/api\/v3\/core\/users\/(\d+)\/$/u.exec(path);
    if (detail) {
      const pk = Number(detail[1]);
      const user = users.get(pk);
      if (!user) return json({}, 404);
      if (method === "GET") {
        const reads = (detailReads.get(pk) ?? 0) + 1;
        detailReads.set(pk, reads);
        if (reads === 2 && options.attributesBeforeMarker && created.includes(user)) {
          user.attributes = { ...options.attributesBeforeMarker };
        }
        return json(wireUser(user));
      }
      if (method === "PATCH") {
        await options.beforeMarker?.(user);
        expect(JSON.parse(String(init?.body))).toEqual({
          attributes: { ...user.attributes, [AUTHENTIK_NPC_MARKER_ATTRIBUTE]: true },
        });
        if (options.markerFailure === "denied") return json({}, 403);
        if (options.markerFailure === "missing-marker") return json(wireUser(user));
        user.attributes = { ...user.attributes, [AUTHENTIK_NPC_MARKER_ATTRIBUTE]: true };
        user.managedNpcMarker = "present";
        if (options.markerFailure === "response-lost") {
          throw new Error("injected_marker_response_lost_after_apply");
        }
        return json(wireUser(user));
      }
      if (method === "DELETE") {
        users.delete(pk);
        return new Response(null, { status: 204 });
      }
    }
    throw new Error(`Unexpected synthetic Authentik request: ${method} ${path}`);
  });
  return {
    client: createAuthentikAdminClient({
      apiUrl: "https://auth.example.com",
      apiToken: "synthetic-api-token",
      fetchImpl,
    }),
    requests: (method: string) =>
      fetchImpl.mock.calls.filter(([, init]) => init?.method === method),
    created,
    users: () => [...users.values()].map((user) => ({ ...user })),
  };
}

function failTransactionAfterCallback(): Db {
  let transactionCount = 0;
  return new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        transactionCount += 1;
        if (transactionCount !== 2) return target.transaction(callback, config);
        return target.transaction(async (tx) => {
          await callback(tx);
          throw new Error("injected_npc_commit_failure_after_callback");
        }, config);
      };
    },
  }) as Db;
}

function commitTransactionThenFail(afterCommit?: () => Promise<void>): Db {
  let transactionCount = 0;
  return new Proxy(db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (
        callback: Parameters<Db["transaction"]>[0],
        config?: Parameters<Db["transaction"]>[1],
      ) => {
        transactionCount += 1;
        if (transactionCount !== 2) return target.transaction(callback, config);
        await target.transaction(callback, config);
        await afterCommit?.();
        throw new Error("injected_npc_commit_acknowledgement_lost");
      };
    },
  }) as Db;
}

async function seedActor(isGm: boolean) {
  const id = nonce();
  const [actor] = await db
    .insert(schema.players)
    .values({
      authentikSub: `npc-test-actor-${id}`,
      email: `npc-test-actor-${id}@example.test`,
      displayName: `NPC Test Actor ${id}`,
      isStaff: isGm,
      isGm,
    })
    .returning();
  if (!actor) throw new Error("failed to seed NPC test actor");
  return actor;
}

async function seedExistingNpc(displayName: string, key: string) {
  const id = nonce();
  const [player] = await db
    .insert(schema.players)
    .values({
      authentikSub: `existing-npc-${id}`,
      email: "",
      displayName,
      isNpc: true,
    })
    .returning();
  const [character] = await db
    .insert(schema.characters)
    .values({ playerId: player!.id, name: displayName })
    .returning();
  const [runtime] = await db
    .insert(schema.npcRuntimes)
    .values({
      key,
      displayName,
      playerId: player!.id,
      characterId: character!.id,
      roomPath: `maps/npc-tests/${key}.wam`,
      scenarioKey: "wick-gate",
    })
    .returning();
  return { player: player!, character: character!, runtime: runtime! };
}

async function expectNoPlatformArtifacts(input: {
  uid: string;
  displayName: string;
  runtimeKey: string;
}): Promise<void> {
  await expect(
    db.query.players.findFirst({
      where: eq(schema.players.authentikSub, input.uid),
    }),
  ).resolves.toBeUndefined();
  await expect(
    db.query.characters.findMany({
      where: eq(schema.characters.name, input.displayName),
    }),
  ).resolves.toHaveLength(0);
  await expect(
    db.query.npcRuntimes.findFirst({
      where: eq(schema.npcRuntimes.key, input.runtimeKey),
    }),
  ).resolves.toBeUndefined();
}

async function auditTrailForRequest(action: string, targetAuthentikSub: string) {
  const requested = await db.query.playerAdminAudit.findFirst({
    where: and(
      eq(schema.playerAdminAudit.action, action),
      eq(schema.playerAdminAudit.outcome, "requested"),
      eq(schema.playerAdminAudit.targetAuthentikSub, targetAuthentikSub),
    ),
    orderBy: (row, { desc }) => [desc(row.createdAt), desc(row.id)],
  });
  if (!requested) return [];
  return db.query.playerAdminAudit.findMany({
    where: and(
      eq(schema.playerAdminAudit.action, action),
      eq(schema.playerAdminAudit.correlationId, requested.correlationId),
    ),
    orderBy: (row, { asc }) => [asc(row.createdAt), asc(row.id)],
  });
}

export function registerNpcRuntimeCreationCases() {
  describe("NPC runtime one-form creation", () => {
    it.each([
      { mode: "non-expiring default", createdAttributes: NPC_SERVICE_ACCOUNT_ATTRIBUTES },
      { mode: "legacy empty attributes", createdAttributes: {} },
    ])(
      "marks before committing and creates once across concurrent retries: $mode (HTTP fixture)",
      async ({ createdAttributes }) => {
        const actor = await seedActor(true);
        const displayName = uniqueDisplayName("Marked Guide");
        const input = inputFor(displayName);
        const key = npcRuntimeKeyForDisplayName(displayName)!;
        let markerObserved = false;
        const identity = creationHttpFixture({
          createdAttributes,
          beforeMarker: async (user) => {
            await expectNoPlatformArtifacts({ uid: user.uid, displayName, runtimeKey: key });
            markerObserved = true;
          },
        });
        const service = createNpcRuntimeAdminService(db, identity.client);

        const results = await Promise.all([
          service.createNpc(input, actor.id),
          service.createNpc(input, actor.id),
        ]);

        expect(results.filter((result) => result.kind === "created")).toHaveLength(1);
        expect(
          results.every((result) =>
            ["created", "duplicate-key", "rollback-unconfirmed"].includes(result.kind),
          ),
        ).toBe(true);
        expect(markerObserved).toBe(true);
        expect(identity.created).toHaveLength(1);
        expect(identity.created[0]).toMatchObject({
          username: `npc-${key}`,
          managedNpcMarker: "present",
          attributes: { ...createdAttributes, [AUTHENTIK_NPC_MARKER_ATTRIBUTE]: true },
        });
        expect(identity.requests("POST")).toHaveLength(1);
        expect(identity.requests("PATCH")).toHaveLength(1);
        expect(identity.requests("DELETE")).toHaveLength(0);
        await expect(
          db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) }),
        ).resolves.toMatchObject({ enabled: false, state: "stopped" });
        expect((await service.listRuntimes()).find((runtime) => runtime.key === key)).toMatchObject(
          {
            identitySessionState: "none",
          },
        );

        await expect(service.createNpc(input, actor.id)).resolves.toEqual({
          kind: "duplicate-key",
        });
        expect(identity.requests("POST")).toHaveLength(1);
        expect(identity.requests("PATCH")).toHaveLength(1);
        expect(identity.requests("DELETE")).toHaveLength(0);
      },
    );

    it("does not mark or retry when the creation attributes change before marking (HTTP fixture)", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Changed Attributes Guide");
      const input = inputFor(displayName);
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      // Even another otherwise-allowed shape cannot replace the verified snapshot.
      const identity = creationHttpFixture({ attributesBeforeMarker: {} });
      const service = createNpcRuntimeAdminService(db, identity.client);

      await expect(service.createNpc(input, actor.id)).resolves.toEqual({
        kind: "rollback-unconfirmed",
      });
      expect(identity.created).toHaveLength(1);
      expect(identity.created[0]!.attributes).toEqual({});
      await expectNoPlatformArtifacts({
        uid: identity.created[0]!.uid,
        displayName,
        runtimeKey: key,
      });
      await expect(service.createNpc(input, actor.id)).resolves.toEqual({
        kind: "rollback-unconfirmed",
      });
      expect(identity.requests("POST")).toHaveLength(1);
      expect(identity.requests("PATCH")).toHaveLength(0);
      expect(identity.requests("DELETE")).toHaveLength(0);
    });

    it.each(["denied", "response-lost", "missing-marker"] as const)(
      "does not bind, delete, or retry an identity after marker failure: %s (HTTP fixture)",
      async (markerFailure) => {
        const actor = await seedActor(true);
        const displayName = uniqueDisplayName("Unconfirmed Marker Guide");
        const input = inputFor(displayName);
        const key = npcRuntimeKeyForDisplayName(displayName)!;
        const identity = creationHttpFixture({ markerFailure });
        const service = createNpcRuntimeAdminService(db, identity.client);

        await expect(service.createNpc(input, actor.id)).resolves.toEqual({
          kind: "rollback-unconfirmed",
        });

        expect(identity.created).toHaveLength(1);
        const created = identity.created[0]!;
        expect(created.managedNpcMarker).toBe(
          markerFailure === "response-lost" ? "present" : undefined,
        );
        expect(created.attributes).toEqual({
          ...NPC_SERVICE_ACCOUNT_ATTRIBUTES,
          ...(markerFailure === "response-lost" ? { [AUTHENTIK_NPC_MARKER_ATTRIBUTE]: true } : {}),
        });
        await expectNoPlatformArtifacts({ uid: created.uid, displayName, runtimeKey: key });
        const audit = await auditTrailForRequest(
          "authentik.user.create",
          `pending-user:npc-${key}`,
        );
        expect(audit.map((row) => row.outcome)).toEqual(["requested", "failed"]);
        expect(audit[1]).toMatchObject({
          after: { appliedSteps: ["authentik-mutation-outcome-unconfirmed"] },
        });

        await expect(service.createNpc(input, actor.id)).resolves.toEqual({
          kind: "rollback-unconfirmed",
        });
        expect(identity.requests("POST")).toHaveLength(1);
        expect(identity.requests("PATCH")).toHaveLength(1);
        expect(identity.requests("DELETE")).toHaveLength(0);
        expect(identity.users()).toHaveLength(1);
        await expectNoPlatformArtifacts({ uid: created.uid, displayName, runtimeKey: key });
      },
    );

    it("compensates only the marked new account after DB rollback and safely retries (HTTP fixture)", async () => {
      const actor = await seedActor(true);
      const human = await seedActor(false);
      const unrelated = authentikUser({
        pk: 880_000,
        uid: human.authentikSub,
        username: human.email,
        email: human.email,
      });
      const identity = creationHttpFixture({ users: [unrelated] });
      const displayName = uniqueDisplayName("Marked Rollback Guide");
      const input = inputFor(displayName);
      const key = npcRuntimeKeyForDisplayName(displayName)!;

      await expect(
        createNpcRuntimeAdminService(failTransactionAfterCallback(), identity.client).createNpc(
          input,
          actor.id,
        ),
      ).resolves.toEqual({ kind: "create-failed" });

      const rolledBack = identity.created[0]!;
      expect(rolledBack.managedNpcMarker).toBe("present");
      expect(rolledBack.attributes).toEqual({
        ...NPC_SERVICE_ACCOUNT_ATTRIBUTES,
        [AUTHENTIK_NPC_MARKER_ATTRIBUTE]: true,
      });
      expect(identity.requests("DELETE").map(([url]) => String(url))).toEqual([
        `https://auth.example.com/api/v3/core/users/${rolledBack.pk}/`,
      ]);
      expect(identity.users()).toEqual([{ ...unrelated, attributes: {} }]);
      await expectNoPlatformArtifacts({ uid: rolledBack.uid, displayName, runtimeKey: key });
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, human.id) }),
      ).resolves.toEqual(human);

      await expect(
        createNpcRuntimeAdminService(db, identity.client).createNpc(input, actor.id),
      ).resolves.toMatchObject({ kind: "created", key });
      expect(identity.created).toHaveLength(2);
      expect(identity.created[1]!.uid).not.toBe(rolledBack.uid);
      expect(identity.created[1]!.managedNpcMarker).toBe("present");
      expect(identity.created[1]!.attributes).toEqual(rolledBack.attributes);
      expect(identity.requests("POST")).toHaveLength(2);
      expect(identity.requests("PATCH")).toHaveLength(2);
      expect(identity.requests("DELETE")).toHaveLength(1);
      expect(identity.users()).toEqual([{ ...unrelated, attributes: {} }, identity.created[1]]);
    });

    it("never adopts or marks a pre-existing matching account (HTTP fixture)", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Existing Account Guide");
      const input = inputFor(displayName);
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const existing = authentikUser({
        pk: 880_000,
        username: `npc-${key}`,
        uid: `existing-http-${nonce()}`,
        type: "service_account",
        path: "goauthentik.io/service-accounts",
      });
      const identity = creationHttpFixture({ users: [existing] });

      await expect(
        createNpcRuntimeAdminService(db, identity.client).createNpc(input, actor.id),
      ).resolves.toEqual({ kind: "identity-conflict" });
      expect(identity.requests("POST")).toHaveLength(0);
      expect(identity.requests("PATCH")).toHaveLength(0);
      expect(identity.requests("DELETE")).toHaveLength(0);
      expect(identity.users()).toEqual([{ ...existing, attributes: {} }]);
      await expectNoPlatformArtifacts({ uid: existing.uid, displayName, runtimeKey: key });
    });

    it("keeps the configuration revision stable across supervisor status writes", async () => {
      const displayName = uniqueDisplayName("Revision Guide");
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const { runtime } = await seedExistingNpc(displayName, key);

      const service = createNpcRuntimeSupervisorService(db);
      // A launch claims the runtime before its browser exists, then reports under
      // that fence.
      await expect(
        service.updateStatus(key, {
          launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
          reserveLaunch: true,
          state: "starting",
          restartCount: 0,
        }),
      ).resolves.toBe("applied");
      await expect(
        service.updateStatus(key, {
          launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
          state: "running",
          lastHeartbeatAt: new Date("2026-08-17T12:34:56.000Z"),
          restartCount: 1,
        }),
      ).resolves.toBe("applied");

      await expect(
        db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) }),
      ).resolves.toMatchObject({
        state: "running",
        restartCount: 1,
        updatedAt: runtime.updatedAt,
      });
    });

    it("refuses a status report from a launch a newer one superseded", async () => {
      const displayName = uniqueDisplayName("Fenced Guide");
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      await seedExistingNpc(displayName, key);
      const service = createNpcRuntimeSupervisorService(db);

      await expect(
        service.updateStatus(key, {
          launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
          reserveLaunch: true,
          state: "starting",
          restartCount: 0,
        }),
      ).resolves.toBe("applied");
      // A second supervisor claims the same runtime. The newest reservation wins
      // so a supervisor that died mid-launch cannot strand the row.
      await expect(
        service.updateStatus(key, {
          launchId: "8c7b6a59-4d3e-4f2a-8b1c-9e7d6c5b4a32",
          reserveLaunch: true,
          state: "starting",
          restartCount: 0,
        }),
      ).resolves.toBe("applied");

      // This is the bug the fence exists for: the older launch must not be able
      // to acknowledge a stop for the browser the newer one owns.
      await expect(
        service.updateStatus(key, {
          launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
          state: "stopped",
        }),
      ).resolves.toBe("fenced");
      await expect(
        db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) }),
      ).resolves.toMatchObject({
        state: "starting",
        supervisorLaunchId: "8c7b6a59-4d3e-4f2a-8b1c-9e7d6c5b4a32",
      });

      // The owner's own report still lands, and a terminal one releases the fence.
      await expect(
        service.updateStatus(key, {
          launchId: "8c7b6a59-4d3e-4f2a-8b1c-9e7d6c5b4a32",
          state: "stopped",
        }),
      ).resolves.toBe("applied");
      await expect(
        db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) }),
      ).resolves.toMatchObject({ state: "stopped", supervisorLaunchId: null });
    });

    it("reports a missing runtime distinctly from a fenced one", async () => {
      await expect(
        createNpcRuntimeSupervisorService(db).updateStatus("no-such-runtime", {
          launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
          state: "stopped",
        }),
      ).resolves.toBe("missing");
    });

    it("creates one dressed, selected character and a disabled runtime", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Copper Guide");
      const input = inputFor(displayName);
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const authentik = fakeAuthentik();
      const service = createNpcRuntimeAdminService(db, authentik.client);
      await service.readReadiness(new Date("2026-08-17T16:00:00.000Z"));
      expect(authentik.client.listUsers).toHaveBeenCalledOnce();

      const result = await service.createNpc(input, actor.id);

      expect(result).toEqual({
        kind: "created",
        key,
        characterId: expect.any(String),
      });
      expect(authentik.client.listUsers).toHaveBeenCalledTimes(3);
      expect(authentik.client.createNpcIdentity).toHaveBeenCalledWith({
        username: `npc-${key}`,
      });
      expect(authentik.client.deleteUser).not.toHaveBeenCalled();
      expect(authentik.accountOwners()).toEqual([authentik.createdUser()!.pk]);
      expect(authentik.users()).toEqual([
        expect.objectContaining({
          username: `npc-${key}`,
          email: "",
          name: `npc-${key}`,
          uid: authentik.createdUid,
        }),
      ]);

      const player = await db.query.players.findFirst({
        where: eq(schema.players.authentikSub, authentik.createdUid),
      });
      expect(player).toMatchObject({
        authentikSub: authentik.createdUid,
        gameUserUuid: authentik.createdUid,
        email: "",
        displayName,
        isStaff: false,
        isGm: false,
        isNpc: true,
      });
      const character = await db.query.characters.findFirst({
        where: eq(schema.characters.id, result.kind === "created" ? result.characterId : ""),
      });
      expect(character).toMatchObject({
        playerId: player!.id,
        name: displayName,
        status: "active",
      });
      const runtime = await db.query.npcRuntimes.findFirst({
        where: eq(schema.npcRuntimes.key, key),
      });
      expect(runtime).toMatchObject({
        key,
        displayName,
        playerId: player!.id,
        playerIsNpc: true,
        characterId: character!.id,
        // Stored canonically in the game join form whatever spelling came in.
        roomPath: `/~/${input.roomPath.replace(/^\/~\//u, "")}`,
        scenarioKey: "wick-gate",
        scheduleWindow: null,
        requireAudience: true,
        speechGapSeconds: null,
        startOffsetSeconds: null,
        enabled: false,
        state: "stopped",
        lastHeartbeatAt: null,
        lastError: null,
        restartCount: 0,
      });
      const readiness = await service.readReadiness(new Date("2026-08-17T16:00:00.000Z"));
      expect(authentik.client.listUsers).toHaveBeenCalledTimes(4);
      expect(readiness.findings).not.toContainEqual(
        expect.objectContaining({ code: "cannot-enter-world", repairKey: key }),
      );
      const creationAudit = await auditTrailForRequest(
        "authentik.user.create",
        `pending-user:npc-${key}`,
      );
      expect(creationAudit.map((row) => row.outcome)).toEqual(["requested", "succeeded"]);
      expect(creationAudit[0]).toMatchObject({
        actorPlayerId: actor.id,
        targetAuthentikSub: `pending-user:npc-${key}`,
      });
      expect(creationAudit[1]).toMatchObject({
        actorPlayerId: actor.id,
        targetAuthentikSub: authentik.createdUid,
        after: {
          userPk: authentik.createdUser()!.pk,
          authentikSub: authentik.createdUid,
          runtimeKey: key,
          scheduleWindow: null,
          requireAudience: true,
          speechGapSeconds: null,
          startOffsetSeconds: null,
          playerId: player!.id,
          characterId: character!.id,
        },
      });
      const appearance = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character!.id),
      });
      expect(appearance).toMatchObject({
        characterId: character!.id,
        bodyBase: "human",
        paletteClass: "wasteland_grime",
        matchesPhysrep: false,
        markerBody: null,
      });
      const layers = appearance!.layers as Record<string, { stem: string; color: string }>;
      expect(Object.keys(layers)).toEqual(
        expect.arrayContaining(["clothes", "eye_color", "hair", "legs", "shoes"]),
      );
      for (const [slot, selection] of Object.entries(layers)) {
        const item = getCatalog().items[selection.stem];
        expect(item).toMatchObject({ typeName: slot });
        expect(isWearableBy(item!, appearance!.bodyType)).toBe(true);
        expect(item!.variants).toContain(selection.color);
        await expect(
          db.query.assetRegistry.findFirst({
            where: and(
              eq(schema.assetRegistry.assetType, "avatar_layer"),
              eq(schema.assetRegistry.manifestKey, selection.stem),
            ),
          }),
        ).resolves.toMatchObject({
          availabilityState: "live",
          moderationState: "live",
          healthStatus: "healthy",
          tier: "public",
        });
      }
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, actor.id) }),
      ).resolves.toMatchObject({ isStaff: true, isGm: true, isNpc: false });

      const management = createPlayerManagementService({
        db,
        authentik: authentik.client as unknown as AuthentikAdminClient,
        platformAdminEmails: config.platformAdminEmails,
      });
      const roster = await management.listPlayers({ q: displayName });
      expect(roster.items).toHaveLength(1);
      expect(roster.items[0]).toMatchObject({
        authentik: { uid: authentik.createdUid, type: "service_account" },
        platform: { id: player!.id, isGm: false, isStaff: false },
        displayName,
        email: "",
        isNpc: true,
        characterCount: 1,
        protectedIdentity: true,
      });
      const rosterHtml = renderPlayerRoster(roster, { q: displayName }, { isGm: true });
      expect(rosterHtml).toContain(`<b>${displayName}</b>`);
      expect(rosterHtml).toContain('<span class="status status-warn">NPC</span>');
      expect(rosterHtml).not.toContain("Update permissions");
    });

    it("refuses conduct reports naming the created NPC without writing a report", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Clockwork Witness");
      const input = inputFor(displayName);
      const authentik = fakeAuthentik();
      const creation = await createNpcRuntimeAdminService(db, authentik.client).createNpc(
        input,
        actor.id,
      );
      if (creation.kind !== "created") throw new Error("NPC conduct fixture was not created");
      const npc = await db.query.players.findFirst({
        where: eq(schema.players.authentikSub, authentik.createdUid),
      });
      if (!npc) throw new Error("NPC conduct fixture has no player");

      const reporterId = nonce();
      const reporterName = `Rust Reporter ${reporterId}`;
      const [reporter] = await db
        .insert(schema.players)
        .values({
          authentikSub: `npc-conduct-reporter-${reporterId}`,
          email: `npc-conduct-reporter-${reporterId}@example.test`,
          displayName: `${reporterName} Account`,
        })
        .returning();
      const [reporterCharacter] = await db
        .insert(schema.characters)
        .values({ playerId: reporter!.id, name: reporterName })
        .returning();
      const roomId = `maps/npc-tests/conduct-${nonce()}.wam`;
      const roomUrl = new URL(`/~/${roomId}`, config.playUrl).toString();
      const observedAt = new Date();
      // Only the reporter. Creation selects the NPC's own character now, which
      // it must: room access resolves the entering character through the
      // selection and nobody ever signs in as an NPC to make one. This fixture
      // used to supply it by hand, which is precisely how the gap stayed hidden.
      await db
        .insert(schema.playerCharacterSelections)
        .values([{ playerId: reporter!.id, characterId: reporterCharacter!.id }]);
      await db.insert(schema.playerRoomPresence).values([
        { playerId: npc.id, roomUrl, lastAccessAt: observedAt },
        { playerId: reporter!.id, roomUrl, lastAccessAt: observedAt },
      ]);
      const token = signRoomToken(
        reporter!.authentikSub,
        config.roomTokenSecret,
        Date.now(),
        undefined,
        { roomId, sessionVersion: reporter!.roomTokenVersion },
      );

      const response = await app.inject({
        method: "POST",
        url: "/chat/conduct/report",
        headers: {
          "content-type": "application/json",
          "x-room-token": token,
        },
        payload: {
          target: displayName.toUpperCase(),
          body: "The system actor behaved unexpectedly.",
          category: "other",
        },
      });

      expect(response.statusCode).toBe(422);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json()).toEqual({ error: "system_actor_not_reportable" });
      await expect(
        db.query.conductReports.findMany({
          where: eq(schema.conductReports.reporterPlayerId, reporter!.id),
        }),
      ).resolves.toHaveLength(0);
    });

    it.each([null, 408, 503])(
      "leaves an accepted but unacknowledged identity for reconciliation (status %s)",
      async (statusCode) => {
        const actor = await seedActor(true);
        const displayName = uniqueDisplayName("Ambiguous Create Guide");
        const input = inputFor(displayName);
        const key = npcRuntimeKeyForDisplayName(displayName)!;
        const authentik = fakeAuthentik({ acceptCreateThenStatus: statusCode });

        await expect(
          createNpcRuntimeAdminService(db, authentik.client).createNpc(input, actor.id),
        ).resolves.toEqual({ kind: "rollback-unconfirmed" });

        expect(authentik.client.createNpcIdentity).toHaveBeenCalledWith({
          username: `npc-${key}`,
        });
        expect(authentik.client.deleteUser).not.toHaveBeenCalled();
        expect(authentik.users()).toEqual([
          expect.objectContaining({
            pk: authentik.createdUser()!.pk,
            uid: authentik.createdUid,
            username: `npc-${key}`,
          }),
        ]);
        await expectNoPlatformArtifacts({
          uid: authentik.createdUid,
          displayName,
          runtimeKey: key,
        });
        const creationAudit = await auditTrailForRequest(
          "authentik.user.create",
          `pending-user:npc-${key}`,
        );
        expect(creationAudit.map((row) => row.outcome)).toEqual(["requested", "failed"]);
        expect(creationAudit.every((row) => row.actorPlayerId === actor.id)).toBe(true);
        expect(creationAudit[1]).toMatchObject({
          after: { appliedSteps: ["authentik-mutation-outcome-unconfirmed"] },
        });
      },
    );

    it("preserves an ambiguous create result when its failed audit commit acknowledgement is lost", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Ambiguous Audit Ack Guide");
      const input = inputFor(displayName);
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const authentik = fakeAuthentik({ acceptCreateThenStatus: null });

      await expect(
        createNpcRuntimeAdminService(commitTransactionThenFail(), authentik.client).createNpc(
          input,
          actor.id,
        ),
      ).resolves.toEqual({ kind: "rollback-unconfirmed" });

      expect(authentik.client.deleteUser).not.toHaveBeenCalled();
      expect(authentik.users()).toEqual([
        expect.objectContaining({
          pk: authentik.createdUser()!.pk,
          uid: authentik.createdUid,
          username: `npc-${key}`,
        }),
      ]);
      await expectNoPlatformArtifacts({
        uid: authentik.createdUid,
        displayName,
        runtimeKey: key,
      });
      const creationAudit = await auditTrailForRequest(
        "authentik.user.create",
        `pending-user:npc-${key}`,
      );
      expect(creationAudit.map((row) => row.outcome)).toEqual(["requested", "failed"]);
      expect(creationAudit[1]).toMatchObject({
        after: { appliedSteps: ["authentik-mutation-outcome-unconfirmed"] },
      });
    });

    it("deletes the identity and rolls back late failure", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Rollback Guide");
      const input = inputFor(displayName, { scenarioKey: "not a valid scenario slug" });
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const authentik = fakeAuthentik();

      await expect(
        createNpcRuntimeAdminService(db, authentik.client).createNpc(input, actor.id),
      ).resolves.toEqual({ kind: "create-failed" });

      expect(authentik.client.createNpcIdentity).toHaveBeenCalledTimes(1);
      expect(authentik.client.deleteUser).toHaveBeenCalledWith(authentik.createdUser()!.pk);
      expect(authentik.users()).toHaveLength(0);
      expect(authentik.accountOwners()).toHaveLength(0);
      await expectNoPlatformArtifacts({
        uid: authentik.createdUid,
        displayName,
        runtimeKey: key,
      });
      const creationAudit = await auditTrailForRequest(
        "authentik.user.create",
        `pending-user:npc-${key}`,
      );
      expect(creationAudit.map((row) => row.outcome)).toEqual(["requested", "failed"]);
      expect(creationAudit[1]).toMatchObject({
        after: { appliedSteps: ["authentik-user-created", "authentik-user-deleted"] },
      });
    });

    it("compensates Authentik only after confirming a callback result rolled back", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Transaction Rollback Guide");
      const input = inputFor(displayName);
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const authentik = fakeAuthentik();

      await expect(
        createNpcRuntimeAdminService(failTransactionAfterCallback(), authentik.client).createNpc(
          input,
          actor.id,
        ),
      ).resolves.toEqual({ kind: "create-failed" });

      expect(authentik.client.deleteUser).toHaveBeenCalledWith(authentik.createdUser()!.pk);
      expect(authentik.users()).toHaveLength(0);
      await expectNoPlatformArtifacts({
        uid: authentik.createdUid,
        displayName,
        runtimeKey: key,
      });
      const creationAudit = await auditTrailForRequest(
        "authentik.user.create",
        `pending-user:npc-${key}`,
      );
      expect(creationAudit.map((row) => row.outcome)).toEqual(["requested", "failed"]);
      expect(creationAudit[1]).toMatchObject({
        after: { appliedSteps: ["authentik-user-created", "authentik-user-deleted"] },
      });
    });

    it("blocks identifier JIT while compensating a rolled-back identity", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("JIT Race Guide");
      const input = inputFor(displayName, { scenarioKey: "not a valid scenario slug" });
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const createdUid = `npc-auth-${nonce()}`;
      let jitAttempt:
        | Promise<
            | { kind: "created" }
            | {
                kind: "refused";
                error: unknown;
              }
          >
        | undefined;
      const authentik = fakeAuthentik({
        createdUid,
        beforeDelete: () => {
          jitAttempt = findOrCreatePlayerByIdentifier(db, createdUid).then(
            () => ({ kind: "created" as const }),
            (error: unknown) => ({ kind: "refused" as const, error }),
          );
        },
      });

      await expect(
        createNpcRuntimeAdminService(db, authentik.client).createNpc(input, actor.id),
      ).resolves.toEqual({ kind: "create-failed" });

      expect(jitAttempt).toBeDefined();
      const jitOutcome = await jitAttempt!;
      expect(jitOutcome.kind).toBe("refused");
      if (jitOutcome.kind !== "refused") throw new Error("identifier JIT unexpectedly succeeded");
      expect(jitOutcome.error).toBeInstanceOf(Error);
      expect((jitOutcome.error as Error).message).toContain(
        "blocked by a pending or completed administrative deletion",
      );
      expect(authentik.client.deleteUser).toHaveBeenCalledWith(authentik.createdUser()!.pk);
      expect(authentik.users()).toHaveLength(0);
      await expectNoPlatformArtifacts({ uid: createdUid, displayName, runtimeKey: key });

      const deletionAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.action, "authentik.user.delete"),
          eq(schema.playerAdminAudit.targetAuthentikSub, createdUid),
        ),
        orderBy: (row, { asc }) => [asc(row.createdAt), asc(row.id)],
      });
      expect(deletionAudit.map((row) => row.outcome)).toEqual(["requested", "succeeded"]);
      expect(deletionAudit.every((row) => row.actorPlayerId === actor.id)).toBe(true);
    });

    it("reconciles a committed NPC before compensating a lost commit acknowledgement", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Commit Ack Guide");
      const scheduleWindow = {
        kind: "daily" as const,
        startTime: "22:00",
        endTime: "02:00",
      };
      const input = inputFor(displayName, {
        scheduleWindow,
        requireAudience: false,
        speechGapSeconds: 9,
        startOffsetSeconds: 3,
      });
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const authentik = fakeAuthentik();

      const result = await createNpcRuntimeAdminService(
        commitTransactionThenFail(),
        authentik.client,
      ).createNpc(input, actor.id);

      expect(result).toEqual({ kind: "created", key, characterId: expect.any(String) });
      expect(authentik.client.deleteUser).not.toHaveBeenCalled();
      expect(authentik.users()).toHaveLength(1);
      await expect(
        db.query.players.findFirst({
          where: eq(schema.players.authentikSub, authentik.createdUid),
        }),
      ).resolves.toMatchObject({ displayName, isNpc: true });
      await expect(
        db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) }),
      ).resolves.toMatchObject({
        displayName,
        scheduleWindow,
        requireAudience: false,
        speechGapSeconds: 9,
        startOffsetSeconds: 3,
        enabled: false,
      });
      const creationAudit = await auditTrailForRequest(
        "authentik.user.create",
        `pending-user:npc-${key}`,
      );
      expect(creationAudit.at(-1)).toMatchObject({
        outcome: "succeeded",
        after: {
          requireAudience: false,
          speechGapSeconds: 9,
          startOffsetSeconds: 3,
        },
      });
    });

    it("preserves the upstream identity when a lost acknowledgement reveals missing appearance", async () => {
      const actor = await seedActor(true);
      const displayName = uniqueDisplayName("Partial Commit Guide");
      const input = inputFor(displayName);
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const authentik = fakeAuthentik();
      const partialCommitDb = commitTransactionThenFail(async () => {
        const runtime = await db.query.npcRuntimes.findFirst({
          where: eq(schema.npcRuntimes.key, key),
        });
        if (!runtime) throw new Error("missing committed runtime for partial-state test");
        await db
          .delete(schema.characterAppearance)
          .where(eq(schema.characterAppearance.characterId, runtime.characterId));
      });

      await expect(
        createNpcRuntimeAdminService(partialCommitDb, authentik.client).createNpc(input, actor.id),
      ).resolves.toEqual({ kind: "rollback-unconfirmed" });

      expect(authentik.client.deleteUser).not.toHaveBeenCalled();
      expect(authentik.users()).toHaveLength(1);
      const runtime = await db.query.npcRuntimes.findFirst({
        where: eq(schema.npcRuntimes.key, key),
      });
      expect(runtime).toBeDefined();
      await expect(
        db.query.playerCharacterSelections.findFirst({
          where: eq(schema.playerCharacterSelections.playerId, runtime!.playerId),
        }),
      ).resolves.toMatchObject({ characterId: runtime!.characterId });
      await expect(
        db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, runtime!.characterId),
        }),
      ).resolves.toBeUndefined();
    });

    it("refuses duplicate keys and case-insensitive names before writes", async () => {
      const actor = await seedActor(true);
      const baseName = uniqueDisplayName("Duplicate Key Guide");
      const key = npcRuntimeKeyForDisplayName(baseName)!;
      await seedExistingNpc(baseName, key);
      const keyCollisionName = baseName.replace(" ", "-");
      expect(npcRuntimeKeyForDisplayName(keyCollisionName)).toBe(key);
      const duplicateKeyAuthentik = fakeAuthentik();

      await expect(
        createNpcRuntimeAdminService(db, duplicateKeyAuthentik.client).createNpc(
          inputFor(keyCollisionName),
          actor.id,
        ),
      ).resolves.toEqual({ kind: "duplicate-key" });
      expect(duplicateKeyAuthentik.client.listUsers).not.toHaveBeenCalled();
      expect(duplicateKeyAuthentik.client.createNpcIdentity).not.toHaveBeenCalled();
      expect(duplicateKeyAuthentik.client.deleteUser).not.toHaveBeenCalled();
      await expect(
        auditTrailForRequest("authentik.user.create", `pending-user:npc-${key}`),
      ).resolves.toEqual([]);
      await expect(
        db.query.players.findFirst({
          where: eq(schema.players.authentikSub, duplicateKeyAuthentik.createdUid),
        }),
      ).resolves.toBeUndefined();
      await expect(
        db.query.characters.findMany({
          where: eq(schema.characters.name, keyCollisionName),
        }),
      ).resolves.toHaveLength(0);

      const displayName = uniqueDisplayName("Legacy Case Guide");
      const legacyKey = `legacy-${nonce()}`;
      const derivedKey = npcRuntimeKeyForDisplayName(displayName)!;
      expect(legacyKey).not.toBe(derivedKey);
      await seedExistingNpc(displayName.toUpperCase(), legacyKey);
      const duplicateDisplayAuthentik = fakeAuthentik();

      await expect(
        createNpcRuntimeAdminService(db, duplicateDisplayAuthentik.client).createNpc(
          inputFor(displayName.toLowerCase()),
          actor.id,
        ),
      ).resolves.toEqual({ kind: "duplicate-display-name" });
      expect(duplicateDisplayAuthentik.client.listUsers).not.toHaveBeenCalled();
      expect(duplicateDisplayAuthentik.client.createNpcIdentity).not.toHaveBeenCalled();
      expect(duplicateDisplayAuthentik.client.deleteUser).not.toHaveBeenCalled();
      await expect(
        auditTrailForRequest("authentik.user.create", `pending-user:npc-${derivedKey}`),
      ).resolves.toEqual([]);
      await expectNoPlatformArtifacts({
        uid: duplicateDisplayAuthentik.createdUid,
        displayName: displayName.toLowerCase(),
        runtimeKey: derivedKey,
      });
    });

    it("observes current GM authority before any Authentik or platform write", async () => {
      const ordinary = await seedActor(false);
      const demoted = await seedActor(true);
      await db
        .update(schema.players)
        .set({ isStaff: false, isGm: false, updatedAt: new Date() })
        .where(eq(schema.players.id, demoted.id));
      const authentik = fakeAuthentik();
      const ordinaryName = uniqueDisplayName("Ordinary Refusal");
      const demotedName = uniqueDisplayName("Demoted Refusal");

      await expect(
        createNpcRuntimeAdminService(db, authentik.client).createNpc(
          inputFor(ordinaryName),
          ordinary.id,
        ),
      ).resolves.toEqual({ kind: "gm-required" });
      await expect(
        createNpcRuntimeAdminService(db, authentik.client).createNpc(
          inputFor(demotedName),
          demoted.id,
        ),
      ).resolves.toEqual({ kind: "gm-required" });

      expect(authentik.client.listUsers).not.toHaveBeenCalled();
      expect(authentik.client.createNpcIdentity).not.toHaveBeenCalled();
      expect(authentik.client.deleteUser).not.toHaveBeenCalled();
      await expectNoPlatformArtifacts({
        uid: authentik.createdUid,
        displayName: ordinaryName,
        runtimeKey: npcRuntimeKeyForDisplayName(ordinaryName)!,
      });
      await expect(
        db.query.characters.findMany({
          where: eq(schema.characters.name, demotedName),
        }),
      ).resolves.toHaveLength(0);
      await expect(
        db.query.npcRuntimes.findFirst({
          where: eq(schema.npcRuntimes.key, npcRuntimeKeyForDisplayName(demotedName)!),
        }),
      ).resolves.toBeUndefined();
    });

    it("preserves a human on UID collision and deletes only the new identity", async () => {
      const actor = await seedActor(true);
      const collisionUid = `human-collision-${nonce()}`;
      const humanEmail = `${collisionUid}@example.test`;
      const [human] = await db
        .insert(schema.players)
        .values({
          authentikSub: collisionUid,
          email: humanEmail,
          displayName: "Existing Human",
        })
        .returning();
      const existingIdentity = authentikUser({
        pk: 810_000,
        username: humanEmail,
        name: "Existing Human",
        email: humanEmail,
        uid: collisionUid,
      });
      const authentik = fakeAuthentik({
        users: [existingIdentity],
        createdUid: collisionUid,
      });
      const displayName = uniqueDisplayName("Collision Guide");
      const key = npcRuntimeKeyForDisplayName(displayName)!;

      await expect(
        createNpcRuntimeAdminService(db, authentik.client).createNpc(
          inputFor(displayName),
          actor.id,
        ),
      ).resolves.toEqual({ kind: "identity-conflict" });

      expect(authentik.client.createNpcIdentity).toHaveBeenCalledTimes(1);
      expect(authentik.client.deleteUser).toHaveBeenCalledWith(810_001);
      expect(authentik.users()).toEqual([existingIdentity]);
      const collisionDeletionAudit = await auditTrailForRequest(
        "authentik.user.delete_collision",
        collisionUid,
      );
      expect(collisionDeletionAudit.map((row) => row.outcome)).toEqual(["requested", "succeeded"]);
      expect(collisionDeletionAudit.every((row) => row.actorPlayerId === actor.id)).toBe(true);
      await expect(
        db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.action, "authentik.user.delete"),
            eq(schema.playerAdminAudit.targetAuthentikSub, collisionUid),
          ),
        }),
      ).resolves.toHaveLength(0);
      const creationAudit = await auditTrailForRequest(
        "authentik.user.create",
        `pending-user:npc-${key}`,
      );
      expect(creationAudit.map((row) => row.outcome)).toEqual(["requested", "failed"]);
      expect(creationAudit[1]).toMatchObject({
        after: { appliedSteps: ["authentik-user-created", "authentik-user-deleted"] },
      });
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, human!.id) }),
      ).resolves.toEqual(human);
      await expect(
        db.query.characters.findMany({ where: eq(schema.characters.playerId, human!.id) }),
      ).resolves.toHaveLength(0);
      await expect(
        db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) }),
      ).resolves.toBeUndefined();
    });
  });
}
