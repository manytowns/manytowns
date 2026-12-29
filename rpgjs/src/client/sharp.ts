/**
 * The town is drawn for each of the screen's own dots. Drawn smaller and stretched by the browser, it and
 * everybody in it look soft on phones and other fine screens.
 */

/** Finer than this nobody can see, and a phone would work for nothing. */
const FINEST = 3;

export const dotsPerPixel = (ratio: number): number =>
  Number.isFinite(ratio) ? Math.min(FINEST, Math.max(1, ratio)) : 1;

const here = () => dotsPerPixel(devicePixelRatio);

/** What RPG-JS starts Pixi with. */
export const sharpCanvas = () => ({ resolution: here(), autoDensity: true });

/** The page can be zoomed, or taken to another screen. */
export function staySharp({ renderer }: any): void {
  addEventListener("resize", () => {
    if (renderer.resolution === here()) return;
    const { width, height } = renderer.screen;
    renderer.resize(width, height, here());
  });
}
