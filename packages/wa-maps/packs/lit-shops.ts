/** Each shop window with the lights on, and the dark one it is by day. */
import { BRICK_FRONTS } from "./brick-fronts.ts";
import { FRONT_PIECES } from "./brick-fronts.generated.ts";
import {
  SHOP_WINDOW,
  STOREFRONT_FAMILIES,
  STOREFRONT_ROWS,
  WALL_VICTORIAN,
  type BandRef,
} from "./building-bands.ts";
import { cityPiece, litShopWindow } from "./city-fronts.ts";

/** The widest window shopWindows makes. */
const WIDEST = 5;

export interface LitShopWindow {
  /** On the modern street's sheet. */
  lit: { x: number; y: number; w: number; h: number };
  dark: { pack: string; tileAt: (right: number, down: number) => BandRef };
}

const wide = STOREFRONT_FAMILIES.flatMap(({ id, topRow, dark = false }) =>
  Array.from({ length: WIDEST - 1 }, (_, i): LitShopWindow => {
    const w = i + 2;
    return {
      lit: cityPiece(litShopWindow(id, w, dark)),
      dark: {
        pack: WALL_VICTORIAN.pack,
        tileAt: (right, down) => {
          const part = right === 0 ? "left" : right === w - 1 ? "right" : "mid";
          const [col, row] = SHOP_WINDOW[part];
          return [col, row + topRow + down];
        },
      },
    };
  }),
);
const narrow = (["PANE_DARK", "PANE_PALE"] as const).map((name): LitShopWindow => {
  const { x, y } = FRONT_PIECES[name];
  return {
    lit: cityPiece(name),
    dark: { pack: BRICK_FRONTS, tileAt: (_right, down) => [x, y + down] },
  };
});

export const LIT_SHOP_WINDOWS: readonly LitShopWindow[] = [...wide, ...narrow];
if (LIT_SHOP_WINDOWS.some(({ lit }) => lit.h !== STOREFRONT_ROWS)) {
  throw new Error("a lit shop window is not as tall as its shopfront");
}
