/**
 * Possession contract: what it takes to put a director on an NPC's stage, and
 * what it takes to give it back.
 *
 * The load-bearing idea these cases pin down is that a take *causes* the bot to
 * stand down rather than *proving* it already has. Claiming the launch fence
 * supersedes the running launch, and the roster's `possessed` flag stops the
 * next poll relaunching into the seat. So the claim always succeeds, and the
 * only open question is whether the chair is observably empty yet — which is a
 * question about the room, not about the supervisor's self-reported state.
 */
import { randomUUID } from "node:crypto";
import { and, eq, schema } from "@manytowns/db";
import { describe, expect, it, vi } from "vitest";
import type { AuthentikSession, AuthentikUser } from "../../src/authentik/admin-client.ts";
import type { LivePresenceResult } from "../../src/player-management/live-presence.ts";
import {
  createNpcRuntimeAdminService,
  npcRuntimeKeyForDisplayName,
  type NpcRuntimeIdentityAdmin,
  type NpcRuntimePresence,
} from "../../src/routes/manager/npc-runtimes.ts";
import {
  createNpcReadinessReader,
  loadNpcReadinessDb,
} from "../../src/routes/manager/npc-readiness-service.ts";
import { createNpcRuntimeSupervisorService } from "../../src/routes/npc-runtimes.ts";
import { loadPlayedCharacter, loadSelectedCharacter } from "../../src/character-selection.ts";
import { db } from "../support/api-harness.ts";

const FAR_FUTURE = "2099-01-01T00:00:00.000Z";

function nonce(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12);
}

function authentikUser(overrides: Partial<AuthentikUser> = {}): AuthentikUser {
  return {
    pk: 4_100,
    username: "npc-placeholder",
    name: "Placeholder",
    isActive: true,
    lastLogin: null,
    dateJoined: "2026-08-15T12:00:00.000Z",
    isSuperuser: false,
    email: "",
    uid: "sub-placeholder",
    path: "users",
    type: "service_account",
    uuid: randomUUID(),
    lastUpdated: null,
    managedNpcMarker: "present",
    ...overrides,
  };
}

function session(userPk: number, overrides: Partial<AuthentikSession> = {}): AuthentikSession {
  return {
    uuid: randomUUID(),
    current: false,
    userPk,
    lastIp: "10.0.0.5",
    lastUserAgent: "bot",
    lastUsed: "2026-08-15T12:00:00.000Z",
    expires: FAR_FUTURE,
    ...overrides,
  };
}

interface FakeIdentity {
  client: NpcRuntimeIdentityAdmin;
  sessions: AuthentikSession[];
  revocations: number[];
  deletions: number[];
  revokeFails: boolean;
  deleteFails: boolean;
}

function fakeIdentity(user: AuthentikUser, sessions: AuthentikSession[] = []): FakeIdentity {
  const state: FakeIdentity = {
    sessions: [...sessions],
    revocations: [],
    deletions: [],
    revokeFails: false,
    deleteFails: false,
    client: undefined as unknown as NpcRuntimeIdentityAdmin,
  };
  const refuse = (operation: string) => async () => {
    throw new Error(`possession must not call ${operation}.`);
  };
  state.client = {
    listUsers: vi.fn(async () => (state.deletions.includes(user.pk) ? [] : [user])),
    listAllSessions: vi.fn(async () => [...state.sessions]),
    listSessions: vi.fn(async (userPk: number) =>
      state.sessions.filter((entry) => entry.userPk === userPk),
    ),
    revokeUserSessions: vi.fn(async (userPk: number) => {
      state.revocations.push(userPk);
      if (state.revokeFails) throw new Error("authentik unavailable");
      const before = state.sessions.length;
      state.sessions = state.sessions.filter((entry) => entry.userPk !== userPk);
      return before - state.sessions.length;
    }),
    getUser: vi.fn(async () => user),
    createNpcIdentity: refuse("createNpcIdentity"),
    deleteUser: vi.fn(async (userPk: number) => {
      if (state.deleteFails) throw new Error("authentik unavailable");
      state.deletions.push(userPk);
    }),
    listSourceConnections: refuse("listSourceConnections"),
  } as unknown as NpcRuntimeIdentityAdmin;
  return state;
}

interface FakePresence extends NpcRuntimePresence {
  kicks: string[];
  statuses: LivePresenceResult["status"][];
}

/**
 * Each entry in `script` answers one poll, so a test can spell out "occupied,
 * then empty after the kick" as data instead of timing.
 */
function fakePresence(script: LivePresenceResult["status"][]): FakePresence {
  const statuses = [...script];
  const kicks: string[] = [];
  return {
    kicks,
    statuses: script,
    // Health is a separate question from "who is in this room"; these cases
    // drive the per-room answer, so the socket itself is simply up.
    observationAvailable: async () => true,
    presenceFor: async (): Promise<LivePresenceResult> => {
      const status = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
      return status === "online"
        ? {
            status,
            rooms: [{ roomUrl: "http://play.test/~/maps/town/gate.wam", connections: 1 }],
            observedAt: new Date(),
          }
        : { status, rooms: [], observedAt: null };
    },
    kick: async (userUuid: string, roomUrl: string) => {
      kicks.push(roomUrl);
      return {
        status: "confirmed" as const,
        roomId: roomUrl,
        userUuid,
        observedConnections: 0,
      };
    },
  };
}

async function seedActor(isGm: boolean) {
  const id = nonce();
  const [actor] = await db
    .insert(schema.players)
    .values({
      authentikSub: `possession-actor-${id}`,
      email: `possession-actor-${id}@example.test`,
      displayName: `Possession Actor ${id}`,
      isStaff: true,
      isGm,
    })
    .returning();
  if (!actor) throw new Error("failed to seed possession actor");
  return actor;
}

let nextUserPk = 5_000;

async function seedRuntime() {
  const id = nonce();
  const key = `possess-${id}`;
  const authentikSub = `npc-sub-${id}`;
  const [player] = await db
    .insert(schema.players)
    .values({
      authentikSub,
      email: `${key}@npc.example.test`,
      displayName: key,
      isNpc: true,
      gameUserUuid: `wa-${id}`,
    })
    .returning();
  if (!player) throw new Error("failed to seed NPC player");
  const [character] = await db
    .insert(schema.characters)
    .values({ playerId: player.id, name: key })
    .returning();
  if (!character) throw new Error("failed to seed NPC character");
  const [runtime] = await db
    .insert(schema.npcRuntimes)
    .values({
      key,
      displayName: key,
      playerId: player.id,
      characterId: character.id,
      roomPath: "/~/maps/town/gate.wam",
      scenarioKey: "wick-gate",
      enabled: true,
      state: "running",
      supervisorLaunchId: randomUUID(),
    })
    .returning();
  if (!runtime) throw new Error("failed to seed NPC runtime");
  return {
    key,
    player,
    character,
    runtime,
    // A counter rather than a random pk: sessions are keyed by it, and two
    // runtimes colliding would make a drift assertion pass for the wrong reason.
    user: authentikUser({ pk: (nextUserPk += 1), username: `npc-${key}`, uid: authentikSub }),
  };
}

/** Ordered by id: findMany has no inherent order, so at(-1) would be a coin flip. */
function auditFor(targetAuthentikSub: string, action: string) {
  return db.query.playerAdminAudit.findMany({
    where: and(
      eq(schema.playerAdminAudit.targetAuthentikSub, targetAuthentikSub),
      eq(schema.playerAdminAudit.action, action),
    ),
    orderBy: (entry, { asc }) => [asc(entry.id)],
  });
}

function row(key: string) {
  return db.query.npcRuntimes.findFirst({ where: eq(schema.npcRuntimes.key, key) });
}

export function registerNpcPossessionCases() {
  describe("NPC possession", () => {
    it.each<{ label: string; override: Partial<AuthentikUser>; kind: string }>([
      {
        label: "absent marker",
        override: { managedNpcMarker: "absent" },
        kind: "npc-marker-missing",
      },
      {
        label: "invalid marker",
        override: { managedNpcMarker: "invalid" },
        kind: "npc-marker-missing",
      },
      {
        label: "unknown marker",
        override: { managedNpcMarker: undefined },
        kind: "npc-marker-missing",
      },
      { label: "human account", override: { type: "internal" }, kind: "not-npc" },
      { label: "inactive account", override: { isActive: false }, kind: "not-npc" },
      { label: "superuser", override: { isSuperuser: true }, kind: "not-npc" },
      { label: "wrong username", override: { username: "npc-another-account" }, kind: "not-npc" },
    ])(
      "refuses $label without claiming or revoking (identity fixture)",
      async ({ override, kind }) => {
        const npc = await seedRuntime();
        const director = await seedActor(true);
        const identity = fakeIdentity({ ...npc.user, ...override }, [session(npc.user.pk)]);
        const service = createNpcRuntimeAdminService(db, identity.client);
        expect(
          (await service.listRuntimes()).find((entry) => entry.key === npc.key)
            ?.identitySessionState,
        ).toBe("unavailable");
        await expect(
          service.takeStage({
            key: npc.key,
            actorPlayerId: director.id,
            actorIsNpcDirector: true,
            durationMinutes: 30,
            reason: "Run the gate scene",
          }),
        ).resolves.toEqual({ kind });
        expect((await row(npc.key))?.possessedByPlayerId).toBeNull();
        expect(identity.revocations).toEqual([]);
        expect(identity.deletions).toEqual([]);
      },
    );

    it.each(["duplicate subject", "identity unavailable"])(
      "refuses %s without assigning ownership (identity fixture)",
      async (failure) => {
        const npc = await seedRuntime();
        const director = await seedActor(true);
        const identity = fakeIdentity(npc.user);
        identity.client.listUsers = vi.fn(async () => {
          if (failure === "identity unavailable")
            throw new Error("injected unavailable identity service");
          return [npc.user, { ...npc.user, pk: npc.user.pk + 1 }];
        });
        const service = createNpcRuntimeAdminService(db, identity.client);
        expect(
          (await service.listRuntimes()).find((entry) => entry.key === npc.key)
            ?.identitySessionState,
        ).toBe("unavailable");
        await expect(
          service.takeStage({
            key: npc.key,
            actorPlayerId: director.id,
            actorIsNpcDirector: true,
            durationMinutes: 30,
            reason: "Run the gate scene",
          }),
        ).resolves.toEqual({ kind: "identity-unavailable" });
        expect((await row(npc.key))?.possessedByPlayerId).toBeNull();
        expect(identity.revocations).toEqual([]);
      },
    );

    it("refuses a director demoted to plain staff between the gate and the transaction", async () => {
      const npc = await seedRuntime();
      // Staff, not GM: exactly the mid-request demotion the in-transaction
      // re-check exists to catch. The route's gate already said yes
      // (actorIsNpcDirector: true), so only the re-check stands between a
      // demoted account and the stage.
      const demoted = await seedActor(true);
      await db
        .update(schema.players)
        .set({ isGm: false, isStaff: true })
        .where(eq(schema.players.id, demoted.id));
      const identity = fakeIdentity(npc.user, [session(npc.user.pk)]);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      const result = await service.takeStage({
        key: npc.key,
        actorPlayerId: demoted.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      expect(result).toMatchObject({ kind: "forbidden" });
      expect((await row(npc.key))?.possessedByPlayerId).toBeNull();
      expect(identity.revocations).toEqual([]);
    });

    it("claims the fence and reports ready once the room shows the chair empty", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const identity = fakeIdentity(npc.user, [session(npc.user.pk)]);
      const presence = fakePresence(["not-observed"]);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: presence,
        wait: async () => undefined,
      });

      const result = await service.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      expect(result).toMatchObject({ kind: "ready", key: npc.key, username: `npc-${npc.key}` });
      const held = await row(npc.key);
      expect(held?.possessedByPlayerId).toBe(director.id);
      expect(held?.possessionReason).toBe("Running the gate scene");
      // The fence moved off the launch that was running, which is what makes
      // that supervisor close its own browser on its next report.
      expect(held?.supervisorLaunchId).not.toBe(npc.runtime.supervisorLaunchId);
      expect(held?.supervisorLaunchId).not.toBeNull();
      expect(identity.revocations).toEqual([npc.user.pk]);
    });

    it("holds the lease and reports pending when the chair cannot be seen", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["unavailable"]),
        wait: async () => undefined,
      });

      const result = await service.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      // Not a failure. The claim is the authoritative act and it succeeded; the
      // director simply must not walk on yet. Failing here instead would strand
      // the seat between owners with the bot already superseded.
      expect(result).toMatchObject({ kind: "pending-vacate", blocker: "presence-unprovable" });
      expect((await row(npc.key))?.possessedByPlayerId).toBe(director.id);
    });

    it("kicks an occupied chair and promotes a retaken lease to ready", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const presence = fakePresence(["online", "not-observed"]);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: presence,
        wait: async () => undefined,
      });
      const take = {
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      };

      expect(await service.takeStage(take)).toMatchObject({ kind: "ready" });
      expect(presence.kicks).toEqual(["http://play.test/~/maps/town/gate.wam"]);

      // Re-taking a lease you already hold is the retry path, not a conflict.
      const again = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });
      expect(await again.takeStage(take)).toMatchObject({ kind: "ready" });
    });

    it("refuses a second director while a lease is live but yields an expired one", async () => {
      const npc = await seedRuntime();
      const first = await seedActor(true);
      const second = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });
      const take = (actorPlayerId: string) => ({
        key: npc.key,
        actorPlayerId,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      expect(await service.takeStage(take(first.id))).toMatchObject({ kind: "ready" });
      expect(await service.takeStage(take(second.id))).toEqual({ kind: "already-possessed" });

      // A director who went home without releasing must not hold the stage
      // forever; expiry is what makes the takeover available.
      await db
        .update(schema.npcRuntimes)
        .set({
          possessionStartedAt: new Date("2026-01-01T00:00:00.000Z"),
          possessionExpiresAt: new Date("2026-01-01T01:00:00.000Z"),
        })
        .where(eq(schema.npcRuntimes.key, npc.key));

      expect(await service.takeStage(take(second.id))).toMatchObject({ kind: "ready" });
      expect((await row(npc.key))?.possessedByPlayerId).toBe(second.id);
      const audit = await auditFor(npc.player.authentikSub, "npc.runtime.possession.start");
      expect(audit.at(-1)?.after).toMatchObject({ displacedExpiredHolder: first.id });
    });

    it("refuses a non-director and an empty reason before writing anything", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const service = createNpcRuntimeAdminService(db, fakeIdentity(npc.user).client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      await expect(
        service.takeStage({
          key: npc.key,
          actorPlayerId: director.id,
          actorIsNpcDirector: false,
          durationMinutes: 30,
          reason: "Running the gate scene",
        }),
      ).resolves.toEqual({ kind: "forbidden" });
      await expect(
        service.takeStage({
          key: npc.key,
          actorPlayerId: director.id,
          actorIsNpcDirector: true,
          durationMinutes: 30,
          reason: "   ",
        }),
      ).resolves.toEqual({ kind: "invalid" });
      expect((await row(npc.key))?.possessedByPlayerId).toBeNull();
    });

    it("keeps the stage held when a release cannot prove the chair is empty", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const take = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });
      await take.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      const stillThere = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["online"]),
        wait: async () => undefined,
      });
      await expect(
        stillThere.releaseStage({ key: npc.key, actorPlayerId: director.id }),
      ).resolves.toBe("vacate-unconfirmed");
      expect((await row(npc.key))?.possessedByPlayerId).toBe(director.id);

      const blind = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["warming"]),
        wait: async () => undefined,
      });
      await expect(blind.releaseStage({ key: npc.key, actorPlayerId: director.id })).resolves.toBe(
        "presence-unavailable",
      );
      expect((await row(npc.key))?.possessedByPlayerId).toBe(director.id);
    });

    it("releases and clears the fence once the chair is observed empty", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });
      await service.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      await expect(
        service.releaseStage({ key: npc.key, actorPlayerId: director.id }),
      ).resolves.toBe("released");
      const freed = await row(npc.key);
      expect(freed?.possessedByPlayerId).toBeNull();
      expect(freed?.possessionStartedAt).toBeNull();
      expect(freed?.possessionReason).toBeNull();
      // The bot relaunches under a reservation of its own, so no stale fence.
      expect(freed?.supervisorLaunchId).toBeNull();
      await expect(
        service.releaseStage({ key: npc.key, actorPlayerId: director.id }),
      ).resolves.toBe("inactive");
    });

    it("lets only a GM force a release nobody can prove, and records it as unproven", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(false);
      const gm = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });
      // The stage is taken by the GM (takes are GM acts); the staff-not-GM
      // "director" then attempts the force, which must be refused.
      await service.takeStage({
        key: npc.key,
        actorPlayerId: gm.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      // Without this escape hatch a game outage would freeze every
      // possessed NPC permanently: the bot will not resume and the director
      // cannot hand the stage back.
      const blind = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["unavailable"]),
        wait: async () => undefined,
      });
      await expect(
        blind.releaseStage({ key: npc.key, actorPlayerId: director.id, force: true }),
      ).resolves.toBe("forbidden");
      expect((await row(npc.key))?.possessedByPlayerId).toBe(gm.id);

      await expect(
        blind.releaseStage({ key: npc.key, actorPlayerId: gm.id, force: true }),
      ).resolves.toBe("released-unproven");
      expect((await row(npc.key))?.possessedByPlayerId).toBeNull();
      const audit = await auditFor(npc.player.authentikSub, "npc.runtime.possession.release");
      expect(audit.at(-1)?.after).toMatchObject({ releaseKind: "forced" });
    });

    it("tells the supervisor a possessed runtime is off limits and refuses a summon", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });
      const supervisor = createNpcRuntimeSupervisorService(db);

      const before = await supervisor.listRuntimes();
      expect(before.find((entry) => entry.key === npc.key)?.possessed).toBe(false);

      await service.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      const during = await supervisor.listRuntimes();
      expect(during.find((entry) => entry.key === npc.key)?.possessed).toBe(true);
      // A summon is an instruction to a bot, and moving the station would move
      // the director who is standing on it.
      await expect(
        service.summonNpc({
          key: npc.key,
          expectedRuntimeRoomPath: "/~/maps/town/gate.wam",
          expectedRoomId: randomUUID(),
          stationX: 4,
          stationY: 5,
          stationFacing: "north",
          durationMinutes: 15,
          actorPlayerId: director.id,
        }),
      ).resolves.toBe("possessed");
    });

    it("gives a created NPC everything room access demands before it will open the door", async () => {
      const gm = await seedActor(true);
      const authentik = fakeIdentity(authentikUser({ pk: 9_100 }));
      const displayName = `Door Check ${nonce()}`;
      const key = npcRuntimeKeyForDisplayName(displayName)!;
      const created = await createNpcRuntimeAdminService(db, {
        ...authentik.client,
        listUsers: async () => [],
        createNpcIdentity: async () =>
          authentikUser({ pk: 9_101, username: `npc-${key}`, uid: `door-${key}` }),
      } as unknown as NpcRuntimeIdentityAdmin).createNpc(
        {
          displayName,
          roomPath: "/~/maps/town/gate.wam",
          scenarioKey: "wick-gate",
          scheduleWindow: null,
          requireAudience: true,
          speechGapSeconds: null,
          startOffsetSeconds: null,
        },
        gm.id,
      );
      expect(created).toMatchObject({ kind: "created" });

      const runtime = await row(key);
      // Room access resolves the entering character through the player's
      // SELECTION and refuses without one. Nobody ever signs in as an NPC to
      // make that choice, so creation has to make it or the runtime can never
      // enter the world at all.
      await expect(loadSelectedCharacter(db, runtime!.playerId)).resolves.toMatchObject({
        id: runtime!.characterId,
      });
      await expect(
        db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, runtime!.characterId),
        }),
      ).resolves.toMatchObject({ matchesPhysrep: false });
      const readiness = await createNpcReadinessReader({
        loadDb: () => loadNpcReadinessDb(db),
      })(new Date());
      expect(readiness.findings).not.toContainEqual(
        expect.objectContaining({ code: "cannot-enter-world", repairKey: key }),
      );
    });

    it("reports an undressed NPC as unable to enter rather than leaving it silent", async () => {
      const npc = await seedRuntime();
      // seedRuntime makes a character but no selection and no appearance, which
      // is exactly the state that turns a launched browser away at the door.
      const readiness = await createNpcReadinessReader({
        loadDb: () => loadNpcReadinessDb(db),
      })(new Date());
      const finding = readiness.findings.find(
        (entry) => entry.code === "cannot-enter-world" && entry.repairKey === npc.key,
      );
      expect(finding).toBeDefined();
      expect(finding?.severity).toBe("danger");
      expect(finding?.detail).toContain("no character is selected for it");
      expect(finding?.detail).toContain("its character has no appearance");
    });

    it("presents the NPC's character to the world while the GM's own screens stay theirs", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      // The GM's own character and selection, which must survive possession.
      const [own] = await db
        .insert(schema.characters)
        .values({ playerId: director.id, name: `Own ${nonce()}` })
        .returning();
      await db
        .insert(schema.playerCharacterSelections)
        .values({ playerId: director.id, characterId: own!.id });
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      await expect(loadPlayedCharacter(db, director.id)).resolves.toMatchObject({
        id: own!.id,
        possessing: null,
      });

      await service.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      // What the world sees: the avatar and the roleplay panel both read this.
      await expect(loadPlayedCharacter(db, director.id)).resolves.toMatchObject({
        id: npc.character.id,
        name: npc.key,
        possessing: { displayName: npc.key },
      });
      // What the GM's own account screens read — /me, the character sheet, the
      // roster. These must keep showing their own character or possession would
      // lie to a GM about their own data.
      await expect(loadSelectedCharacter(db, director.id)).resolves.toMatchObject({
        id: own!.id,
      });

      // An expired lease presents nobody. The seat is mid-handover, which the
      // board calls "releasing" rather than free, and the persona agrees.
      await db
        .update(schema.npcRuntimes)
        .set({
          possessionStartedAt: new Date("2026-01-01T00:00:00.000Z"),
          possessionExpiresAt: new Date("2026-01-01T01:00:00.000Z"),
        })
        .where(eq(schema.npcRuntimes.key, npc.key));
      await expect(loadPlayedCharacter(db, director.id)).resolves.toMatchObject({
        id: own!.id,
        possessing: null,
      });
    });

    it("deletes an NPC outright when nothing retained refers to it", async () => {
      const npc = await seedRuntime();
      const gm = await seedActor(true);
      const identity = fakeIdentity(npc.user, [session(npc.user.pk)]);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      const result = await service.retireNpc({
        key: npc.key,
        actorPlayerId: gm.id,
        confirm: npc.key,
      });

      expect(result).toEqual({ kind: "deleted", displayName: npc.key });
      expect(await row(npc.key)).toBeUndefined();
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, npc.player.id) }),
      ).resolves.toBeUndefined();
      await expect(
        db.query.characters.findFirst({ where: eq(schema.characters.id, npc.character.id) }),
      ).resolves.toBeUndefined();
      expect(identity.deletions).toEqual([npc.user.pk]);
      // The audit names the subject rather than pointing at the player row, or
      // it would itself be the reference that prevented the deletion.
      const audit = await auditFor(npc.player.authentikSub, "npc.runtime.retire");
      expect(audit).toHaveLength(1);
      expect(audit[0]?.targetPlayerId).toBeNull();
      expect(audit[0]?.after).toMatchObject({ playerRemoved: true });
    });

    it("tombstones instead when retained history still refers to the identity", async () => {
      const npc = await seedRuntime();
      const gm = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });
      // A staff audit row pointing at the NPC is exactly the retained history
      // the schema protects with ON DELETE restrict.
      await db.insert(schema.playerAdminAudit).values({
        actorPlayerId: gm.id,
        targetPlayerId: npc.player.id,
        targetAuthentikSub: npc.player.authentikSub,
        action: "npc.runtime.possession.start",
        outcome: "succeeded",
        reason: "earlier scene",
      });

      const result = await service.retireNpc({
        key: npc.key,
        actorPlayerId: gm.id,
        confirm: npc.key,
      });

      expect(result).toMatchObject({ kind: "retired", displayName: npc.key });
      expect(await row(npc.key)).toBeUndefined();
      const retained = await db.query.players.findFirst({
        where: eq(schema.players.id, npc.player.id),
      });
      expect(retained?.retiredAt).toBeInstanceOf(Date);
      // Named from the catalogue, so the message stays true as tables are added.
      expect(result).toMatchObject({
        retainedBy: expect.arrayContaining([
          expect.objectContaining({ table: "player_admin_audit", count: 1 }),
        ]),
      });

      // A tombstone must not turn into a permanent readiness complaint. It is
      // an NPC with no runtime by design, and no action could ever clear it.
      const readiness = await createNpcReadinessReader({
        loadDb: () => loadNpcReadinessDb(db),
      })(new Date());
      expect(readiness.findings.some((entry) => entry.playerKeys.includes(npc.player.id))).toBe(
        false,
      );
    });

    it("refuses retirement without the exact key, without GM, or while possessed", async () => {
      const npc = await seedRuntime();
      const gm = await seedActor(true);
      const staff = await seedActor(false);
      const identity = fakeIdentity(npc.user);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      await expect(
        service.retireNpc({ key: npc.key, actorPlayerId: gm.id, confirm: "RETIRE" }),
      ).resolves.toEqual({ kind: "confirm-required" });
      await expect(
        service.retireNpc({ key: npc.key, actorPlayerId: staff.id, confirm: npc.key }),
      ).resolves.toEqual({ kind: "forbidden" });

      await service.takeStage({
        key: npc.key,
        actorPlayerId: gm.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });
      // Deleting an NPC someone is currently speaking as is the one ordering
      // this must never allow.
      await expect(
        service.retireNpc({ key: npc.key, actorPlayerId: gm.id, confirm: npc.key }),
      ).resolves.toEqual({ kind: "possessed" });
      expect(await row(npc.key)).toBeDefined();
      expect(identity.deletions).toEqual([]);
    });

    it("removes nothing locally when the account deletion cannot be confirmed", async () => {
      const npc = await seedRuntime();
      const gm = await seedActor(true);
      const identity = fakeIdentity(npc.user);
      identity.deleteFails = true;
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      await expect(
        service.retireNpc({ key: npc.key, actorPlayerId: gm.id, confirm: npc.key }),
      ).resolves.toEqual({ kind: "identity-deletion-unconfirmed" });
      // Local rows must outlive an account that can still sign in, or the
      // identity is stranded with nothing left to describe it.
      expect(await row(npc.key)).toBeDefined();
      await expect(
        db.query.players.findFirst({ where: eq(schema.players.id, npc.player.id) }),
      ).resolves.toBeDefined();
    });

    it("reports a leased seat as leased and an unclaimed live session as drift", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const live = session(npc.user.pk);
      const identity = fakeIdentity(npc.user, [live]);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      // The runtime is seeded "running", so a single live session is the bot's.
      const supervised = (await service.listRuntimes()).find((entry) => entry.key === npc.key);
      expect(supervised?.identitySessionState).toBe("supervised");

      await db
        .update(schema.npcRuntimes)
        .set({ state: "stopped" })
        .where(eq(schema.npcRuntimes.key, npc.key));
      identity.sessions = [session(npc.user.pk)];
      const drifted = (await service.listRuntimes()).find((entry) => entry.key === npc.key);
      // Nothing accounts for this session: not a lease, not a running bot. The
      // duty board must not paint that seat as free.
      expect(drifted?.identitySessionState).toBe("unleased");

      await service.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });
      identity.sessions = [session(npc.user.pk)];
      const leased = (await service.listRuntimes()).find((entry) => entry.key === npc.key);
      expect(leased?.identitySessionState).toBe("leased");
    });

    it("does not count expired sessions or report unavailable observations as an empty seat (session fixture)", async () => {
      const npc = await seedRuntime();
      const identity = fakeIdentity(npc.user, [
        session(npc.user.pk, { expires: "2026-01-01T00:00:00.000Z" }),
      ]);
      const service = createNpcRuntimeAdminService(db, identity.client, {
        now: () => new Date("2026-08-17T16:00:00.000Z"),
      });
      const state = async () =>
        (await service.listRuntimes()).find((entry) => entry.key === npc.key)?.identitySessionState;
      await expect(state()).resolves.toBe("none");
      identity.sessions = [session(npc.user.pk, { expires: "invalid" })];
      await expect(state()).resolves.toBe("unavailable");
      identity.client.listAllSessions = async () => {
        throw new Error("injected session read failure");
      };
      await expect(state()).resolves.toBe("unavailable");
      expect((await row(npc.key))?.possessedByPlayerId).toBeNull();
    });

    it("holds the lease when identity sessions cannot be confirmed revoked", async () => {
      const npc = await seedRuntime();
      const director = await seedActor(true);
      const identity = fakeIdentity(npc.user, [session(npc.user.pk)]);
      identity.revokeFails = true;
      const service = createNpcRuntimeAdminService(db, identity.client, {
        livePresence: fakePresence(["not-observed"]),
        wait: async () => undefined,
      });

      const result = await service.takeStage({
        key: npc.key,
        actorPlayerId: director.id,
        actorIsNpcDirector: true,
        durationMinutes: 30,
        reason: "Running the gate scene",
      });

      expect(result).toMatchObject({
        kind: "pending-vacate",
        blocker: "session-revocation-unconfirmed",
      });
      expect((await row(npc.key))?.possessedByPlayerId).toBe(director.id);
      await expect(
        service.releaseStage({ key: npc.key, actorPlayerId: director.id }),
      ).resolves.toBe("session-revocation-unconfirmed");
      expect((await row(npc.key))?.possessedByPlayerId).toBe(director.id);
    });
  });
}
