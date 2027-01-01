import type { Container, Sprite } from "pixi.js";
import { headOver, sizeOf } from "../../../packages/api/src/chat/rp-moves";
import { lifts } from "./crowd";
import { type Box, framed, isInside, movedBy } from "./framing";
import { SHADOW_LABEL } from "./grounded";

/** Tall enough to read a face, small enough to see who is coming. */
const TILES_HIGH = 15;
const TILE = 32;
/** As long as the view takes to get somewhere. */
export const LOOK_MS = 700;
/** How often names look whether they lie on each other, and how much of the way they go in a frame. */
const CROWD_MS = 150;
const LIFT_EASE = 0.2;
const SHOWN_MS = 4000;
const PER_LETTER_MS = 60;
/** From the foot of somebody on a seat to over their head. */
const ON_SEAT_PX = 54;

export function zoomIn(inside: Container): () => void {
  world = inside;
  let view: any = inside;
  while (view && typeof view.setZoom !== "function") view = view.parent;
  if (!view) return () => {};
  camera = view;
  lookAsUsual();
  const fit = () => {
    if (!isMoved) view.setZoom(usualZoom(), true);
  };
  fit();
  addEventListener("resize", fit);
  return () => removeEventListener("resize", fit);
}

const usualZoom = () => Math.max(1, Math.round((innerHeight / (TILES_HIGH * TILE)) * 2) / 2);

interface Tag {
  at: Container;
  box: HTMLElement;
  name: HTMLElement;
  bubble: HTMLElement;
  timer?: number;
  /** Where its foot is on the screen without that, and how far up it goes to be read. */
  spot: { x: number; y: number };
  lift: number;
  body?: Sprite;
  /** The address of their picture, which says how large they are. */
  picture: string;
  /** The foot of their picture on a seat, away from where RPG-JS has them. */
  seat?: { x: number; y: number };
}

const tags = new Map<string, Tag>();
const layer = () => document.querySelector<HTMLElement>("#tags")!;
/** Where a spot of the map is on the screen, and how big a map pixel is there. */
let world: Container | undefined;
/** What RPG-JS moves over the map. */
let camera: any;
/** What the view shows whole, for as long as it does. */
let framing: Box | undefined;
/** How near the view comes to show that, once it is there. */
let aimed = 1;
/** Somebody moved the view themselves. It stays there, whatever the pages over the game do. */
let isMoved = false;
export const onScreen = (at: { x: number; y: number }) =>
  world && !world.destroyed
    ? {
        ...pick(world.toGlobal(at)),
        scale: world.toGlobal({ x: at.x + 1, y: at.y }).x - world.toGlobal(at).x,
      }
    : undefined;
/** The spot of the map under this one of the screen. */
export const onMap = (x: number, y: number) =>
  world && !world.destroyed ? pick(world.toLocal({ x, y })) : undefined;
/**
 * Turns the view to a spot of the map. Whoever it followed must be let go first. In a fight it stays
 * as near as it is, and the spot comes in the middle of what the pages leave `free`.
 */
export function lookAt(
  position: { x: number; y: number },
  isSmooth: boolean | undefined,
  free: () => Box,
): void {
  if (framing) return showWhole({ ...position, width: 0, height: 0 }, free(), isSmooth);
  isMoved = false;
  camera?.plugins.resume("clamp");
  if (isSmooth) camera?.animate({ position, time: LOOK_MS, ease: "easeInOutSine" });
  else camera?.moveCenter(position.x, position.y);
}
/** The view as it is when it follows somebody: as near as usual, and never past the map's edge. */
export function lookAsUsual(): void {
  framing = undefined;
  isMoved = false;
  if (!camera) return;
  camera.plugins.resume("clamp");
  if (camera.scale.x !== usualZoom()) camera.setZoom(usualZoom(), true);
}
/**
 * All of this part of the map, between the pages that lie over the game. Past the map's edge if it
 * must be, or a page would cover what is down there. A spot alone keeps how near the view is.
 */
export function showWhole(area: Box, free: Box, isSmooth?: boolean): void {
  if (!camera) return;
  framing = area;
  isMoved = false;
  const size = { width: camera.screenWidth, height: camera.screenHeight };
  const isSpot = area.width === 0;
  const { zoom, middle } = framed(area, free, size, isSpot ? camera.scale.x : usualZoom(), {
    width: camera.worldWidth,
    height: camera.worldHeight,
  });
  aimed = zoom;
  camera.plugins.pause("clamp");
  // Scripts that say nothing about it have always had it glide.
  if (isSmooth !== false) {
    camera.animate({ position: middle, scale: zoom, time: LOOK_MS, ease: "easeInOutSine" });
    return;
  }
  camera.plugins.remove("animate");
  camera.setZoom(zoom, true);
  camera.moveCenter(middle.x, middle.y);
}
/**
 * Moves the view this far over the map, at once and as near as it is. Whoever it followed must be let
 * go first.
 */
export function moveView(by: { x: number; y: number }, free: Box): void {
  if (!camera) return;
  // On its way somewhere it stops there, but not halfway to how near it was to come.
  if (camera.plugins.get("animate")) {
    camera.plugins.remove("animate");
    if (framing) camera.setZoom(aimed, true);
  }
  isMoved = true;
  camera.plugins.pause("clamp");
  const size = { width: camera.screenWidth, height: camera.screenHeight };
  const world = { width: camera.worldWidth, height: camera.worldHeight };
  const { x, y } = movedBy(camera.center, by, free, size, camera.scale.x, world);
  camera.moveCenter(x, y);
}
/** A page over the game grew or moved: turns the view again if that hid part of what it shows. */
export function showStill(free: Box): void {
  if (isMoved) return;
  const from = framing && onScreen(framing);
  if (!framing || !from) return;
  const { x, y, scale } = from;
  const { width, height } = framing;
  if (isInside({ x, y, width: width * scale, height: height * scale }, free)) return;
  showWhole(framing, free);
}
const pick = ({ x, y }: { x: number; y: number }) => ({ x, y });
const read = (value: any) => (typeof value === "function" ? value() : value);

/** A name and speech bubble that stay with somebody, drawn over the town so no roof hides them. */
export function follow(idOf: unknown, nameOf: unknown, at: Container): () => void {
  const id = String(read(idOf));
  const box = document.createElement("div");
  const bubble = document.createElement("p");
  const name = document.createElement("span");
  bubble.hidden = true;
  box.append(bubble, name);
  layer().append(box);
  parting ??= setInterval(partNames, CROWD_MS);
  const tag: Tag = { at, box, name, bubble, spot: { x: NaN, y: NaN }, lift: 0, picture: "" };
  // While a room loads, figures can be made again and again, and not each of them says goodbye.
  tags.get(id)?.box.remove();
  tags.set(id, tag);
  let shown = "";
  let [left, top] = [NaN, NaN];
  let lifted = 0;
  const takeAway = () => {
    box.remove();
    if (tags.get(id) === tag) tags.delete(id);
  };
  const place = () => {
    if (tags.get(id) !== tag) return;
    if (at.destroyed) return takeAway();
    // Only what changed: the browser lays the page out again for each of these.
    const called = read(nameOf) ?? "";
    if (called !== shown) name.textContent = shown = called;
    const { seat } = tag;
    const { x, y } =
      seat && world && !world.destroyed
        ? world.toGlobal({ x: seat.x, y: seat.y - ON_SEAT_PX - headOver(tag.picture, true) })
        : at.toGlobal({ x: 10, y: -40 - headOver(tag.picture) });
    tag.spot = { x, y };
    lifted += (tag.lift - lifted) * LIFT_EASE;
    const up = Math.round(y - lifted);
    // Not a transform: that would keep one person's bubble under the next one's name.
    if (Math.round(x) !== left) box.style.left = `${(left = Math.round(x))}px`;
    if (up !== top) box.style.top = `${(top = up)}px`;
    requestAnimationFrame(place);
  };
  place();
  return takeAway;
}

/** Names that lie on each other step apart. */
function partNames(): void {
  const names = new Map(
    [...tags].flatMap(([id, { box, name, spot }]) => {
      const width = box.hidden || Number.isNaN(spot.x) ? 0 : name.offsetWidth;
      if (width === 0) return [];
      const over = box.querySelector("small");
      const lines = over ? 2 : 1;
      return [[id, { ...spot, width: Math.max(width, over?.offsetWidth ?? 0), lines }] as const];
    }),
  );
  const up = lifts(names);
  for (const [id, tag] of tags) tag.lift = up.get(id) ?? 0;
}
let parting: ReturnType<typeof setInterval> | undefined;

/** An empty line takes the bubble away. */
export function showBubble(id: string, text: string, kind: "say" | "think", ms = 0): void {
  const tag = tags.get(id);
  if (!tag) return;
  clearTimeout(tag.timer);
  tag.bubble.classList.toggle("thought", kind === "think");
  if (!text) {
    tag.bubble.hidden = true;
    return;
  }
  tag.bubble.textContent = text;
  tag.bubble.hidden = false;
  tag.timer = window.setTimeout(
    () => {
      tag.bubble.hidden = true;
    },
    ms || SHOWN_MS + text.length * PER_LETTER_MS,
  );
}

/** It floats up from their head, beside whatever they are saying. */
export function showEmote(id: string, emote: string): void {
  const box = tags.get(id)?.box;
  if (!box) return;
  box.querySelector("b")?.remove();
  const node = document.createElement("b");
  node.textContent = emote;
  node.onanimationend = () => node.remove();
  box.prepend(node);
}

export function showTalking(id: string, isTalking: boolean): void {
  tags.get(id)?.name.classList.toggle("talking", isTalking);
}

/** What they are in the middle of, right over their name. */
export function showBusy(id: string, says = ""): void {
  const tag = tags.get(id);
  const shown = tag?.box.querySelector("small");
  if (!tag || (shown?.textContent ?? "") === says) return;
  shown?.remove();
  if (!says) return;
  const node = document.createElement("small");
  node.textContent = says;
  tag.name.before(node);
}

/** What somebody's camera sees, over their name. Their own is the other way round, as in a mirror. */
export function showCamera(id: string, video: MediaStreamTrack | undefined, isMine: boolean): void {
  const tag = tags.get(id);
  const shown = tag?.box.querySelector("video");
  if (!video) return shown?.remove();
  if (!tag || (shown?.srcObject as MediaStream | undefined)?.getTracks()[0] === video) return;
  shown?.remove();
  const node = document.createElement("video");
  Object.assign(node, { muted: true, playsInline: true, srcObject: new MediaStream([video]) });
  node.classList.toggle("mine", isMine);
  tag.name.before(node);
  void node.play().catch(() => {});
}

/** The cameras that can be seen now. Somebody hidden behind a shut door is not among them. */
export const camerasShown = () =>
  [...tags].flatMap(([id, { box, name }]) => {
    const video = box.hidden ? null : box.querySelector("video");
    if (!video) return [];
    return {
      id,
      name: name.textContent ?? "",
      film: video.srcObject as MediaStream,
      isMine: video.classList.contains("mine"),
      isTalking: name.classList.contains("talking"),
    };
  });

/** RPG-JS wraps each part of a figure. Theirs is the one round all of those. */
const wholeOf = ({ at }: Tag) => at.parent?.parent ?? undefined;

/** What RPG-JS draws of somebody: their picture, without their name. */
export function bodyOf(id: string): Sprite | undefined {
  const tag = tags.get(id);
  if (!tag || tag.at.destroyed) return undefined;
  if (tag.body && !tag.body.destroyed && tag.body.parent) return tag.body;
  const find = (from: Container): Sprite | undefined => {
    for (const child of from.children) {
      if (child.label === SHADOW_LABEL) continue;
      if (child !== tag.at && "texture" in child) return child as Sprite;
      const inside = find(child);
      if (inside) return inside;
    }
    return undefined;
  };
  const whole = wholeOf(tag);
  tag.body = whole && find(whole);
  return tag.body;
}

/** Their name goes right over their head, however high that is. */
export function sizeTag(id: string, picture: string): void {
  const tag = tags.get(id);
  if (tag) tag.picture = picture;
}

/** Their name and bubble go where they sit, or back over their figure. */
export function seatTag(id: string, seat?: { x: number; y: number }): void {
  const tag = tags.get(id);
  if (tag) tag.seat = seat;
}

/** Somebody behind a shut door, with their name and what they say. */
export function showPerson(id: string, isShown: boolean): void {
  const tag = tags.get(id);
  if (!tag || tag.at.destroyed || tag.box.hidden === !isShown) return;
  tag.box.hidden = !isShown;
  const whole = wholeOf(tag);
  if (whole) whole.visible = isShown;
}

/** How much of somebody shows whom others don't see. */
export const THIN = 0.5;
export function showThin(id: string, isThin: boolean): void {
  const tag = tags.get(id);
  const whole = tag && !tag.at.destroyed ? wholeOf(tag) : undefined;
  if (whole) whole.alpha = isThin ? THIN : 1;
}

/** The same visibility gate used by figure hit testing. */
export function isPersonShown(id: string): boolean {
  const tag = tags.get(id);
  return !!tag && !tag.at.destroyed && !tag.box.hidden;
}

/** Which other figure is at this spot of the screen, if any. The one in front wins. */
export function whoIsAt(x: number, y: number, me: string): string | undefined {
  let found: { id: string; feet: number; isNear: boolean } | undefined;
  for (const [id, { at, box, seat, picture }] of tags) {
    if (id === me || at.destroyed || box.hidden) continue;
    const isInSeat = seat && world && !world.destroyed;
    const within = (wide: number, over: number) => {
      const [top, feet] = isInSeat
        ? [
            world!.toGlobal({ x: seat.x - 20 * wide, y: seat.y - ON_SEAT_PX - over }),
            world!.toGlobal({ x: seat.x + 20 * wide, y: seat.y }),
          ]
        : [
            at.toGlobal({ x: 10 - 24 * wide, y: -44 - over }),
            at.toGlobal({ x: 10 + 24 * wide, y: 16 }),
          ];
      return x >= top.x && x <= feet.x && y >= top.y && y <= feet.y ? feet.y : undefined;
    };
    const { width } = sizeOf(picture);
    const over = headOver(picture, !!isInSeat);
    const on = within(width, over);
    // Somebody small is no harder to press, but not in the way of whoever is behind them.
    const feet = on ?? within(Math.max(1, width), Math.max(0, over));
    if (feet === undefined) continue;
    const isNear = on === undefined;
    if (!found || (isNear === found.isNear ? feet > found.feet : found.isNear)) {
      found = { id, feet, isNear };
    }
  }
  return found?.id;
}
