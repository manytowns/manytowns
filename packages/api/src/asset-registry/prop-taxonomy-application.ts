import { createHash } from "node:crypto";
import { and, desc, eq, inArray, schema, sql, type Db } from "@manytowns/db";
import type { WorldPropManifest } from "./prop-manifest.ts";
import type { PropPresentationTaxonomy } from "./prop-taxonomy.ts";

export const WORLD_PROP_PRESENTATION_PLAN_SCHEMA = "world-prop-presentation-plan@1" as const;

const PLAN_DIGEST_DOMAIN = "dystopia/world-prop-presentation-plan/v1";
const REGISTRY_DIGEST_DOMAIN = "dystopia/world-prop-presentation-registry/v1";
const SHA256 = /^[0-9a-f]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CATEGORY = /^mt-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const MAX_PLAN_ENTRIES = 5_000;

type AssetRow = typeof schema.assetRegistry.$inferSelect;
type AssetTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface WorldPropPresentationValue {
  presentationCategory: string;
  tags: string[];
  updatedAt: string;
}

export interface WorldPropPresentationPlanEntry {
  assetId: string;
  manifestKey: string;
  sourceDigest: string;
  before: WorldPropPresentationValue;
  after: WorldPropPresentationValue;
}

export interface WorldPropPresentationPlan {
  schemaVersion: typeof WORLD_PROP_PRESENTATION_PLAN_SCHEMA;
  operation: "taxonomy_update";
  taxonomyRevision: number;
  assignmentDigest: string;
  manifestSourceDigest: string;
  mutationAt: string;
  registryBeforeDigest: string;
  registryAfterDigest: string;
  counts: {
    assignments: number;
    changed: number;
    unchanged: number;
    orphanedRegistryRows: number;
  };
  entries: WorldPropPresentationPlanEntry[];
  planDigest: string;
}

export type WorldPropPresentationApplyResult = {
  status: "applied" | "already_applied";
  changedCount: number;
  planDigest: string;
};

export type WorldPropPresentationRollbackResult = {
  status: "rolled_back" | "already_rolled_back";
  changedCount: number;
  planDigest: string;
};

export class WorldPropPresentationOperationError extends Error {
  readonly code:
    | "invalid-plan"
    | "manifest-drift"
    | "taxonomy-drift"
    | "registry-incomplete"
    | "registry-source-drift"
    | "registry-drift"
    | "partial-application"
    | "rollback-drift"
    | "postcondition-failed";

  constructor(code: WorldPropPresentationOperationError["code"], message: string) {
    super(message);
    this.name = "WorldPropPresentationOperationError";
    this.code = code;
  }
}

const PLAN_KEYS = [
  "schemaVersion",
  "operation",
  "taxonomyRevision",
  "assignmentDigest",
  "manifestSourceDigest",
  "mutationAt",
  "registryBeforeDigest",
  "registryAfterDigest",
  "counts",
  "entries",
  "planDigest",
] as const;
const COUNT_KEYS = ["assignments", "changed", "unchanged", "orphanedRegistryRows"] as const;
const ENTRY_KEYS = ["assetId", "manifestKey", "sourceDigest", "before", "after"] as const;
const VALUE_KEYS = ["presentationCategory", "tags", "updatedAt"] as const;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  return actual.length === required.length && actual.every((key, index) => key === required[index]);
}

function assertUnicodeScalar(value: string, path: string): string {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) {
        throw new TypeError(`${path} contains an unpaired high surrogate`);
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError(`${path} contains an unpaired low surrogate`);
    }
  }
  return value;
}

function canonicalJson(value: unknown, path = "$"): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError(`${path} is not a safe integer`);
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (typeof value === "string") return JSON.stringify(assertUnicodeScalar(value, path));
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((entry, index) => canonicalJson(entry, `${path}[${index}]`)).join(",")}]`;
  }
  const object = record(value);
  if (!object) throw new TypeError(`${path} is outside the canonical JSON domain`);
  const keys = Object.keys(object).map((key) => assertUnicodeScalar(key, `${path}[key]`));
  return `{${keys
    .sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")))
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalJson(object[key], `${path}[${JSON.stringify(key)}]`)}`,
    )
    .join(",")}}`;
}

function domainDigest(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(domain, "utf8")
    .update(Uint8Array.of(0))
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function planProjection(plan: Omit<WorldPropPresentationPlan, "planDigest">) {
  return plan;
}

export function worldPropPresentationPlanDigest(
  plan: Omit<WorldPropPresentationPlan, "planDigest">,
): string {
  return domainDigest(PLAN_DIGEST_DOMAIN, planProjection(plan));
}

function normalizedRegistryRow(row: AssetRow): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value instanceof Date ? value.toISOString() : value,
    ]),
  );
}

export function worldPropRegistryDigest(rows: readonly AssetRow[]): string {
  return domainDigest(
    REGISTRY_DIGEST_DOMAIN,
    [...rows]
      .sort(
        (left, right) =>
          (left.manifestKey < right.manifestKey
            ? -1
            : left.manifestKey > right.manifestKey
              ? 1
              : 0) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      )
      .map(normalizedRegistryRow),
  );
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function validTags(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > 32) return false;
  const seen = new Set<string>();
  for (const tag of value) {
    if (
      typeof tag !== "string" ||
      tag.trim() !== tag ||
      tag.length === 0 ||
      tag.length > 64 ||
      CONTROL.test(tag) ||
      tag.toLowerCase().startsWith("sys:") ||
      seen.has(tag.toLowerCase())
    ) {
      return false;
    }
    seen.add(tag.toLowerCase());
  }
  return true;
}

function parsePresentationValue(value: unknown): WorldPropPresentationValue | null {
  const entry = record(value);
  if (
    !entry ||
    !hasExactKeys(entry, VALUE_KEYS) ||
    typeof entry.presentationCategory !== "string" ||
    entry.presentationCategory.length > 64 ||
    !CATEGORY.test(entry.presentationCategory) ||
    !validTags(entry.tags) ||
    !validTimestamp(entry.updatedAt)
  ) {
    return null;
  }
  return entry as unknown as WorldPropPresentationValue;
}

function presentationEqual(
  left: Pick<WorldPropPresentationValue, "presentationCategory" | "tags">,
  right: Pick<WorldPropPresentationValue, "presentationCategory" | "tags">,
): boolean {
  return (
    left.presentationCategory === right.presentationCategory &&
    JSON.stringify(left.tags) === JSON.stringify(right.tags)
  );
}

function rowPresentation(row: AssetRow): WorldPropPresentationValue {
  return {
    presentationCategory: row.presentationCategory,
    tags: [...row.tags],
    updatedAt: row.updatedAt.toISOString(),
  };
}

function taxonomyItemMap(taxonomy: PropPresentationTaxonomy) {
  return new Map(taxonomy.items.map((item) => [item.manifestKey, item]));
}

export function parseWorldPropPresentationPlanDocument(
  value: unknown,
  manifest: WorldPropManifest,
  taxonomy: PropPresentationTaxonomy,
): WorldPropPresentationPlan {
  const plan = record(value);
  if (!plan || !hasExactKeys(plan, PLAN_KEYS)) {
    throw new WorldPropPresentationOperationError("invalid-plan", "Plan keys are invalid.");
  }
  const counts = record(plan.counts);
  if (!counts || !hasExactKeys(counts, COUNT_KEYS)) {
    throw new WorldPropPresentationOperationError("invalid-plan", "Plan counts are invalid.");
  }
  if (
    plan.schemaVersion !== WORLD_PROP_PRESENTATION_PLAN_SCHEMA ||
    plan.operation !== "taxonomy_update" ||
    plan.taxonomyRevision !== taxonomy.taxonomyRevision ||
    plan.assignmentDigest !== taxonomy.assignmentDigest ||
    plan.manifestSourceDigest !== manifest.sourceDigest ||
    !validTimestamp(plan.mutationAt) ||
    typeof plan.registryBeforeDigest !== "string" ||
    !SHA256.test(plan.registryBeforeDigest) ||
    typeof plan.registryAfterDigest !== "string" ||
    !SHA256.test(plan.registryAfterDigest) ||
    typeof plan.planDigest !== "string" ||
    !SHA256.test(plan.planDigest) ||
    !Array.isArray(plan.entries) ||
    plan.entries.length > MAX_PLAN_ENTRIES
  ) {
    throw new WorldPropPresentationOperationError("invalid-plan", "Plan header is invalid.");
  }
  for (const field of COUNT_KEYS) {
    if (!Number.isSafeInteger(counts[field]) || (counts[field] as number) < 0) {
      throw new WorldPropPresentationOperationError("invalid-plan", "Plan counts are invalid.");
    }
  }
  if (
    counts.assignments !== taxonomy.itemCount ||
    counts.assignments !== plan.entries.length ||
    (counts.changed as number) + (counts.unchanged as number) !== counts.assignments
  ) {
    throw new WorldPropPresentationOperationError("invalid-plan", "Plan counts do not add up.");
  }

  const taxonomyItems = taxonomyItemMap(taxonomy);
  const entries: WorldPropPresentationPlanEntry[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  let previousKey = "";
  let changed = 0;
  for (const [index, rawEntry] of plan.entries.entries()) {
    const entry = record(rawEntry);
    if (!entry || !hasExactKeys(entry, ENTRY_KEYS)) {
      throw new WorldPropPresentationOperationError("invalid-plan", `Entry ${index} is invalid.`);
    }
    const before = parsePresentationValue(entry.before);
    const after = parsePresentationValue(entry.after);
    const assignment =
      typeof entry.manifestKey === "string" ? taxonomyItems.get(entry.manifestKey) : undefined;
    if (
      typeof entry.assetId !== "string" ||
      !UUID.test(entry.assetId) ||
      typeof entry.manifestKey !== "string" ||
      entry.manifestKey <= previousKey ||
      typeof entry.sourceDigest !== "string" ||
      !SHA256.test(entry.sourceDigest) ||
      !before ||
      !after ||
      !assignment ||
      assignment.sourceDigest !== entry.sourceDigest ||
      assignment.presentationCategory !== after.presentationCategory ||
      JSON.stringify(assignment.tags) !== JSON.stringify(after.tags) ||
      (presentationEqual(before, after)
        ? after.updatedAt !== before.updatedAt
        : after.updatedAt !== plan.mutationAt) ||
      ids.has(entry.assetId) ||
      keys.has(entry.manifestKey)
    ) {
      throw new WorldPropPresentationOperationError("invalid-plan", `Entry ${index} is invalid.`);
    }
    if (!presentationEqual(before, after)) changed += 1;
    ids.add(entry.assetId);
    keys.add(entry.manifestKey);
    previousKey = entry.manifestKey;
    entries.push({
      assetId: entry.assetId,
      manifestKey: entry.manifestKey,
      sourceDigest: entry.sourceDigest,
      before,
      after,
    });
  }
  if (changed !== counts.changed || entries.length - changed !== counts.unchanged) {
    throw new WorldPropPresentationOperationError(
      "invalid-plan",
      "Plan change counts are invalid.",
    );
  }

  const typed = { ...plan, counts, entries } as unknown as WorldPropPresentationPlan;
  const { planDigest, ...withoutDigest } = typed;
  if (worldPropPresentationPlanDigest(withoutDigest) !== planDigest) {
    throw new WorldPropPresentationOperationError("invalid-plan", "Plan digest is invalid.");
  }
  return typed;
}

function assertInputs(manifest: WorldPropManifest, taxonomy: PropPresentationTaxonomy): void {
  if (taxonomy.manifestSourceDigest !== manifest.sourceDigest) {
    throw new WorldPropPresentationOperationError(
      "manifest-drift",
      "Taxonomy does not match the current manifest.",
    );
  }
  if (taxonomy.itemCount !== manifest.itemCount) {
    throw new WorldPropPresentationOperationError(
      "taxonomy-drift",
      "Taxonomy item count does not match the current manifest.",
    );
  }
}

function buildPlanFromRows(
  rows: readonly AssetRow[],
  manifest: WorldPropManifest,
  taxonomy: PropPresentationTaxonomy,
  requestedMutationAt = new Date(),
): WorldPropPresentationPlan {
  assertInputs(manifest, taxonomy);
  const rowsByKey = new Map(rows.map((row) => [row.manifestKey, row]));
  const manifestKeys = new Set(manifest.items.map((item) => item.manifestKey));
  const maximumUpdatedAt = rows.reduce(
    (maximum, row) => Math.max(maximum, row.updatedAt.getTime()),
    0,
  );
  const mutationAt = new Date(
    Math.max(requestedMutationAt.getTime(), maximumUpdatedAt + 1),
  ).toISOString();
  const entries: WorldPropPresentationPlanEntry[] = [];

  for (const assignment of taxonomy.items) {
    const row = rowsByKey.get(assignment.manifestKey);
    if (!row) {
      throw new WorldPropPresentationOperationError(
        "registry-incomplete",
        "The registry is missing a taxonomy identity.",
      );
    }
    if (row.currentSourceSpineSha256 !== assignment.sourceDigest) {
      throw new WorldPropPresentationOperationError(
        "registry-source-drift",
        "A registry source spine does not match the taxonomy.",
      );
    }
    const before = rowPresentation(row);
    const desired = {
      presentationCategory: assignment.presentationCategory,
      tags: [...assignment.tags],
    };
    const changes = !presentationEqual(before, desired);
    entries.push({
      assetId: row.id,
      manifestKey: row.manifestKey,
      sourceDigest: assignment.sourceDigest,
      before,
      after: {
        ...desired,
        updatedAt: changes ? mutationAt : before.updatedAt,
      },
    });
  }
  entries.sort((left, right) =>
    left.manifestKey < right.manifestKey ? -1 : left.manifestKey > right.manifestKey ? 1 : 0,
  );
  const changed = entries.filter((entry) => !presentationEqual(entry.before, entry.after)).length;
  const projectedById = new Map(entries.map((entry) => [entry.assetId, entry.after]));
  const projectedRows = rows.map((row) => {
    const desired = projectedById.get(row.id);
    return desired && !presentationEqual(rowPresentation(row), desired)
      ? {
          ...row,
          presentationCategory: desired.presentationCategory,
          tags: [...desired.tags],
          updatedAt: new Date(desired.updatedAt),
        }
      : row;
  });
  const withoutDigest: Omit<WorldPropPresentationPlan, "planDigest"> = {
    schemaVersion: WORLD_PROP_PRESENTATION_PLAN_SCHEMA,
    operation: "taxonomy_update",
    taxonomyRevision: taxonomy.taxonomyRevision,
    assignmentDigest: taxonomy.assignmentDigest,
    manifestSourceDigest: manifest.sourceDigest,
    mutationAt,
    registryBeforeDigest: worldPropRegistryDigest(rows),
    registryAfterDigest: worldPropRegistryDigest(projectedRows),
    counts: {
      assignments: entries.length,
      changed,
      unchanged: entries.length - changed,
      orphanedRegistryRows: rows.filter((row) => !manifestKeys.has(row.manifestKey)).length,
    },
    entries,
  };
  return { ...withoutDigest, planDigest: worldPropPresentationPlanDigest(withoutDigest) };
}

async function lockRegistry(tx: AssetTransaction): Promise<void> {
  await tx.execute(sql`SET LOCAL lock_timeout = '10s'`);
  await tx.execute(sql`LOCK TABLE ${schema.assetRegistry} IN SHARE ROW EXCLUSIVE MODE`);
}

async function loadRows(tx: AssetTransaction): Promise<AssetRow[]> {
  return tx
    .select()
    .from(schema.assetRegistry)
    .where(eq(schema.assetRegistry.assetType, "world_prop"));
}

export async function planWorldPropPresentationTaxonomy(
  db: Db,
  manifest: WorldPropManifest,
  taxonomy: PropPresentationTaxonomy,
  requestedMutationAt = new Date(),
): Promise<WorldPropPresentationPlan> {
  return db.transaction(async (tx) => {
    await lockRegistry(tx);
    return buildPlanFromRows(await loadRows(tx), manifest, taxonomy, requestedMutationAt);
  });
}

function fullAuditSnapshot(row: AssetRow): Record<string, unknown> {
  return normalizedRegistryRow(row);
}

function taxonomyAuditReason(plan: WorldPropPresentationPlan): string {
  return `taxonomyRevision=${plan.taxonomyRevision}; assignmentDigest=${plan.assignmentDigest}; planDigest=${plan.planDigest}`;
}

async function insertAudits(
  tx: AssetTransaction,
  action: "taxonomy_update" | "taxonomy_rollback",
  plan: WorldPropPresentationPlan,
  beforeById: ReadonlyMap<string, AssetRow>,
  afterById: ReadonlyMap<string, AssetRow>,
): Promise<void> {
  const entries = plan.entries.filter((entry) => !presentationEqual(entry.before, entry.after));
  const reason = taxonomyAuditReason(plan);
  for (let offset = 0; offset < entries.length; offset += 200) {
    const values = entries.slice(offset, offset + 200).map((entry) => {
      const before = beforeById.get(entry.assetId);
      const after = afterById.get(entry.assetId);
      if (!before || !after) {
        throw new WorldPropPresentationOperationError(
          "postcondition-failed",
          "An audited registry identity disappeared.",
        );
      }
      return {
        assetId: entry.assetId,
        actorKind: "system" as const,
        action,
        fromState: fullAuditSnapshot(before),
        toState: fullAuditSnapshot(after),
        field: "presentation",
        oldValue: {
          presentationCategory: before.presentationCategory,
          tags: before.tags,
        },
        newValue: {
          presentationCategory: after.presentationCategory,
          tags: after.tags,
        },
        reason,
      };
    });
    if (values.length > 0) await tx.insert(schema.assetRegistryAudit).values(values);
  }
}

function auditPresentation(
  value: unknown,
): Pick<WorldPropPresentationValue, "presentationCategory" | "tags"> | null {
  const state = record(value);
  if (
    !state ||
    typeof state.presentationCategory !== "string" ||
    !Array.isArray(state.tags) ||
    !state.tags.every((tag) => typeof tag === "string")
  ) {
    return null;
  }
  return { presentationCategory: state.presentationCategory, tags: state.tags };
}

async function assertLatestPresentationChangeIsPlan(
  tx: AssetTransaction,
  plan: WorldPropPresentationPlan,
  entries: readonly WorldPropPresentationPlanEntry[],
  errorCode: "registry-drift" | "rollback-drift",
): Promise<void> {
  if (entries.length === 0) return;
  const history = await tx
    .select({
      assetId: schema.assetRegistryAudit.assetId,
      actorKind: schema.assetRegistryAudit.actorKind,
      action: schema.assetRegistryAudit.action,
      fromState: schema.assetRegistryAudit.fromState,
      toState: schema.assetRegistryAudit.toState,
      reason: schema.assetRegistryAudit.reason,
    })
    .from(schema.assetRegistryAudit)
    .where(
      inArray(
        schema.assetRegistryAudit.assetId,
        entries.map((entry) => entry.assetId),
      ),
    )
    // Registry writers serialize on the same table lock. The identity sequence therefore
    // reflects mutation order, while createdAt uses transaction-start time and can move backward
    // when an older transaction waits for the lock.
    .orderBy(desc(schema.assetRegistryAudit.id));
  const latestChangeById = new Map<string, (typeof history)[number]>();
  for (const audit of history) {
    if (latestChangeById.has(audit.assetId)) continue;
    const before = auditPresentation(audit.fromState);
    const after = auditPresentation(audit.toState);
    if (before && after && !presentationEqual(before, after)) {
      latestChangeById.set(audit.assetId, audit);
    }
  }
  const expectedReason = taxonomyAuditReason(plan);
  for (const entry of entries) {
    const audit = latestChangeById.get(entry.assetId);
    const before = auditPresentation(audit?.fromState);
    const after = auditPresentation(audit?.toState);
    if (
      !audit ||
      audit.actorKind !== "system" ||
      audit.action !== "taxonomy_update" ||
      audit.reason !== expectedReason ||
      !before ||
      !after ||
      !presentationEqual(before, entry.before) ||
      !presentationEqual(after, entry.after)
    ) {
      throw new WorldPropPresentationOperationError(
        errorCode,
        "The latest presentation operation does not match this taxonomy plan.",
      );
    }
  }
}

async function updatePresentationRows(
  tx: AssetTransaction,
  entries: readonly WorldPropPresentationPlanEntry[],
  direction: "apply" | "rollback",
  rollbackAt?: Date,
): Promise<void> {
  for (const entry of entries) {
    if (presentationEqual(entry.before, entry.after)) continue;
    const value = direction === "apply" ? entry.after : entry.before;
    const updatedAt = direction === "apply" ? new Date(entry.after.updatedAt) : rollbackAt!;
    const changed = await tx
      .update(schema.assetRegistry)
      .set({
        presentationCategory: value.presentationCategory,
        tags: [...value.tags],
        updatedAt,
      })
      .where(
        and(
          eq(schema.assetRegistry.id, entry.assetId),
          eq(schema.assetRegistry.assetType, "world_prop"),
          eq(schema.assetRegistry.manifestKey, entry.manifestKey),
        ),
      )
      .returning({ id: schema.assetRegistry.id });
    if (changed.length !== 1) {
      throw new WorldPropPresentationOperationError(
        "postcondition-failed",
        "A registry identity disappeared during mutation.",
      );
    }
  }
}

function changedEntries(plan: WorldPropPresentationPlan): WorldPropPresentationPlanEntry[] {
  return plan.entries.filter((entry) => !presentationEqual(entry.before, entry.after));
}

function rowMap(rows: readonly AssetRow[]): Map<string, AssetRow> {
  return new Map(rows.map((row) => [row.id, row]));
}

function rowsMatchPlanPresentation(
  rows: readonly AssetRow[],
  entries: readonly WorldPropPresentationPlanEntry[],
  side: "before" | "after",
): boolean {
  const rowsById = rowMap(rows);
  return entries.every((entry) => {
    const row = rowsById.get(entry.assetId);
    return row !== undefined && presentationEqual(rowPresentation(row), entry[side]);
  });
}

export async function applyWorldPropPresentationPlan(
  db: Db,
  manifest: WorldPropManifest,
  taxonomy: PropPresentationTaxonomy,
  input: unknown,
): Promise<WorldPropPresentationApplyResult> {
  assertInputs(manifest, taxonomy);
  const plan = parseWorldPropPresentationPlanDocument(input, manifest, taxonomy);
  return db.transaction(async (tx) => {
    await lockRegistry(tx);
    const beforeRows = await loadRows(tx);
    const changes = changedEntries(plan);
    if (rowsMatchPlanPresentation(beforeRows, plan.entries, "after")) {
      if (changes.length > 0) {
        await assertLatestPresentationChangeIsPlan(tx, plan, changes, "registry-drift");
      }
      return { status: "already_applied", changedCount: 0, planDigest: plan.planDigest };
    }
    if (changes.length === 0) {
      throw new WorldPropPresentationOperationError(
        "registry-drift",
        "The registry changed after this no-op plan was created.",
      );
    }
    if (changes.some((entry) => rowsMatchPlanPresentation(beforeRows, [entry], "after"))) {
      throw new WorldPropPresentationOperationError(
        "partial-application",
        "The registry contains only part of the planned presentation state.",
      );
    }
    if (worldPropRegistryDigest(beforeRows) !== plan.registryBeforeDigest) {
      throw new WorldPropPresentationOperationError(
        "registry-drift",
        "The registry changed after this plan was created.",
      );
    }
    const rebuilt = buildPlanFromRows(beforeRows, manifest, taxonomy, new Date(plan.mutationAt));
    if (rebuilt.planDigest !== plan.planDigest) {
      throw new WorldPropPresentationOperationError(
        "registry-drift",
        "The plan no longer matches the locked registry state.",
      );
    }
    await updatePresentationRows(tx, changes, "apply");
    const afterRows = await loadRows(tx);
    if (
      worldPropRegistryDigest(afterRows) !== plan.registryAfterDigest ||
      !rowsMatchPlanPresentation(afterRows, changes, "after")
    ) {
      throw new WorldPropPresentationOperationError(
        "postcondition-failed",
        "The applied registry state did not match the plan.",
      );
    }
    await insertAudits(tx, "taxonomy_update", plan, rowMap(beforeRows), rowMap(afterRows));
    return { status: "applied", changedCount: changes.length, planDigest: plan.planDigest };
  });
}

export async function rollbackWorldPropPresentationPlan(
  db: Db,
  manifest: WorldPropManifest,
  taxonomy: PropPresentationTaxonomy,
  input: unknown,
  requestedRollbackAt = new Date(),
): Promise<WorldPropPresentationRollbackResult> {
  assertInputs(manifest, taxonomy);
  const plan = parseWorldPropPresentationPlanDocument(input, manifest, taxonomy);
  return db.transaction(async (tx) => {
    await lockRegistry(tx);
    const beforeRows = await loadRows(tx);
    const changes = changedEntries(plan);
    if (changes.length === 0 || rowsMatchPlanPresentation(beforeRows, changes, "before")) {
      return { status: "already_rolled_back", changedCount: 0, planDigest: plan.planDigest };
    }
    if (!rowsMatchPlanPresentation(beforeRows, changes, "after")) {
      throw new WorldPropPresentationOperationError(
        "rollback-drift",
        "Presentation metadata changed after the taxonomy application.",
      );
    }
    await assertLatestPresentationChangeIsPlan(tx, plan, changes, "rollback-drift");
    const maximumUpdatedAt = beforeRows.reduce(
      (maximum, row) => Math.max(maximum, row.updatedAt.getTime()),
      0,
    );
    const rollbackAt = new Date(Math.max(requestedRollbackAt.getTime(), maximumUpdatedAt + 1));
    await updatePresentationRows(tx, changes, "rollback", rollbackAt);
    const afterRows = await loadRows(tx);
    if (!rowsMatchPlanPresentation(afterRows, changes, "before")) {
      throw new WorldPropPresentationOperationError(
        "postcondition-failed",
        "The rolled-back registry state did not match the plan.",
      );
    }
    await insertAudits(tx, "taxonomy_rollback", plan, rowMap(beforeRows), rowMap(afterRows));
    return { status: "rolled_back", changedCount: changes.length, planDigest: plan.planDigest };
  });
}
