import { IRONWORK, PACK_CITY_FRONTS, ROOFTOP } from "../../packs/city-fronts.ts";
import { PROPS } from "../../packs/prop-prefabs.ts";
import { PACK_RUINED_SHOPS, RUINED_SHOPS } from "../../packs/ruined-shops.ts";
import type { ProcessedPack } from "../../packs/types.ts";
import {
  CLEAN_CARS,
  OLD_WRECKS,
  PACK_CLEAN_CARS,
  WRECK_PACKS,
  WRECKS,
} from "../../packs/wrecks.ts";
import type { Prefab } from "../builder.ts";
import { withGameProps } from "../game-props.ts";
import { stretched } from "../stretch.ts";
import type { PlanPiece, PlanRect } from "./map-plan.ts";

/** Everything a plan can put down: the props, the engine's and the game's, and the wrecks, clean
 * cars, ruined shops, ironwork and rooftop pieces, which are art for whole maps only and cannot be
 * placed from inside the game. */
export const PIECES: Readonly<Record<string, Prefab>> = withGameProps({
  ...PROPS,
  ...OLD_WRECKS,
  ...WRECKS,
  ...RUINED_SHOPS,
  ...CLEAN_CARS,
  ...IRONWORK,
  ...ROOFTOP,
});

/** A thing as it stands on a map: at the size it was dragged out to, or as it was drawn. */
export function artOf(piece: Pick<PlanPiece, "prefab" | "w" | "h">): Prefab | undefined {
  const drawn = PIECES[piece.prefab];
  return drawn && stretched(drawn, piece);
}

/** The tiles a thing's picture covers. */
export function pieceBox(piece: Pick<PlanPiece, "prefab" | "x" | "y" | "w" | "h">): PlanRect {
  const { w, h } = artOf(piece) ?? { w: 1, h: 1 };
  return { x: piece.x, y: piece.y - h + 1, w, h };
}

/** The sheets for whole maps that these pieces are drawn from: a map carries only its own. */
export function mapOnlyPacksOf(pieces: readonly { prefab: string }[]): readonly ProcessedPack[] {
  const used = new Set(pieces.map(({ prefab }) => PIECES[prefab]?.pack));
  return [...WRECK_PACKS, PACK_RUINED_SHOPS, PACK_CLEAN_CARS, PACK_CITY_FRONTS].filter(({ pack }) =>
    used.has(pack.name),
  );
}
