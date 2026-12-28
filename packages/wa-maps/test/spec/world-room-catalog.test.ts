import { describe, expect, it } from "vitest";
import {
  ACTIVATION_ROOM_MANIFEST_MAX_ROOMS_V1,
  buildWorldRoomCatalog,
  projectActivationRoomManifest,
} from "../../src/spec/world-room-catalog.ts";
import type {
  WorldRoomEmissionV1,
  WorldRoomRoleV1,
  WorldRoomSpecV1,
  WorldSpecV1,
} from "../../src/spec/world-spec.ts";

function isolatedRoom(
  index: number,
  options: {
    emission?: WorldRoomEmissionV1;
    nameBytes?: number;
    pathFillerBytes?: number;
    role?: WorldRoomRoleV1;
  } = {},
): WorldRoomSpecV1 {
  const suffix = String(index).padStart(4, "0");
  return {
    id: `room/${suffix}`,
    path: `maps/room/${suffix}-${"x".repeat(options.pathFillerBytes ?? 0)}.wam`,
    name: `N${"x".repeat((options.nameBytes ?? 8) - 1)}`,
    description: "",
    role: options.role ?? "integration",
    profiles: ["preview"],
    emission: options.emission ?? "static",
    lifecycle: "active",
    registry: {
      hubId: null,
      visibility: "public",
      isEntry: index === 0,
      isListed: true,
      editorVisible: true,
      overlayPolicy: "regenerate",
      sortOrder: index,
    },
    topology: {
      componentId: null,
      mode: "isolated",
      returnPolicy: "none",
      allowedTargetComponents: [],
    },
  };
}

function world(rooms: WorldRoomSpecV1[], primaryEntryRoomId: string | null): WorldSpecV1 {
  return {
    schemaVersion: "world-spec@1",
    id: "catalog-limit-test",
    name: "Catalog Limit Test",
    profiles: [
      {
        id: "preview",
        name: "Preview",
        audience: "public",
        primaryEntryRoomId,
      },
    ],
    hubs: [],
    components: [],
    rooms,
  };
}

describe("world-room-catalog activation compatibility", () => {
  it("rejects an empty activation projection", () => {
    const catalog = buildWorldRoomCatalog(
      world(
        [
          isolatedRoom(0, {
            emission: "dynamic-module",
            role: "module",
          }),
        ],
        null,
      ),
      {
        profileId: "preview",
        emissions: ["static"],
      },
    );

    expect(() => projectActivationRoomManifest(catalog)).toThrow(
      `room-manifest@1 requires 1..${ACTIVATION_ROOM_MANIFEST_MAX_ROOMS_V1} selected rooms`,
    );
  });

  it("rejects more rooms than the operational document parser accepts", () => {
    const rooms = Array.from({ length: ACTIVATION_ROOM_MANIFEST_MAX_ROOMS_V1 + 1 }, (_, index) =>
      isolatedRoom(index),
    );
    const catalog = buildWorldRoomCatalog(world(rooms, rooms[0]!.id), {
      profileId: "preview",
      emissions: ["static"],
    });

    expect(() => projectActivationRoomManifest(catalog)).toThrow(
      `room-manifest@1 requires 1..${ACTIVATION_ROOM_MANIFEST_MAX_ROOMS_V1} selected rooms`,
    );
  });

  it("rejects projections that exceed the raw protocol limit even in compact JSON", () => {
    const rooms = Array.from({ length: 1_600 }, (_, index) =>
      isolatedRoom(index, { nameBytes: 200, pathFillerBytes: 460 }),
    );
    const catalog = buildWorldRoomCatalog(world(rooms, rooms[0]!.id), {
      profileId: "preview",
      emissions: ["static"],
    });

    expect(() => projectActivationRoomManifest(catalog)).toThrow(
      /room-manifest@1 compact JSON exceeds 1000000 UTF-8 bytes/,
    );
  });
});
