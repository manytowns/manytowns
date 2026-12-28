import { and, asc, eq, isNull, schema, sql, type Db } from "@manytowns/db";
import { outsideIdentity } from "../../outside-identity.ts";
import type { NpcSupervisorLivenessStatus } from "../../npc-supervisor-liveness.ts";
import type {
  AuthentikAdminClient,
  AuthentikSourceConnection,
  AuthentikUser,
} from "../../authentik/admin-client.ts";
import {
  buildNpcReadiness,
  type NpcReadinessPlayerProjection,
  type NpcReadinessResult,
  type NpcReadinessRuntimeProjection,
} from "./npc-readiness.ts";

const DEFAULT_IDENTITY_TTL_MS = 15_000;
const DEFAULT_IDENTITY_TIMEOUT_MS = 5_000;

export type NpcReadinessIdentityClient = Pick<
  AuthentikAdminClient,
  "listUsers" | "listSourceConnections"
>;

export interface NpcReadinessDbPlayer {
  id: string;
  displayName: string;
  isNpc: boolean;
  authentikSub: string;
}

export interface NpcReadinessDbSnapshot {
  players: readonly NpcReadinessDbPlayer[];
  runtimes: readonly NpcReadinessRuntimeProjection[];
  outsidePlayerIds: readonly string[];
  /** Players with a character selection — without one, room access refuses entry. */
  selectedPlayerIds: readonly string[];
  /** Players with at least one dressed character — the second door requirement. */
  appearancePlayerIds: readonly string[];
}

type IdentityInventory =
  | {
      availability: "available";
      users: readonly AuthentikUser[];
      connections: readonly AuthentikSourceConnection[];
    }
  | { availability: "unknown" };

/** Only the health question; readiness never asks about a specific player. */
export interface NpcReadinessPresenceProbe {
  observationAvailable(): Promise<boolean>;
}

export interface CreateNpcReadinessReaderOptions {
  loadDb: () => Promise<NpcReadinessDbSnapshot>;
  authentik?: NpcReadinessIdentityClient;
  presence?: NpcReadinessPresenceProbe;
  /** When the supervisor last polled the roster; read fresh per evaluation. */
  supervisorLiveness?: () => NpcSupervisorLivenessStatus;
  now?: () => number;
  identityTtlMs?: number;
  identityTimeoutMs?: number;
}

export interface NpcReadinessReader {
  (observedAt: Date): Promise<NpcReadinessResult>;
  invalidateIdentity(): void;
}

export async function loadNpcReadinessDb(db: Db): Promise<NpcReadinessDbSnapshot> {
  const outside = outsideIdentity();
  const [players, selections, appearances, runtimes, characters] = await Promise.all([
    db
      .select({
        id: schema.players.id,
        displayName: schema.players.displayName,
        isNpc: schema.players.isNpc,
        authentikSub: schema.players.authentikSub,
      })
      .from(schema.players)
      // Retired NPCs are tombstones kept only so retained history has a subject.
      // Scanning them would report "no runtime" about an NPC that was removed on
      // purpose, forever, with no action that could ever clear it.
      .where(and(eq(schema.players.isNpc, true), isNull(schema.players.retiredAt)))
      .orderBy(asc(schema.players.displayName), asc(schema.players.id)),
    // The two silent door blockers, read alongside the rest so one query shape
    // answers "can this NPC actually enter the world".
    db
      .select({ playerId: schema.playerCharacterSelections.playerId })
      .from(schema.playerCharacterSelections),
    db
      .select({ playerId: schema.characters.playerId })
      .from(schema.characterAppearance)
      .innerJoin(
        schema.characters,
        eq(schema.characters.id, schema.characterAppearance.characterId),
      ),
    db
      .select({
        key: schema.npcRuntimes.key,
        displayName: schema.npcRuntimes.displayName,
        playerId: schema.npcRuntimes.playerId,
        enabled: schema.npcRuntimes.enabled,
        summonWindow: sql<{ startsAt: string; endsAt: string } | null>`CASE
          WHEN ${schema.npcRuntimes.summonStartsAt} IS NULL THEN NULL
          ELSE jsonb_build_object(
            'startsAt', to_char(${schema.npcRuntimes.summonStartsAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'endsAt', to_char(${schema.npcRuntimes.summonEndsAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          )
        END`,
        summonRestoresEnabled: schema.npcRuntimes.summonRestoresEnabled,
        scheduleWindow: schema.npcRuntimes.scheduleWindow,
        state: schema.npcRuntimes.state,
        lastHeartbeatAt: schema.npcRuntimes.lastHeartbeatAt,
        lastError: schema.npcRuntimes.lastError,
        restartCount: schema.npcRuntimes.restartCount,
      })
      .from(schema.npcRuntimes)
      .orderBy(asc(schema.npcRuntimes.displayName), asc(schema.npcRuntimes.key)),
    outside ? db.query.characters.findMany({ orderBy: asc(schema.characters.playerId) }) : [],
  ]);
  return {
    players,
    runtimes,
    outsidePlayerIds: [
      ...new Set(
        characters.filter((row) => outside?.ofCharacter(row) != null).map((row) => row.playerId),
      ),
    ],
    selectedPlayerIds: [...new Set(selections.map((row) => row.playerId))],
    appearancePlayerIds: [...new Set(appearances.map((row) => row.playerId))],
  };
}

function positiveMilliseconds(value: number | undefined, fallback: number, label: string): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return selected;
}

function playerProjections(
  snapshot: NpcReadinessDbSnapshot,
  identity: IdentityInventory,
): NpcReadinessPlayerProjection[] {
  const outsidePlayerIds = new Set(snapshot.outsidePlayerIds);
  const selectedPlayerIds = new Set(snapshot.selectedPlayerIds);
  const appearancePlayerIds = new Set(snapshot.appearancePlayerIds);
  const userBySub = new Map<string, AuthentikUser>();
  const connectionsByUserPk = new Map<number, AuthentikSourceConnection[]>();
  if (identity.availability === "available") {
    for (const user of identity.users) {
      userBySub.set(user.uid, user);
      userBySub.set(user.uuid, user);
    }
    for (const connection of identity.connections) {
      const connections = connectionsByUserPk.get(connection.userPk) ?? [];
      connections.push(connection);
      connectionsByUserPk.set(connection.userPk, connections);
    }
  }
  return snapshot.players.map((player) => {
    const user = userBySub.get(player.authentikSub);
    return {
      id: player.id,
      displayName: player.displayName,
      isNpc: player.isNpc,
      hasOutsideCharacters: outsidePlayerIds.has(player.id),
      entersWorld: {
        hasSelection: selectedPlayerIds.has(player.id),
        hasAppearance: appearancePlayerIds.has(player.id),
      },
      sourceConnections: user ? (connectionsByUserPk.get(user.pk) ?? []) : [],
    };
  });
}

/**
 * Build a read-only readiness reader with a bounded, fail-soft Authentik cache.
 * Successes and failures share one TTL so an outage cannot fan out on page load.
 */
export function createNpcReadinessReader(
  options: CreateNpcReadinessReaderOptions,
): NpcReadinessReader {
  const now = options.now ?? Date.now;
  const identityTtlMs = positiveMilliseconds(
    options.identityTtlMs,
    DEFAULT_IDENTITY_TTL_MS,
    "NPC readiness identity TTL",
  );
  const identityTimeoutMs = positiveMilliseconds(
    options.identityTimeoutMs,
    DEFAULT_IDENTITY_TIMEOUT_MS,
    "NPC readiness identity timeout",
  );
  let cached: { at: number; value: IdentityInventory } | null = null;
  let identityGeneration = 0;
  let inFlight: { generation: number; promise: Promise<IdentityInventory> } | null = null;

  async function readIdentity(): Promise<IdentityInventory> {
    if (!options.authentik) return { availability: "unknown" };
    const controller = new AbortController();
    let timeout: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error("Authentik readiness inventory timed out."));
      }, identityTimeoutMs);
    });
    try {
      const [users, connections] = await Promise.race([
        Promise.all([
          options.authentik.listUsers(controller.signal),
          options.authentik.listSourceConnections({ signal: controller.signal }),
        ]),
        deadline,
      ]);
      return { availability: "available", users, connections };
    } catch {
      controller.abort();
      return { availability: "unknown" };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async function loadIdentity(): Promise<IdentityInventory> {
    const at = now();
    if (cached && at - cached.at < identityTtlMs) return cached.value;
    const generation = identityGeneration;
    if (inFlight?.generation === generation) return inFlight.promise;
    let entry: NonNullable<typeof inFlight>;
    entry = {
      generation,
      promise: readIdentity()
        .then((value) => {
          if (identityGeneration === generation) cached = { at: now(), value };
          return value;
        })
        .finally(() => {
          if (inFlight === entry) inFlight = null;
        }),
    };
    inFlight = entry;
    return entry.promise;
  }

  // An absent probe and a failing one are the same answer: we cannot see the
  // rooms. Both are "unavailable" rather than a silent "available", because the
  // whole point of this signal is to refuse to imply an observation we lack.
  async function readPresence(): Promise<NpcReadinessResult["presenceObservation"]> {
    if (!options.presence) return "unavailable";
    try {
      return (await options.presence.observationAvailable()) ? "available" : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  const read: NpcReadinessReader = async (observedAt) => {
    const [snapshot, identity, presenceObservation] = await Promise.all([
      options.loadDb(),
      loadIdentity(),
      readPresence(),
    ]);
    return buildNpcReadiness(playerProjections(snapshot, identity), snapshot.runtimes, {
      identityInventory: identity.availability,
      presenceObservation,
      observedAt,
      ...(options.supervisorLiveness ? { supervisor: options.supervisorLiveness() } : {}),
    });
  };
  read.invalidateIdentity = () => {
    identityGeneration += 1;
    cached = null;
    inFlight = null;
  };
  return read;
}
