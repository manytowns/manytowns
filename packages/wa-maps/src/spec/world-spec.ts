import { Buffer } from "node:buffer";
import { posix, win32 } from "node:path";
import { PLOT_TYPES_V1, type PlotTypeV1 } from "../plot-classification-contract.ts";

export const WORLD_PROFILE_IDS_V1 = [
  "development",
  "preview",
  "production",
  "review",
  "test",
] as const;

export const WORLD_ROOM_ROLES_V1 = [
  "gallery",
  "integration",
  "legacy",
  "module",
  "play",
  "sandbox",
  "system",
] as const;

export const WORLD_ROOM_EMISSIONS_V1 = [
  "development-opt-in",
  "dynamic-module",
  "legacy-opt-in",
  "static",
] as const;

export const WORLD_ROOM_LIFECYCLES_V1 = ["active", "retired"] as const;
export const WORLD_ROOM_VISIBILITIES_V1 = ["public", "staff"] as const;
export const WORLD_OVERLAY_POLICIES_V1 = ["frozen", "merge", "regenerate"] as const;

export const WORLD_TOPOLOGY_MODES_V1 = [
  "egress-only",
  "isolated",
  "member",
  "router",
  "terminal",
] as const;

export const WORLD_RETURN_POLICIES_V1 = [
  "any-component-entry",
  "none",
  "same-entry",
] as const;

export type WorldProfileIdV1 = (typeof WORLD_PROFILE_IDS_V1)[number];
export type WorldRoomRoleV1 = (typeof WORLD_ROOM_ROLES_V1)[number];
export type WorldRoomEmissionV1 = (typeof WORLD_ROOM_EMISSIONS_V1)[number];
export type WorldRoomLifecycleV1 = (typeof WORLD_ROOM_LIFECYCLES_V1)[number];
export type WorldRoomVisibilityV1 = (typeof WORLD_ROOM_VISIBILITIES_V1)[number];
export type WorldOverlayPolicyV1 = (typeof WORLD_OVERLAY_POLICIES_V1)[number];
export type WorldTopologyModeV1 = (typeof WORLD_TOPOLOGY_MODES_V1)[number];
export type WorldReturnPolicyV1 = (typeof WORLD_RETURN_POLICIES_V1)[number];

/** One selectable publication/build profile in the shadow world catalog. */
export interface WorldProfileSpecV1 {
  id: WorldProfileIdV1;
  name: string;
  audience: WorldRoomVisibilityV1;
  primaryEntryRoomId: string | null;
}

/** Registry grouping intent; this is deliberately not a topology component. */
export interface WorldHubSpecV1 {
  id: string;
  name: string;
  description: string;
  visibility: WorldRoomVisibilityV1;
  sortOrder: number;
}

/** Physical-navigation component with an explicit, non-registry entry authority. */
export interface WorldTopologyComponentV1 {
  id: string;
  name: string;
  entryRoomId: string;
}

export interface WorldRoomRegistryIntentV1 {
  hubId: string | null;
  visibility: WorldRoomVisibilityV1;
  isEntry: boolean;
  isListed: boolean;
  editorVisible: boolean;
  overlayPolicy: WorldOverlayPolicyV1;
  sortOrder: number;
}

export interface WorldRoomTopologyIntentV1 {
  componentId: string | null;
  mode: WorldTopologyModeV1;
  returnPolicy: WorldReturnPolicyV1;
  allowedTargetComponents: string[];
}

/** One authored or externally supplied room in the shadow catalog. */
export interface WorldRoomSpecV1 {
  id: string;
  path: `maps/${string}.wam`;
  name: string;
  description: string;
  role: WorldRoomRoleV1;
  profiles: WorldProfileIdV1[];
  emission: WorldRoomEmissionV1;
  lifecycle: WorldRoomLifecycleV1;
  /**
   * Narrow compiler source authority for durable plot classification. Release
   * preparation binds its projection into the archive and requires matching WAM
   * metadata; only that digest-bound manifest plus exact live-byte parity may
   * drive reconciliation. This field never authorizes registry access.
   */
  plotType?: PlotTypeV1;
  registry: WorldRoomRegistryIntentV1;
  topology: WorldRoomTopologyIntentV1;
}

/**
 * Closed, shadow-only room inventory and topology contract.
 *
 * This type does not replace the current DB registry, select build inputs, or
 * authorize publication. Those migrations require separate parity gates.
 */
export interface WorldSpecV1 {
  schemaVersion: "world-spec@1";
  id: string;
  name: string;
  profiles: WorldProfileSpecV1[];
  hubs: WorldHubSpecV1[];
  components: WorldTopologyComponentV1[];
  rooms: WorldRoomSpecV1[];
}

export class WorldSpecValidationError extends TypeError {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid WorldSpecV1 at ${path}: ${message}`);
    this.name = "WorldSpecValidationError";
    this.path = path;
  }
}

const STABLE_ID_RE = /^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/;
const CONTROL_CHARACTERS_RE = /[\u0000-\u001f\u007f]/u;
const MAX_COLLECTION_ENTRIES = 10_000;

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function assertUnicodeScalars(value: string, path: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) {
        throw new WorldSpecValidationError(path, "must not contain an unpaired high surrogate");
      }
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new WorldSpecValidationError(path, "must not contain an unpaired low surrogate");
    }
  }
}

function assertText(
  value: unknown,
  path: string,
  minimumBytes: number,
  maximumBytes: number,
): asserts value is string {
  if (typeof value !== "string") {
    throw new WorldSpecValidationError(path, "must be a string");
  }
  assertUnicodeScalars(value, path);
  if (value !== value.normalize("NFC")) {
    throw new WorldSpecValidationError(path, "must already be Unicode NFC");
  }
  const byteLength = Buffer.byteLength(value, "utf8");
  if (byteLength < minimumBytes || byteLength > maximumBytes) {
    throw new WorldSpecValidationError(
      path,
      `must contain ${minimumBytes}..${maximumBytes} UTF-8 bytes`,
    );
  }
}

function assertStableId(value: unknown, path: string): asserts value is string {
  assertText(value, path, 1, 160);
  if (!STABLE_ID_RE.test(value) || value.includes("//") || value.split("/").includes("..")) {
    throw new WorldSpecValidationError(path, "must be a canonical stable ID");
  }
}

function assertWamPath(value: unknown, path: string): asserts value is `maps/${string}.wam` {
  assertText(value, path, 1, 512);
  const segments = value.split("/");
  const relativeWam = value.slice("maps/".length);
  const basename = segments.at(-1) ?? "";
  const roomBasename = basename.slice(0, -".wam".length);
  const distPath = relativeWam.slice(0, -".wam".length);
  const posixRoot = "/map-dist";
  const winRoot = "C:\\map-dist";
  const posixResolved = posix.resolve(posixRoot, distPath);
  const winResolved = win32.resolve(winRoot, distPath);
  if (
    value !== value.trim() ||
    !value.startsWith("maps/") ||
    !value.endsWith(".wam") ||
    CONTROL_CHARACTERS_RE.test(value) ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("%") ||
    posix.isAbsolute(relativeWam) ||
    win32.isAbsolute(relativeWam) ||
    roomBasename === "" ||
    roomBasename === "." ||
    roomBasename === ".." ||
    (segments[1]?.includes(":") ?? false) ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
    !posixResolved.startsWith(`${posixRoot}/`) ||
    !winResolved.toLowerCase().startsWith(`${winRoot.toLowerCase()}\\`)
  ) {
    throw new WorldSpecValidationError(path, 'must have the form "maps/<path>.wam"');
  }
}

function assertDisplayName(value: unknown, path: string): asserts value is string {
  assertText(value, path, 1, 200);
  if (value !== value.trim() || CONTROL_CHARACTERS_RE.test(value)) {
    throw new WorldSpecValidationError(
      path,
      "must be trimmed and contain no control characters",
    );
  }
}

function assertBoolean(value: unknown, path: string): asserts value is boolean {
  if (typeof value !== "boolean") {
    throw new WorldSpecValidationError(path, "must be a boolean");
  }
}

function assertSortOrder(value: unknown, path: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new WorldSpecValidationError(path, "must be a non-negative safe integer");
  }
}

function assertLiteral<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): asserts value is T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new WorldSpecValidationError(path, `must be one of ${allowed.join(", ")}`);
  }
}

function assertNullableStableId(value: unknown, path: string): asserts value is string | null {
  if (value !== null) assertStableId(value, path);
}

function assertPlainObject(
  value: unknown,
  path: string,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new WorldSpecValidationError(path, "must be a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new WorldSpecValidationError(path, "must have Object.prototype or a null prototype");
  }

  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new WorldSpecValidationError(path, "symbol members are not allowed");
    }
    if (!allowed.has(key)) {
      throw new WorldSpecValidationError(`${path}.${key}`, "is an unknown member");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new WorldSpecValidationError(`${path}.${key}`, "must be an enumerable data property");
    }
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(value, key)) {
      throw new WorldSpecValidationError(`${path}.${key}`, "is required");
    }
  }
}

function denseArray(value: unknown, path: string, requireNonEmpty = false): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new WorldSpecValidationError(path, "must be a plain array");
  }
  if (value.length > MAX_COLLECTION_ENTRIES) {
    throw new WorldSpecValidationError(
      path,
      `cannot contain more than ${MAX_COLLECTION_ENTRIES} entries`,
    );
  }
  if (requireNonEmpty && value.length === 0) {
    throw new WorldSpecValidationError(path, "must not be empty");
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new WorldSpecValidationError(`${path}[${index}]`, "sparse entries are not allowed");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new WorldSpecValidationError(
        `${path}[${index}]`,
        "must be an enumerable data property",
      );
    }
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new WorldSpecValidationError(path, "symbol members are not allowed");
    }
    if (key !== "length" && !/^(0|[1-9][0-9]*)$/.test(key)) {
      throw new WorldSpecValidationError(`${path}.${key}`, "is an unknown array member");
    }
  }
  return value;
}

function assertSortedUniqueStrings<T extends string>(
  values: unknown,
  path: string,
  validate: (value: unknown, itemPath: string) => asserts value is T,
  requireNonEmpty = false,
): asserts values is T[] {
  const entries = denseArray(values, path, requireNonEmpty);
  let previous: string | undefined;
  for (let index = 0; index < entries.length; index += 1) {
    const itemPath = `${path}[${index}]`;
    const entry = entries[index];
    validate(entry, itemPath);
    if (previous !== undefined && compareUtf8(previous, entry) >= 0) {
      throw new WorldSpecValidationError(
        path,
        "must be unique and sorted by unsigned UTF-8 bytes",
      );
    }
    previous = entry;
  }
}

function assertSortedUniqueIds<T extends { id: string }>(values: readonly T[], path: string): void {
  for (let index = 1; index < values.length; index += 1) {
    if (compareUtf8(values[index - 1]!.id, values[index]!.id) >= 0) {
      throw new WorldSpecValidationError(
        path,
        "IDs must be unique and sorted by unsigned UTF-8 bytes",
      );
    }
  }
}

function parseProfile(value: unknown, path: string): WorldProfileSpecV1 {
  assertPlainObject(value, path, ["id", "name", "audience", "primaryEntryRoomId"]);
  assertLiteral(value.id, WORLD_PROFILE_IDS_V1, `${path}.id`);
  assertDisplayName(value.name, `${path}.name`);
  assertLiteral(value.audience, WORLD_ROOM_VISIBILITIES_V1, `${path}.audience`);
  assertNullableStableId(value.primaryEntryRoomId, `${path}.primaryEntryRoomId`);
  return value as unknown as WorldProfileSpecV1;
}

function parseHub(value: unknown, path: string): WorldHubSpecV1 {
  assertPlainObject(value, path, [
    "id",
    "name",
    "description",
    "visibility",
    "sortOrder",
  ]);
  assertStableId(value.id, `${path}.id`);
  assertDisplayName(value.name, `${path}.name`);
  assertText(value.description, `${path}.description`, 0, 4_000);
  assertLiteral(value.visibility, WORLD_ROOM_VISIBILITIES_V1, `${path}.visibility`);
  assertSortOrder(value.sortOrder, `${path}.sortOrder`);
  return value as unknown as WorldHubSpecV1;
}

function parseComponent(value: unknown, path: string): WorldTopologyComponentV1 {
  assertPlainObject(value, path, ["id", "name", "entryRoomId"]);
  assertStableId(value.id, `${path}.id`);
  assertDisplayName(value.name, `${path}.name`);
  assertStableId(value.entryRoomId, `${path}.entryRoomId`);
  return value as unknown as WorldTopologyComponentV1;
}

function parseRegistry(value: unknown, path: string): WorldRoomRegistryIntentV1 {
  assertPlainObject(value, path, [
    "hubId",
    "visibility",
    "isEntry",
    "isListed",
    "editorVisible",
    "overlayPolicy",
    "sortOrder",
  ]);
  assertNullableStableId(value.hubId, `${path}.hubId`);
  assertLiteral(value.visibility, WORLD_ROOM_VISIBILITIES_V1, `${path}.visibility`);
  assertBoolean(value.isEntry, `${path}.isEntry`);
  assertBoolean(value.isListed, `${path}.isListed`);
  assertBoolean(value.editorVisible, `${path}.editorVisible`);
  assertLiteral(value.overlayPolicy, WORLD_OVERLAY_POLICIES_V1, `${path}.overlayPolicy`);
  assertSortOrder(value.sortOrder, `${path}.sortOrder`);
  return value as unknown as WorldRoomRegistryIntentV1;
}

function parseTopology(value: unknown, path: string): WorldRoomTopologyIntentV1 {
  assertPlainObject(value, path, [
    "componentId",
    "mode",
    "returnPolicy",
    "allowedTargetComponents",
  ]);
  assertNullableStableId(value.componentId, `${path}.componentId`);
  assertLiteral(value.mode, WORLD_TOPOLOGY_MODES_V1, `${path}.mode`);
  assertLiteral(value.returnPolicy, WORLD_RETURN_POLICIES_V1, `${path}.returnPolicy`);
  assertSortedUniqueStrings(
    value.allowedTargetComponents,
    `${path}.allowedTargetComponents`,
    assertStableId,
  );

  if (value.mode === "isolated") {
    if (value.componentId !== null) {
      throw new WorldSpecValidationError(
        `${path}.componentId`,
        "must be null for an isolated room",
      );
    }
    if (value.returnPolicy !== "none" || value.allowedTargetComponents.length !== 0) {
      throw new WorldSpecValidationError(
        path,
        "isolated rooms require returnPolicy none and no allowed target components",
      );
    }
  }
  if (value.mode === "terminal") {
    if (value.returnPolicy !== "none" || value.allowedTargetComponents.length !== 0) {
      throw new WorldSpecValidationError(
        path,
        "terminal rooms require returnPolicy none and no allowed target components",
      );
    }
  }
  if ((value.mode === "member" || value.mode === "router") && value.componentId === null) {
    throw new WorldSpecValidationError(
      `${path}.componentId`,
      `${value.mode} rooms require a component`,
    );
  }
  if (
    (value.mode === "member" || value.mode === "router" || value.mode === "egress-only") &&
    value.returnPolicy === "none"
  ) {
    throw new WorldSpecValidationError(
      `${path}.returnPolicy`,
      `${value.mode} rooms require a return policy`,
    );
  }
  if (
    (value.mode === "router" || value.mode === "egress-only") &&
    value.allowedTargetComponents.length === 0
  ) {
    throw new WorldSpecValidationError(
      `${path}.allowedTargetComponents`,
      `${value.mode} rooms require at least one allowed target component`,
    );
  }
  if (value.returnPolicy === "same-entry" && value.componentId === null) {
    throw new WorldSpecValidationError(
      `${path}.returnPolicy`,
      "same-entry requires a component",
    );
  }
  if (value.componentId !== null && value.allowedTargetComponents.includes(value.componentId)) {
    throw new WorldSpecValidationError(
      `${path}.allowedTargetComponents`,
      "must not include the room's own component",
    );
  }
  return value as unknown as WorldRoomTopologyIntentV1;
}

function parseRoom(value: unknown, path: string): WorldRoomSpecV1 {
  assertPlainObject(value, path, [
    "id",
    "path",
    "name",
    "description",
    "role",
    "profiles",
    "emission",
    "lifecycle",
    "registry",
    "topology",
  ], ["plotType"]);
  assertStableId(value.id, `${path}.id`);
  assertWamPath(value.path, `${path}.path`);
  assertDisplayName(value.name, `${path}.name`);
  assertText(value.description, `${path}.description`, 0, 4_000);
  assertLiteral(value.role, WORLD_ROOM_ROLES_V1, `${path}.role`);
  assertSortedUniqueStrings(
    value.profiles,
    `${path}.profiles`,
    (entry, entryPath): asserts entry is WorldProfileIdV1 =>
      assertLiteral(entry, WORLD_PROFILE_IDS_V1, entryPath),
    true,
  );
  assertLiteral(value.emission, WORLD_ROOM_EMISSIONS_V1, `${path}.emission`);
  assertLiteral(value.lifecycle, WORLD_ROOM_LIFECYCLES_V1, `${path}.lifecycle`);
  if (value.plotType !== undefined) {
    assertLiteral(value.plotType, PLOT_TYPES_V1, `${path}.plotType`);
  }
  parseRegistry(value.registry, `${path}.registry`);
  parseTopology(value.topology, `${path}.topology`);

  if (value.emission === "dynamic-module" && value.role !== "module") {
    throw new WorldSpecValidationError(
      `${path}.role`,
      "dynamic-module emission requires the module role",
    );
  }
  if (value.role === "module" && value.emission !== "dynamic-module") {
    throw new WorldSpecValidationError(
      `${path}.emission`,
      "module rooms require dynamic-module emission",
    );
  }
  if (value.emission === "legacy-opt-in" && value.role !== "legacy") {
    throw new WorldSpecValidationError(
      `${path}.role`,
      "legacy-opt-in emission requires the legacy role",
    );
  }
  if (value.role === "legacy" && value.emission !== "legacy-opt-in") {
    throw new WorldSpecValidationError(
      `${path}.emission`,
      "legacy rooms require legacy-opt-in emission",
    );
  }
  if (
    value.emission === "development-opt-in" &&
    !value.profiles.includes("development")
  ) {
    throw new WorldSpecValidationError(
      `${path}.profiles`,
      "development-opt-in emission requires the development profile",
    );
  }
  return value as unknown as WorldRoomSpecV1;
}

function indexedById<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

/** Assert the closed wire shape, canonical ordering, and all cross references. */
export function assertWorldSpecV1(value: unknown): asserts value is WorldSpecV1 {
  assertPlainObject(value, "$", [
    "schemaVersion",
    "id",
    "name",
    "profiles",
    "hubs",
    "components",
    "rooms",
  ]);
  if (value.schemaVersion !== "world-spec@1") {
    throw new WorldSpecValidationError("$.schemaVersion", "must be world-spec@1");
  }
  assertStableId(value.id, "$.id");
  assertDisplayName(value.name, "$.name");

  const profiles = denseArray(value.profiles, "$.profiles", true).map((entry, index) =>
    parseProfile(entry, `$.profiles[${index}]`),
  );
  const hubs = denseArray(value.hubs, "$.hubs").map((entry, index) =>
    parseHub(entry, `$.hubs[${index}]`),
  );
  const components = denseArray(value.components, "$.components").map((entry, index) =>
    parseComponent(entry, `$.components[${index}]`),
  );
  const rooms = denseArray(value.rooms, "$.rooms", true).map((entry, index) =>
    parseRoom(entry, `$.rooms[${index}]`),
  );
  assertSortedUniqueIds(profiles, "$.profiles");
  assertSortedUniqueIds(hubs, "$.hubs");
  assertSortedUniqueIds(components, "$.components");
  assertSortedUniqueIds(rooms, "$.rooms");

  const profileById = indexedById(profiles);
  const hubById = indexedById(hubs);
  const componentById = indexedById(components);
  const roomById = indexedById(rooms);
  const pathOwners = new Map<string, string>();

  for (const profile of profiles) {
    if (profile.primaryEntryRoomId === null) continue;
    const entry = roomById.get(profile.primaryEntryRoomId);
    if (!entry) {
      throw new WorldSpecValidationError(
        `$.profiles[${profiles.indexOf(profile)}].primaryEntryRoomId`,
        `references unknown room ${JSON.stringify(profile.primaryEntryRoomId)}`,
      );
    }
    if (!entry.profiles.includes(profile.id)) {
      throw new WorldSpecValidationError(
        `$.profiles[${profiles.indexOf(profile)}].primaryEntryRoomId`,
        `room ${JSON.stringify(entry.id)} is not eligible for profile ${JSON.stringify(profile.id)}`,
      );
    }
    if (entry.lifecycle !== "active") {
      throw new WorldSpecValidationError(
        `$.profiles[${profiles.indexOf(profile)}].primaryEntryRoomId`,
        `room ${JSON.stringify(entry.id)} is retired`,
      );
    }
  }

  for (let index = 0; index < components.length; index += 1) {
    const component = components[index]!;
    const entry = roomById.get(component.entryRoomId);
    if (!entry) {
      throw new WorldSpecValidationError(
        `$.components[${index}].entryRoomId`,
        `references unknown room ${JSON.stringify(component.entryRoomId)}`,
      );
    }
    if (entry.topology.componentId !== component.id) {
      throw new WorldSpecValidationError(
        `$.components[${index}].entryRoomId`,
        `room ${JSON.stringify(entry.id)} does not belong to component ${JSON.stringify(component.id)}`,
      );
    }
    if (entry.lifecycle !== "active") {
      throw new WorldSpecValidationError(
        `$.components[${index}].entryRoomId`,
        `room ${JSON.stringify(entry.id)} is retired`,
      );
    }
    if (entry.topology.mode === "isolated" || entry.topology.mode === "egress-only") {
      throw new WorldSpecValidationError(
        `$.components[${index}].entryRoomId`,
        `${entry.topology.mode} rooms cannot be component entries`,
      );
    }
  }

  for (let index = 0; index < rooms.length; index += 1) {
    const room = rooms[index]!;
    const previousOwner = pathOwners.get(room.path);
    if (previousOwner !== undefined) {
      throw new WorldSpecValidationError(
        `$.rooms[${index}].path`,
        `duplicates the path owned by room ${JSON.stringify(previousOwner)}`,
      );
    }
    pathOwners.set(room.path, room.id);

    for (let profileIndex = 0; profileIndex < room.profiles.length; profileIndex += 1) {
      const profileId = room.profiles[profileIndex]!;
      if (!profileById.has(profileId)) {
        throw new WorldSpecValidationError(
          `$.rooms[${index}].profiles[${profileIndex}]`,
          `references undeclared profile ${JSON.stringify(profileId)}`,
        );
      }
    }

    if (room.registry.hubId !== null && !hubById.has(room.registry.hubId)) {
      throw new WorldSpecValidationError(
        `$.rooms[${index}].registry.hubId`,
        `references unknown hub ${JSON.stringify(room.registry.hubId)}`,
      );
    }

    const component =
      room.topology.componentId === null
        ? undefined
        : componentById.get(room.topology.componentId);
    if (room.topology.componentId !== null && !component) {
      throw new WorldSpecValidationError(
        `$.rooms[${index}].topology.componentId`,
        `references unknown component ${JSON.stringify(room.topology.componentId)}`,
      );
    }
    if (component) {
      const entry = roomById.get(component.entryRoomId)!;
      for (const profileId of room.profiles) {
        if (!entry.profiles.includes(profileId)) {
          throw new WorldSpecValidationError(
            `$.rooms[${index}].profiles`,
            `component entry ${JSON.stringify(entry.id)} is not eligible for profile ${JSON.stringify(profileId)}`,
          );
        }
      }
    }

    for (
      let targetIndex = 0;
      targetIndex < room.topology.allowedTargetComponents.length;
      targetIndex += 1
    ) {
      const targetId = room.topology.allowedTargetComponents[targetIndex]!;
      const target = componentById.get(targetId);
      if (!target) {
        throw new WorldSpecValidationError(
          `$.rooms[${index}].topology.allowedTargetComponents[${targetIndex}]`,
          `references unknown component ${JSON.stringify(targetId)}`,
        );
      }
      const targetEntry = roomById.get(target.entryRoomId)!;
      if (targetEntry.lifecycle !== "active") {
        throw new WorldSpecValidationError(
          `$.rooms[${index}].topology.allowedTargetComponents[${targetIndex}]`,
          `target entry ${JSON.stringify(targetEntry.id)} is retired`,
        );
      }
      if (!room.profiles.some((profileId) => targetEntry.profiles.includes(profileId))) {
        throw new WorldSpecValidationError(
          `$.rooms[${index}].topology.allowedTargetComponents[${targetIndex}]`,
          `target entry ${JSON.stringify(targetEntry.id)} shares no publication profile`,
        );
      }
    }
  }
}

export function isWorldSpecV1(value: unknown): value is WorldSpecV1 {
  try {
    assertWorldSpecV1(value);
    return true;
  } catch {
    return false;
  }
}
