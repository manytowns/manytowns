import { and, asc, eq, schema, sql, type Db } from "@manytowns/db";
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import { npcSupervisorLiveness } from "../npc-supervisor-liveness.ts";
import { sweepQuietPlays } from "../npc-plays.ts";
import { matchesSecret } from "../secret-equality.ts";
import { placedNpcSources } from "../figures.ts";

const ROSTER_SCHEMA = "npc-runtime-roster@6" as const;
// @6 puts summonRestoresEnabled on the wire. The supervisor must SEE a
// pending off-duty restore to treat an expired summon as off duty; keeping
// it api-private made the supervisor relaunch a borrowed NPC at its home
// post for the lag window, then kill it abruptly when the restore landed.
// @2 adds the required launchId fence. Status writes used to be keyed only by
// runtime key, so any holder of the shared supervisor token could acknowledge a
// stop it never performed — an overlapping idle supervisor could retire another
// supervisor's live session.
const STATUS_SCHEMA = "npc-runtime-status@2" as const;
export const RUNTIME_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
export const LAUNCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const RUNTIME_STATES = new Set(["stopped", "starting", "running", "failed"]);
const STATUS_FIELDS = new Set([
  "schemaVersion",
  "state",
  "lastHeartbeatAt",
  "lastError",
  "restartCount",
  "launchId",
  "reserveLaunch",
]);

export type NpcRuntimeState = "stopped" | "starting" | "running" | "failed";

export interface NpcRuntimeRosterRecord {
  key: string;
  displayName: string;
  playerId: string;
  characterId: string;
  characterName: string;
  playerIsNpc: boolean;
  roomPath: string;
  scenarioKey: string;
  scheduleWindow: (typeof schema.npcRuntimes.$inferSelect)["scheduleWindow"];
  /** The summon's own window, never the schedule's. Serialized on the wire. */
  summonStartsAt: Date | null;
  summonEndsAt: Date | null;
  summonRestoresEnabled: boolean | null;
  stationX: number | null;
  stationY: number | null;
  stationFacing: "north" | "south" | "east" | "west" | null;
  summonedByPlayerId: string | null;
  requireAudience: boolean;
  speechGapSeconds: number | null;
  startOffsetSeconds: number | null;
  enabled: boolean;
  state: NpcRuntimeState;
  lastHeartbeatAt: Date | null;
  lastError: string | null;
  restartCount: number;
  /** A director holds the stage; no launch may own this runtime while true. */
  possessed: boolean;
  configurationUpdatedAt: Date;
}

export interface NpcRuntimeStatusPatch {
  /**
   * The launch this report belongs to. A reservation claims the runtime for a
   * new launch; every other write must match the stored id or be refused.
   */
  launchId: string;
  /**
   * True only for the pre-launch reservation. A reservation deliberately
   * overwrites whatever id is stored, so a supervisor that died mid-launch
   * cannot strand the runtime; every non-reserving write is compare-and-set.
   */
  reserveLaunch?: boolean;
  state?: NpcRuntimeState;
  lastHeartbeatAt?: Date | null;
  lastError?: string | null;
  restartCount?: number;
}

/** Distinguishes "no such runtime" from "this launch no longer owns it". */
export type NpcRuntimeStatusOutcome = "applied" | "fenced" | "missing";

export interface NpcRuntimeSupervisorService {
  listRuntimes(): Promise<NpcRuntimeRosterRecord[]>;
  listNpcPlayerUuids(): Promise<string[]>;
  updateStatus(key: string, patch: NpcRuntimeStatusPatch): Promise<NpcRuntimeStatusOutcome>;
  /** The ENABLED authored scenario's parser-ready document, or null. */
  getScenarioDocument(key: string): Promise<Record<string, unknown> | null>;
}

export function createNpcRuntimeSupervisorService(db: Db): NpcRuntimeSupervisorService {
  return {
    async listRuntimes() {
      // Serving-path self-heal: honor any pending "go back off duty when the
      // posting ends" before answering. This read IS the supervisor's 5s
      // roster poll, so applying here is exactly as timely as the supervisor
      // acting itself — with no wire change and no second clock. The one-poll
      // lag is deliberate: the supervisor must observe the expiry while the
      // runtime is still enabled so the graceful walk-off happens first; the
      // stop lands on the following poll. If the supervisor is down nothing
      // reads this and nothing launches either, and the first poll after it
      // returns settles the flag before listing.
      // Deliberately NOT bumping updatedAt: a revision change makes the
      // supervisor wipe state/lastError, and a failed summon's error record is
      // exactly the evidence staff need after the NPC never showed up. And a
      // held stage defers the restore — the seat's duty state is the
      // director's business until they hand it back.
      await db
        .update(schema.npcRuntimes)
        .set({ enabled: false, summonRestoresEnabled: false })
        .where(
          and(
            eq(schema.npcRuntimes.summonRestoresEnabled, true),
            sql`${schema.npcRuntimes.possessedByPlayerId} IS NULL`,
            sql`${schema.npcRuntimes.summonEndsAt} <= now() - interval '15 seconds'`,
          ),
        );
      // Same read, same reason: an NPC whose player dropped out goes back to its rounds.
      await sweepQuietPlays(db);
      return db
        .select({
          key: schema.npcRuntimes.key,
          displayName: schema.npcRuntimes.displayName,
          playerId: schema.npcRuntimes.playerId,
          characterId: schema.npcRuntimes.characterId,
          characterName: schema.characters.name,
          playerIsNpc: schema.players.isNpc,
          roomPath: schema.npcRuntimes.roomPath,
          scenarioKey: schema.npcRuntimes.scenarioKey,
          scheduleWindow: schema.npcRuntimes.scheduleWindow,
          summonStartsAt: schema.npcRuntimes.summonStartsAt,
          summonEndsAt: schema.npcRuntimes.summonEndsAt,
          summonRestoresEnabled: schema.npcRuntimes.summonRestoresEnabled,
          stationX: schema.npcRuntimes.stationX,
          stationY: schema.npcRuntimes.stationY,
          stationFacing: schema.npcRuntimes.stationFacing,
          summonedByPlayerId: schema.npcRuntimes.summonedByPlayerId,
          requireAudience: schema.npcRuntimes.requireAudience,
          speechGapSeconds: schema.npcRuntimes.speechGapSeconds,
          startOffsetSeconds: schema.npcRuntimes.startOffsetSeconds,
          enabled: schema.npcRuntimes.enabled,
          state: schema.npcRuntimes.state,
          lastHeartbeatAt: schema.npcRuntimes.lastHeartbeatAt,
          lastError: schema.npcRuntimes.lastError,
          restartCount: schema.npcRuntimes.restartCount,
          // Deliberately not expiry-aware. A lease that ran out is not evidence
          // the director stopped driving, so the bot stays off until someone
          // releases the stage; the duty board reports that seat as releasing
          // rather than free for the same reason.
          possessed: sql<boolean>`${schema.npcRuntimes.possessedByPlayerId} IS NOT NULL`,
          configurationUpdatedAt: schema.npcRuntimes.updatedAt,
        })
        .from(schema.npcRuntimes)
        .innerJoin(schema.players, eq(schema.npcRuntimes.playerId, schema.players.id))
        .innerJoin(
          schema.characters,
          and(
            eq(schema.npcRuntimes.characterId, schema.characters.id),
            eq(schema.npcRuntimes.playerId, schema.characters.playerId),
          ),
        )
        .orderBy(asc(schema.npcRuntimes.key));
    },

    async getScenarioDocument(key) {
      const [row] = await db
        .select({
          document: schema.npcScenarios.document,
          enabled: schema.npcScenarios.enabled,
        })
        .from(schema.npcScenarios)
        .where(eq(schema.npcScenarios.key, key))
        .limit(1);
      return row && row.enabled ? row.document : null;
    },
    async listNpcPlayerUuids() {
      const players = await db
        .select({ playerUuid: schema.players.gameUserUuid })
        .from(schema.players)
        .where(eq(schema.players.isNpc, true))
        .orderBy(asc(schema.players.gameUserUuid));
      return players.map((player) => player.playerUuid);
    },

    async updateStatus(key, patch) {
      const { launchId, reserveLaunch, ...fields } = patch;
      // Four cases, and the fence column ends up meaning exactly "a live launch
      // holds this runtime":
      //   claim    (reserve, non-terminal) -> take the fence, key-only write
      //   disclaim (reserve, terminal)     -> clear the fence, key-only write
      //   report   (non-terminal)          -> fence unchanged, compare-and-set
      //   release  (terminal)              -> clear the fence, compare-and-set
      // Reserving writes are key-only so a supervisor that died mid-launch cannot
      // strand the row; everything else must prove it still owns the launch.
      const terminal = fields.state === "stopped" || fields.state === "failed";
      const nextFence = terminal ? null : reserveLaunch ? launchId : undefined;
      const updated = await db
        .update(schema.npcRuntimes)
        // updatedAt is the desired-configuration revision consumed by the
        // supervisor. Heartbeats and status reports must not trigger restarts.
        .set(nextFence === undefined ? fields : { ...fields, supervisorLaunchId: nextFence })
        .where(
          reserveLaunch
            ? eq(schema.npcRuntimes.key, key)
            : and(
                eq(schema.npcRuntimes.key, key),
                eq(schema.npcRuntimes.supervisorLaunchId, launchId),
              ),
        )
        .returning({ key: schema.npcRuntimes.key });
      if (updated.length === 1) return "applied";
      // Separate a fenced write from an absent runtime. A fenced supervisor must
      // stop managing a runtime it no longer owns; a missing one is a different
      // fault and must not be reported as a lost race.
      const existing = await db
        .select({ key: schema.npcRuntimes.key })
        .from(schema.npcRuntimes)
        .where(eq(schema.npcRuntimes.key, key))
        .limit(1);
      return existing.length === 1 ? "fenced" : "missing";
    },
  };
}

/** Everything in this scope answers the NPC supervisor and nobody else. */
export function requireNpcSupervisor(
  app: FastifyInstance,
  config: Pick<ApiConfig, "npcSupervisorToken">,
): void {
  app.addHook("preHandler", async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    if (!matchesSecret(request.headers.authorization, `Bearer ${config.npcSupervisorToken}`)) {
      return reply.code(403).send({ error: "forbidden" });
    }
  });
}

export function registerNpcRuntimeSupervisorRoutes(
  app: FastifyInstance,
  config: Pick<ApiConfig, "npcSupervisorToken" | "gameAdmin" | "adminApiToken" | "playUrl">,
  dbOrService: Db | NpcRuntimeSupervisorService,
): void {
  const service = isSupervisorService(dbOrService)
    ? dbOrService
    : createNpcRuntimeSupervisorService(dbOrService);

  requireNpcSupervisor(app, config);

  app.get<{ Params: { key: string } }>("/internal/npc-scenarios/:key", async (request, reply) => {
    // Enabled-only, deliberately: disabling a scenario is the kill switch
    // for its behavior, and a launch against a disabled scenario must fail
    // closed with a message rather than run a behavior staff turned off.
    const document = await service.getScenarioDocument(request.params.key);
    if (document === null) {
      return reply.code(404).send({ error: "scenario_not_found" });
    }
    return { schemaVersion: "npc-scenario-document@1", document };
  });

  app.get("/internal/npc-runtimes", async (request, reply) => {
    const [runtimes, allNpcPlayerUuids, sources] = await Promise.all([
      service.listRuntimes(),
      service.listNpcPlayerUuids(),
      placedNpcSources(config).then(
        (ids) => ({ ids }),
        (error: unknown) => ({ error }),
      ),
    ]);
    if ("error" in sources) {
      request.log.error({ err: sources.error }, "NPC source state is unavailable");
      return reply.code(503).send({
        error: "npc_sources_unavailable",
        message: "The game server could not say which NPCs are placed.",
      });
    }
    // Stamped AFTER the read succeeds: the liveness signal means "the roster
    // was served", not "a request arrived". A supervisor polling a FAILING
    // roster route is exactly the outage supervisor-unreachable exists to
    // name, and a pre-read stamp would hide it forever.
    npcSupervisorLiveness.recordRosterPoll();
    const npcPlayerUuids = [...new Set(allNpcPlayerUuids)].sort();
    return {
      schemaVersion: ROSTER_SCHEMA,
      npcPlayerUuids,
      runtimes: runtimes.map((runtime) => ({
        key: runtime.key,
        displayName: runtime.displayName,
        playerId: runtime.playerId,
        characterId: runtime.characterId,
        characterName: runtime.characterName,
        playerIsNpc: runtime.playerIsNpc,
        roomPath: runtime.roomPath,
        scenarioKey: runtime.scenarioKey,
        scheduleWindow: runtime.scheduleWindow,
        // Serialized as a window object so the supervisor's evaluator reads a
        // summon exactly the way it reads an absolute schedule.
        summonWindow:
          runtime.summonStartsAt && runtime.summonEndsAt
            ? {
                startsAt: runtime.summonStartsAt.toISOString(),
                endsAt: runtime.summonEndsAt.toISOString(),
              }
            : null,
        summonRestoresEnabled: runtime.summonRestoresEnabled,
        stationX: runtime.stationX,
        stationY: runtime.stationY,
        stationFacing: runtime.stationFacing,
        summonedByPlayerId: runtime.summonedByPlayerId,
        requireAudience: runtime.requireAudience,
        speechGapSeconds: runtime.speechGapSeconds,
        startOffsetSeconds: runtime.startOffsetSeconds,
        enabled: runtime.enabled,
        state: runtime.state,
        lastHeartbeatAt: runtime.lastHeartbeatAt?.toISOString() ?? null,
        lastError: runtime.lastError,
        restartCount: runtime.restartCount,
        possessed: runtime.possessed || sources.ids.characterIds.has(runtime.characterId),
        configurationUpdatedAt: runtime.configurationUpdatedAt.toISOString(),
      })),
    };
  });

  app.patch<{ Params: { key: string }; Body: unknown }>(
    "/internal/npc-runtimes/:key/status",
    { bodyLimit: 4_096 },
    async (request, reply) => {
      if (!RUNTIME_KEY.test(request.params.key)) {
        return reply.code(400).send({ error: "invalid_runtime_key" });
      }
      const patch = parseStatusPatch(request.body);
      if (!patch) {
        return reply.code(400).send({ error: "invalid_status" });
      }
      const outcome = await service.updateStatus(request.params.key, patch);
      if (outcome === "missing") {
        return reply.code(404).send({ error: "not_found" });
      }
      if (outcome === "fenced") {
        // A newer launch owns this runtime. Retrying would lose the same race, so
        // the caller is told to stop managing it rather than to try again.
        return reply.code(409).send({ error: "launch_superseded" });
      }
      return reply.code(204).send();
    },
  );
}

function parseStatusPatch(value: unknown): NpcRuntimeStatusPatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    record.schemaVersion !== STATUS_SCHEMA ||
    keys.some((key) => !STATUS_FIELDS.has(key)) ||
    // schemaVersion + launchId + at least one reported field.
    keys.length < 3
  ) {
    return null;
  }
  // The fence is mandatory under @2: an unfenced write is exactly the hazard
  // this schema version exists to close, so it is rejected rather than defaulted.
  if (typeof record.launchId !== "string" || !LAUNCH_ID.test(record.launchId)) return null;

  const patch: NpcRuntimeStatusPatch = { launchId: record.launchId };
  if ("reserveLaunch" in record) {
    if (typeof record.reserveLaunch !== "boolean") return null;
    if (record.reserveLaunch) patch.reserveLaunch = true;
  }
  let reportedFields = 0;
  if ("state" in record) {
    if (typeof record.state !== "string" || !RUNTIME_STATES.has(record.state)) return null;
    patch.state = record.state as NpcRuntimeState;
    reportedFields++;
  }
  if ("lastHeartbeatAt" in record) {
    if (record.lastHeartbeatAt === null) {
      patch.lastHeartbeatAt = null;
      reportedFields++;
    } else if (typeof record.lastHeartbeatAt === "string") {
      const parsed = new Date(record.lastHeartbeatAt);
      if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString() !== record.lastHeartbeatAt) {
        return null;
      }
      patch.lastHeartbeatAt = parsed;
      reportedFields++;
    } else {
      return null;
    }
  }
  if ("lastError" in record) {
    if (
      record.lastError !== null &&
      (typeof record.lastError !== "string" ||
        record.lastError.trim().length === 0 ||
        record.lastError.length > 2_000)
    ) {
      return null;
    }
    patch.lastError = record.lastError as string | null;
    reportedFields++;
  }
  if ("restartCount" in record) {
    if (
      typeof record.restartCount !== "number" ||
      !Number.isSafeInteger(record.restartCount) ||
      record.restartCount < 0 ||
      record.restartCount > 1_000
    ) {
      return null;
    }
    patch.restartCount = record.restartCount;
    reportedFields++;
  }
  return reportedFields > 0 ? patch : null;
}

function isSupervisorService(
  value: Db | NpcRuntimeSupervisorService,
): value is NpcRuntimeSupervisorService {
  return "listRuntimes" in value && "listNpcPlayerUuids" in value && "updateStatus" in value;
}
