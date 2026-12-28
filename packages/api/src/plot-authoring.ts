import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, schema, sql, type Db } from "@manytowns/db";
import {
  isPlotTypeV1,
  plotTypeFromWam,
  type PlotTypeV1,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import type { ApiConfig } from "./config.ts";
import type {
  PlotOccupancyService,
  StaffHousingAdministrationView,
  StaffHousingUnitView,
} from "./plot-occupancy.ts";
import { fetchServedWam, mapStorageRoot, servedWamUrl, type ServedWam } from "./served-wam.ts";
import { mapStorageRoomUrl } from "./world-registry.ts";

const MAP_STORAGE_DEADLINE_MS = 15_000;
const AREA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const EDITOR_AREA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;

export type PlotMutationAction = "plot.create.staff" | "plot.resize.staff" | "plot.delete.staff";

export type PlotMutationDenialReason =
  | "room_not_home"
  | "overlay_policy_not_merge"
  | "occupied_delete_requires_revoke"
  | "occupied_resize_requires_studio"
  | "plot_projection_unsettled"
  | "invalid_plot_mutation";

export interface LivePlotAreaInput {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  properties: unknown[];
}

export interface LivePlotMutationInput {
  kind: "create" | "modify" | "delete";
  areaId: string;
  area: LivePlotAreaInput | null;
}

export interface PlotMutationPermit {
  correlationId: string;
  action: PlotMutationAction;
  roomPath: string;
  areaId: string;
}

export interface PlotStudioRoomView {
  roomPath: string;
  roomName: string;
  overlayPolicy: "regenerate" | "merge" | "frozen" | null;
  plotType: PlotTypeV1 | null;
  authoringAvailable: boolean;
  roomUrl: string;
}

export interface PlotStudioAdministrationView {
  housing: StaffHousingAdministrationView;
  rooms: PlotStudioRoomView[];
}

export interface PlotAuthoringService {
  loadStudio(actorPlayerId: string): Promise<PlotStudioAdministrationView>;
  assertOverlayPolicyChangeAllowed(input: {
    actorPlayerId: string;
    roomPath: string;
    nextOverlayPolicy: "regenerate" | "merge" | "frozen";
  }): Promise<void>;
  assertRoomRetirementAllowed(input: { actorPlayerId: string; roomPaths: string[] }): Promise<void>;
  authorizeEditorMutation(input: {
    actorOwnerId: string;
    roomPath: string;
    mutation: LivePlotMutationInput;
  }): Promise<PlotMutationPermit>;
  completeEditorMutation(input: PlotMutationPermit & { actorOwnerId: string }): Promise<void>;
  resizePlot(input: {
    actorPlayerId: string;
    roomPath: string;
    areaId: string;
    rectangle: PlotRectangle;
    expectedClaimId: string | null;
    confirmation: string;
  }): Promise<PlotMutationPermit>;
  deletePlot(input: {
    actorPlayerId: string;
    roomPath: string;
    areaId: string;
    confirmation: string;
  }): Promise<PlotMutationPermit>;
}

export class PlotAuthoringError extends Error {
  constructor(
    public readonly code:
      | PlotMutationDenialReason
      | "plot_authoring_unavailable"
      | "plot_authoring_outcome_unconfirmed"
      | "home_room_retirement_requires_spec",
    public readonly statusCode: number,
    message: string = code,
  ) {
    super(message);
    this.name = "PlotAuthoringError";
  }
}

export interface PlotRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlotAreaSnapshot extends PlotRectangle {
  id: string;
  name: string;
  personalPropertyId: string;
  ownerId: string | null;
}

interface ResolvedMutation {
  action: PlotMutationAction;
  roomPath: string;
  areaId: string;
  plotType: PlotTypeV1;
  actor: typeof schema.players.$inferSelect;
  target: typeof schema.players.$inferSelect;
  before: PlotAreaSnapshot | null;
  after: PlotAreaSnapshot | null;
  affectedTenant: {
    playerId: string;
    ownerId: string;
  } | null;
  proposedArea: LivePlotAreaInput | null;
  beforeAreas: ServedWam["areas"];
  activeClaimId: string | null;
}

type AuditWriter = Pick<Db, "insert">;

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function boundedString(value: unknown, maximum = 512): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    value === value.trim() &&
    !CONTROL_CHARACTERS.test(value)
  );
}

function rectangle(value: unknown): PlotRectangle | null {
  if (!plainRecord(value)) return null;
  const { x, y, width, height } = value;
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height <= 0 ||
    !Number.isFinite(x + width) ||
    !Number.isFinite(y + height)
  ) {
    return null;
  }
  return { x, y, width, height };
}

function areaSnapshot(value: unknown, expectedId?: string): PlotAreaSnapshot | null {
  if (!plainRecord(value)) return null;
  const areaRectangle = rectangle(value);
  if (
    !areaRectangle ||
    !boundedString(value.id) ||
    !AREA_UUID.test(value.id) ||
    (expectedId !== undefined && value.id !== expectedId) ||
    !boundedString(value.name)
  ) {
    return null;
  }
  if (!Array.isArray(value.properties)) return null;
  const personal = value.properties.filter(
    (property) => plainRecord(property) && property.type === "personalAreaPropertyData",
  );
  if (personal.length === 0) return null;
  if (personal.length !== 1) {
    throw new PlotAuthoringError("invalid_plot_mutation", 409);
  }
  const property = personal[0]!;
  if (
    !boundedString(property.id) ||
    property.accessClaimMode !== "dynamic" ||
    !Array.isArray(property.allowedTags) ||
    property.allowedTags.some((tag: unknown) => !boundedString(tag, 128)) ||
    (property.ownerId !== null && !boundedString(property.ownerId))
  ) {
    throw new PlotAuthoringError("invalid_plot_mutation", 409);
  }
  return {
    id: value.id,
    name: value.name,
    ...areaRectangle,
    personalPropertyId: property.id,
    ownerId: property.ownerId,
  };
}

function exactArea(wam: ServedWam, areaId: string): Record<string, unknown> | undefined {
  const matches = wam.areas.filter((area) => area.id === areaId);
  if (matches.length > 1) throw new PlotAuthoringError("invalid_plot_mutation", 409);
  return matches[0] as Record<string, unknown> | undefined;
}

function contains(outer: PlotRectangle, inner: PlotRectangle): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function overlaps(left: PlotRectangle, right: PlotRectangle): boolean {
  return (
    left.x < right.x + right.width &&
    left.x + left.width > right.x &&
    left.y < right.y + right.height &&
    left.y + left.height > right.y
  );
}

function isOccupied(unit: StaffHousingUnitView): boolean {
  return unit.availability === "taken" || unit.activeClaimId !== null;
}

function actionReason(action: PlotMutationAction): string {
  if (action === "plot.create.staff") return "Staff authored a live property plot.";
  if (action === "plot.resize.staff") return "Staff resized a live property plot.";
  return "Staff deleted a vacant live property plot.";
}

function auditBefore(mutation: ResolvedMutation): Record<string, unknown> {
  return {
    roomPath: mutation.roomPath,
    areaId: mutation.areaId,
    plotType: mutation.plotType,
    plot: mutation.before,
    affectedTenant: mutation.affectedTenant,
    actorOwnerId: mutation.actor.gameUserUuid,
  };
}

function auditAfter(mutation: ResolvedMutation): Record<string, unknown> {
  return {
    roomPath: mutation.roomPath,
    areaId: mutation.areaId,
    plotType: mutation.plotType,
    plot: mutation.after,
    affectedTenant: mutation.affectedTenant,
    stableAreaId: mutation.areaId,
  };
}

async function recordMutationIntent(
  writer: AuditWriter,
  mutation: ResolvedMutation,
  correlationId: string,
): Promise<void> {
  await writer.insert(schema.playerAdminAudit).values({
    correlationId,
    actorPlayerId: mutation.actor.id,
    targetPlayerId: mutation.affectedTenant?.playerId ?? mutation.actor.id,
    targetAuthentikSub: mutation.target.authentikSub,
    action: mutation.action,
    outcome: "requested",
    before: auditBefore(mutation),
    after: auditAfter(mutation),
    reason: actionReason(mutation.action),
  });
}

function plotKey(roomPath: string, areaId: string): string {
  return JSON.stringify([roomPath, areaId]);
}

function inputArea(value: LivePlotAreaInput | null, areaId: string): LivePlotAreaInput | null {
  if (value === null) return null;
  const candidateRectangle = rectangle(value);
  if (
    !candidateRectangle ||
    value.id !== areaId ||
    !AREA_UUID.test(value.id) ||
    !boundedString(value.name) ||
    !Array.isArray(value.properties)
  ) {
    throw new PlotAuthoringError("invalid_plot_mutation", 409);
  }
  return { ...value, ...candidateRectangle };
}

type ClassifiedPlotStudioRoomView = Omit<PlotStudioRoomView, "plotType"> & {
  plotType: PlotTypeV1;
};

function roomByPath(
  view: PlotStudioAdministrationView,
  roomPath: string,
): ClassifiedPlotStudioRoomView {
  const room = view.rooms.find((candidate) => candidate.roomPath === roomPath);
  if (!room || room.plotType === null) {
    throw new PlotAuthoringError("room_not_home", 409);
  }
  if (room.overlayPolicy !== "merge") {
    throw new PlotAuthoringError("overlay_policy_not_merge", 409);
  }
  return { ...room, plotType: room.plotType };
}

function assertPlotWam(wam: ServedWam, roomPath: string, expectedPlotType: PlotTypeV1): void {
  if (plotTypeFromWam(wam, roomPath) !== expectedPlotType) {
    throw new PlotAuthoringError("room_not_home", 409);
  }
}

function ownerProjection(
  unit: StaffHousingUnitView | undefined,
):
  | { state: "vacant" }
  | { state: "matched"; playerId: string; ownerId: string }
  | { state: "unsettled" } {
  if (!unit) return { state: "vacant" };
  if (!isOccupied(unit) && unit.projectionState === "none") return { state: "vacant" };
  if (
    unit.projectionState === "matched" &&
    unit.owner?.playerId &&
    unit.owner.ownerId &&
    unit.activeClaimId
  ) {
    return { state: "matched", playerId: unit.owner.playerId, ownerId: unit.owner.ownerId };
  }
  return { state: "unsettled" };
}

function parseAuditPlot(value: unknown): PlotAreaSnapshot | null | undefined {
  if (value === null) return null;
  if (!plainRecord(value)) return undefined;
  const candidateRectangle = rectangle(value);
  if (
    !candidateRectangle ||
    !boundedString(value.id) ||
    !AREA_UUID.test(value.id) ||
    !boundedString(value.name) ||
    !boundedString(value.personalPropertyId) ||
    (value.ownerId !== null && !boundedString(value.ownerId))
  ) {
    return undefined;
  }
  return {
    id: value.id,
    name: value.name,
    ...candidateRectangle,
    personalPropertyId: value.personalPropertyId,
    ownerId: value.ownerId,
  };
}

export function createPlotAuthoringService(
  db: Db,
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken" | "playUrl">,
  occupancy: PlotOccupancyService,
  dependencies: { fetchImpl?: typeof fetch } = {},
): PlotAuthoringService {
  const fetchImpl = dependencies.fetchImpl ?? fetch;

  const actorById = async (actorPlayerId: string) => {
    if (!UUID.test(actorPlayerId)) throw new PlotAuthoringError("invalid_plot_mutation", 403);
    const actor = await db.query.players.findFirst({
      where: eq(schema.players.id, actorPlayerId),
    });
    if (!actor || (!actor.isStaff && !actor.isGm)) {
      throw new PlotAuthoringError("invalid_plot_mutation", 403);
    }
    return actor;
  };

  const actorByOwnerId = async (actorOwnerId: string) => {
    if (!boundedString(actorOwnerId)) {
      throw new PlotAuthoringError("invalid_plot_mutation", 403);
    }
    const actor = await db.query.players.findFirst({
      where: eq(schema.players.gameUserUuid, actorOwnerId),
    });
    if (!actor || (!actor.isStaff && !actor.isGm)) {
      throw new PlotAuthoringError("invalid_plot_mutation", 403);
    }
    return actor;
  };

  const assertRegisteredMergeRoom = async (roomPath: string): Promise<void> => {
    const rooms = await db
      .select({ overlayPolicy: schema.rooms.overlayPolicy })
      .from(schema.rooms)
      .innerJoin(
        schema.worlds,
        and(eq(schema.worlds.id, schema.rooms.worldId), eq(schema.worlds.isDefault, true)),
      )
      .where(
        and(
          eq(schema.rooms.path, roomPath),
          isNull(schema.rooms.retiredAt),
          isNull(schema.worlds.retiredAt),
        ),
      )
      .limit(2);
    if (rooms.length !== 1 || rooms[0]?.overlayPolicy !== "merge") {
      throw new PlotAuthoringError("overlay_policy_not_merge", 409);
    }
  };

  const loadStudio = async (actorPlayerId: string): Promise<PlotStudioAdministrationView> => {
    await actorById(actorPlayerId);
    const [housing, roomRows] = await Promise.all([
      occupancy.listHousingAdministration(actorPlayerId),
      db
        .select({
          roomPath: schema.rooms.path,
          roomName: schema.rooms.name,
          overlayPolicy: schema.rooms.overlayPolicy,
          sortOrder: schema.rooms.sortOrder,
        })
        .from(schema.rooms)
        .innerJoin(
          schema.worlds,
          and(eq(schema.worlds.id, schema.rooms.worldId), eq(schema.worlds.isDefault, true)),
        )
        .where(and(isNull(schema.rooms.retiredAt), isNull(schema.worlds.retiredAt)))
        .orderBy(asc(schema.rooms.sortOrder), asc(schema.rooms.path)),
    ]);
    const plotTypeByRoom = new Map<string, PlotTypeV1>(
      housing.plotRooms.map((room) => [room.path, room.plotType] as const),
    );
    const byPath = new Map<string, PlotStudioRoomView>(
      roomRows.map((room) => [
        room.roomPath,
        {
          roomPath: room.roomPath,
          roomName: room.roomName,
          overlayPolicy: room.overlayPolicy,
          plotType: plotTypeByRoom.get(room.roomPath) ?? null,
          authoringAvailable: plotTypeByRoom.has(room.roomPath) && room.overlayPolicy === "merge",
          roomUrl: new URL(mapStorageRoomUrl(room.roomPath), config.playUrl).href,
        } satisfies PlotStudioRoomView,
      ]),
    );
    for (const room of housing.plotRooms) {
      if (byPath.has(room.path)) continue;
      byPath.set(room.path, {
        roomPath: room.path,
        roomName: room.path,
        overlayPolicy: null,
        plotType: room.plotType,
        authoringAvailable: false,
        roomUrl: new URL(mapStorageRoomUrl(room.path), config.playUrl).href,
      });
    }
    return { housing, rooms: [...byPath.values()] };
  };

  const loadStudioForRegistryGuard = async (
    actorPlayerId: string,
  ): Promise<PlotStudioAdministrationView> => {
    try {
      return await loadStudio(actorPlayerId);
    } catch (error) {
      if (error instanceof PlotAuthoringError) throw error;
      throw new PlotAuthoringError("plot_authoring_unavailable", 503);
    }
  };

  const resolveMutation = async (input: {
    actor: typeof schema.players.$inferSelect;
    roomPath: string;
    mutation: LivePlotMutationInput;
    allowOccupiedExpansion: boolean;
    expectedExistingArea?: Record<string, unknown>;
  }): Promise<ResolvedMutation> => {
    if (!AREA_UUID.test(input.mutation.areaId)) {
      throw new PlotAuthoringError("invalid_plot_mutation", 409);
    }
    const studio = await loadStudio(input.actor.id);
    const room = roomByPath(studio, input.roomPath);
    const wam = await fetchServedWam(config, input.roomPath, fetchImpl);
    assertPlotWam(wam, input.roomPath, room.plotType);
    const existingArea = exactArea(wam, input.mutation.areaId);
    if (
      input.expectedExistingArea !== undefined &&
      !isDeepStrictEqual(existingArea, input.expectedExistingArea)
    ) {
      throw new PlotAuthoringError("plot_projection_unsettled", 409);
    }
    const before = existingArea ? areaSnapshot(existingArea, input.mutation.areaId) : null;
    const proposedArea = inputArea(input.mutation.area, input.mutation.areaId);
    const after = proposedArea ? areaSnapshot(proposedArea, input.mutation.areaId) : null;
    const unit = studio.housing.units.find(
      (candidate) =>
        candidate.roomPath === input.roomPath && candidate.areaId === input.mutation.areaId,
    );
    const projection = ownerProjection(unit);

    let action: PlotMutationAction;
    if (!before && after) action = "plot.create.staff";
    else if (before && after) action = "plot.resize.staff";
    else if (before && !after) action = "plot.delete.staff";
    else throw new PlotAuthoringError("invalid_plot_mutation", 409);

    if (action === "plot.create.staff") {
      if (!after) throw new PlotAuthoringError("invalid_plot_mutation", 409);
      if (!EDITOR_AREA_UUID.test(input.mutation.areaId) || after.ownerId !== null) {
        throw new PlotAuthoringError("invalid_plot_mutation", 409);
      }
      if (input.mutation.kind === "delete") {
        throw new PlotAuthoringError("invalid_plot_mutation", 409);
      }
      if (projection.state !== "vacant") {
        throw new PlotAuthoringError("plot_projection_unsettled", 409);
      }
    } else {
      if (!unit || !before || before.ownerId !== unit.owner?.ownerId) {
        if (!(before?.ownerId === null && unit && unit.owner === null)) {
          throw new PlotAuthoringError("plot_projection_unsettled", 409);
        }
      }
      if (!EDITOR_AREA_UUID.test(input.mutation.areaId)) {
        throw new PlotAuthoringError("invalid_plot_mutation", 409);
      }
    }

    if (action === "plot.resize.staff") {
      if (!before || !after) throw new PlotAuthoringError("invalid_plot_mutation", 409);
      if (
        before.personalPropertyId !== after.personalPropertyId ||
        before.ownerId !== after.ownerId
      ) {
        throw new PlotAuthoringError("invalid_plot_mutation", 409);
      }
      if (projection.state === "unsettled") {
        throw new PlotAuthoringError("plot_projection_unsettled", 409);
      }
      if (projection.state === "matched") {
        if (!input.allowOccupiedExpansion) {
          throw new PlotAuthoringError("occupied_resize_requires_studio", 409);
        }
        if (!contains(after, before)) {
          throw new PlotAuthoringError("invalid_plot_mutation", 409);
        }
      }
    }

    if (action === "plot.delete.staff") {
      if (projection.state === "unsettled") {
        throw new PlotAuthoringError("plot_projection_unsettled", 409);
      }
      if (projection.state === "matched") {
        throw new PlotAuthoringError("occupied_delete_requires_revoke", 409);
      }
    }

    if (after) {
      const seenPlotIds = new Set<string>();
      for (const candidate of wam.areas) {
        const other = areaSnapshot(candidate);
        if (!other) continue;
        if (seenPlotIds.has(other.id)) {
          throw new PlotAuthoringError("invalid_plot_mutation", 409);
        }
        seenPlotIds.add(other.id);
        if (other.id !== input.mutation.areaId && overlaps(after, other)) {
          throw new PlotAuthoringError("invalid_plot_mutation", 409);
        }
      }
    }

    const tenantPlayerId = projection.state === "matched" ? projection.playerId : undefined;
    const tenant = tenantPlayerId
      ? await db.query.players.findFirst({ where: eq(schema.players.id, tenantPlayerId) })
      : undefined;
    if (tenantPlayerId && (!tenant || !tenant.gameUserUuid)) {
      throw new PlotAuthoringError("plot_projection_unsettled", 409);
    }
    const affectedTenant = tenant
      ? {
          playerId: tenant.id,
          ownerId: tenant.gameUserUuid!,
        }
      : null;
    return {
      action,
      roomPath: input.roomPath,
      areaId: input.mutation.areaId,
      plotType: room.plotType,
      actor: input.actor,
      target: tenant ?? input.actor,
      before,
      after,
      affectedTenant,
      proposedArea,
      beforeAreas: structuredClone(wam.areas),
      activeClaimId: unit?.activeClaimId ?? null,
    };
  };

  const authorize = async (mutation: ResolvedMutation): Promise<PlotMutationPermit> => {
    const correlationId = randomUUID();
    await recordMutationIntent(db, mutation, correlationId);
    return {
      correlationId,
      action: mutation.action,
      roomPath: mutation.roomPath,
      areaId: mutation.areaId,
    };
  };

  const settleMutation = async (
    input: PlotMutationPermit & { actorOwnerId: string },
  ): Promise<void> => {
    await db.transaction(async (tx) => {
      // A completion request can outlive map-storage's HTTP timeout. Serialize
      // retries across API instances so one permit has exactly one terminal row.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`plot-authoring:${input.correlationId}`}, 0))`,
      );
      const rows = await tx.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.correlationId, input.correlationId),
          eq(schema.playerAdminAudit.action, input.action),
        ),
        orderBy: asc(schema.playerAdminAudit.id),
      });
      const requestedRows = rows.filter((row) => row.outcome === "requested");
      const succeededRows = rows.filter((row) => row.outcome === "succeeded");
      const requested = requestedRows[0];
      if (
        requestedRows.length !== 1 ||
        !requested ||
        !plainRecord(requested.before) ||
        !plainRecord(requested.after) ||
        requested.before.actorOwnerId !== input.actorOwnerId ||
        requested.before.roomPath !== input.roomPath ||
        requested.before.areaId !== input.areaId ||
        requested.after.roomPath !== input.roomPath ||
        requested.after.areaId !== input.areaId
      ) {
        throw new PlotAuthoringError("plot_authoring_unavailable", 503);
      }
      if (succeededRows.length > 0) {
        const succeeded = succeededRows[0];
        if (
          succeededRows.length !== 1 ||
          !succeeded ||
          succeeded.actorPlayerId !== requested.actorPlayerId ||
          succeeded.targetPlayerId !== requested.targetPlayerId ||
          succeeded.targetAuthentikSub !== requested.targetAuthentikSub ||
          succeeded.reason !== requested.reason ||
          !isDeepStrictEqual(succeeded.before, requested.before) ||
          !isDeepStrictEqual(succeeded.after, requested.after)
        ) {
          throw new PlotAuthoringError("plot_authoring_unavailable", 503);
        }
        return;
      }
      const expected = parseAuditPlot(requested.after.plot);
      if (expected === undefined) {
        throw new PlotAuthoringError("plot_authoring_unavailable", 503);
      }
      const expectedPlotType = requested.after.plotType;
      if (!isPlotTypeV1(expectedPlotType) || requested.before.plotType !== expectedPlotType) {
        throw new PlotAuthoringError("plot_authoring_unavailable", 503);
      }
      const wam = await fetchServedWam(config, input.roomPath, fetchImpl);
      assertPlotWam(wam, input.roomPath, expectedPlotType);
      const area = exactArea(wam, input.areaId);
      const observed = area ? areaSnapshot(area, input.areaId) : null;
      if (!isDeepStrictEqual(observed, expected)) {
        throw new PlotAuthoringError("plot_authoring_unavailable", 503);
      }
      await tx.insert(schema.playerAdminAudit).values({
        correlationId: input.correlationId,
        actorPlayerId: requested.actorPlayerId,
        targetPlayerId: requested.targetPlayerId,
        targetAuthentikSub: requested.targetAuthentikSub,
        action: requested.action,
        outcome: "succeeded",
        before: requested.before,
        after: requested.after,
        reason: requested.reason,
      });
    });
  };

  const patchAreas = async (
    roomPath: string,
    plotType: PlotTypeV1,
    beforeAreas: ServedWam["areas"],
    afterAreas: ServedWam["areas"],
  ): Promise<void> => {
    const url = servedWamUrl(mapStorageRoot(config), roomPath);
    const response = await fetchImpl(url, {
      method: "PATCH",
      credentials: "omit",
      headers: {
        Authorization: `Bearer ${config.mapStorageAuthenticationToken}`,
        "Content-Type": "application/json-patch+json",
      },
      body: JSON.stringify([
        { op: "test", path: "/vendor/manytowns/plotType", value: plotType },
        { op: "test", path: "/areas", value: beforeAreas },
        { op: "replace", path: "/areas", value: afterAreas },
      ]),
      redirect: "error",
      signal: AbortSignal.timeout(MAP_STORAGE_DEADLINE_MS),
    });
    if (!response.ok || response.redirected) {
      throw new PlotAuthoringError("plot_authoring_unavailable", 503);
    }
  };

  const executeManagerMutation = async (
    mutation: ResolvedMutation,
  ): Promise<PlotMutationPermit> => {
    const permit = await authorize(mutation);
    await assertRegisteredMergeRoom(mutation.roomPath);
    const wam = await fetchServedWam(config, mutation.roomPath, fetchImpl);
    assertPlotWam(wam, mutation.roomPath, mutation.plotType);
    if (!isDeepStrictEqual(wam.areas, mutation.beforeAreas)) {
      throw new PlotAuthoringError("plot_projection_unsettled", 409);
    }
    const existing = exactArea(wam, mutation.areaId);
    const observed = existing ? areaSnapshot(existing, mutation.areaId) : null;
    if (!isDeepStrictEqual(observed, mutation.before)) {
      throw new PlotAuthoringError("plot_projection_unsettled", 409);
    }
    let afterAreas: ServedWam["areas"];
    if (mutation.proposedArea === null) {
      afterAreas = wam.areas.filter((area) => area.id !== mutation.areaId);
    } else {
      afterAreas = wam.areas.map((area) =>
        area.id === mutation.areaId ? { ...area, ...mutation.proposedArea } : area,
      );
    }
    try {
      await patchAreas(mutation.roomPath, mutation.plotType, wam.areas, afterAreas);
    } catch (error) {
      let settled: ServedWam;
      try {
        settled = await fetchServedWam(config, mutation.roomPath, fetchImpl);
      } catch {
        throw new PlotAuthoringError("plot_authoring_outcome_unconfirmed", 503);
      }
      try {
        assertPlotWam(settled, mutation.roomPath, mutation.plotType);
      } catch {
        throw new PlotAuthoringError("plot_authoring_outcome_unconfirmed", 503);
      }
      if (!isDeepStrictEqual(settled.areas, afterAreas)) {
        if (error instanceof PlotAuthoringError) throw error;
        throw new PlotAuthoringError("plot_authoring_outcome_unconfirmed", 503);
      }
    }
    try {
      await settleMutation({
        ...permit,
        actorOwnerId: mutation.actor.gameUserUuid!,
      });
    } catch {
      // The live write may already be durable. Re-run only the idempotent
      // completion check, never the WAM mutation itself.
      try {
        await settleMutation({
          ...permit,
          actorOwnerId: mutation.actor.gameUserUuid!,
        });
      } catch {
        throw new PlotAuthoringError("plot_authoring_outcome_unconfirmed", 503);
      }
    }
    return permit;
  };

  return {
    loadStudio,

    async assertOverlayPolicyChangeAllowed(input) {
      if (input.nextOverlayPolicy === "merge") {
        await actorById(input.actorPlayerId);
        return;
      }
      const studio = await loadStudioForRegistryGuard(input.actorPlayerId);
      if (studio.housing.plotRooms.some((room) => room.path === input.roomPath)) {
        throw new PlotAuthoringError("overlay_policy_not_merge", 409);
      }
    },

    async assertRoomRetirementAllowed(input) {
      if (input.roomPaths.length === 0) {
        await actorById(input.actorPlayerId);
        return;
      }
      const studio = await loadStudioForRegistryGuard(input.actorPlayerId);
      const plotRooms = new Set<string>(studio.housing.plotRooms.map((room) => room.path));
      if (input.roomPaths.some((roomPath) => plotRooms.has(roomPath))) {
        throw new PlotAuthoringError("home_room_retirement_requires_spec", 409);
      }
    },

    async authorizeEditorMutation(input) {
      const actor = await actorByOwnerId(input.actorOwnerId);
      return authorize(
        await resolveMutation({
          actor,
          roomPath: input.roomPath,
          mutation: input.mutation,
          allowOccupiedExpansion: false,
        }),
      );
    },

    async completeEditorMutation(input) {
      await settleMutation(input);
    },

    async resizePlot(input) {
      if (input.confirmation !== "RESIZE" || !rectangle(input.rectangle)) {
        throw new PlotAuthoringError("invalid_plot_mutation", 400);
      }
      const actor = await actorById(input.actorPlayerId);
      const wam = await fetchServedWam(config, input.roomPath, fetchImpl);
      const existing = exactArea(wam, input.areaId);
      if (!existing || !Array.isArray(existing.properties) || !boundedString(existing.name)) {
        throw new PlotAuthoringError("invalid_plot_mutation", 409);
      }
      const proposed: LivePlotAreaInput = {
        id: input.areaId,
        name: existing.name,
        ...input.rectangle,
        properties: existing.properties,
      };
      const mutation = await resolveMutation({
        actor,
        roomPath: input.roomPath,
        mutation: { kind: "modify", areaId: input.areaId, area: proposed },
        allowOccupiedExpansion: true,
        expectedExistingArea: structuredClone(existing) as Record<string, unknown>,
      });
      if (mutation.activeClaimId !== input.expectedClaimId) {
        throw new PlotAuthoringError("plot_projection_unsettled", 409);
      }
      return executeManagerMutation(mutation);
    },

    async deletePlot(input) {
      if (input.confirmation !== "DELETE") {
        throw new PlotAuthoringError("invalid_plot_mutation", 400);
      }
      const actor = await actorById(input.actorPlayerId);
      const mutation = await resolveMutation({
        actor,
        roomPath: input.roomPath,
        mutation: { kind: "delete", areaId: input.areaId, area: null },
        allowOccupiedExpansion: false,
      });
      return executeManagerMutation(mutation);
    },
  };
}
