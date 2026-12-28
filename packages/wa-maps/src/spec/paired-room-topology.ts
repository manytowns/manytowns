import { Buffer } from "node:buffer";
import { cellMaskCellCount, cellMaskIntersection } from "./cell-mask.ts";
import type { MapIRV1 } from "./map-ir.ts";
import type { RoomExternalConnectionIntentV1, RoomSpecV1 } from "./room-spec.ts";

export type PairedRoomTopologyIssueCodeV1 =
  | "arrival-blocked"
  | "arrival-overlaps-trigger"
  | "duplicate-room-id"
  | "duplicate-wam-path"
  | "internal-room-unconnected"
  | "map-ir-room-mismatch"
  | "portal-id-mismatch"
  | "reciprocal-connection-missing"
  | "required-connection-missing"
  | "source-endpoint-missing"
  | "target-arrival-missing"
  | "target-arrival-name-mismatch"
  | "target-endpoint-missing"
  | "unapproved-external-target";

export interface PairedRoomTopologyIssueV1 {
  code: PairedRoomTopologyIssueCodeV1;
  detail: string;
  roomId?: string;
  endpointId?: string;
  targetRoomId?: string;
  targetEndpointId?: string;
}

export interface PairedRoomTopologyRoomV1 {
  roomSpec: RoomSpecV1;
  mapIr?: MapIRV1;
}

export interface PairedRoomExternalTargetV1 {
  roomId: string;
  endpointId: string;
  wamPath: string;
  arrivalName: string;
}

export interface PairedRoomRequiredConnectionV1 {
  fromRoomId: string;
  fromEndpointId: string;
  toRoomId: string;
  toEndpointId: string;
  targetWamPath: string;
  targetArrivalName: string;
}

export interface PairedRoomTopologyInputV1 {
  rooms: readonly PairedRoomTopologyRoomV1[];
  allowedExternalTargets?: readonly PairedRoomExternalTargetV1[];
  requiredConnections?: readonly PairedRoomRequiredConnectionV1[];
}

export class PairedRoomTopologyErrorV1 extends TypeError {
  readonly issues: PairedRoomTopologyIssueV1[];

  constructor(issues: PairedRoomTopologyIssueV1[]) {
    super(
      `Invalid paired-room topology:\n${issues
        .map((issue) => `- ${issue.code}: ${issue.detail}`)
        .join("\n")}`,
    );
    this.name = "PairedRoomTopologyErrorV1";
    this.issues = issues;
  }
}

function compareText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function issueSortKey(issue: PairedRoomTopologyIssueV1): string {
  return [
    issue.code,
    issue.roomId ?? "",
    issue.endpointId ?? "",
    issue.targetRoomId ?? "",
    issue.targetEndpointId ?? "",
    issue.detail,
  ].join("\u0000");
}

function connectionMatchesRequirement(
  connection: RoomExternalConnectionIntentV1,
  requirement: PairedRoomRequiredConnectionV1,
): boolean {
  return (
    connection.fromEndpointId === requirement.fromEndpointId &&
    connection.toRoomId === requirement.toRoomId &&
    connection.toEndpointId === requirement.toEndpointId &&
    connection.targetWamPath === requirement.targetWamPath &&
    connection.targetArrivalName === requirement.targetArrivalName
  );
}

/**
 * Validate a deliberately small set of authored RoomSpecs as one navigable
 * cross-WAM unit.
 *
 * RoomSpec validates each room independently. This closes the other half of
 * the contract: destination endpoint/arrival resolution, reciprocal portal
 * identity, and (when MapIR is supplied) spawn-on-exit and blocked-arrival
 * checks across the complete room pair. It is read-only and grants no build,
 * registry, upload, publication, release, or activation authority.
 */
export function pairedRoomTopologyIssuesV1(
  input: PairedRoomTopologyInputV1,
): PairedRoomTopologyIssueV1[] {
  const issues = new Map<string, PairedRoomTopologyIssueV1>();
  const add = (issue: PairedRoomTopologyIssueV1): void => {
    issues.set(issueSortKey(issue), issue);
  };

  const roomsById = new Map<string, PairedRoomTopologyRoomV1>();
  const roomIdCounts = new Map<string, number>();
  const wamPathCounts = new Map<string, number>();
  for (const room of input.rooms) {
    const { roomSpec, mapIr } = room;
    roomIdCounts.set(roomSpec.id, (roomIdCounts.get(roomSpec.id) ?? 0) + 1);
    wamPathCounts.set(roomSpec.wamPath, (wamPathCounts.get(roomSpec.wamPath) ?? 0) + 1);
    if (!roomsById.has(roomSpec.id)) roomsById.set(roomSpec.id, room);
    if (mapIr && (mapIr.roomId !== roomSpec.id || mapIr.wamPath !== roomSpec.wamPath)) {
      add({
        code: "map-ir-room-mismatch",
        roomId: roomSpec.id,
        detail:
          `MapIR ${JSON.stringify(mapIr.roomId)} at ${JSON.stringify(mapIr.wamPath)} ` +
          `does not match RoomSpec ${JSON.stringify(roomSpec.id)} at ${JSON.stringify(
            roomSpec.wamPath,
          )}`,
      });
    }
  }
  for (const [roomId, count] of roomIdCounts) {
    if (count > 1) {
      add({
        code: "duplicate-room-id",
        roomId,
        detail: `room ID ${JSON.stringify(roomId)} occurs ${count} times`,
      });
      roomsById.delete(roomId);
    }
  }
  for (const [wamPath, count] of wamPathCounts) {
    if (count > 1) {
      add({
        code: "duplicate-wam-path",
        detail: `WAM path ${JSON.stringify(wamPath)} occurs ${count} times`,
      });
    }
  }

  const allowedExternalTargets = input.allowedExternalTargets ?? [];
  const internalConnectionCount = new Map<string, number>();
  for (const room of input.rooms) {
    const { roomSpec } = room;
    const sourceEndpoints = new Map(
      roomSpec.endpoints.map((endpoint) => [endpoint.id, endpoint] as const),
    );
    for (const connection of roomSpec.externalConnections) {
      const sourceEndpoint = sourceEndpoints.get(connection.fromEndpointId);
      if (!sourceEndpoint?.trigger) {
        add({
          code: "source-endpoint-missing",
          roomId: roomSpec.id,
          endpointId: connection.fromEndpointId,
          targetRoomId: connection.toRoomId,
          targetEndpointId: connection.toEndpointId,
          detail: `connection ${JSON.stringify(connection.id)} has no trigger-bearing source endpoint`,
        });
        continue;
      }

      const targetRoom = roomsById.get(connection.toRoomId);
      if (!targetRoom) {
        const allowed = allowedExternalTargets.some(
          (target) =>
            target.roomId === connection.toRoomId &&
            target.endpointId === connection.toEndpointId &&
            target.wamPath === connection.targetWamPath &&
            target.arrivalName === connection.targetArrivalName,
        );
        if (!allowed) {
          add({
            code: "unapproved-external-target",
            roomId: roomSpec.id,
            endpointId: connection.fromEndpointId,
            targetRoomId: connection.toRoomId,
            targetEndpointId: connection.toEndpointId,
            detail: `connection ${JSON.stringify(connection.id)} targets a room outside the reviewed set`,
          });
        }
        continue;
      }
      internalConnectionCount.set(roomSpec.id, (internalConnectionCount.get(roomSpec.id) ?? 0) + 1);

      const targetEndpoint = targetRoom.roomSpec.endpoints.find(
        (endpoint) => endpoint.id === connection.toEndpointId,
      );
      if (!targetEndpoint) {
        add({
          code: "target-endpoint-missing",
          roomId: roomSpec.id,
          endpointId: connection.fromEndpointId,
          targetRoomId: connection.toRoomId,
          targetEndpointId: connection.toEndpointId,
          detail: `connection ${JSON.stringify(connection.id)} targets an unknown endpoint`,
        });
        continue;
      }
      if (targetEndpoint.arrival?.kind !== "named-wam-start") {
        add({
          code: "target-arrival-missing",
          roomId: roomSpec.id,
          endpointId: connection.fromEndpointId,
          targetRoomId: connection.toRoomId,
          targetEndpointId: connection.toEndpointId,
          detail: `connection ${JSON.stringify(connection.id)} does not resolve a named arrival`,
        });
      } else if (targetEndpoint.arrival.arrivalTargetName !== connection.targetArrivalName) {
        add({
          code: "target-arrival-name-mismatch",
          roomId: roomSpec.id,
          endpointId: connection.fromEndpointId,
          targetRoomId: connection.toRoomId,
          targetEndpointId: connection.toEndpointId,
          detail:
            `connection ${JSON.stringify(connection.id)} names arrival ` +
            `${JSON.stringify(connection.targetArrivalName)}, but the target emits ` +
            `${JSON.stringify(targetEndpoint.arrival.arrivalTargetName)}`,
        });
      }

      const reciprocal = targetRoom.roomSpec.externalConnections.find(
        (candidate) =>
          candidate.fromEndpointId === connection.toEndpointId &&
          candidate.toRoomId === roomSpec.id &&
          candidate.toEndpointId === connection.fromEndpointId,
      );
      if (!reciprocal) {
        add({
          code: "reciprocal-connection-missing",
          roomId: roomSpec.id,
          endpointId: connection.fromEndpointId,
          targetRoomId: connection.toRoomId,
          targetEndpointId: connection.toEndpointId,
          detail: `connection ${JSON.stringify(connection.id)} has no exact reverse connection`,
        });
      } else if (reciprocal.worldPortalId !== connection.worldPortalId) {
        add({
          code: "portal-id-mismatch",
          roomId: roomSpec.id,
          endpointId: connection.fromEndpointId,
          targetRoomId: connection.toRoomId,
          targetEndpointId: connection.toEndpointId,
          detail:
            `connection ${JSON.stringify(connection.id)} uses portal ` +
            `${JSON.stringify(connection.worldPortalId)}, while its reverse uses ` +
            `${JSON.stringify(reciprocal.worldPortalId)}`,
        });
      }
    }
  }

  if (roomsById.size > 1) {
    for (const roomId of roomsById.keys()) {
      if ((internalConnectionCount.get(roomId) ?? 0) === 0) {
        add({
          code: "internal-room-unconnected",
          roomId,
          detail: `room ${JSON.stringify(roomId)} has no connection to another reviewed room`,
        });
      }
    }
  }

  for (const requirement of input.requiredConnections ?? []) {
    const room = roomsById.get(requirement.fromRoomId);
    const matched = room?.roomSpec.externalConnections.some((connection) =>
      connectionMatchesRequirement(connection, requirement),
    );
    if (!matched) {
      add({
        code: "required-connection-missing",
        roomId: requirement.fromRoomId,
        endpointId: requirement.fromEndpointId,
        targetRoomId: requirement.toRoomId,
        targetEndpointId: requirement.toEndpointId,
        detail:
          `required connection ${JSON.stringify(requirement.fromRoomId)}:` +
          `${JSON.stringify(requirement.fromEndpointId)} -> ` +
          `${JSON.stringify(requirement.toRoomId)}:${JSON.stringify(
            requirement.toEndpointId,
          )} is not authored`,
      });
    }
  }

  for (const room of input.rooms) {
    const { roomSpec, mapIr } = room;
    if (!mapIr || mapIr.roomId !== roomSpec.id || mapIr.wamPath !== roomSpec.wamPath) continue;
    for (const endpoint of mapIr.endpoints) {
      if (endpoint.arrival?.kind !== "named-wam-start") continue;
      if (
        cellMaskCellCount(
          cellMaskIntersection(endpoint.arrival.arrivalMask, mapIr.spatial.collision),
        ) > 0
      ) {
        add({
          code: "arrival-blocked",
          roomId: roomSpec.id,
          endpointId: endpoint.id,
          detail: `named arrival ${JSON.stringify(endpoint.arrival.arrivalTargetName)} is blocked`,
        });
      }
      for (const triggerEndpoint of mapIr.endpoints) {
        if (!triggerEndpoint.trigger) continue;
        if (
          cellMaskCellCount(
            cellMaskIntersection(endpoint.arrival.arrivalMask, triggerEndpoint.trigger.triggerMask),
          ) === 0
        ) {
          continue;
        }
        add({
          code: "arrival-overlaps-trigger",
          roomId: roomSpec.id,
          endpointId: endpoint.id,
          targetEndpointId: triggerEndpoint.id,
          detail:
            `named arrival ${JSON.stringify(endpoint.arrival.arrivalTargetName)} overlaps exit ` +
            `trigger ${JSON.stringify(triggerEndpoint.trigger.triggerName)}`,
        });
      }
    }
  }

  return [...issues.values()].sort((left, right) =>
    compareText(issueSortKey(left), issueSortKey(right)),
  );
}

export function assertPairedRoomTopologyV1(input: PairedRoomTopologyInputV1): void {
  const issues = pairedRoomTopologyIssuesV1(input);
  if (issues.length > 0) throw new PairedRoomTopologyErrorV1(issues);
}
