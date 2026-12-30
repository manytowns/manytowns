/**
 * What makes people look as if they belong on the map: a soft shadow at their feet, as everything else
 * there has, and colors a little calmer than those they are drawn in. The parts of figures come in
 * brighter colors than the scenery.
 */
import { type Container, Sprite, Texture, type TextureSource } from "pixi.js";
import { hasWheels } from "../../../packages/api/src/chat/rp-moves";

/** How much of their color people keep on the map. */
const COLOR_KEPT = 0.8;
/** The LPC style's one shadow, which docs/art.md has as well. */
const SHADOW = "42 23 34";
const SHADOW_ALPHA = 120 / 255;
/** Half of it, in map pixels. */
const ACROSS = 16;
const DOWN = 6;
/** From here outward it fades. */
const SOFT_FROM = 0.6;
/** From the top of a picture of somebody to the middle of their shadow. */
const FEET = 60;
/** Two wheels stand further apart than two feet. */
const WHEELS_WIDER = 1.25;
/** Tells it from the picture of somebody (screen.ts looks for that). */
export const SHADOW_LABEL = "shadow";

const calmed = new WeakSet<TextureSource>();
/** Once for each sheet. Pages draw from the same picture, and keep its full colors. */
export function calm(source: TextureSource): void {
  if (calmed.has(source)) return;
  calmed.add(source);
  const { width, height, resource } = source;
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const context = canvas.getContext("2d");
  if (!context || !resource) return;
  context.drawImage(resource, 0, 0);
  context.globalCompositeOperation = "saturation";
  context.globalAlpha = 1 - COLOR_KEPT;
  context.fillStyle = "#808080";
  context.fillRect(0, 0, width, height);
  // That also filled what was empty.
  context.globalCompositeOperation = "destination-in";
  context.globalAlpha = 1;
  context.drawImage(resource, 0, 0);
  source.resource = canvas;
  source.update();
}

let drawing: Texture | undefined;
function shadowDrawing(): Texture {
  if (drawing) return drawing;
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width: 2 * ACROSS, height: 2 * DOWN });
  const context = canvas.getContext("2d")!;
  context.scale(1, DOWN / ACROSS);
  const fade = context.createRadialGradient(ACROSS, ACROSS, 0, ACROSS, ACROSS, ACROSS);
  fade.addColorStop(SOFT_FROM, `rgb(${SHADOW} / ${SHADOW_ALPHA})`);
  fade.addColorStop(1, `rgb(${SHADOW} / 0)`);
  context.fillStyle = fade;
  context.fillRect(0, 0, 2 * ACROSS, 2 * ACROSS);
  drawing = Texture.from(canvas);
  drawing.source.scaleMode = "linear";
  return drawing;
}

/** The shadow of whoever this is a picture of, to lie under it. */
export function shadowUnder(figure: Sprite, picture: string): Sprite {
  const shadow = new Sprite(shadowDrawing());
  shadow.label = SHADOW_LABEL;
  shadow.anchor.set(0.5);
  layShadow(shadow, figure, picture);
  return shadow;
}
/** Large and small people are drawn in a box of that size, and the shadow with them. */
function layShadow(shadow: Sprite, figure: Sprite, picture: string): void {
  const { anchor, texture } = figure;
  shadow.scale.x = hasWheels(picture) ? WHEELS_WIDER : 1;
  shadow.position.set(
    figure.x + (0.5 - anchor.x) * texture.frame.width,
    figure.y + FEET - anchor.y * texture.frame.height,
  );
}

/** The shadows of everybody in the room. They lie in people's own figures, and hide with them. */
export function roomShadows() {
  const shadows = new Map<string, Sprite>();
  function clear(id: string): void {
    const one = shadows.get(id);
    shadows.delete(id);
    if (one && !one.destroyed) one.destroy();
  }
  return {
    /** Every frame, for whoever stands or walks there. */
    lay(id: string, figure: Sprite, picture: string, isShown: boolean): void {
      let one = shadows.get(id);
      const parent: Container | null = figure.parent;
      if (one && (one.destroyed || one.parent !== parent)) {
        clear(id);
        one = undefined;
      }
      if (!one) {
        if (!parent || !isShown) return;
        one = shadowUnder(figure, picture);
        parent.addChildAt(one, 0);
        shadows.set(id, one);
      }
      one.visible = isShown;
      // Their look may have changed.
      if (isShown) layShadow(one, figure, picture);
    },
    clear,
    leave: (): void => [...shadows.keys()].forEach(clear),
  };
}
