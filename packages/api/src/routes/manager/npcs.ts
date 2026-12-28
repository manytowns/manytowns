import { asc, eq, schema, sql, type Db } from "@manytowns/db";
import {
  parseNpcScheduleForm,
  type NpcScheduleFormValues,
  type NpcScheduleWindow,
} from "./npc-schedule-form.ts";

export const NPC_ADMIN_BASE_PATH = "/npcs";

export type NpcLifecycle = "always" | "scheduled" | "summoned";

export type NpcSummary = Pick<
  typeof schema.npcs.$inferSelect,
  | "key"
  | "displayName"
  | "roomPath"
  | "areaName"
  | "lines"
  | "lifecycle"
  | "scheduleWindow"
  | "enabled"
  | "createdAt"
  | "updatedAt"
>;

export interface NpcFormBody {
  key?: unknown;
  displayName?: unknown;
  roomPath?: unknown;
  areaName?: unknown;
  lines?: unknown;
  lifecycle?: unknown;
  scheduleKind?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  enabled?: unknown;
}

export interface NpcFormDraft extends NpcScheduleFormValues {
  key: string;
  displayName: string;
  roomPath: string;
  areaName: string;
  lines: string;
  lifecycle: string;
  enabled: boolean;
}

export interface NpcAdminInput {
  key: string;
  displayName: string;
  roomPath: string;
  areaName: string;
  lines: Array<{ text: string }>;
  lifecycle: NpcLifecycle;
  scheduleWindow: NpcScheduleWindow | null;
  enabled: boolean;
}

export class NpcInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NpcInputError";
  }
}

export class NpcKeyConflictError extends Error {
  constructor() {
    super("That NPC key is already in use. Choose a different lowercase slug.");
    this.name = "NpcKeyConflictError";
  }
}

function formText(value: unknown): string {
  if (Array.isArray(value)) {
    const last = value[value.length - 1];
    return typeof last === "string" ? last : "";
  }
  return typeof value === "string" ? value : "";
}

export function npcDraftFromForm(body: NpcFormBody): NpcFormDraft {
  const enabled = formText(body.enabled);
  return {
    key: formText(body.key),
    displayName: formText(body.displayName),
    roomPath: formText(body.roomPath),
    areaName: formText(body.areaName),
    lines: formText(body.lines),
    lifecycle: formText(body.lifecycle),
    scheduleKind: formText(body.scheduleKind),
    startsAt: formText(body.startsAt),
    endsAt: formText(body.endsAt),
    startTime: formText(body.startTime),
    endTime: formText(body.endTime),
    enabled: enabled === "true",
  };
}

const NPC_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export function parseNpcForm(body: NpcFormBody): NpcAdminInput {
  const key = formText(body.key).trim();
  const displayName = formText(body.displayName).trim();
  const roomPath = formText(body.roomPath).trim();
  const areaName = formText(body.areaName).trim();
  const lifecycle = formText(body.lifecycle);
  const scheduleValues: NpcScheduleFormValues = {
    scheduleKind: formText(body.scheduleKind).trim(),
    startsAt: formText(body.startsAt).trim(),
    endsAt: formText(body.endsAt).trim(),
    startTime: formText(body.startTime).trim(),
    endTime: formText(body.endTime).trim(),
  };
  const enabledText = formText(body.enabled);
  const linesText = formText(body.lines);

  if (!NPC_KEY.test(key)) {
    throw new NpcInputError(
      "Key must be a lowercase slug using letters, numbers, and single hyphens.",
    );
  }
  if (!displayName) throw new NpcInputError("Display name is required.");
  if (!roomPath) throw new NpcInputError("Room path is required.");
  if (!areaName) {
    throw new NpcInputError(
      "Area name is required and must exactly match an area declared by the map.",
    );
  }
  if ([displayName, roomPath, areaName, linesText].some((value) => value.includes("\u0000"))) {
    throw new NpcInputError("NPC text cannot contain null characters.");
  }

  const lineValues = linesText.replaceAll("\r\n", "\n").split("\n");
  if (lineValues.length === 1 && !lineValues[0]!.trim()) {
    throw new NpcInputError("Add at least one dialogue line.");
  }
  const blankLine = lineValues.findIndex((line) => !line.trim());
  if (blankLine >= 0) {
    throw new NpcInputError(`Dialogue line ${blankLine + 1} is blank; fill it or remove it.`);
  }
  const lines = lineValues.map((text) => ({ text: text.trim() }));

  if (lifecycle !== "always" && lifecycle !== "scheduled" && lifecycle !== "summoned") {
    throw new NpcInputError("Lifecycle must be always, scheduled, or summoned.");
  }
  if (enabledText !== "true" && enabledText !== "false") {
    throw new NpcInputError("Enabled must be true or false.");
  }

  const schedule = parseNpcScheduleForm(lifecycle === "scheduled", scheduleValues);
  if (!schedule.ok) throw new NpcInputError(schedule.error);

  return {
    key,
    displayName,
    roomPath,
    areaName,
    lines,
    lifecycle,
    scheduleWindow: schedule.scheduleWindow,
    enabled: enabledText === "true",
  };
}

function isUniqueViolation(error: unknown): boolean {
  for (let current = error; typeof current === "object" && current !== null;) {
    if ((current as { code?: unknown }).code === "23505") return true;
    const cause = (current as { cause?: unknown }).cause;
    if (cause === current) break;
    current = cause;
  }
  return false;
}

async function translateKeyConflict<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (isUniqueViolation(error)) throw new NpcKeyConflictError();
    throw error;
  }
}

export interface NpcAdminService {
  listNpcs(): Promise<NpcSummary[]>;
  findNpc(key: string): Promise<NpcSummary | undefined>;
  createNpc(input: NpcAdminInput): Promise<void>;
  updateNpc(originalKey: string, input: NpcAdminInput): Promise<boolean>;
  setEnabled(key: string, enabled: boolean): Promise<boolean>;
  deleteNpc(key: string): Promise<boolean>;
}

export function createNpcAdminService(db: Db): NpcAdminService {
  return {
    listNpcs: () =>
      db.select().from(schema.npcs).orderBy(asc(schema.npcs.displayName), asc(schema.npcs.key)),
    findNpc: async (key) => {
      const [npc] = await db.select().from(schema.npcs).where(eq(schema.npcs.key, key)).limit(1);
      return npc;
    },
    createNpc: async (input) => {
      await translateKeyConflict(db.insert(schema.npcs).values(input));
    },
    updateNpc: async (originalKey, input) => {
      const updated = await translateKeyConflict(
        db
          .update(schema.npcs)
          .set({ ...input, updatedAt: sql`now()` })
          .where(eq(schema.npcs.key, originalKey))
          .returning({ key: schema.npcs.key }),
      );
      return updated.length > 0;
    },
    setEnabled: async (key, enabled) => {
      const updated = await db
        .update(schema.npcs)
        .set({ enabled, updatedAt: sql`now()` })
        .where(eq(schema.npcs.key, key))
        .returning({ key: schema.npcs.key });
      return updated.length > 0;
    },
    deleteNpc: async (key) => {
      const deleted = await db
        .delete(schema.npcs)
        .where(eq(schema.npcs.key, key))
        .returning({ key: schema.npcs.key });
      return deleted.length > 0;
    },
  };
}
