import { and, asc, eq, ne, schema, sql, type Db } from "@manytowns/db";
import {
  buildStudioScenarioDocument,
  type StudioSayRadius,
  type StudioStepInput,
} from "../../../../spatial-bot/src/scenario-studio.ts";
import { SUMMON_STATION_SCENARIO_KEY } from "../../../../spatial-bot/src/scenario-keys.ts";
import { normalizeNpcRuntimeRoomPath, npcRuntimeKeyForDisplayName } from "./npc-runtimes.ts";

export const NPC_SCENARIO_ADMIN_BASE_PATH = "/npc-scenarios";

export interface NpcScenarioSummary {
  key: string;
  name: string;
  roomPath: string;
  enabled: boolean;
  stepCount: number;
  updatedAt: Date;
}

/** One entry a scenario select can offer. */
export interface OfferedScenario {
  key: string;
  name: string;
  roomPath: string;
}

export interface NpcScenarioSaveInput {
  name: string;
  roomPath: string;
  loop: boolean;
  steps: readonly StudioStepInput[];
  actorPlayerId: string;
}

export interface NpcScenarioCreateInput extends NpcScenarioSaveInput {
  /** Offer it straight away, under the next free key if its name is taken. */
  forOneNpc?: boolean;
}

export type NpcScenarioSaveResult =
  | { kind: "saved"; key: string }
  | { kind: "invalid"; error: string }
  | { kind: "duplicate-key" }
  | { kind: "not-found" };

export type NpcScenarioDeleteResult = "deleted" | "not-found" | { kind: "in-use"; count: number };

export interface NpcScenarioAdminService {
  listScenarios(): Promise<NpcScenarioSummary[]>;
  findScenario(key: string): Promise<
    | (NpcScenarioSummary & {
        document: Record<string, unknown>;
      })
    | null
  >;
  createScenario(input: NpcScenarioCreateInput): Promise<NpcScenarioSaveResult>;
  /** Anyone performing it starts again with the new steps within seconds. */
  updateScenario(key: string, input: NpcScenarioSaveInput): Promise<NpcScenarioSaveResult>;
  setScenarioEnabled(key: string, enabled: boolean): Promise<boolean>;
  /** Refuses while any cast member is bound to the scenario. */
  deleteScenario(key: string): Promise<NpcScenarioDeleteResult>;
  /**
   * Everything a scenario select may offer: the ENABLED routines, each carrying
   * its room so submission can be validated against the NPC's own room.
   */
  listOfferedScenarios(): Promise<OfferedScenario[]>;
}

function stepCount(document: Record<string, unknown>): number {
  const steps = document.steps;
  return Array.isArray(steps) ? steps.length : 0;
}

/** Validate and normalize one save input into row values, or say why not. */
function prepareRow(input: NpcScenarioSaveInput):
  | { ok: true; name: string; roomPath: string; document: Record<string, unknown> }
  | {
      ok: false;
      error: string;
    } {
  const canonical = normalizeNpcRuntimeRoomPath(input.roomPath);
  if (canonical === null) {
    return {
      ok: false,
      error: "Room path must be a maps/*.wam or built/*.wam path (optionally prefixed /~/).",
    };
  }
  const build = buildStudioScenarioDocument({
    name: input.name,
    loop: input.loop,
    steps: input.steps,
  });
  if (!build.ok) return { ok: false, error: build.error };
  const name = String((build.document as { name: unknown }).name);
  return { ok: true, name, roomPath: `/~/${canonical}`, document: build.document };
}

export function createNpcScenarioAdminService(db: Db): NpcScenarioAdminService {
  /** The supervisor relaunches a runtime whose row has changed. */
  const restartPerformers = async (key: string): Promise<void> => {
    await db
      .update(schema.npcRuntimes)
      .set({ updatedAt: sql`now()` })
      .where(eq(schema.npcRuntimes.scenarioKey, key));
  };
  return {
    listScenarios: async () => {
      const rows = await db
        .select({
          key: schema.npcScenarios.key,
          name: schema.npcScenarios.name,
          roomPath: schema.npcScenarios.roomPath,
          enabled: schema.npcScenarios.enabled,
          document: schema.npcScenarios.document,
          updatedAt: schema.npcScenarios.updatedAt,
        })
        .from(schema.npcScenarios)
        .orderBy(asc(schema.npcScenarios.name), asc(schema.npcScenarios.key));
      return rows.map(({ document, ...row }) => ({ ...row, stepCount: stepCount(document) }));
    },
    findScenario: async (key) => {
      const [row] = await db
        .select({
          key: schema.npcScenarios.key,
          name: schema.npcScenarios.name,
          roomPath: schema.npcScenarios.roomPath,
          enabled: schema.npcScenarios.enabled,
          document: schema.npcScenarios.document,
          updatedAt: schema.npcScenarios.updatedAt,
        })
        .from(schema.npcScenarios)
        .where(eq(schema.npcScenarios.key, key))
        .limit(1);
      if (!row) return null;
      const { document, ...rest } = row;
      return { ...rest, document, stepCount: stepCount(document) };
    },
    createScenario: async (input) => {
      const prepared = prepareRow(input);
      if (!prepared.ok) return { kind: "invalid", error: prepared.error };
      const baseKey = npcRuntimeKeyForDisplayName(prepared.name);
      if (!baseKey) {
        return { kind: "invalid", error: "The name must contain a letter or number." };
      }
      const taken = new Set<string>([SUMMON_STATION_SCENARIO_KEY]);
      if (input.forOneNpc) {
        const rows = await db.select({ key: schema.npcScenarios.key }).from(schema.npcScenarios);
        for (const row of rows) taken.add(row.key);
      }
      let key = baseKey;
      for (let number = 2; input.forOneNpc && taken.has(key); number += 1) {
        key = `${baseKey}-${number}`;
      }
      if (taken.has(key)) return { kind: "duplicate-key" };
      const inserted = await db
        .insert(schema.npcScenarios)
        .values({
          key,
          name: prepared.name,
          roomPath: prepared.roomPath,
          document: prepared.document,
          ...(input.forOneNpc ? { enabled: true } : {}),
          authoredByPlayerId: input.actorPlayerId,
        })
        .onConflictDoNothing({ target: schema.npcScenarios.key })
        .returning({ key: schema.npcScenarios.key });
      return inserted.length === 1 ? { kind: "saved", key } : { kind: "duplicate-key" };
    },
    updateScenario: async (key, input) => {
      const prepared = prepareRow(input);
      if (!prepared.ok) return { kind: "invalid", error: prepared.error };
      // The key is the stable identifier every runtime binding points at, and
      // the ROOM is immutable server-side, not just a disabled select in the
      // editor: cross-room bindings are refused only at binding time, so a
      // room change here would silently move every bound cast member's
      // waypoints into another room's geometry. The stored room wins.
      const updated = await db
        .update(schema.npcScenarios)
        .set({
          name: prepared.name,
          document: prepared.document,
          updatedAt: sql`now()`,
        })
        .where(eq(schema.npcScenarios.key, key))
        .returning({ key: schema.npcScenarios.key });
      if (updated.length !== 1) return { kind: "not-found" };
      await restartPerformers(key);
      return { kind: "saved", key };
    },
    setScenarioEnabled: async (key, enabled) => {
      const updated = await db
        .update(schema.npcScenarios)
        .set({ enabled, updatedAt: sql`now()` })
        .where(eq(schema.npcScenarios.key, key))
        .returning({ key: schema.npcScenarios.key });
      if (updated.length === 1 && enabled) {
        // Re-offering must actually resume the cast members the withdrawal
        // failed: their terminal state clears on a configuration revision, so
        // touch every bound runtime. Without this, the studio's own notice
        // ("until it is offered again") would name a recovery that is a no-op
        // once the retry ladder has exhausted.
        await restartPerformers(key);
      }
      return updated.length === 1;
    },
    deleteScenario: async (key) => {
      return db.transaction(async (tx) => {
        // The same advisory lock create/move hold while writing bindings, so
        // the in-use count below cannot race a fresh binding into a deleted
        // scenario. (A binding validated before this lock still fails closed
        // downstream: the launch fetch reports the scenario gone, by name.)
        await tx.execute(sql`SELECT pg_advisory_xact_lock(20260815, 1)`);
        await tx.execute(sql`SELECT key FROM npc_scenarios WHERE key = ${key} FOR UPDATE`);
        const [{ count }] = (await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(schema.npcRuntimes)
          .where(eq(schema.npcRuntimes.scenarioKey, key))) as [{ count: number }];
        if (count > 0) return { kind: "in-use", count } as const;
        const deleted = await tx
          .delete(schema.npcScenarios)
          .where(eq(schema.npcScenarios.key, key))
          .returning({ key: schema.npcScenarios.key });
        return deleted.length === 1 ? ("deleted" as const) : ("not-found" as const);
      });
    },
    listOfferedScenarios: () =>
      db
        .select({
          key: schema.npcScenarios.key,
          name: schema.npcScenarios.name,
          roomPath: schema.npcScenarios.roomPath,
        })
        .from(schema.npcScenarios)
        .where(
          and(
            eq(schema.npcScenarios.enabled, true),
            ne(schema.npcScenarios.key, SUMMON_STATION_SCENARIO_KEY),
          ),
        )
        .orderBy(asc(schema.npcScenarios.name)),
  };
}
