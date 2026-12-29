/** A map that uses art which was taken away since, such as a sheet out of dropped-art. */
import { gameGrounds, gameJoining } from "../game-props.ts";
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
  const { joining: laid, ...rest } = plan;
  const next: MapPlan = {
    ...rest,
    pieces: pieces(plan.pieces),
    rooms: plan.rooms.map((room) => ({ ...room, pieces: pieces(room.pieces) })),
    ...(plan.pictures
      ? { pictures: kept(plan.pictures, ({ picture }) => Object.hasOwn(gameGrounds(), picture)) }
      : {}),
    ...(laid ? joining(laid) : {}),
  };
  return lost > 0 ? { plan: next, lost } : { plan, lost };
}
