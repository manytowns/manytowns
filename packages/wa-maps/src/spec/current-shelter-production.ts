import {
  createShelterV3ProductionCandidateRoomSpecV1,
  SHELTER_V3_CANDIDATE_ROOM_ID,
  SHELTER_V3_CANDIDATE_WAM_PATH,
} from "./current-shelter-v3-production-candidate.ts";
import { SHELTER_ROOM_ID, SHELTER_WAM_PATH } from "./current-shelter.ts";
import { parseRoomSpecV1, type RoomSpecV1 } from "./room-spec.ts";

export const SHELTER_PRODUCTION_DISPLAY_NAME = "Shelter" as const;
export const SHELTER_PRODUCTION_TMJ_DESCRIPTION =
  "A four-room survivor shelter with semantic furnishing and circulation." as const;
export const SHELTER_PRODUCTION_WAM_DESCRIPTION =
  "A four-room survivor shelter." as const;

const CANDIDATE_FRAME_ID = `room/${SHELTER_V3_CANDIDATE_ROOM_ID}`;
const PRODUCTION_FRAME_ID = `room/${SHELTER_ROOM_ID}`;

export interface ShelterProductionIdentityRewriteV1 {
  path: string;
  candidate: string;
  production: string;
}

/**
 * Complete identity-only leaf-diff authority between the owner-accepted v3
 * candidate and the canonical Shelter. No candidate geometry, art, material,
 * furnishing seed, topology identifier, or prefab-local frame is rewritten.
 */
export const SHELTER_PRODUCTION_IDENTITY_REWRITES_V1 = [
  {
    path: "id",
    candidate: SHELTER_V3_CANDIDATE_ROOM_ID,
    production: SHELTER_ROOM_ID,
  },
  {
    path: "wamPath",
    candidate: SHELTER_V3_CANDIDATE_WAM_PATH,
    production: SHELTER_WAM_PATH,
  },
  {
    path: "metadata.tmj.name",
    candidate: "Shelter v3 production candidate",
    production: SHELTER_PRODUCTION_DISPLAY_NAME,
  },
  {
    path: "metadata.tmj.description",
    candidate:
      "A review-only four-room survivor shelter with semantic furnishing and circulation.",
    production: SHELTER_PRODUCTION_TMJ_DESCRIPTION,
  },
  {
    path: "metadata.wam.name",
    candidate: "Shelter v3 production candidate",
    production: SHELTER_PRODUCTION_DISPLAY_NAME,
  },
  {
    path: "metadata.wam.description",
    candidate: "A review-only four-room survivor shelter.",
    production: SHELTER_PRODUCTION_WAM_DESCRIPTION,
  },
  {
    path: "frame.frameId",
    candidate: CANDIDATE_FRAME_ID,
    production: PRODUCTION_FRAME_ID,
  },
  {
    path: "starts[0].mask.frame.frameId",
    candidate: CANDIDATE_FRAME_ID,
    production: PRODUCTION_FRAME_ID,
  },
  {
    path: "circulationSpines[0].mask.frame.frameId",
    candidate: CANDIDATE_FRAME_ID,
    production: PRODUCTION_FRAME_ID,
  },
] as const satisfies readonly ShelterProductionIdentityRewriteV1[];

function rewriteExact(
  value: string,
  expected: string,
  replacement: string,
  path: string,
): string {
  if (value !== expected) {
    throw new TypeError(
      `Shelter production promotion expected ${path} to be ${JSON.stringify(
        expected,
      )}, received ${JSON.stringify(value)}`,
    );
  }
  return replacement;
}

function assertNoExactCandidateIdentity(
  value: unknown,
  forbidden: ReadonlySet<string>,
  path = "$",
): void {
  if (typeof value === "string") {
    if (forbidden.has(value)) {
      throw new TypeError(
        `Shelter production promotion left candidate identity at ${path}: ${JSON.stringify(
          value,
        )}`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertNoExactCandidateIdentity(item, forbidden, `${path}[${index}]`),
    );
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    assertNoExactCandidateIdentity(child, forbidden, `${path}.${key}`);
  }
}

/**
 * Adapt the accepted candidate to the existing production identity. Every
 * rewrite is guarded by its reviewed candidate value so candidate drift fails
 * closed instead of silently producing a partly promoted room.
 */
export function createCurrentShelterProductionRoomSpecDraftV1(): RoomSpecV1 {
  const spec = structuredClone(createShelterV3ProductionCandidateRoomSpecV1());

  spec.id = rewriteExact(
    spec.id,
    SHELTER_V3_CANDIDATE_ROOM_ID,
    SHELTER_ROOM_ID,
    "id",
  );
  spec.wamPath = rewriteExact(
    spec.wamPath,
    SHELTER_V3_CANDIDATE_WAM_PATH,
    SHELTER_WAM_PATH,
    "wamPath",
  ) as typeof SHELTER_WAM_PATH;
  spec.metadata.tmj.name = rewriteExact(
    spec.metadata.tmj.name,
    "Shelter v3 production candidate",
    SHELTER_PRODUCTION_DISPLAY_NAME,
    "metadata.tmj.name",
  );
  spec.metadata.tmj.description = rewriteExact(
    spec.metadata.tmj.description,
    "A review-only four-room survivor shelter with semantic furnishing and circulation.",
    SHELTER_PRODUCTION_TMJ_DESCRIPTION,
    "metadata.tmj.description",
  );
  spec.metadata.wam.name = rewriteExact(
    spec.metadata.wam.name,
    "Shelter v3 production candidate",
    SHELTER_PRODUCTION_DISPLAY_NAME,
    "metadata.wam.name",
  );
  spec.metadata.wam.description = rewriteExact(
    spec.metadata.wam.description,
    "A review-only four-room survivor shelter.",
    SHELTER_PRODUCTION_WAM_DESCRIPTION,
    "metadata.wam.description",
  );
  spec.frame.frameId = rewriteExact(
    spec.frame.frameId,
    CANDIDATE_FRAME_ID,
    PRODUCTION_FRAME_ID,
    "frame.frameId",
  );
  spec.starts[0]!.mask.frame.frameId = rewriteExact(
    spec.starts[0]!.mask.frame.frameId,
    CANDIDATE_FRAME_ID,
    PRODUCTION_FRAME_ID,
    "starts[0].mask.frame.frameId",
  );
  spec.circulationSpines[0]!.mask.frame.frameId = rewriteExact(
    spec.circulationSpines[0]!.mask.frame.frameId,
    CANDIDATE_FRAME_ID,
    PRODUCTION_FRAME_ID,
    "circulationSpines[0].mask.frame.frameId",
  );

  assertNoExactCandidateIdentity(
    spec,
    new Set(SHELTER_PRODUCTION_IDENTITY_REWRITES_V1.map(({ candidate }) => candidate)),
  );
  return spec;
}

export function createCurrentShelterProductionRoomSpecV1(): RoomSpecV1 {
  return parseRoomSpecV1(createCurrentShelterProductionRoomSpecDraftV1());
}
