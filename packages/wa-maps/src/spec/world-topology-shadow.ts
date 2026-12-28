import { Buffer } from "node:buffer";
import { posix as posixPath } from "node:path";
import type { WamFile } from "../wam.ts";
import type {
  WorldRoomSpecV1,
  WorldSpecV1,
  WorldTopologyComponentV1,
} from "./world-spec.ts";
import { assertWorldSpecV1 } from "./world-spec.ts";

/**
 * Read-only input from the imperative room builder. The shadow analyzer never
 * mutates, emits, uploads, or replaces the existing blocking validators.
 */
export interface ShadowEmittedRoomV1 {
  /** Builder path (`demo/mainstreet`) or canonical storage path. */
  path: string;
  wam: Pick<WamFile, "areas">;
}

export interface WorldTopologyShadowInputV1 {
  world: WorldSpecV1;
  profileId: string;
  emittedRooms: readonly ShadowEmittedRoomV1[];
  configuredStartRoom: string | null | undefined;
}

export type WorldTopologyShadowDiagnosticCodeV1 =
  | "component-entry-not-emitted"
  | "component-entry-profile-ineligible"
  | "configured-start-invalid"
  | "configured-start-mismatch"
  | "configured-start-not-catalogued"
  | "configured-start-not-emitted"
  | "configured-start-not-public"
  | "configured-start-profile-ineligible"
  | "cross-component-transition-not-allowed"
  | "dangling-exit"
  | "duplicate-emitted-room"
  | "egress-only-cannot-reach-entry"
  | "invalid-emitted-room-path"
  | "invalid-local-exit"
  | "missing-configured-start"
  | "missing-static-room"
  | "primary-entry-not-emitted"
  | "primary-entry-not-public"
  | "primary-entry-profile-ineligible"
  | "profile-not-found"
  | "profile-primary-entry-missing"
  | "profile-ineligible-emitted-room"
  | "profile-ineligible-exit-target"
  | "room-cannot-return-to-entry"
  | "room-component-not-catalogued"
  | "room-unreachable-from-component-entry"
  | "router-sink"
  | "uncatalogued-emitted-room"
  | "world-spec-invalid";

export interface WorldTopologyShadowDiagnosticV1 {
  code: WorldTopologyShadowDiagnosticCodeV1;
  detail: string;
  roomId?: string;
  targetRoomId?: string;
  path?: string;
}

type DiagnosticWithoutDetail = Omit<WorldTopologyShadowDiagnosticV1, "detail"> & {
  detail: string;
};

interface NormalizedEmittedRoom {
  canonicalPath: string;
  input: ShadowEmittedRoomV1;
}

interface NormalizedLocalExit {
  areaName: string;
  canonicalTargetPath: string | null;
}

const EXTERNAL_URL = /^[a-z][a-z\d+.-]*:/i;

function stripQueryAndFragment(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? "";
}

function normalizeCanonicalWamPath(value: string): string | null {
  let path = stripQueryAndFragment(value.trim()).replaceAll("\\", "/");
  if (path === "") return null;

  if (path.startsWith("/~/")) path = path.slice(3);
  else if (path.startsWith("~/")) path = path.slice(2);
  else if (path.startsWith("/")) path = path.slice(1);

  if (path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  path = posixPath.normalize(path);
  if (!path.startsWith("maps/") || path === "maps" || !path.endsWith(".wam")) return null;
  return path;
}

/**
 * Normalize the forms accepted for START_ROOM_URL to the catalog's canonical
 * `maps/<path>.wam` key. Absolute URLs are accepted only when their pathname
 * itself contains the standard `/~/maps/` or `/maps/` route.
 */
export function normalizeConfiguredStartRoomV1(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;

  if (EXTERNAL_URL.test(trimmed)) {
    try {
      const pathname = new URL(trimmed).pathname;
      const tildeIndex = pathname.indexOf("/~/maps/");
      if (tildeIndex >= 0) return normalizeCanonicalWamPath(pathname.slice(tildeIndex));
      const mapsIndex = pathname.indexOf("/maps/");
      if (mapsIndex >= 0) return normalizeCanonicalWamPath(pathname.slice(mapsIndex));
      return null;
    } catch {
      return null;
    }
  }

  return normalizeCanonicalWamPath(trimmed);
}

function normalizeEmittedRoomPath(path: string): string | null {
  const trimmed = path.trim().replaceAll("\\", "/");
  if (trimmed === "") return null;
  const withPrefix =
    trimmed.startsWith("maps/") || trimmed.startsWith("/maps/") || trimmed.startsWith("/~/maps/")
      ? trimmed
      : `maps/${trimmed}`;
  const withExtension = withPrefix.endsWith(".wam") ? withPrefix : `${withPrefix}.wam`;
  return normalizeCanonicalWamPath(withExtension);
}

function normalizeCatalogRoomPath(path: string): string | null {
  return normalizeEmittedRoomPath(path);
}

function localExitTarget(sourcePath: string, rawUrl: string): string | null | "external" {
  const trimmed = rawUrl.trim();
  if (trimmed === "") return null;
  if (EXTERNAL_URL.test(trimmed) || trimmed.startsWith("//")) return "external";

  const withoutSuffix = stripQueryAndFragment(trimmed).replaceAll("\\", "/");
  if (withoutSuffix === "") return null;

  if (
    withoutSuffix.startsWith("/~/") ||
    withoutSuffix.startsWith("~/") ||
    withoutSuffix.startsWith("/maps/") ||
    withoutSuffix.startsWith("maps/")
  ) {
    return normalizeCanonicalWamPath(withoutSuffix);
  }

  return normalizeCanonicalWamPath(
    posixPath.join(posixPath.dirname(sourcePath), withoutSuffix),
  );
}

function exitsFromRoom(room: NormalizedEmittedRoom): NormalizedLocalExit[] {
  const exits: NormalizedLocalExit[] = [];
  for (const area of room.input.wam.areas) {
    for (const property of area.properties) {
      if (property.type !== "exit") continue;
      const rawUrl = (property as { url?: unknown }).url;
      if (typeof rawUrl !== "string") {
        exits.push({
          areaName: area.name,
          canonicalTargetPath: null,
        });
        continue;
      }
      const normalized = localExitTarget(room.canonicalPath, rawUrl);
      if (normalized === "external") continue;
      exits.push({
        areaName: area.name,
        canonicalTargetPath: normalized,
      });
    }
  }
  return exits;
}

function roomIsEligible(room: WorldRoomSpecV1, profileId: string): boolean {
  return (
    room.lifecycle === "active" && room.profiles.some((candidate) => candidate === profileId)
  );
}

function reachableFrom(
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
  startRoomId: string,
): Set<string> {
  const seen = new Set<string>([startRoomId]);
  const queue = [startRoomId];
  for (let index = 0; index < queue.length; index += 1) {
    for (const target of adjacency.get(queue[index]!) ?? []) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return seen;
}

function everyExitBranchReachesAny(
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
  startRoomId: string,
  targetRoomIds: ReadonlySet<string>,
): boolean {
  const branches = [...(adjacency.get(startRoomId) ?? [])];
  return (
    branches.length > 0 &&
    branches.every((branchRoomId) => {
      const reachable = reachableFrom(adjacency, branchRoomId);
      return [...targetRoomIds].some((targetRoomId) => reachable.has(targetRoomId));
    })
  );
}

function componentEntry(
  component: WorldTopologyComponentV1 | undefined,
  roomsById: ReadonlyMap<string, WorldRoomSpecV1>,
  profileId: string,
  emittedRoomIds: ReadonlySet<string>,
  add: (diagnostic: DiagnosticWithoutDetail) => void,
  sourceRoom: WorldRoomSpecV1,
): string | null {
  if (!component) {
    add({
      code: "room-component-not-catalogued",
      roomId: sourceRoom.id,
      detail: `room "${sourceRoom.id}" references unknown topology component "${String(
        sourceRoom.topology.componentId,
      )}"`,
    });
    return null;
  }
  const entry = roomsById.get(component.entryRoomId);
  if (!entry || !roomIsEligible(entry, profileId)) {
    add({
      code: "component-entry-profile-ineligible",
      roomId: sourceRoom.id,
      targetRoomId: component.entryRoomId,
      detail: `component entry "${component.entryRoomId}" is not active in profile "${profileId}"`,
    });
    return null;
  }
  if (!emittedRoomIds.has(entry.id)) {
    add({
      code: "component-entry-not-emitted",
      roomId: sourceRoom.id,
      targetRoomId: entry.id,
      path: entry.path,
      detail: `component entry "${entry.id}" was not emitted for profile "${profileId}"`,
    });
    return null;
  }
  return entry.id;
}

function diagnosticSortKey(diagnostic: WorldTopologyShadowDiagnosticV1): string {
  return [
    diagnostic.code,
    diagnostic.roomId ?? "",
    diagnostic.targetRoomId ?? "",
    diagnostic.path ?? "",
    diagnostic.detail,
  ].join("\u0000");
}

function compareText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

/**
 * Compare a built room graph with one WorldSpec publication profile.
 *
 * This is intentionally a shadow report: callers decide how to display or
 * gate on diagnostics. It does not throw and cannot alter the existing build,
 * registry, or publication authorities.
 */
export function analyzeWorldTopologyShadowV1(
  input: WorldTopologyShadowInputV1,
): WorldTopologyShadowDiagnosticV1[] {
  const diagnostics = new Map<string, WorldTopologyShadowDiagnosticV1>();
  const add = (diagnostic: DiagnosticWithoutDetail): void => {
    diagnostics.set(diagnosticSortKey(diagnostic), diagnostic);
  };

  try {
    assertWorldSpecV1(input.world);
  } catch (error) {
    add({
      code: "world-spec-invalid",
      detail:
        error instanceof Error
          ? error.message
          : "WorldSpec validation failed with a non-Error value",
    });
    return [...diagnostics.values()].sort((left, right) =>
      compareText(diagnosticSortKey(left), diagnosticSortKey(right)),
    );
  }

  const profile = input.world.profiles.find((candidate) => candidate.id === input.profileId);
  if (!profile) {
    add({
      code: "profile-not-found",
      detail: `WorldSpec profile "${input.profileId}" does not exist`,
    });
    return [...diagnostics.values()].sort((left, right) =>
      compareText(diagnosticSortKey(left), diagnosticSortKey(right)),
    );
  }

  const roomsById = new Map(input.world.rooms.map((room) => [room.id, room] as const));
  const roomsByPath = new Map<string, WorldRoomSpecV1>();
  for (const room of input.world.rooms) {
    const path = normalizeCatalogRoomPath(room.path);
    if (path !== null) roomsByPath.set(path, room);
  }
  const componentsById = new Map(
    input.world.components.map((component) => [component.id, component] as const),
  );

  const normalizedEmitted: NormalizedEmittedRoom[] = [];
  for (const emitted of input.emittedRooms) {
    const canonicalPath = normalizeEmittedRoomPath(emitted.path);
    if (canonicalPath === null) {
      add({
        code: "invalid-emitted-room-path",
        detail: "an emitted room path cannot be normalized to maps/<path>.wam",
      });
      continue;
    }
    normalizedEmitted.push({ canonicalPath, input: emitted });
  }
  normalizedEmitted.sort((left, right) =>
    compareText(left.canonicalPath, right.canonicalPath),
  );

  const emittedByPath = new Map<string, NormalizedEmittedRoom>();
  const duplicatedEmittedPaths = new Set<string>();
  for (const emitted of normalizedEmitted) {
    if (emittedByPath.has(emitted.canonicalPath)) {
      add({
        code: "duplicate-emitted-room",
        path: emitted.canonicalPath,
        detail: `room "${emitted.canonicalPath}" was emitted more than once`,
      });
      duplicatedEmittedPaths.add(emitted.canonicalPath);
      continue;
    }
    emittedByPath.set(emitted.canonicalPath, emitted);
  }
  for (const duplicatePath of duplicatedEmittedPaths) {
    emittedByPath.delete(duplicatePath);
  }

  const expectedStaticRooms = input.world.rooms.filter(
    (room) => room.emission === "static" && roomIsEligible(room, input.profileId),
  );
  for (const room of expectedStaticRooms) {
    const path = normalizeCatalogRoomPath(room.path);
    if (path !== null && !emittedByPath.has(path)) {
      add({
        code: "missing-static-room",
        roomId: room.id,
        path,
        detail: `active static room "${room.id}" was not emitted for profile "${input.profileId}"`,
      });
    }
  }

  const emittedRoomIds = new Set<string>();
  for (const emitted of emittedByPath.values()) {
    const room = roomsByPath.get(emitted.canonicalPath);
    if (!room) {
      add({
        code: "uncatalogued-emitted-room",
        path: emitted.canonicalPath,
        detail: `emitted room "${emitted.canonicalPath}" has no WorldSpec room`,
      });
      continue;
    }
    if (!roomIsEligible(room, input.profileId)) {
      add({
        code: "profile-ineligible-emitted-room",
        roomId: room.id,
        path: emitted.canonicalPath,
        detail: `room "${room.id}" was emitted but is retired or absent from profile "${input.profileId}"`,
      });
      continue;
    }
    emittedRoomIds.add(room.id);
  }

  const primaryEntry =
    profile.primaryEntryRoomId === null
      ? undefined
      : roomsById.get(profile.primaryEntryRoomId);
  if (profile.primaryEntryRoomId === null || !primaryEntry) {
    add({
      code: "profile-primary-entry-missing",
      targetRoomId: profile.primaryEntryRoomId ?? undefined,
      detail:
        profile.primaryEntryRoomId === null
          ? `profile "${profile.id}" has no primary entry room`
          : `profile "${profile.id}" primary entry "${profile.primaryEntryRoomId}" is not catalogued`,
    });
  } else {
    const primaryEntryPath = normalizeCatalogRoomPath(primaryEntry.path);
    if (!roomIsEligible(primaryEntry, input.profileId)) {
      add({
        code: "primary-entry-profile-ineligible",
        targetRoomId: primaryEntry.id,
        path: primaryEntry.path,
        detail: `primary entry "${primaryEntry.id}" is not active in profile "${input.profileId}"`,
      });
    }
    if (primaryEntryPath === null || !emittedByPath.has(primaryEntryPath)) {
      add({
        code: "primary-entry-not-emitted",
        targetRoomId: primaryEntry.id,
        path: primaryEntry.path,
        detail: `primary entry "${primaryEntry.id}" was not emitted for profile "${input.profileId}"`,
      });
    }
    if (
      profile.audience === "public" &&
      primaryEntry.registry.visibility !== "public"
    ) {
      add({
        code: "primary-entry-not-public",
        targetRoomId: primaryEntry.id,
        path: primaryEntry.path,
        detail: `primary entry "${primaryEntry.id}" has "${primaryEntry.registry.visibility}" visibility`,
      });
    }
  }

  const configuredStartRaw = input.configuredStartRoom?.trim() ?? "";
  if (configuredStartRaw === "") {
    add({
      code: "missing-configured-start",
      detail: `no configured start room was supplied for profile "${input.profileId}"`,
    });
  } else {
    const configuredPath = normalizeConfiguredStartRoomV1(configuredStartRaw);
    if (configuredPath === null) {
      add({
        code: "configured-start-invalid",
        detail: "configured start cannot be normalized to maps/<path>.wam",
      });
    } else {
      const configuredRoom = roomsByPath.get(configuredPath);
      if (!configuredRoom) {
        add({
          code: "configured-start-not-catalogued",
          path: configuredPath,
          detail: `configured start "${configuredPath}" has no WorldSpec room`,
        });
      } else {
        if (!roomIsEligible(configuredRoom, input.profileId)) {
          add({
            code: "configured-start-profile-ineligible",
            roomId: configuredRoom.id,
            path: configuredPath,
            detail: `configured start "${configuredRoom.id}" is not active in profile "${input.profileId}"`,
          });
        }
        if (!emittedByPath.has(configuredPath)) {
          add({
            code: "configured-start-not-emitted",
            roomId: configuredRoom.id,
            path: configuredPath,
            detail: `configured start "${configuredRoom.id}" was not emitted for profile "${input.profileId}"`,
          });
        }
        if (
          profile.audience === "public" &&
          configuredRoom.registry.visibility !== "public"
        ) {
          add({
            code: "configured-start-not-public",
            roomId: configuredRoom.id,
            path: configuredPath,
            detail: `configured start "${configuredRoom.id}" has "${configuredRoom.registry.visibility}" visibility`,
          });
        }
        if (primaryEntry && configuredRoom.id !== primaryEntry.id) {
          add({
            code: "configured-start-mismatch",
            roomId: configuredRoom.id,
            targetRoomId: primaryEntry.id,
            path: configuredPath,
            detail: `configured start "${configuredRoom.id}" does not match profile primary entry "${primaryEntry.id}"`,
          });
        }
      }
    }
  }

  const adjacency = new Map<string, Set<string>>();
  for (const roomId of emittedRoomIds) adjacency.set(roomId, new Set());

  for (const emitted of emittedByPath.values()) {
    const sourceRoom = roomsByPath.get(emitted.canonicalPath);
    if (!sourceRoom || !emittedRoomIds.has(sourceRoom.id)) continue;

    for (const exit of exitsFromRoom(emitted)) {
      if (exit.canonicalTargetPath === null) {
        add({
          code: "invalid-local-exit",
          roomId: sourceRoom.id,
          detail: `exit "${exit.areaName}" in "${sourceRoom.id}" has an invalid local URL`,
        });
        continue;
      }

      const targetRoom = roomsByPath.get(exit.canonicalTargetPath);
      if (targetRoom && !roomIsEligible(targetRoom, input.profileId)) {
        add({
          code: "profile-ineligible-exit-target",
          roomId: sourceRoom.id,
          targetRoomId: targetRoom.id,
          path: exit.canonicalTargetPath,
          detail: `exit from "${sourceRoom.id}" targets retired or profile-ineligible room "${targetRoom.id}"`,
        });
        continue;
      }
      if (!targetRoom || !emittedRoomIds.has(targetRoom.id)) {
        add({
          code: "dangling-exit",
          roomId: sourceRoom.id,
          targetRoomId: targetRoom?.id,
          path: exit.canonicalTargetPath,
          detail: `exit from "${sourceRoom.id}" targets non-emitted room "${exit.canonicalTargetPath}"`,
        });
        continue;
      }

      const sourceComponentId = sourceRoom.topology.componentId;
      const targetComponentId = targetRoom.topology.componentId;
      const crossesComponent = sourceComponentId !== targetComponentId;
      const transitionAllowed =
        !crossesComponent ||
        (targetComponentId !== null &&
          sourceRoom.topology.allowedTargetComponents.includes(targetComponentId));
      if (!transitionAllowed) {
        add({
          code: "cross-component-transition-not-allowed",
          roomId: sourceRoom.id,
          targetRoomId: targetRoom.id,
          path: exit.canonicalTargetPath,
          detail: `exit from component "${String(sourceComponentId)}" to "${String(
            targetComponentId,
          )}" is not allowed by room "${sourceRoom.id}"`,
        });
        continue;
      }
      adjacency.get(sourceRoom.id)!.add(targetRoom.id);
    }
  }

  const activeRoomIds = new Set([
    ...expectedStaticRooms.map((room) => room.id),
    ...emittedRoomIds,
  ]);
  const emittedComponentEntries = new Map<string, string>();
  for (const component of input.world.components) {
    const entry = roomsById.get(component.entryRoomId);
    if (entry && emittedRoomIds.has(component.entryRoomId) && roomIsEligible(entry, input.profileId)) {
      emittedComponentEntries.set(component.id, component.entryRoomId);
    }
  }

  for (const roomId of [...activeRoomIds].sort()) {
    const room = roomsById.get(roomId);
    if (!room || room.topology.mode === "isolated" || !emittedRoomIds.has(room.id)) continue;

    if (room.topology.mode === "egress-only") {
      const allowedComponentIds = new Set(room.topology.allowedTargetComponents);
      if (room.topology.componentId !== null) allowedComponentIds.add(room.topology.componentId);
      const allowedEntries = new Set(
        [...allowedComponentIds]
          .map((componentId) => emittedComponentEntries.get(componentId))
          .filter((candidate): candidate is string => candidate !== undefined),
      );
      if (!everyExitBranchReachesAny(adjacency, room.id, allowedEntries)) {
        add({
          code: "egress-only-cannot-reach-entry",
          roomId: room.id,
          detail: `egress-only room "${room.id}" cannot reach an allowed emitted component entry`,
        });
      }
      continue;
    }

    if (room.topology.mode === "terminal" && room.topology.componentId === null) continue;

    const component =
      room.topology.componentId === null
        ? undefined
        : componentsById.get(room.topology.componentId);
    const entryRoomId = componentEntry(
      component,
      roomsById,
      input.profileId,
      emittedRoomIds,
      add,
      room,
    );

    if (entryRoomId !== null) {
      const fromEntry = reachableFrom(adjacency, entryRoomId);
      if (!fromEntry.has(room.id)) {
        add({
          code: "room-unreachable-from-component-entry",
          roomId: room.id,
          targetRoomId: entryRoomId,
          detail: `room "${room.id}" is not reachable from component entry "${entryRoomId}"`,
        });
      }
    }

    if (room.topology.mode === "router") {
      const nonSelfTargets = [...(adjacency.get(room.id) ?? [])].filter(
        (targetRoomId) => targetRoomId !== room.id,
      );
      if (nonSelfTargets.length === 0) {
        add({
          code: "router-sink",
          roomId: room.id,
          detail: `router room "${room.id}" has no allowed outbound room exit`,
        });
      }
    }

    if (room.topology.mode === "terminal" || room.topology.returnPolicy === "none") continue;

    const returnTargets =
      room.topology.returnPolicy === "same-entry"
        ? new Set(entryRoomId === null ? [] : [entryRoomId])
        : new Set(emittedComponentEntries.values());
    const outboundTargets = adjacency.get(room.id) ?? new Set<string>();
    const returnIsSafe =
      returnTargets.size > 0 &&
      (outboundTargets.size === 0
        ? returnTargets.has(room.id)
        : [...outboundTargets].every((branchRoomId) => {
            const reachable = reachableFrom(adjacency, branchRoomId);
            return [...returnTargets].some((target) => reachable.has(target));
          }));
    if (!returnIsSafe) {
      add({
        code: "room-cannot-return-to-entry",
        roomId: room.id,
        targetRoomId: room.topology.returnPolicy === "same-entry" ? entryRoomId ?? undefined : undefined,
        detail:
          room.topology.returnPolicy === "same-entry"
            ? `at least one exit branch from "${room.id}" cannot return to its component entry`
            : `at least one exit branch from "${room.id}" cannot reach an emitted component entry`,
      });
    }
  }

  return [...diagnostics.values()].sort((left, right) =>
    compareText(diagnosticSortKey(left), diagnosticSortKey(right)),
  );
}
