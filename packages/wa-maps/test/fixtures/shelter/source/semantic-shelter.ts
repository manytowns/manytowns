import { lowerMapIrToTiled } from "../../../../src/lowering/room-builder-map-ir.ts";
import { shelterCompatibilityProfileV1 } from "./shelter-compatibility.ts";
import { shelterV3CandidateCompatibilityProfileV1 } from "./shelter-v3-candidate-compatibility.ts";
import { createCurrentShelterProductionRoomSpecV1 } from "./current-shelter-production.ts";
import { createShelterRoomSpecV1 } from "./current-shelter.ts";
import { materializeRoomSpecV1 } from "../../../../src/spec/materialize-room-spec.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "../../../../src/spec/rect-room-shell-prefab.ts";
import type { MapIRV1 } from "../../../../src/spec/map-ir.ts";
import type { TmjMap } from "../../../../src/tmj.ts";
import type { WamEntityCollection, WamFile } from "../../../../src/wam.ts";

type ShelterRoomSpecV1 = ReturnType<typeof createShelterRoomSpecV1>;
type ShelterProductionRoomSpecV1 = ReturnType<typeof createCurrentShelterProductionRoomSpecV1>;

/**
 * Retained semantic lowering of the original structural Shelter. Together with
 * buildShelter, this remains an independent compatibility oracle and rollback
 * source after the furnished production room enters build selection.
 */
export function buildSemanticShelter(options: {
  entityCollections: readonly WamEntityCollection[];
  roomSpec?: ShelterRoomSpecV1;
}): {
  roomSpec: ShelterRoomSpecV1;
  mapIr: MapIRV1;
  tmj: TmjMap;
  wam: WamFile;
} {
  const roomSpec = options.roomSpec ?? createShelterRoomSpecV1();
  const mapIr = materializeRoomSpecV1(
    roomSpec,
    new Map([[RECT_ROOM_SHELL_PREFAB_V1.id, RECT_ROOM_SHELL_PREFAB_V1]]),
  );
  const { tmj, wam } = lowerMapIrToTiled(mapIr, {
    profile: shelterCompatibilityProfileV1(),
    entityCollections: options.entityCollections,
  });
  return { roomSpec, mapIr, tmj, wam };
}

/**
 * Materialize and lower the owner-accepted furnished Shelter under its existing
 * canonical room identity. Any painter overlap blocks the production build.
 */
export function buildSemanticShelterProduction(options: {
  entityCollections: readonly WamEntityCollection[];
}): {
  roomSpec: ShelterProductionRoomSpecV1;
  mapIr: MapIRV1;
  tmj: TmjMap;
  wam: WamFile;
  stampOverlaps: string[];
} {
  const unknownOptionKeys = Object.keys(options).filter((key) => key !== "entityCollections");
  if (unknownOptionKeys.length > 0) {
    throw new TypeError(
      `Shelter production builder does not accept caller-supplied overrides: ${JSON.stringify(
        unknownOptionKeys.sort(),
      )}`,
    );
  }
  const roomSpec = createCurrentShelterProductionRoomSpecV1();
  const mapIr = materializeRoomSpecV1(
    roomSpec,
    new Map([[RECT_ROOM_SHELL_PREFAB_V1.id, RECT_ROOM_SHELL_PREFAB_V1]]),
  );
  const { tmj, wam, stampOverlaps } = lowerMapIrToTiled(mapIr, {
    profile: shelterV3CandidateCompatibilityProfileV1(),
    entityCollections: options.entityCollections,
  });
  if (stampOverlaps.length > 0) {
    throw new TypeError(
      `Shelter production room contains stamp overlaps: ${JSON.stringify(stampOverlaps)}`,
    );
  }
  return { roomSpec, mapIr, tmj, wam, stampOverlaps };
}
