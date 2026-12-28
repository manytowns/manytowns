import { PROPS } from "../../packs/prop-prefabs.ts";
import { PACK_RUINED_SHOPS, RUINED_SHOPS } from "../../packs/ruined-shops.ts";
import type { ProcessedPack } from "../../packs/types.ts";
import { OLD_WRECKS, WRECK_PACKS, WRECKS } from "../../packs/wrecks.ts";
import type { Prefab } from "../builder.ts";
import { withGameProps } from "../game-props.ts";

/** Everything a plan can put down: the props, the engine's and the game's, and the wrecks and ruined
 * shops, which are art for whole maps only and cannot be placed from inside the game. */
export const PIECES: Readonly<Record<string, Prefab>> = withGameProps({
  ...PROPS,
  ...OLD_WRECKS,
  ...WRECKS,
  ...RUINED_SHOPS,
});

/** The sheets of wrecks and ruined shops these pieces are drawn from: a map carries only its own. */
export function mapOnlyPacksOf(pieces: readonly { prefab: string }[]): readonly ProcessedPack[] {
  const used = new Set(pieces.map(({ prefab }) => PIECES[prefab]?.pack));
  return [...WRECK_PACKS, PACK_RUINED_SHOPS].filter(({ pack }) => used.has(pack.name));
}
