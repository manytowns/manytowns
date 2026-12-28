import { describe, expect, it } from "vitest";
import { semanticSchemaErrors } from "../../src/spec/json-schema.ts";
import {
  assertWorldSpecV1,
  isWorldSpecV1,
  type WorldRoomSpecV1,
  type WorldSpecV1,
} from "../../src/spec/world-spec.ts";

function registry(
  hubId: string | null,
  sortOrder: number,
  visibility: "public" | "staff" = "public",
): WorldRoomSpecV1["registry"] {
  return {
    hubId,
    visibility,
    isEntry: false,
    isListed: true,
    editorVisible: true,
    overlayPolicy: "regenerate",
    sortOrder,
  };
}

function worldSpec(): WorldSpecV1 {
  return {
    schemaVersion: "world-spec@1",
    id: "manytowns",
    name: "Manytowns",
    profiles: [
      {
        id: "preview",
        name: "Preview",
        audience: "public",
        primaryEntryRoomId: "demo/mainstreet",
      },
      {
        id: "production",
        name: "Production",
        audience: "public",
        primaryEntryRoomId: "demo/mainstreet",
      },
    ],
    hubs: [
      {
        id: "public-hub",
        name: "Public Hub",
        description: "Public rooms.",
        visibility: "public",
        sortOrder: 0,
      },
      {
        id: "staff-hub",
        name: "Staff Hub",
        description: "Staff review rooms.",
        visibility: "staff",
        sortOrder: 1,
      },
    ],
    components: [
      { id: "core", name: "Core", entryRoomId: "demo/mainstreet" },
      { id: "gallery", name: "Gallery", entryRoomId: "zoo/lobby" },
    ],
    rooms: [
      {
        id: "demo/mainstreet",
        path: "maps/demo/mainstreet.wam",
        name: "Main Street",
        description: "Primary public entry.",
        role: "play",
        profiles: ["preview", "production"],
        emission: "static",
        lifecycle: "active",
        registry: { ...registry("public-hub", 10), isEntry: true },
        topology: {
          componentId: "core",
          mode: "member",
          returnPolicy: "same-entry",
          allowedTargetComponents: [],
        },
      },
      {
        id: "lobby/router",
        path: "maps/lobby/router.wam",
        name: "Router",
        description: "Routes to the gallery.",
        role: "system",
        profiles: ["preview"],
        emission: "static",
        lifecycle: "active",
        registry: registry("public-hub", 20),
        topology: {
          componentId: "core",
          mode: "router",
          returnPolicy: "any-component-entry",
          allowedTargetComponents: ["gallery"],
        },
      },
      {
        id: "test/isolated",
        path: "maps/test/isolated.wam",
        name: "Isolated Test",
        description: "An intentionally disconnected smoke room.",
        role: "integration",
        profiles: ["preview"],
        emission: "static",
        lifecycle: "active",
        registry: registry("staff-hub", 100, "staff"),
        topology: {
          componentId: null,
          mode: "isolated",
          returnPolicy: "none",
          allowedTargetComponents: [],
        },
      },
      {
        id: "zoo/lobby",
        path: "maps/zoo/lobby.wam",
        name: "Gallery Lobby",
        description: "Staff gallery entry.",
        role: "gallery",
        profiles: ["preview"],
        emission: "static",
        lifecycle: "active",
        registry: { ...registry("staff-hub", 200, "staff"), isEntry: true },
        topology: {
          componentId: "gallery",
          mode: "member",
          returnPolicy: "same-entry",
          allowedTargetComponents: [],
        },
      },
    ],
  };
}

describe("WorldSpecV1 closed shadow contract", () => {
  it("accepts the closed schema and cross-reference-complete wire value", () => {
    const value = worldSpec();

    expect(semanticSchemaErrors("world-spec", value)).toEqual([]);
    expect(() => assertWorldSpecV1(value)).not.toThrow();
    expect(isWorldSpecV1(value)).toBe(true);
  });

  it("accepts each closed plot type and rejects unsupported plot classifications", () => {
    for (const plotType of ["home", "shop", "market"] as const) {
      const value = structuredClone(worldSpec());
      value.rooms[0]!.plotType = plotType;
      expect(semanticSchemaErrors("world-spec", value), plotType).toEqual([]);
      expect(() => assertWorldSpecV1(value), plotType).not.toThrow();
    }

    const unsupported = structuredClone(worldSpec()) as unknown as {
      rooms: Array<Record<string, unknown>>;
    };
    unsupported.rooms[0]!.plotType = "industrial";
    expect(semanticSchemaErrors("world-spec", unsupported)).not.toEqual([]);
    expect(() => assertWorldSpecV1(unsupported)).toThrow(
      /rooms\[0\]\.plotType.*home.*shop.*market/,
    );
  });

  it("requires explicit lifecycle intent and rejects unknown nested fields", () => {
    const missingLifecycle = structuredClone(worldSpec()) as unknown as {
      rooms: Array<Record<string, unknown>>;
    };
    delete missingLifecycle.rooms[0]!.lifecycle;
    expect(semanticSchemaErrors("world-spec", missingLifecycle)).toContainEqual(
      expect.stringMatching(/required property 'lifecycle'/),
    );
    expect(() => assertWorldSpecV1(missingLifecycle)).toThrow(/lifecycle.*required/);

    const extra = structuredClone(worldSpec()) as unknown as {
      rooms: Array<{ registry: Record<string, unknown> }>;
    };
    extra.rooms[0]!.registry.credential = "must-not-cross-the-contract";
    expect(semanticSchemaErrors("world-spec", extra)).toContainEqual(
      expect.stringMatching(/registry.*unknown property.*credential/),
    );
    expect(() => assertWorldSpecV1(extra)).toThrow(/credential.*unknown member/);
  });

  it("requires canonical collection order and unique room paths", () => {
    const unsorted = structuredClone(worldSpec());
    unsorted.rooms.reverse();
    expect(() => assertWorldSpecV1(unsorted)).toThrow(
      /rooms.*IDs must be unique and sorted by unsigned UTF-8 bytes/,
    );

    const duplicatePath = structuredClone(worldSpec());
    duplicatePath.rooms[3]!.path = duplicatePath.rooms[0]!.path;
    expect(() => assertWorldSpecV1(duplicatePath)).toThrow(
      /rooms\[3\]\.path.*duplicates the path owned by room "demo\/mainstreet"/,
    );
  });

  it("checks profile, hub, component, and component-entry references", () => {
    const unknownProfileEntry = structuredClone(worldSpec());
    unknownProfileEntry.profiles[0]!.primaryEntryRoomId = "missing/room";
    expect(() => assertWorldSpecV1(unknownProfileEntry)).toThrow(
      /primaryEntryRoomId.*references unknown room/,
    );

    const unknownHub = structuredClone(worldSpec());
    unknownHub.rooms[0]!.registry.hubId = "missing-hub";
    expect(() => assertWorldSpecV1(unknownHub)).toThrow(/hubId.*references unknown hub/);

    const wrongComponentEntry = structuredClone(worldSpec());
    wrongComponentEntry.components[1]!.entryRoomId = "demo/mainstreet";
    expect(() => assertWorldSpecV1(wrongComponentEntry)).toThrow(
      /entryRoomId.*does not belong to component "gallery"/,
    );

    const undeclaredProfile = structuredClone(worldSpec());
    undeclaredProfile.rooms[2]!.profiles = ["test"];
    expect(() => assertWorldSpecV1(undeclaredProfile)).toThrow(
      /profiles\[0\].*references undeclared profile "test"/,
    );
  });

  it("keeps per-profile target eligibility analyzer-owned but rejects impossible targets", () => {
    const partiallyEligible = structuredClone(worldSpec());
    partiallyEligible.rooms[1]!.profiles = ["preview", "production"];
    expect(() => assertWorldSpecV1(partiallyEligible)).not.toThrow();

    const noSharedProfile = structuredClone(worldSpec());
    noSharedProfile.rooms[1]!.profiles = ["production"];
    expect(() => assertWorldSpecV1(noSharedProfile)).toThrow(
      /allowedTargetComponents\[0\].*shares no publication profile/,
    );

    const unknownTarget = structuredClone(worldSpec());
    unknownTarget.rooms[1]!.topology.allowedTargetComponents = ["missing-component"];
    expect(() => assertWorldSpecV1(unknownTarget)).toThrow(
      /allowedTargetComponents\[0\].*references unknown component/,
    );
  });

  it("enforces lifecycle, emission, and topology invariants", () => {
    const retiredEntry = structuredClone(worldSpec());
    retiredEntry.rooms[0]!.lifecycle = "retired";
    expect(() => assertWorldSpecV1(retiredEntry)).toThrow(/primaryEntryRoomId.*is retired/);

    const isolatedInComponent = structuredClone(worldSpec());
    isolatedInComponent.rooms[2]!.topology.componentId = "core";
    expect(() => assertWorldSpecV1(isolatedInComponent)).toThrow(
      /componentId.*must be null for an isolated room/,
    );

    const wrongEmission = structuredClone(worldSpec());
    wrongEmission.rooms[1]!.role = "module";
    expect(() => assertWorldSpecV1(wrongEmission)).toThrow(
      /emission.*module rooms require dynamic-module emission/,
    );

    const developmentWithoutProfile = structuredClone(worldSpec());
    developmentWithoutProfile.rooms[2]!.emission = "development-opt-in";
    expect(() => assertWorldSpecV1(developmentWithoutProfile)).toThrow(
      /profiles.*requires the development profile/,
    );
  });

  it("rejects non-canonical text and sparse collections beyond JSON Schema", () => {
    const decomposed = structuredClone(worldSpec());
    decomposed.name = "Cafe\u0301";
    expect(() => assertWorldSpecV1(decomposed)).toThrow(/name.*Unicode NFC/);

    const sparse = structuredClone(worldSpec());
    sparse.rooms = new Array<WorldRoomSpecV1>(1);
    expect(() => assertWorldSpecV1(sparse)).toThrow(/rooms\[0\].*sparse entries/);
    expect(isWorldSpecV1(sparse)).toBe(false);
  });

  it("rejects activation-incompatible paths and display names", () => {
    for (const path of [
      "maps/demo/bad%20room.wam",
      "maps/demo/bad?room.wam",
      "maps/demo/bad#room.wam",
      "maps/.wam",
      "maps/..wam",
      "maps/...wam",
      "maps/demo/nested/.wam",
      "maps/demo/nested/..wam",
      "maps/demo/nested/...wam",
      "maps/D:drive-relative.wam",
      "maps/d:drive-relative.wam",
      "maps/alpha:drive-relative.wam",
      "maps/alpha:drive/room.wam",
      "maps/C:/room.wam",
    ]) {
      const invalidPath = structuredClone(worldSpec());
      invalidPath.rooms[0]!.path = path as WorldRoomSpecV1["path"];
      expect(() => assertWorldSpecV1(invalidPath)).toThrow(
        /path.*must have the form "maps\/<path>\.wam"/,
      );
      expect(semanticSchemaErrors("world-spec", invalidPath)).not.toEqual([]);
    }

    const paddedName = structuredClone(worldSpec());
    paddedName.rooms[0]!.name = " Main Street ";
    expect(() => assertWorldSpecV1(paddedName)).toThrow(
      /name.*must be trimmed and contain no control characters/,
    );
    expect(semanticSchemaErrors("world-spec", paddedName)).not.toEqual([]);

    const controlName = structuredClone(worldSpec());
    controlName.rooms[0]!.name = "Main\u0007Street";
    expect(() => assertWorldSpecV1(controlName)).toThrow(
      /name.*must be trimmed and contain no control characters/,
    );
    expect(semanticSchemaErrors("world-spec", controlName)).not.toEqual([]);
  });
});
