import { Assets, Container, Graphics, Rectangle, Sprite, Texture } from "pixi.js";
import { MIDDLE_ABOVE_FEET } from "../world/room";
import type { RoomDark } from "./dark";
import type { Drawn } from "./draw";
import { calm, shadowUnder } from "./grounded";
import { onScreen } from "./screen";

/** Something a room's script puts on the map for this player only: nobody else's game is told. */
export interface Mark {
  id: string;
  /** Its middle on the ground, in map pixels. */
  x: number;
  y: number;
  /** One of LOOKS, or "person" with the sheet of a figure. */
  look: string;
  picture?: string;
  /** Not everybody sees it: somebody like that is see-through. */
  isSecret?: boolean;
  /** Written over it, for staff. */
  label?: string;
}

const RIGHT = 90;
/** The picture of each look in public/marks, and how far it is turned. */
const LOOKS: Record<string, [picture: string, turned: number]> = {
  paper: ["paper", 0],
  letter: ["letter", 0],
  note: ["note", 0],
  "tracks-up": ["tracks", 0],
  "tracks-right": ["tracks", RIGHT],
  "tracks-down": ["tracks", 2 * RIGHT],
  "tracks-left": ["tracks", -RIGHT],
  blood: ["blood", 0],
  sign: ["sign", 0],
  rubble: ["rubble", 0],
  medicine: ["medicine", 0],
};
/** These stand on the ground, and glow a little: they are there to be picked up. */
const TO_TAKE = new Set(["medicine"]);
const GLOW_MS = 1600;
const GLOW = 0xffd873;
/** These lie on top of whatever is there, so that one put down on a table can be found again. */
const ON_TOP = ["letter", "note"];
export const pictureOf = (look: string): string =>
  `/marks/${((Object.hasOwn(LOOKS, look) && LOOKS[look]) || LOOKS.paper!)[0]}.png`;
/** Where a figure stands still and looks at us, in the sheets the game draws people from. */
const FACING_US = new Rectangle(64, 0, 64, 64);
/** From the top of that to the soles. */
const SOLES = 60;
const SEE_THROUGH = 0.6;
const COMES_IN_MS = 900;

/** The picture for a mark, and how it lies or stands. */
async function spriteOf(
  { look, picture, x, y, isSecret }: Mark,
  { depthAt, liftAt }: Drawn,
): Promise<Container> {
  const isPerson = look === "person" && picture !== undefined;
  const [, turned] = (Object.hasOwn(LOOKS, look) && LOOKS[look]) || LOOKS.paper!;
  const sheet = await Assets.load<Texture>(
    isPerson ? { src: picture, parser: "texture" } : pictureOf(look),
  );
  sheet.source.scaleMode = "linear";
  const sprite = new Sprite(
    isPerson ? new Texture({ source: sheet.source, frame: FACING_US }) : sheet,
  );
  sprite.position.set(x, y);
  const lift = liftAt({ x, y });
  if (isPerson) {
    sprite.anchor.set(0.5, SOLES / FACING_US.height);
  } else {
    sprite.anchor.set(0.5);
    sprite.angle = turned;
    // It lies on the ground: whoever walks over it is in front of it.
    const lies = y - sprite.height / 2 + lift;
    sprite.zIndex = ON_TOP.includes(look) ? Math.max(lies, depthAt({ x, y }) + 0.5) : lies;
  }
  let whole: Container = sprite;
  if (isPerson) {
    calm(sheet.source);
    whole = new Container({ children: [shadowUnder(sprite, picture), sprite] });
    whole.zIndex = y + lift;
  }
  const full = isPerson && isSecret ? SEE_THROUGH : 1;
  const from = performance.now();
  whole.alpha = 0;
  whole.onRender = () => {
    const part = Math.min(1, (performance.now() - from) / COMES_IN_MS);
    whole.alpha = full * part;
    if (part === 1) whole.onRender = null;
  };
  if (!TO_TAKE.has(look)) return whole;
  sprite.position.set(0);
  const glow = new Graphics();
  for (const size of [30, 24, 18]) glow.circle(0, 0, size).fill({ color: GLOW, alpha: 0.22 });
  glow.onRender = () => {
    const part = 0.5 + 0.5 * Math.sin(((performance.now() - from) / GLOW_MS) * 2 * Math.PI);
    glow.scale.set(0.9 + 0.25 * part);
    glow.alpha = 0.6 + 0.4 * part;
  };
  const both = new Container({ children: [glow, sprite] });
  both.position.set(x, y);
  both.zIndex = y + SOLES / 2 + lift;
  return both;
}

interface Shown {
  mark: Mark;
  dark: RoomDark;
  sprite?: Container;
  label?: HTMLElement;
}

/** A figure is out of sight like anybody else in the dark. What lies there is, until it was lit once. */
const isInDark = ({ look, x, y }: Mark, dark: RoomDark): boolean =>
  look === "person" ? dark.hides({ x, y: y - MIDDLE_ABOVE_FEET }) : dark.covers({ x, y });

export function marksOn() {
  const shown = new Map<string, Shown>();
  const labels = document.getElementById("mark-names")!;

  function lift(id: string): void {
    const one = shown.get(id);
    shown.delete(id);
    if (one?.sprite && !one.sprite.destroyed) one.sprite.destroy();
    one?.label?.remove();
  }

  function lay(): void {
    requestAnimationFrame(lay);
    for (const { mark, dark, sprite, label } of shown.values()) {
      if (sprite && !sprite.destroyed) sprite.visible = !isInDark(mark, dark);
      if (!label) continue;
      const over = mark.look === "person" ? SOLES - 8 : 16;
      const at = onScreen({ x: mark.x, y: mark.y - over });
      if (at) label.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -100%)`;
    }
  }
  lay();

  return {
    async put({ drawn, dark }: { drawn: Drawn; dark: RoomDark }, mark: Mark): Promise<void> {
      lift(mark.id);
      const one: Shown = { mark, dark };
      shown.set(mark.id, one);
      if (mark.label) {
        one.label = document.createElement("div");
        one.label.textContent = mark.label;
        labels.append(one.label);
      }
      const sprite = await spriteOf(mark, drawn);
      // Taken away, or they left the room, while the picture was on its way.
      if (shown.get(mark.id) !== one) return sprite.destroy();
      one.sprite = sprite;
      sprite.visible = !isInDark(mark, dark);
      drawn.stand(sprite);
    },
    lift,
    clear: () => [...shown.keys()].forEach(lift),
  };
}
