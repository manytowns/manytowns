/** A map that uses art which was taken away since, such as a sheet out of dropped-art. */
import {
  FLAT_ROOF_FAMILIES,
  ROOF_FAMILIES,
  ROOF_OWN,
  ROOF_SIDE_GABLE,
  WALL_VICTORIAN,
  type BuildingAddition,
  type BuildingRecord,
} from "../../packs/building-bands.ts";
import { gameGrounds, gameJoining, gameRoofs, gameTops, gameWalls } from "../game-props.ts";
import type { GroundPlan, MapPlan, PlanPiece } from "./map-plan.ts";
import { BARE } from "./overlays.ts";
import { PIECES } from "./pieces.ts";

/** The map without it, and how many things that took off. Without any, the very same map. */
export function withoutLostArt(plan: MapPlan): { plan: MapPlan; lost: number } {
  let lost = 0;
  const kept = <T>(all: readonly T[], isThere: (one: T) => boolean): readonly T[] => {
    const left = all.filter(isThere);
    lost += all.length - left.length;
    return left;
  };
  const pieces = (all: readonly PlanPiece[]) =>
    kept(all, ({ prefab }) => Object.hasOwn(PIECES, prefab));
  const joining = ({ legend, rows }: GroundPlan): { joining?: GroundPlan } => {
    const left = kept(
      Object.keys(legend),
      (letter) => letter === BARE || Object.hasOwn(gameJoining(), legend[letter]!),
    );
    const isGone = (letter: string) => letter !== BARE && !left.includes(letter);
    if (left.every((letter) => letter === BARE)) return {};
    return {
      joining: {
        legend: Object.fromEntries(left.map((letter) => [letter, legend[letter]!])),
        rows: rows.map((row) => [...row].map((one) => (isGone(one) ? BARE : one)).join("")),
      },
    };
  };
  // A building stays, in the engine's bricks and under one of its roofs.
  const standing = (whole: BuildingRecord): BuildingRecord => {
    const { parts } = whole;
    const next = parts?.map((part) => remade(part));
    const kept = !parts || next!.every((part, i) => part === parts[i]);
    return remade(kept ? whole : { ...whole, parts: next! });
  };
  const remade = <T extends BuildingRecord | BuildingAddition>(one: T): T => {
    // The engine's own have small letters.
    const isLost = ({ family }: { family: string }) =>
      /^[A-Z]/u.test(family) && !Object.hasOwn(gameWalls(), family);
    const isBlock = one.kind === "block";
    const roofLost = isBlock
      ? /^[A-Z]/u.test(one.roofFamily) && !Object.hasOwn(gameTops(), one.roofFamily)
      : one.roofRecipe === ROOF_OWN.id && !Object.hasOwn(gameRoofs(), one.roofFamily);
    if (!roofLost && !one.floors.some(isLost)) return one;
    lost += one.floors.filter(isLost).length + Number(roofLost);
    return {
      ...one,
      floors: one.floors.map((floor) =>
        isLost(floor) ? { ...floor, family: WALL_VICTORIAN.families[0]!.id } : floor,
      ),
      ...(roofLost && isBlock ? { roofFamily: FLAT_ROOF_FAMILIES[0].id } : {}),
      ...(roofLost && !isBlock
        ? {
            roofRecipe: ROOF_SIDE_GABLE.id,
            roofFamily: ROOF_FAMILIES[0]!.id,
          }
        : {}),
    };
  };
  const { joining: laid, ...rest } = plan;
  const next: MapPlan = {
    ...rest,
    pieces: pieces(plan.pieces),
    buildings: plan.buildings.map(standing),
    rooms: plan.rooms.map((room) => ({ ...room, pieces: pieces(room.pieces) })),
    ...(plan.pictures
      ? { pictures: kept(plan.pictures, ({ picture }) => Object.hasOwn(gameGrounds(), picture)) }
      : {}),
    ...(laid ? joining(laid) : {}),
  };
  return lost > 0 ? { plan: next, lost } : { plan, lost };
}
