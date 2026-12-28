import { canonicalJsonString, compareUtf8 } from "./spec/canonical-json.ts";

export const PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH =
  "metadata/plot-classification.json";

export const PLOT_TYPES_V1 = ["home", "shop", "market"] as const;

export type PlotTypeV1 = (typeof PLOT_TYPES_V1)[number];

export function isPlotTypeV1(value: unknown): value is PlotTypeV1 {
  return PLOT_TYPES_V1.some((plotType) => plotType === value);
}

export interface PlotClassificationRoomV1 {
  path: `maps/${string}.wam`;
  plotType: PlotTypeV1;
}

/**
 * Independent compiler intent embedded in the immutable release archive.
 * Runtime WAM metadata must agree exactly; it does not define this authority.
 */
export interface PlotClassificationManifestV1 {
  schemaVersion: "plot-classification-manifest@1";
  rooms: PlotClassificationRoomV1[];
}

export interface PlotClassificationWamSnapshot {
  inventoryPaths: readonly string[];
  snapshotBytes: ReadonlyMap<string, Buffer>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(
  value: unknown,
  required: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const keys = Object.keys(value).sort(compareUtf8);
  const expected = [...required].sort(compareUtf8);
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new TypeError(`${label} has unexpected or missing fields`);
  }
  return value;
}

export function canonicalPlotClassificationRoomPath(
  value: unknown,
  label: string,
): `maps/${string}.wam` {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 512 ||
    value !== value.trim() ||
    !value.startsWith("maps/") ||
    !value.endsWith(".wam") ||
    value.includes("\\") ||
    value.includes("%") ||
    value.includes("?") ||
    value.includes("#") ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new TypeError(`${label} must be a canonical WAM path in maps`);
  }
  return value as `maps/${string}.wam`;
}

function classifiedRoomPath(value: unknown, label: string): `maps/${string}.wam` {
  const path = canonicalPlotClassificationRoomPath(value, label);
  if (path.startsWith("maps/sandbox/")) {
    throw new TypeError(`${label} must not classify a sandbox room`);
  }
  return path;
}

/** Validate the closed, bytewise-sorted manifest shape. */
export function validatePlotClassificationManifest(
  value: unknown,
): PlotClassificationManifestV1 {
  const root = exactKeys(value, ["schemaVersion", "rooms"], "plot classification manifest");
  if (root.schemaVersion !== "plot-classification-manifest@1") {
    throw new TypeError(
      "plot classification manifest schemaVersion must be plot-classification-manifest@1",
    );
  }
  if (!Array.isArray(root.rooms)) {
    throw new TypeError("plot classification manifest rooms must be an array");
  }
  const rooms = root.rooms.map((candidate, index): PlotClassificationRoomV1 => {
    const room = exactKeys(candidate, ["path", "plotType"], `plot classification room ${index}`);
    if (!isPlotTypeV1(room.plotType)) {
      throw new TypeError(`plot classification room ${index} has unsupported plotType`);
    }
    return {
      path: classifiedRoomPath(room.path, `plot classification room ${index} path`),
      plotType: room.plotType,
    };
  });
  for (let index = 1; index < rooms.length; index += 1) {
    if (compareUtf8(rooms[index - 1]!.path, rooms[index]!.path) >= 0) {
      throw new TypeError(
        "plot classification manifest room paths must be unique and bytewise sorted",
      );
    }
  }
  return { schemaVersion: "plot-classification-manifest@1", rooms };
}

export function renderPlotClassificationManifest(
  manifestValue: PlotClassificationManifestV1,
): Buffer {
  const manifest = validatePlotClassificationManifest(manifestValue);
  return Buffer.from(`${canonicalJsonString(manifest)}\n`, "utf8");
}

export function parsePlotClassificationManifestBytes(
  bytes: Uint8Array,
): PlotClassificationManifestV1 {
  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new TypeError(
      `plot classification manifest is not valid UTF-8 JSON: ${(error as Error).message}`,
    );
  }
  const manifest = validatePlotClassificationManifest(parsed);
  if (!renderPlotClassificationManifest(manifest).equals(Buffer.from(bytes))) {
    throw new TypeError("plot classification manifest bytes are not canonical");
  }
  return manifest;
}

/**
 * Parse only the compiler-owned WAM marker. Any malformed use of the Manytowns
 * namespace fails closed instead of being treated as an unclassified room.
 */
export function plotTypeFromWam(wamValue: unknown, roomPath: string): PlotTypeV1 | null {
  if (!isPlainObject(wamValue)) {
    throw new TypeError(`plot classification found a non-object WAM at ${roomPath}`);
  }
  const vendor = wamValue.vendor;
  if (vendor === undefined) return null;
  if (!isPlainObject(vendor)) {
    throw new TypeError(`plot classification found malformed vendor metadata in ${roomPath}`);
  }
  const manytowns = vendor.manytowns;
  if (manytowns === undefined) return null;
  if (!isPlainObject(manytowns)) {
    throw new TypeError(
      `plot classification found malformed vendor.manytowns metadata in ${roomPath}`,
    );
  }
  if (!Object.hasOwn(manytowns, "plotType")) return null;
  if (!isPlotTypeV1(manytowns.plotType)) {
    throw new TypeError(
      `plot classification found unsupported vendor.manytowns.plotType in ${roomPath}`,
    );
  }
  return manytowns.plotType;
}

/**
 * Where a map says what one of its plots is, and what it says. A map that holds plots of more
 * than one kind names each area under vendor.manytowns.plotTypes; elsewhere the room's own type
 * stands for all of them.
 */
export function plotTypeOfArea(
  wam: unknown,
  roomPath: string,
  areaName: string,
): { type: PlotTypeV1 | null; at: string } {
  const type = plotTypeFromWam(wam, roomPath);
  const room = "/vendor/manytowns";
  const named = (wam as { vendor?: { manytowns?: { plotTypes?: unknown } } }).vendor?.manytowns
    ?.plotTypes;
  if (isPlainObject(named) && Object.hasOwn(named, areaName)) {
    const own = named[areaName];
    if (!isPlotTypeV1(own)) {
      throw new TypeError(`plot classification found unsupported plotTypes in ${roomPath}`);
    }
    const step = areaName.replaceAll("~", "~0").replaceAll("/", "~1");
    return { type: own, at: `${room}/plotTypes/${step}` };
  }
  return { type, at: `${room}/plotType` };
}

/** Prove the complete exact WAM byte set agrees with independent intent. */
export function assertPlotClassificationParity(
  manifestValue: PlotClassificationManifestV1,
  snapshot: PlotClassificationWamSnapshot,
): void {
  const manifest = validatePlotClassificationManifest(manifestValue);
  const inventoryPaths = [...snapshot.inventoryPaths].sort(compareUtf8);
  if (
    inventoryPaths.length === 0 ||
    new Set(inventoryPaths).size !== inventoryPaths.length ||
    snapshot.snapshotBytes.size !== inventoryPaths.length ||
    [...snapshot.snapshotBytes.keys()].some((path) => !inventoryPaths.includes(path))
  ) {
    throw new TypeError("plot classification WAM inventory and exact byte set do not match");
  }

  const expectedByPath = new Map<string, PlotTypeV1>(
    manifest.rooms.map((room) => [room.path, room.plotType]),
  );
  for (const [index, roomPathValue] of inventoryPaths.entries()) {
    const roomPath = canonicalPlotClassificationRoomPath(
      roomPathValue,
      `plot classification WAM ${index}`,
    );
    const bytes = snapshot.snapshotBytes.get(roomPath);
    if (!bytes || bytes.byteLength === 0) {
      throw new TypeError(`plot classification WAM bytes are missing for ${roomPath}`);
    }
    let wam: unknown;
    try {
      wam = JSON.parse(bytes.toString("utf8")) as unknown;
    } catch (error) {
      throw new TypeError(
        `plot classification cannot parse WAM ${roomPath}: ${(error as Error).message}`,
      );
    }
    const observed = plotTypeFromWam(wam, roomPath);
    const expected = expectedByPath.get(roomPath);
    if (expected === undefined && observed !== null) {
      throw new TypeError(
        `plot classification found extra WAM marker ${observed} in ${roomPath}`,
      );
    }
    if (expected !== undefined && observed === null) {
      throw new TypeError(
        `plot classification is missing WAM marker ${expected} in ${roomPath}`,
      );
    }
    if (expected !== undefined && observed !== expected) {
      throw new TypeError(
        `plot classification WAM marker mismatch in ${roomPath}: expected ${expected}, found ${observed}`,
      );
    }
  }
  for (const room of manifest.rooms) {
    if (!snapshot.snapshotBytes.has(room.path)) {
      throw new TypeError(`plot classification archive is missing classified WAM ${room.path}`);
    }
  }
}
