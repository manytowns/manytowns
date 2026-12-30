/**
 * What figures do in the town besides walk: they run and sit down, and their emotes come with a
 * gesture and a face.
 * Our server draws the frames on a sheet of its own (packages/api/src/chat/rp-moves.ts). They are
 * shown in the figure's own place, so the town's light and roofs fall on them like on the rest.
 */
import { Container, Rectangle, Sprite, Texture } from "pixi.js";
import {
  EMOTE_FACES,
  faceAt,
  type FaceName,
  FALLEN,
  FRAME,
  frameAt,
  GESTURES,
  hasWheels,
  buildOf,
  headAt,
  type MoveName,
  MOVES,
  movesOf,
  SEAT_OVER_FOOT,
  sizeOf,
  sheetHere,
} from "../../../packages/api/src/chat/rp-moves";
import type { Point } from "../world/room";
import { figureAt, type Seated } from "../world/seats";
import { isRunning, shiftedStride, stride, type Stride } from "../world/stride";
import { calm, roomShadows } from "./grounded";
import { bodyOf, seatTag, sizeTag, THIN } from "./screen";

/** On the ground, legs crossed. The one between them kneels. */
const SEATED = 0;
/** Rows of the sheet. */
const ROWS = { down: 0, left: 1, right: 2, up: 3 } as const;
const ON_CHAIR = 2;
/** From one picture of a run to the next. */
const RUN_MS = 60;
/** About as long as the emote stays over their head. */
const FACE_MS = 4000;

export interface Figure {
  id: string;
  picture: string;
  /** Row of the sheet. */
  facing: number;
  at: Point;
  sits: boolean;
  /** On this one, whatever place RPG-JS has them at. */
  seat?: Seated;
  /** Not behind a shut door, or in the dark. */
  isSeen: boolean;
  /** Bleeding out or dead. */
  isDown: boolean;
  /** Others in the room don't see them. */
  isThin: boolean;
}
interface Played {
  move: MoveName;
  frame: number;
}
/** A corner of the sheet, and where it goes from where they stand. */
interface Cell {
  x: number;
  y: number;
  right?: number;
  down?: number;
}
interface Drawing {
  sheet: Texture;
  /** What they do. None while they walk or stand, as RPG-JS draws them. */
  body: Cell | null;
  face: Cell | null;
}
interface Part {
  sprite: Sprite;
  shows: string;
}
interface Seen {
  layer: Container;
  body: Part;
  face: Part;
  /** What they are drawn in: a seat, or their own figure. */
  on: string;
}
/** The room, for whoever sits on something in it. */
interface Around {
  stand(one: Container): void;
  /** The same thing once more, to lay over whoever sits behind its back. */
  backOf(seat: Seated): Sprite[];
}

export function townMoves({
  me,
  send,
  around,
}: {
  me: () => string;
  send: (isSitting: boolean) => void;
  around: () => Around;
}) {
  const sheets = new Map<string, Texture>();
  const seen = new Map<string, Seen>();
  const shadows = roomShadows();
  const played = new Map<string, Played>();
  const places = new Map<string, Point>();
  const strides = new Map<string, Stride>();
  const faces = new Map<string, { face: FaceName; until: number }>();
  const seated = new Set<string>();
  let fighting: ReadonlySet<string> = new Set();
  let sat: Point | undefined;
  let changed = (_isSitting: boolean) => {};

  function sheetFor(picture: string): Texture | undefined {
    const url = movesOf(picture);
    const image = url && sheetHere(url);
    if (!image) return undefined;
    let texture = sheets.get(url);
    if (!texture) {
      texture = Texture.from(image);
      calm(texture.source);
      sheets.set(url, texture);
    }
    return texture;
  }

  function clear(id: string): void {
    const one = seen.get(id);
    if (!one) return;
    seen.delete(id);
    seatTag(id);
    if (!one.layer.destroyed) one.layer.destroy({ children: true });
  }

  /** Every frame: whoever lies, sits or gestures is drawn that way, unless they walk. */
  function look(figures: Figure[]): void {
    const time = performance.now();
    const now = new Set(figures.map(({ id }) => id));
    for (const id of places.keys()) {
      if (now.has(id)) continue;
      places.delete(id);
      played.delete(id);
      seated.delete(id);
      strides.delete(id);
      faces.delete(id);
      clear(id);
      shadows.clear(id);
    }
    for (const { id, picture, facing, at, sits, seat, isSeen, isDown, isThin } of figures) {
      const before = places.get(id);
      const isMoving = before !== undefined && (before.x !== at.x || before.y !== at.y);
      places.set(id, at);
      sizeTag(id, picture);
      const [pace] = stride(strides.get(id), at, time);
      strides.set(id, pace);
      if (isMoving) played.delete(id);
      if (id === me() && sat && Math.hypot(at.x - sat.x, at.y - sat.y) > 2) sit(false);
      const body = bodyOf(id);
      if (!body) {
        clear(id);
        shadows.clear(id);
        continue;
      }
      if (body.texture.source.width > 1) calm(body.texture.source);
      const isSeated = id === me() ? sat !== undefined : sits;
      if (isSeated || seat) seated.add(id);
      else seated.delete(id);
      // They lie there also while they crawl, or are dragged.
      const doing = isDown
        ? { move: "fall" as const, frame: FALLEN }
        : seat
          ? { move: "sit" as const, frame: ON_CHAIR }
          : isRunning(pace, time)
            ? { move: "run" as const, frame: Math.floor(time / RUN_MS) % MOVES.run.frames }
            : (played.get(id) ??
              (isSeated && !isMoving ? { move: "sit" as const, frame: SEATED } : null));
      const mood = faces.get(id);
      if (mood && mood.until < time) faces.delete(id);
      const face = mood && mood.until >= time ? mood.face : undefined;
      const sheet = doing || face ? sheetFor(picture) : undefined;
      const chair = isDown ? undefined : seat;
      const way = chair ? ROWS[chair.faces] : facing;
      const now = sheet && {
        sheet,
        body: doing && frameAt(doing.move, way, doing.frame),
        face: face ? faceOn(face, doing, way, body, picture) : null,
      };
      draw(id, body, picture, now, chair);
      body.renderable = !now?.body && !fighting.has(id);
      // On a seat the seat has one, and whoever lies there lies on theirs.
      shadows.lay(id, body, picture, !chair && !isDown && !fighting.has(id));
      const own = seen.get(id);
      if (!own) continue;
      own.layer.renderable = !fighting.has(id);
      // On a seat they are no part of their figure, which hides by itself.
      own.layer.visible = !chair || isSeen;
      own.layer.alpha = chair && isThin ? THIN : 1;
    }
  }

  /** Where on the sheet a face is, and where their head is now. Lying or running, none is seen. */
  function faceOn(
    face: FaceName,
    doing: Played | null,
    way: number,
    body: Sprite,
    picture: string,
  ): Cell | null {
    const wheels = hasWheels(picture);
    if (doing?.move === "fall" || doing?.move === "run") return null;
    // The picture in the middle is the one of them standing.
    const isStanding = !doing && !wheels && body.texture.frame.x === FRAME;
    const cell = faceAt(face, way, isStanding);
    const { legs } = buildOf(picture);
    const [right, down] = headAt(doing?.move ?? null, doing?.frame ?? 0, way, wheels, legs);
    return cell && { ...cell, right, down };
  }

  function draw(id: string, figure: Sprite, picture: string, now?: Drawing, seat?: Seated): void {
    let one = seen.get(id);
    const on = seat ? `${seat.column},${seat.row},${seat.faces},${picture}` : "";
    const isElsewhere = (it: Seen) =>
      it.on !== on || it.layer.destroyed || (!seat && it.layer.parent !== figure.parent);
    if (one && (!now || isElsewhere(one))) {
      clear(id);
      one = undefined;
    }
    if (!now) return;
    if (!one) {
      const layer = new Container();
      const [body, face] = [new Sprite(), new Sprite()];
      layer.addChild(body, face);
      if (seat) {
        const { x, y, depth } = figureAt(seat);
        body.anchor.set(0.5, 1);
        const { width, height } = sizeOf(picture);
        // From the seat, or small people would sink into it.
        body.position.set(x, y + SEAT_OVER_FOOT * (height - 1));
        for (const part of [body, face]) part.scale.set(width, height);
        layer.zIndex = depth;
        // A chair that was put down as a prop sorts itself in front of them.
        if (seat.isBehind) for (const part of around().backOf(seat)) layer.addChild(part);
        around().stand(layer);
        seatTag(id, { x, y });
      } else {
        // Where the picture of them standing is, in the size that has.
        body.anchor.copyFrom(figure.anchor);
        figure.parent!.addChild(layer);
      }
      face.anchor.copyFrom(body.anchor);
      one = { layer, body: { sprite: body, shows: "" }, face: { sprite: face, shows: "" }, on };
      seen.set(id, one);
    }
    // As soft or sharp as when they stand.
    now.sheet.source.scaleMode = figure.texture.source.scaleMode;
    show(one.body, now.sheet, now.body);
    show(one.face, now.sheet, now.face);
    const { sprite } = one.body;
    const { right = 0, down = 0 } = now.face ?? {};
    one.face.sprite.position.set(
      sprite.x + right * sprite.scale.x,
      sprite.y + down * sprite.scale.y,
    );
  }

  function show(part: Part, sheet: Texture, cell: Cell | null): void {
    // A sheet from before the last update ends sooner.
    const isThere = cell && cell.y + FRAME <= sheet.height;
    const shows = isThere ? `${sheet.uid}:${cell.x}:${cell.y}` : "";
    part.sprite.visible = shows !== "";
    if (shows === part.shows || !isThere) return;
    part.shows = shows;
    part.sprite.texture = new Texture({
      source: sheet.source,
      frame: new Rectangle(cell.x, cell.y, FRAME, FRAME),
    });
  }

  function sit(isSitting: boolean): void {
    const at = places.get(me());
    if (isSitting === (sat !== undefined) || (isSitting && !at)) return;
    sat = isSitting ? at : undefined;
    send(isSitting);
    changed(isSitting);
  }

  return {
    look,
    sit,
    /** They were put right by this much where they stand (settle.ts): no step of theirs. */
    shifted({ x, y }: Point): void {
      const at = places.get(me());
      if (at) places.set(me(), { x: at.x + x, y: at.y + y });
      if (sat) sat = { x: sat.x + x, y: sat.y + y };
      const pace = strides.get(me());
      if (pace) strides.set(me(), shiftedStride(pace, { x, y }));
    },
    isSitting: () => sat !== undefined,
    onSit(tell: typeof changed): void {
      changed = tell;
      tell(sat !== undefined);
    },
    /** Somebody sent an emote. Whoever sits stays seated, and only their face changes. */
    gesture(id: string, which: number): void {
      const face = EMOTE_FACES[which];
      if (face) faces.set(id, { face, until: performance.now() + FACE_MS });
      const [move, frames, times, ms] = GESTURES[which] ?? [];
      const isCalm = matchMedia("(prefers-reduced-motion:reduce)").matches;
      if (!move || seated.has(id) || isCalm) return;
      const all = Array.from({ length: times! }, () => frames!).flat();
      const step = (place: number, last?: Played) => {
        // Another one, or a walk, ended this one.
        if (last && played.get(id) !== last) return;
        const frame = all[place];
        if (frame === undefined) return void played.delete(id);
        const next = { move, frame };
        played.set(id, next);
        setTimeout(step, ms, place + 1, next);
      };
      step(0);
    },
    /** The fight's own screen draws these, so that they can swing and fall there. */
    fight(ids: Iterable<string>): void {
      fighting = new Set(ids);
    },
    isFight: () => fighting.size > 0,
    /** The fight's page draws them, or hides them. */
    isBoarded: (id: string) => fighting.has(id),
    leave(): void {
      for (const id of [...seen.keys()]) clear(id);
      shadows.leave();
      places.clear();
      played.clear();
      strides.clear();
      faces.clear();
      sat = undefined;
      changed(false);
    },
  };
}
