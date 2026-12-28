import { createHash } from "node:crypto";
import type { PlotTypeV1 } from "./plot-classification-contract.ts";
import { WORLD_TILE_PX } from "./tile-size.ts";

/**
 * Writes a room file (.wam): who arrives where, the ways out, homes and shops, and what else an
 * area does. The ground is in the drawing beside it (tmj.ts). Every room is checked against
 * schemas/wam.schema.json before it leaves the build (validate.ts). That schema is ours, and closed:
 * it has the fields this file writes and the ones the map editor puts on a prop, and nothing else.
 */

export interface WamAreaProperty {
  id: string;
  type: string;
  [key: string]: unknown;
}

export interface WamArea {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  properties: WamAreaProperty[];
}

export interface WamFile {
  version: string;
  mapUrl: string;
  entities: Record<string, never>;
  areas: WamArea[];
  entityCollections: WamEntityCollection[];
  vendor?: WamVendor;
  metadata?: {
    name?: string;
    description?: string;
    copyright?: string;
    thumbnail?: string;
  };
}

export interface WamEntityCollection {
  url: string;
  type: "file";
}

export interface WamVendor {
  manytowns?: {
    voiceMode?: "default" | "roomSpatial";
    /** Digest-bound plot classification consumed only from a published WAM. */
    plotType?: PlotTypeV1;
  };
  [key: string]: unknown;
}

/** Deterministic UUIDv5-style id so repeated builds are byte-identical. */
export function deterministicUuid(name: string): string {
  const hash = createHash("sha1").update(`dystopia-online-wam:${name}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

type PropertySpec = (areaName: string, index: number) => WamAreaProperty;

export const SPATIAL_AUDIO_EXTENSION_SUBTYPE = "manytownsSpatialAudio";
/**
 * Presentation/group-control zones belong to staff in the in-game editor.
 * Compiler output must retain topology and integration areas, but must never
 * recreate these two property types after staff remove or reposition them.
 */
export const STAFF_OWNED_AREA_PROPERTY_TYPES = ["focusable", "silent"] as const;
const STAFF_OWNED_AREA_PROPERTY_TYPE_SET = new Set<string>(STAFF_OWNED_AREA_PROPERTY_TYPES);

export interface SpatialAudioOptions {
  volume?: number;
  loop?: boolean;
  nearRadius?: number;
  farRadius?: number;
  minGain?: number;
}

export interface SpatialAudioPointOptions extends SpatialAudioOptions {
  /** Optional explicit source point in WAM/world pixels; defaults to the area center. */
  source?: { x: number; y: number };
}

function withoutUndefined(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function makeProperty(type: string, fields: Record<string, unknown> = {}): PropertySpec {
  return (areaName, index) => ({
    id: deterministicUuid(`${areaName}/${type}/${index}`),
    type,
    ...fields,
  });
}

export const areaProps = {
  start: () => makeProperty("start"),
  exit: (url: string, areaName = "") => makeProperty("exit", { url, areaName }),
  /**
   * A claimable personal-building plot (the game `personalAreaPropertyData`). Unowned at
   * build time (`ownerId: null`); a player claims it by entering, after which the game
   * enforces owner-only edit inside — the per-area gate the map-storage fork relies
   * on. `dynamic` = any player may claim an empty plot; `static` = only `allowedTags`.
   * `letsIn`: who may come in until its owner says, when that isn't anybody.
   */
  personalArea: (
    accessClaimMode: "dynamic" | "static" = "dynamic",
    allowedTags: string[] = [],
    letsIn?: "keys" | "owner",
  ) =>
    makeProperty("personalAreaPropertyData", {
      accessClaimMode,
      allowedTags,
      ownerId: null,
      ...(letsIn ? { letsIn } : {}),
    }),
  jitsi: (roomName: string, extra: Record<string, unknown> = {}) =>
    makeProperty("jitsiRoomProperty", {
      roomName,
      jitsiRoomConfig: {},
      ...extra,
    }),
  openWebsite: (
    link: string,
    options: {
      trigger?: "onaction" | "onicon";
      triggerMessage?: string;
      width?: number;
      closable?: boolean;
      policy?: string;
      allowAPI?: boolean;
    } = {},
  ) => makeProperty("openWebsite", { link, closable: true, ...options }),
  speakerMegaphone: (name: string, chatEnabled = false) =>
    makeProperty("speakerMegaphone", { name, chatEnabled }),
  listenerMegaphone: (speakerZoneName: string, chatEnabled = false) =>
    makeProperty("listenerMegaphone", { speakerZoneName, chatEnabled }),
  spatialAudioPoint: (audioLink: string, options: SpatialAudioPointOptions = {}) =>
    makeProperty("extensionModule", {
      subtype: SPATIAL_AUDIO_EXTENSION_SUBTYPE,
      data: withoutUndefined({
        kind: "spatialAudio",
        mode: "point",
        audioLink,
        volume: options.volume,
        loop: options.loop,
        nearRadius: options.nearRadius,
        farRadius: options.farRadius,
        minGain: options.minGain,
        x: options.source?.x,
        y: options.source?.y,
      }),
    }),
  spatialAudioZone: (audioLink: string, options: SpatialAudioOptions = {}) =>
    makeProperty("extensionModule", {
      subtype: SPATIAL_AUDIO_EXTENSION_SUBTYPE,
      data: withoutUndefined({
        kind: "spatialAudio",
        mode: "zone",
        audioLink,
        volume: options.volume,
        loop: options.loop,
        nearRadius: options.nearRadius,
        farRadius: options.farRadius,
        minGain: options.minGain,
      }),
    }),
};

export interface AreaSpec {
  name: string;
  /** Tile coordinates; converted to pixels (x32) in the WAM. */
  tiles: { x: number; y: number; width: number; height: number };
  properties: PropertySpec[];
}

export function buildWam(options: {
  mapUrl: string;
  name: string;
  description?: string;
  copyright?: string;
  areas: AreaSpec[];
  tileSize?: number;
  /** Captured runtime authority; callers must never read environment state here. */
  entityCollections: readonly WamEntityCollection[];
  vendor?: WamVendor;
}): WamFile {
  const tileSize = options.tileSize ?? WORLD_TILE_PX;
  const areas = options.areas.map((area) => {
    const properties = area.properties.map((make, index) => make(area.name, index));
    const staffOwned = properties.find((property) =>
      STAFF_OWNED_AREA_PROPERTY_TYPE_SET.has(property.type),
    );
    if (staffOwned) {
      throw new TypeError(
        `compiler area "${area.name}" cannot emit staff-owned ${staffOwned.type} properties`,
      );
    }
    return {
      id: deterministicUuid(`area/${area.name}`),
      name: area.name,
      x: area.tiles.x * tileSize,
      y: area.tiles.y * tileSize,
      width: area.tiles.width * tileSize,
      height: area.tiles.height * tileSize,
      visible: true,
      properties,
    };
  });
  return {
    version: "1.0.0",
    mapUrl: options.mapUrl,
    entities: {},
    entityCollections: options.entityCollections.map((collection) => ({ ...collection })),
    areas,
    ...(options.vendor ? { vendor: options.vendor } : {}),
    metadata: {
      name: options.name,
      ...(options.description ? { description: options.description } : {}),
      ...(options.copyright ? { copyright: options.copyright } : {}),
    },
  };
}
