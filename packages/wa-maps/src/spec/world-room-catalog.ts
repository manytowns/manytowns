import { Buffer } from "node:buffer";
import {
  WORLD_ROOM_EMISSIONS_V1,
  assertWorldSpecV1,
  type WorldHubSpecV1,
  type WorldProfileIdV1,
  type WorldProfileSpecV1,
  type WorldRoomEmissionV1,
  type WorldRoomSpecV1,
  type WorldSpecV1,
  type WorldTopologyComponentV1,
} from "./world-spec.ts";

export interface WorldRoomCatalogV1 {
  schemaVersion: "world-room-catalog@1";
  world: {
    schemaVersion: "world-spec@1";
    id: string;
    name: string;
  };
  selection: {
    profileId: WorldProfileIdV1;
    emissions: WorldRoomEmissionV1[];
    selectedRoomIds: string[];
  };
  profiles: WorldProfileSpecV1[];
  hubs: WorldHubSpecV1[];
  components: WorldTopologyComponentV1[];
  rooms: WorldRoomSpecV1[];
}

export interface ActivationRoomManifestV1 {
  schemaVersion: "room-manifest@1";
  rooms: Array<{ path: string; name: string }>;
}

/** Mirrored compatibility limits from the operational room-manifest@1 parser. */
export const ACTIVATION_ROOM_MANIFEST_MAX_ROOMS_V1 = 4_096;
export const ACTIVATION_ROOM_MANIFEST_MAX_COMPACT_BYTES_V1 = 1_000_000;

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function checkedEmissions(emissions: readonly WorldRoomEmissionV1[]): WorldRoomEmissionV1[] {
  const allowed = new Set<string>(WORLD_ROOM_EMISSIONS_V1);
  const result = [...emissions];
  for (let index = 0; index < result.length; index += 1) {
    const emission = result[index]!;
    if (!allowed.has(emission)) {
      throw new TypeError(`unknown world-room emission ${JSON.stringify(emission)}`);
    }
    if (index > 0 && compareUtf8(result[index - 1]!, emission) >= 0) {
      throw new TypeError("catalog emissions must be unique and sorted by unsigned UTF-8 bytes");
    }
  }
  if (result.length === 0) {
    throw new TypeError("catalog selection requires at least one emission class");
  }
  return result;
}

/**
 * Derive a rich, non-operational catalog snapshot from one validated WorldSpec.
 *
 * `rooms` intentionally retains inactive and unselected records so lifecycle
 * intent can never be inferred from absence. `selectedRoomIds` records the
 * shadow selection candidate set for this profile and emission selection; it
 * does not authorize builds, uploads, registry writes, or publication.
 */
export function buildWorldRoomCatalog(
  world: WorldSpecV1,
  options: {
    profileId: WorldProfileIdV1;
    emissions: readonly WorldRoomEmissionV1[];
  },
): WorldRoomCatalogV1 {
  assertWorldSpecV1(world);
  const profile = world.profiles.find((candidate) => candidate.id === options.profileId);
  if (!profile) {
    throw new TypeError(`WorldSpec does not declare profile ${JSON.stringify(options.profileId)}`);
  }
  const emissions = checkedEmissions(options.emissions);
  const selectedRoomIds = world.rooms
    .filter(
      (room) =>
        room.lifecycle === "active" &&
        room.profiles.includes(profile.id) &&
        emissions.includes(room.emission),
    )
    .map((room) => room.id);

  if (
    profile.primaryEntryRoomId !== null &&
    !selectedRoomIds.includes(profile.primaryEntryRoomId)
  ) {
    throw new TypeError(
      `profile ${JSON.stringify(profile.id)} entry ${JSON.stringify(
        profile.primaryEntryRoomId,
      )} is not selected by emission classes ${emissions.join(", ")}`,
    );
  }

  return {
    schemaVersion: "world-room-catalog@1",
    world: {
      schemaVersion: world.schemaVersion,
      id: world.id,
      name: world.name,
    },
    selection: {
      profileId: profile.id,
      emissions,
      selectedRoomIds,
    },
    profiles: world.profiles.map((candidate) => ({ ...candidate })),
    hubs: world.hubs.map((hub) => ({ ...hub })),
    components: world.components.map((component) => ({ ...component })),
    rooms: world.rooms.map((room) => ({
      ...room,
      profiles: [...room.profiles],
      registry: { ...room.registry },
      topology: {
        ...room.topology,
        allowedTargetComponents: [...room.topology.allowedTargetComponents],
      },
    })),
  };
}

/**
 * Explicit compatibility projection for the existing activation protocol.
 *
 * This is deliberately one-way. The path/name manifest cannot recover roles,
 * profiles, lifecycle, registry policy, or topology and must never be treated
 * as the rich catalog authority. The projection enforces the decoded document
 * cardinality and the raw protocol limit under compact JSON; callers using a
 * different wire encoding must enforce the byte limit after serialization.
 */
export function projectActivationRoomManifest(
  catalog: WorldRoomCatalogV1,
): ActivationRoomManifestV1 {
  if (catalog.schemaVersion !== "world-room-catalog@1") {
    throw new TypeError("catalog schemaVersion must be world-room-catalog@1");
  }
  const expected = buildWorldRoomCatalog(
    {
      schemaVersion: catalog.world.schemaVersion,
      id: catalog.world.id,
      name: catalog.world.name,
      profiles: catalog.profiles,
      hubs: catalog.hubs,
      components: catalog.components,
      rooms: catalog.rooms,
    },
    {
      profileId: catalog.selection.profileId,
      emissions: catalog.selection.emissions,
    },
  );
  if (
    expected.selection.selectedRoomIds.length !== catalog.selection.selectedRoomIds.length ||
    expected.selection.selectedRoomIds.some(
      (roomId, index) => roomId !== catalog.selection.selectedRoomIds[index],
    )
  ) {
    throw new TypeError(
      "catalog selectedRoomIds does not match active WorldSpec profile/emission selection",
    );
  }
  if (
    catalog.selection.selectedRoomIds.length === 0 ||
    catalog.selection.selectedRoomIds.length > ACTIVATION_ROOM_MANIFEST_MAX_ROOMS_V1
  ) {
    throw new TypeError(
      `room-manifest@1 requires 1..${ACTIVATION_ROOM_MANIFEST_MAX_ROOMS_V1} selected rooms`,
    );
  }

  const roomsById = new Map(catalog.rooms.map((room) => [room.id, room]));
  const manifest: ActivationRoomManifestV1 = {
    schemaVersion: "room-manifest@1",
    rooms: catalog.selection.selectedRoomIds
      .map((roomId) => {
        const room = roomsById.get(roomId);
        if (!room) {
          throw new TypeError(
            `catalog selectedRoomIds references missing room ${JSON.stringify(roomId)}`,
          );
        }
        return { path: room.path, name: room.name };
      })
      .sort((left, right) => compareUtf8(left.path, right.path)),
  };
  const compactBytes = Buffer.byteLength(JSON.stringify(manifest), "utf8");
  if (compactBytes > ACTIVATION_ROOM_MANIFEST_MAX_COMPACT_BYTES_V1) {
    throw new TypeError(
      `room-manifest@1 compact JSON exceeds ${ACTIVATION_ROOM_MANIFEST_MAX_COMPACT_BYTES_V1} UTF-8 bytes`,
    );
  }
  return manifest;
}
