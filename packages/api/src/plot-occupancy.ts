import { asc, desc, eq, inArray, schema, type Db } from "@manytowns/db";
import {
  PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH,
  parsePlotClassificationManifestBytes,
  plotTypeFromWam,
  type PlotClassificationRoomV1,
  type PlotTypeV1,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import type { ApiConfig } from "./config.ts";
import {
  fetchBoundedMapStorageBytes,
  fetchServedWam,
  mapStorageRoot,
  type ServedWamArea,
  type ServedWam,
} from "./served-wam.ts";

const MAX_CLASSIFICATION_BYTES = 1_000_000;
const MAX_PLOT_ROOM_COUNT = 512;
const PLOT_WAM_FETCH_CONCURRENCY = 8;
const MAX_HOUSING_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const HOUSING_SNAPSHOT_DEADLINE_MS = 30_000;
// Areas drawn by hand are UUIDv4; compiler-authored areas are UUIDv5.
const PLOT_AREA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;

type HousingAvailability = "vacant" | "taken";

interface AuthoritativeHousingUnit {
  roomPath: string;
  areaId: string;
  areaName: string;
  plotType: PlotTypeV1;
  x: number;
  y: number;
  width: number;
  height: number;
  ownerId: string | null;
}

interface AuthoritativeHousingSnapshot {
  plotRooms: PlotClassificationRoomV1[];
  units: AuthoritativeHousingUnit[];
}

export interface HousingAvailabilityView {
  roomPath: string;
  areaId: string;
  areaName: string;
  plotType: PlotTypeV1;
  availability: HousingAvailability;
}

export interface StaffHousingOwnerView {
  ownerId: string;
  playerId: string | null;
  displayName: string | null;
  email: string | null;
}

export interface StaffHousingUnitView extends HousingAvailabilityView {
  x: number;
  y: number;
  width: number;
  height: number;
  owner: StaffHousingOwnerView | null;
  activeClaimId: string | null;
  claimedAt: Date | null;
  projectionState: "none" | "matched" | "pending" | "stale";
}

export interface StaffHousingHistoryView {
  claimId: string;
  roomPath: string;
  areaId: string;
  areaName: string;
  plotType: PlotTypeV1;
  owner: {
    ownerId: string;
    playerId: string;
    displayName: string;
    email: string;
  };
  claimedAt: Date;
  releasedAt: Date | null;
}

export interface StaffHousingAdministrationView {
  plotRooms: PlotClassificationRoomV1[];
  units: StaffHousingUnitView[];
  history: StaffHousingHistoryView[];
}

export interface PlotOccupancyService {
  listHousingAvailability(): Promise<HousingAvailabilityView[]>;
  listHousingAdministration(actorPlayerId: string): Promise<StaffHousingAdministrationView>;
}

interface PlotOccupancyDependencies {
  fetchImpl?: typeof fetch;
  /** Narrow test seams; production always uses the fail-closed defaults above. */
  snapshotMaxBytes?: number;
  snapshotDeadlineMs?: number;
}

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function unitOrder(left: AuthoritativeHousingUnit, right: AuthoritativeHousingUnit): number {
  return compareUtf8(left.roomPath, right.roomPath) || compareUtf8(left.areaId, right.areaId);
}

function personalAreaProperty(
  area: { id?: unknown; properties?: unknown },
  roomPath: string,
): { ownerId?: unknown } | undefined {
  if (!Array.isArray(area.properties)) {
    throw new Error(`served plot WAM contains an invalid area property list in ${roomPath}`);
  }
  const parsedProperties = area.properties.map((property) => {
    if (property === null || typeof property !== "object" || Array.isArray(property)) {
      throw new Error(`served plot WAM contains an invalid area property in ${roomPath}`);
    }
    const type = (property as { type?: unknown }).type;
    if (typeof type !== "string" || type.length === 0) {
      throw new Error(`served plot WAM contains an invalid area property type in ${roomPath}`);
    }
    return property as { type: string; ownerId?: unknown };
  });
  const properties = parsedProperties.filter(
    (property) => property.type === "personalAreaPropertyData",
  );
  if (properties.length > 1) {
    throw new Error(`served plot WAM contains duplicate personal-area properties in ${roomPath}`);
  }
  return properties[0];
}

function areaRectangle(
  area: ServedWamArea,
  roomPath: string,
): Pick<AuthoritativeHousingUnit, "x" | "y" | "width" | "height"> {
  const { x, y, width, height } = area;
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    throw new Error(`served plot WAM contains non-finite personal-area geometry in ${roomPath}`);
  }
  if (width <= 0 || height <= 0) {
    throw new Error(`served plot WAM contains non-positive personal-area geometry in ${roomPath}`);
  }
  if (!Number.isFinite(x + width) || !Number.isFinite(y + height)) {
    throw new Error(`served plot WAM contains overflowing personal-area geometry in ${roomPath}`);
  }
  return { x, y, width, height };
}

function plotUnits(
  wam: ServedWam,
  roomPath: string,
  expectedPlotType: PlotTypeV1,
): AuthoritativeHousingUnit[] {
  if (plotTypeFromWam(wam, roomPath) !== expectedPlotType) {
    throw new Error(
      `served plot WAM classification does not match ${expectedPlotType} in ${roomPath}`,
    );
  }
  const seenAreaIds = new Set<string>();
  const units: AuthoritativeHousingUnit[] = [];
  for (const area of wam.areas) {
    const property = personalAreaProperty(area, roomPath);
    if (!property) continue;
    if (typeof area.id !== "string" || !PLOT_AREA_UUID.test(area.id)) {
      throw new Error(`served plot WAM contains an invalid personal-area id in ${roomPath}`);
    }
    if (seenAreaIds.has(area.id)) {
      throw new Error(`served plot WAM contains duplicate personal area ${area.id} in ${roomPath}`);
    }
    seenAreaIds.add(area.id);
    if (
      typeof area.name !== "string" ||
      area.name.length === 0 ||
      area.name !== area.name.trim() ||
      CONTROL_CHARACTERS.test(area.name)
    ) {
      throw new Error(`served plot WAM contains an invalid personal-area name in ${roomPath}`);
    }
    const rectangle = areaRectangle(area, roomPath);
    const rawOwnerId = property.ownerId;
    if (rawOwnerId !== null && rawOwnerId !== undefined) {
      if (
        typeof rawOwnerId !== "string" ||
        rawOwnerId.length === 0 ||
        rawOwnerId.length > 512 ||
        rawOwnerId !== rawOwnerId.trim() ||
        CONTROL_CHARACTERS.test(rawOwnerId)
      ) {
        throw new Error(`served plot WAM contains an invalid owner in ${roomPath}`);
      }
    }
    units.push({
      roomPath,
      areaId: area.id,
      areaName: area.name,
      plotType: expectedPlotType,
      ...rectangle,
      ownerId: typeof rawOwnerId === "string" ? rawOwnerId : null,
    });
  }
  return units;
}

async function readAuthoritativeHousing(
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  fetchImpl: typeof fetch,
  limits: { snapshotMaxBytes: number; snapshotDeadlineMs: number },
): Promise<AuthoritativeHousingSnapshot> {
  const controller = new AbortController();
  const deadline = setTimeout(
    () => controller.abort(new Error("served housing snapshot exceeded its deadline")),
    limits.snapshotDeadlineMs,
  );
  let snapshotBytes = 0;
  const accountBytes = (byteLength: number) => {
    snapshotBytes += byteLength;
    if (snapshotBytes > limits.snapshotMaxBytes) {
      throw new Error("served housing snapshot exceeded its aggregate byte limit");
    }
  };
  const root = mapStorageRoot(config);
  const classificationUrl = new URL(`maps/${PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH}`, root);
  try {
    const readOptions = { signal: controller.signal, accountBytes };
    // Only a world release has the list. A town whose maps were all drawn by staff has none, and
    // no plots of this kind.
    const classificationBytes = await fetchBoundedMapStorageBytes(
      fetchImpl,
      classificationUrl,
      config.mapStorageAuthenticationToken,
      "served plot-classification manifest",
      MAX_CLASSIFICATION_BYTES,
      readOptions,
    ).catch((error: unknown) => {
      if ((error as { httpStatus?: number }).httpStatus === 404) return null;
      throw error;
    });
    if (!classificationBytes) return { plotRooms: [], units: [] };
    const manifest = parsePlotClassificationManifestBytes(classificationBytes);
    if (manifest.rooms.length > MAX_PLOT_ROOM_COUNT) {
      throw new Error("served plot-classification manifest contains too many plot rooms");
    }

    const units: AuthoritativeHousingUnit[] = [];
    let nextIndex = 0;
    const workers = Array.from(
      { length: Math.min(PLOT_WAM_FETCH_CONCURRENCY, manifest.rooms.length) },
      async () => {
        while (true) {
          const room = manifest.rooms[nextIndex++];
          if (!room) return;
          const wam = await fetchServedWam(config, room.path, fetchImpl, readOptions);
          units.push(...plotUnits(wam, room.path, room.plotType));
        }
      },
    );
    await Promise.all(workers);
    return { plotRooms: manifest.rooms, units: units.sort(unitOrder) };
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

const historySelection = {
  claimId: schema.plotClaims.id,
  roomPath: schema.plotClaims.roomPath,
  areaId: schema.plotClaims.areaId,
  areaName: schema.plotClaims.areaName,
  plotType: schema.plotClaims.plotType,
  playerId: schema.plotClaims.playerId,
  ownerId: schema.players.gameUserUuid,
  displayName: schema.players.displayName,
  email: schema.players.email,
  claimedAt: schema.plotClaims.claimedAt,
  releasedAt: schema.plotClaims.releasedAt,
};

function plotKey(roomPath: string, areaId: string): string {
  return JSON.stringify([roomPath, areaId]);
}

export function createPlotOccupancyService(
  db: Db,
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  dependencies: PlotOccupancyDependencies = {},
): PlotOccupancyService {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const limits = {
    snapshotMaxBytes: dependencies.snapshotMaxBytes ?? MAX_HOUSING_SNAPSHOT_BYTES,
    snapshotDeadlineMs: dependencies.snapshotDeadlineMs ?? HOUSING_SNAPSHOT_DEADLINE_MS,
  };
  if (
    !Number.isSafeInteger(limits.snapshotMaxBytes) ||
    limits.snapshotMaxBytes <= 0 ||
    !Number.isSafeInteger(limits.snapshotDeadlineMs) ||
    limits.snapshotDeadlineMs <= 0
  ) {
    throw new TypeError("housing snapshot limits must be positive safe integers");
  }

  return {
    async listHousingAvailability() {
      const { units } = await readAuthoritativeHousing(config, fetchImpl, limits);
      // Construct the public view field-by-field and keep its ordering dependent
      // only on stable plot identity. Owner data never crosses this boundary.
      return units.map(({ roomPath, areaId, areaName, plotType, ownerId }) => ({
        roomPath,
        areaId,
        areaName,
        plotType,
        availability: ownerId === null ? "vacant" : "taken",
      }));
    },

    async listHousingAdministration(actorPlayerId) {
      const actor = UUID.test(actorPlayerId)
        ? await db.query.players.findFirst({
            where: eq(schema.players.id, actorPlayerId),
          })
        : undefined;
      if (!actor || (!actor.isStaff && !actor.isGm)) {
        throw Object.assign(new Error("staff housing authority is required"), {
          code: "moderator_permission_required",
          statusCode: 403,
        });
      }

      const { plotRooms, units } = await readAuthoritativeHousing(config, fetchImpl, limits);
      const historyRows = await db
        .select(historySelection)
        .from(schema.plotClaims)
        .innerJoin(schema.players, eq(schema.players.id, schema.plotClaims.playerId))
        .orderBy(
          asc(schema.plotClaims.roomPath),
          asc(schema.plotClaims.areaId),
          desc(schema.plotClaims.claimedAt),
        );
      const ownerIds = [
        ...new Set(units.flatMap((unit) => (unit.ownerId === null ? [] : [unit.ownerId]))),
      ];
      const currentOwners =
        ownerIds.length === 0
          ? []
          : await db
              .select({
                ownerId: schema.players.gameUserUuid,
                playerId: schema.players.id,
                displayName: schema.players.displayName,
                email: schema.players.email,
              })
              .from(schema.players)
              .where(inArray(schema.players.gameUserUuid, ownerIds));
      const ownerById = new Map(currentOwners.map((owner) => [owner.ownerId, owner]));
      const activeByPlot = new Map(
        historyRows
          .filter((claim) => claim.releasedAt === null)
          .map((claim) => [plotKey(claim.roomPath, claim.areaId), claim]),
      );

      const staffUnits: StaffHousingUnitView[] = units.map((unit) => {
        const active = activeByPlot.get(plotKey(unit.roomPath, unit.areaId));
        const matches =
          unit.ownerId !== null &&
          active?.ownerId === unit.ownerId &&
          active.plotType === unit.plotType;
        const resolvedOwner = unit.ownerId === null ? undefined : ownerById.get(unit.ownerId);
        return {
          roomPath: unit.roomPath,
          areaId: unit.areaId,
          areaName: unit.areaName,
          plotType: unit.plotType,
          x: unit.x,
          y: unit.y,
          width: unit.width,
          height: unit.height,
          availability: unit.ownerId === null ? "vacant" : "taken",
          owner:
            unit.ownerId === null
              ? null
              : {
                  ownerId: unit.ownerId,
                  playerId: resolvedOwner?.playerId ?? null,
                  displayName: resolvedOwner?.displayName ?? null,
                  email: resolvedOwner?.email ?? null,
                },
          activeClaimId: matches ? active.claimId : null,
          claimedAt: matches ? active.claimedAt : null,
          projectionState:
            unit.ownerId === null ? (active ? "stale" : "none") : matches ? "matched" : "pending",
        };
      });
      const history: StaffHousingHistoryView[] = historyRows.map((claim) => ({
        claimId: claim.claimId,
        roomPath: claim.roomPath,
        areaId: claim.areaId,
        areaName: claim.areaName,
        plotType: claim.plotType,
        owner: {
          ownerId: claim.ownerId,
          playerId: claim.playerId,
          displayName: claim.displayName,
          email: claim.email,
        },
        claimedAt: claim.claimedAt,
        releasedAt: claim.releasedAt,
      }));
      return { plotRooms, units: staffUnits, history };
    },
  };
}
