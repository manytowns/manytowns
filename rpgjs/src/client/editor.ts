/**
 * Placing, moving and removing props while standing in the room: staff anywhere in it, a player
 * inside their own home. Our own server decides who may put what where and writes it into the
 * room's file (packages/api/src/room-props.ts). This is only the screen for it.
 */
import { type Box, type Point, type Prop, TILE, type Wam } from "../world/room";
import {
  fitsIn,
  has,
  homesOf,
  isRug,
  inHome,
  isSolid,
  nudged,
  onTop,
  pressedProp,
  spotFor,
  standsIn,
} from "../world/props";
import type { Placed, PropBook } from "./draw";
import { outBy } from "./framing";
import { onMap, onScreen } from "./screen";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** A press this near the one before means the same spot, and asks for what is beneath. */
const SAME_SPOT_PX = 12;
/** A finger that goes further than this drags. */
const DRAG_PX = 10;
/** As large as a finger needs it, however small the thing is. */
const FINGER_PX = 48;
/** What was just moved with the arrows isn't left right at the edge. */
const EDGE_PX = 12;
/** The second press of two quick ones was meant for the list, which was there until the first. */
const TWICE_MS = 400;
const WAYS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowRight: { x: 1, y: 0 },
};

export interface EditedRoom {
  wam: Wam;
  book: PropBook;
  placed: readonly Placed[];
  width: number;
  height: number;
  /** Who is in it, as our own server let them in. */
  uuid: string;
  tags: string[];
  token: string;
}
interface Choice {
  prefab: string;
  name: string;
  category: string;
  words: string;
}
/** What they are about to put down: something new, or something that stands here already. */
interface Held {
  prefab: string;
  name: string;
  moves?: string;
  at: Point;
  /** Where one of these was just put. The next one goes somewhere else. */
  placedAt?: Point;
}

/** What a new home needs, among all there is, and what people call it. */
const FIRST = { id: "first", label: "To start with" };
const FIRST_PROPS = new Map([
  ["mt:authored-domestic-furnishings:BED_SINGLE_BROWN_VERTICAL", "Bed"],
  ["mt:authored-domestic-furnishings:BED_SINGLE_BROWN_HORIZONTAL", "Bed, sideways"],
  ["mt:authored-lpcu-domestic:TABLE_ROUND", "Round table"],
  ["mt:authored-revised-seats-lights:CARD_TABLE_DARK", "Card table"],
  ["mt:authored-revised-seats-lights:PLANK_CHAIR_S", "Chair, facing you"],
  ["mt:authored-revised-seats-lights:PLANK_CHAIR_N", "Chair, facing away"],
  ["mt:reviewed-interior:WOOD_STOVE", "Stove"],
  ["mt:authored-domestic-furnishings:FLOOR_LAMP_WARM", "Lamp"],
  ["mt:authored-revised-seats-lights:TABLE_CANDLE_LIT_A", "Candle"],
  ["mt:authored-domestic-furnishings:RUG_DIAMOND_DARK_PURPLE", "Dark rug"],
  ["mt:authored-domestic-furnishings:RUG_VINE_RUST", "Vine rug"],
  ["mt:reviewed-interior:WOOD_BOOKSHELF", "Bookshelf"],
  ["mt:reviewed-interior:WOODEN_COUNTER", "Counter"],
  ["mt:containers:CRATE_DARKOAK_B", "Crate"],
  ["mt:containers:BARREL_DARKOAK_C", "Barrel"],
]);

export function propEditor(game: {
  /** The middle of the player's figure. */
  me(): Point | undefined;
  /** Our own server changed the room. */
  changed(): void;
  /** Whatever else lies over the map goes, or comes back. */
  stepAside(on: boolean): void;
  /** The view goes this far over the map, and in the end back to the player. */
  look: {
    by(distance: Point): void;
    back(): void;
    /** It is no longer on the player. */
    isAway(): boolean;
    /** What no page lies over. */
    free(): Box;
  };
}) {
  const [button, panel, list, ghost, frame] = [
    $("props-open"),
    $("props"),
    $("props-list"),
    $<HTMLImageElement>("prop-ghost"),
    $("prop-frame"),
  ];
  const [search, category] = [
    $<HTMLInputElement>("props-search"),
    $<HTMLSelectElement>("props-category"),
  ];
  const [undo, put] = [$<HTMLButtonElement>("props-undo"), $("props-put")];
  const placed = $<HTMLSelectElement>("props-placed");
  const isTouched = matchMedia("(hover: none)").matches;
  let room: EditedRoom | undefined;
  /** Where they may, unless that is everywhere. */
  let homes: Box[] | undefined;
  let choices: Choice[] = [];
  let names = new Map<string, string>();
  let held: Held | undefined;
  let picked: string | undefined;
  let pressedAt: Point | undefined;
  let heldSince = 0;
  let saving = Promise.resolve();

  const isOpen = () => !panel.hidden;
  const isJustPlaced = ({ at, placedAt }: Held) => at.x === placedAt?.x && at.y === placedAt.y;
  const propOf = (prefab: string): Prop | undefined => room?.book.props.get(prefab);
  const standing = (id?: string) => room?.placed.find((one) => one.id === id);
  const mayTouch = (one: Box) => !homes || homes.some((home) => standsIn(home, one));
  const sizeOfGhost = () => ({ width: ghost.naturalWidth, height: ghost.naturalHeight });
  /** Where it goes with its middle here. Small things go on top of a table that is there. */
  const spotOf = (prefab: string, over: Point): Point => {
    const isBig = isSolid(propOf(prefab));
    const at = spotFor(over, sizeOfGhost(), isBig);
    return isBig || isRug(prefab) ? at : onTop({ ...at, ...sizeOfGhost() }, room!.placed);
  };
  const fits = ({ at, prefab }: Held) => {
    const box = { ...at, ...sizeOfGhost() };
    const { width, height } = room!;
    return homes
      ? homes.some((home) => fitsIn(home, box, prefab, propOf(prefab)))
      : has({ x: 0, y: 0, width, height }, { x: at.x + box.width / 2, y: at.y + box.height / 2 });
  };

  /** What can be done now, in the one line above the list. */
  function show(problem = ""): void {
    const one = standing(picked);
    if (!one) picked = undefined;
    $("props-name").textContent = held?.name ?? (one ? nameOf(one.prefab) : "Props");
    $("props-help").textContent = held
      ? isJustPlaced(held)
        ? `Done. ${isTouched ? "Touch" : "Click"} where another one goes.`
        : isTouched
          ? "Drag it, or touch where it goes."
          : "Click where it goes, or use the arrow keys and Enter. Esc puts it away."
      : one
        ? ""
        : "Pick a new prop, or choose one in the room to move or remove it.";
    $("props-problem").textContent = problem;
    put.hidden = !held || isJustPlaced(held);
    $("props-away").textContent =
      !held || held.moves ? "Never mind" : isJustPlaced(held) ? "Back to the list" : "Put it away";
    $("props-move").hidden = $("props-remove").hidden = !one || !!held;
    $("props-away").hidden = !held && !one;
    $("props-nudge").hidden = !held;
    // On a phone the list makes way for the room.
    panel.classList.toggle("busy", !!held || !!one);
    placed.value = held?.moves ?? picked ?? "";
  }
  const nameOf = (prefab: string) => names.get(prefab) ?? "This prop";
  const focusList = () => (placed.disabled ? search : placed).focus();
  const keysOnActions = () =>
    $("props-actions").contains(document.activeElement) &&
    !!document.activeElement?.matches(":focus-visible");

  /** The same things a press on the map may pick, including ones behind other furniture. */
  function drawPlaced(): void {
    const wasPicking = document.activeElement === placed;
    const here = room?.placed.filter(mayTouch) ?? [];
    placed.replaceChildren(
      new Option(here.length ? "Pick a prop" : "No props here", ""),
      ...here.map(
        (one, index) =>
          new Option(
            `${index + 1}. ${nameOf(one.prefab)} (column ${Math.floor(one.x / TILE) + 1}, row ${Math.floor(one.y / TILE) + 1})`,
            one.id,
          ),
      ),
    );
    placed.disabled = !here.length;
    placed.value = held?.moves ?? picked ?? "";
    if (wasPicking && placed.disabled) focusList();
  }

  function hold(next: Omit<Held, "at">, at?: Point): void {
    const prop = propOf(next.prefab);
    if (!prop) return;
    picked = undefined;
    const over = game.me() ?? { x: 0, y: 0 };
    const mine: Held = (held = { ...next, at: at ?? over });
    ghost.src = prop.imagePath;
    heldSince = performance.now();
    void ghost.decode().then(
      () => {
        if (held !== mine) return;
        // Beside them, or in the middle of what they are looking at.
        if (!at) {
          mine.at = spotOf(next.prefab, seen() ?? { x: over.x, y: over.y + TILE * 2 });
          const home = nearest();
          if (home && !fits(mine))
            mine.at = inHome(home, { ...mine.at, ...sizeOfGhost() }, isSolid(prop));
        }
        if (isTouched) reveal();
      },
      () => {
        if (held !== mine) return;
        letGo();
        show("Its picture didn't come. Try again, or pick another one.");
      },
    );
    show();
  }
  function seen(): Point | undefined {
    if (!game.look.isAway()) return undefined;
    const { x, y, width, height } = game.look.free();
    return onMap(x + width / 2, y + height / 2);
  }
  /** Brings what they hold out from under the pages, or back onto the screen. */
  function reveal(box = held && { ...held.at, ...sizeOfGhost() }): void {
    const at = box && onScreen(box);
    if (!at) return;
    const { width, height } = box!;
    const { x, y } = outBy(
      {
        x: at.x - EDGE_PX,
        y: at.y - EDGE_PX,
        width: width * at.scale + EDGE_PX * 2,
        height: height * at.scale + EDGE_PX * 2,
      },
      game.look.free(),
    );
    if (x || y) game.look.by({ x: x / at.scale, y: y / at.scale });
  }
  function nudge(way: Point): void {
    if (!held || !room) return;
    const at = nudged(held.at, way, isSolid(propOf(held.prefab)));
    const { width, height } = sizeOfGhost();
    const middle = { x: at.x + width / 2, y: at.y + height / 2 };
    if (!has({ x: 0, y: 0, width: room.width, height: room.height }, middle)) return;
    held.at = at;
    show();
    reveal();
  }
  function letGo(): void {
    const wasActing = keysOnActions();
    held = undefined;
    picked = undefined;
    show();
    if (wasActing && isOpen()) focusList();
  }

  function save(
    change: object,
    done: () => unknown = () => {},
    failed: () => void = () => {},
  ): void {
    const { token } = room!;
    const there = room;
    saving = saving.then(async () => {
      let problem = "The game didn't answer. Try that again.";
      let isSaved = false;
      try {
        const answer = await fetch("/editor-assets/room-props", {
          method: "POST",
          headers: { "content-type": "application/json", "x-room-token": token },
          body: JSON.stringify(change),
        });
        const said = await answer.json();
        isSaved = answer.ok;
        problem = isSaved ? "" : (said.message ?? problem);
        if (answer.ok) game.changed();
        if (there !== room) return;
        if (answer.ok) {
          undo.disabled = !said.canUndo;
          done();
        }
      } catch {
        // Said below.
      }
      if (!isSaved) failed();
      if (there === room) show(problem);
    });
  }
  function putDown(): void {
    if (!held || !room || isJustPlaced(held)) return;
    if (!fits(held))
      return show(homes ? "That is outside your home." : "That is outside the room.");
    const { prefab, moves, at } = held;
    if (!moves) {
      const mine = held;
      mine.placedAt = at;
      return save(
        { do: "place", prefab, ...at },
        () => {},
        () => (mine.placedAt = undefined),
      );
    }
    const wasActing = keysOnActions();
    held = undefined;
    show();
    if (wasActing) focusList();
    save({ do: "move", id: moves, ...at });
  }

  function drawList(): void {
    const words = search.value.toLowerCase().split(/\s+/u).filter(Boolean);
    const found = choices.filter(
      (one) =>
        (!category.value ||
          (category.value === FIRST.id
            ? FIRST_PROPS.has(one.prefab)
            : one.category === category.value)) &&
        words.every((word) => one.words.includes(word)),
    );
    list.replaceChildren(
      ...found.map(({ prefab, name: listed }) => {
        const name = (category.value === FIRST.id && FIRST_PROPS.get(prefab)) || listed;
        const [one, image] = [document.createElement("button"), document.createElement("img")];
        Object.assign(image, { loading: "lazy", alt: "", src: propOf(prefab)!.imagePath });
        // What can't be seen can't be placed.
        image.onerror = () => one.remove();
        one.append(image, name);
        one.onclick = ({ detail }) => {
          // Or Space would pick it again.
          if (detail) one.blur();
          else put.classList.add("by-key");
          hold({ prefab, name });
          if (!detail) put.focus();
        };
        return one;
      }),
    );
    list.scrollTop = 0;
    $("props-none").hidden = found.length > 0;
  }

  async function readChoices(now: EditedRoom): Promise<void> {
    const read = async (name: string) => {
      const answer = await fetch(`/editor-assets/${name}`, {
        headers: { "x-room-token": now.token },
      });
      if (!answer.ok) throw new Error(`${name} answered ${answer.status}`);
      return answer.json();
    };
    const [policy, added] = await Promise.all([
      read("prop-policy.v2.json"),
      read("art-palette.json"),
    ]);
    const art = added.art as { id: string; name: string }[];
    await now.book.learn(now.wam.entityCollections, [
      ...policy.assets.map(({ manifestKey }: { manifestKey: string }) => manifestKey),
      ...art.map(({ id }) => id),
    ]);
    if (room !== now) return;
    const all: Choice[] = [
      ...art.map(({ id, name }) => ({ prefab: id, name, category: "added", words: name })),
      ...policy.assets.map((one: any) => ({
        prefab: one.manifestKey,
        name: one.displayName,
        category: one.presentationCategory,
        words: [one.displayName, ...one.tags].join(" "),
      })),
    ];
    names = new Map(all.map(({ prefab, name }) => [prefab, name]));
    choices = all
      .filter(({ prefab }) => propOf(prefab))
      .map((one) => ({
        ...one,
        words: `${one.words} ${FIRST_PROPS.get(one.prefab) ?? ""}`.toLowerCase(),
      }));
    const used = new Set(choices.map((one) => one.category));
    if (homes && choices.some(({ prefab }) => FIRST_PROPS.has(prefab))) used.add(FIRST.id);
    const groups = [
      FIRST,
      { id: "", label: "Everything" },
      { id: "added", label: added.label },
      ...[...policy.categories].sort((a: any, b: any) => a.order - b.order),
    ].filter(({ id }) => !id || used.has(id));
    category.replaceChildren(...groups.map(({ id, label }) => new Option(label, id)));
    const link = $<HTMLAnchorElement>("props-art");
    link.hidden = !added.page;
    link.href = added.page ?? "";
    link.textContent = added.toReview
      ? `Add your own art (${added.toReview} waiting for staff)`
      : "Add your own art";
    drawList();
    drawPlaced();
  }

  function close(backToMenu = false): void {
    letGo();
    if (!isOpen()) return;
    panel.hidden = true;
    drag = undefined;
    game.stepAside(false);
    game.look.back();
    button.setAttribute("aria-expanded", "false");
    if (backToMenu) $("menu-open").focus();
  }
  function open(): void {
    const now = room;
    if (!now) return;
    panel.hidden = false;
    game.stepAside(true);
    button.setAttribute("aria-expanded", "true");
    drawPlaced();
    show();
    if (choices.length) return;
    $("props-problem").textContent = "Fetching the props...";
    readChoices(now).then(
      () => room === now && show(),
      (error) => {
        console.error(error);
        if (room === now) show("The list of props didn't come. Close this and open it again.");
      },
    );
  }

  button.onclick = ({ detail }) => {
    button.blur();
    if (isOpen()) close(!detail);
    else {
      open();
      if (!detail) focusList();
    }
  };
  $("props-done").onclick = ({ detail }) => close(!detail);
  $("props-away").onclick = letGo;
  undo.onclick = () => save({ do: "undo" });
  put.onclick = ({ detail }) => (!detail || performance.now() - heldSince > TWICE_MS) && putDown();
  for (const one of $("props-nudge").querySelectorAll("button"))
    one.onclick = () => nudge(WAYS[one.dataset.way!]!);
  placed.onchange = () => {
    const one = standing(placed.value);
    if (!one || !mayTouch(one)) return letGo();
    held = undefined;
    picked = one.id;
    show();
    reveal(one);
    $("props-move").focus();
  };
  $("props-move").onclick = ({ detail }) => {
    const one = standing(picked);
    if (one) hold({ prefab: one.prefab, name: nameOf(one.prefab), moves: one.id }, one);
    if (one && !detail) {
      put.classList.add("by-key");
      put.focus();
    }
  };
  const remove = () => {
    const id = picked;
    if (id) save({ do: "remove", id }, () => picked === id && letGo());
  };
  $("props-remove").onclick = remove;
  search.oninput = category.onchange = drawList;
  addEventListener("keydown", ({ key }) => {
    if (!isOpen() || document.querySelector("dialog[open]")) return;
    if (key === "Escape") letGo();
    if (key === "Delete" && document.activeElement !== search) remove();
  });
  // Before the figure walks by it.
  addEventListener(
    "keydown",
    (event) => {
      const { key, ctrlKey, altKey, metaKey } = event;
      if (!held || !isOpen() || ctrlKey || altKey || metaKey) return;
      if (document.querySelector("dialog[open]")) return;
      const on = event.target as Element;
      if (on.closest?.("input, textarea, select, [contenteditable]")) return;
      const way = WAYS[key];
      if (way) nudge(way);
      else if (key === "Enter" && !on.closest?.("button, a")) putDown();
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  // Writing in the search must not walk the figure.
  for (const type of ["keydown", "keyup"] as const) {
    panel.addEventListener(type, (event) => {
      if (event.key !== "Escape" && event.key !== "Delete") event.stopPropagation();
    });
  }
  $("rpg").addEventListener("pointermove", ({ pointerType, clientX, clientY }) => {
    if (held && pointerType === "mouse") carry(clientX, clientY);
  });

  /**
   * A finger, or the mouse while it carries nothing. On what is held it moves that by as much as the
   * finger goes, which so needn't cover it. Anywhere else it moves the view.
   */
  let drag: { id: number; from: Point; last: Point; thing?: Point; isFar: boolean } | undefined;
  /** The browser tells of a press at the end of some drags too. */
  let wasDrag = false;
  /** The middle of what is held, if it is under this finger. */
  function thingUnder({ x, y }: Point): Point | undefined {
    if (!held || isJustPlaced(held)) return undefined;
    const { width, height } = sizeOfGhost();
    const middle = { x: held.at.x + width / 2, y: held.at.y + height / 2 };
    const at = onScreen(middle);
    if (!at) return undefined;
    const isNear = (far: number, size: number) =>
      Math.abs(far) <= Math.max(size * at.scale, FINGER_PX) / 2;
    return isNear(x - at.x, width) && isNear(y - at.y, height) ? middle : undefined;
  }
  $("rpg").addEventListener(
    "pointerdown",
    ({ pointerId, pointerType, button, clientX, clientY }) => {
      if (drag) return;
      wasDrag = false;
      const isMouse = pointerType === "mouse";
      if (!isOpen() || button !== 0 || (isMouse && held)) return;
      const from = { x: clientX, y: clientY };
      drag = { id: pointerId, from, last: from, thing: thingUnder(from), isFar: false };
    },
  );
  addEventListener("pointermove", ({ pointerId, clientX, clientY }) => {
    if (drag?.id !== pointerId) return;
    const { from, last, thing } = drag;
    drag.isFar ||= Math.hypot(clientX - from.x, clientY - from.y) > DRAG_PX;
    const scale = onScreen(from)?.scale;
    if (!drag.isFar || !scale) return;
    wasDrag = true;
    drag.last = { x: clientX, y: clientY };
    if (!thing) game.look.by({ x: (last.x - clientX) / scale, y: (last.y - clientY) / scale });
    else if (held)
      hover({
        x: thing.x + (clientX - from.x) / scale,
        y: thing.y + (clientY - from.y) / scale,
      });
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    addEventListener(type, ({ pointerId }) => {
      if (drag?.id !== pointerId) return;
      const { thing, isFar } = drag;
      drag = undefined;
      if (thing && isFar) reveal();
    });
  }

  function carry(x: number, y: number): void {
    const over = onMap(x, y);
    if (over) hover(over);
  }
  function hover(over: Point): void {
    if (!held) return;
    const wasPlaced = isJustPlaced(held);
    held.at = spotOf(held.prefab, over);
    if (wasPlaced !== isJustPlaced(held)) show();
  }

  /** The one of their places that they are in, or the first. */
  function nearest(): Box | undefined {
    const at = game.me();
    return homes?.find((home) => at && has(home, at)) ?? homes?.[0];
  }

  /** Lays the ghost, the frame round what is picked, and their home's outline over the map. */
  function lay(): void {
    requestAnimationFrame(lay);
    const over = (node: HTMLElement, box?: Box) => {
      const at = box && isOpen() ? onScreen(box) : undefined;
      node.hidden = !at;
      if (!at) return;
      Object.assign(node.style, {
        width: `${box!.width * at.scale}px`,
        height: `${box!.height * at.scale}px`,
        transform: `translate(${at.x}px, ${at.y}px)`,
      });
    };
    over(ghost, held && !isJustPlaced(held) ? { ...held.at, ...sizeOfGhost() } : undefined);
    ghost.classList.toggle("wrong", !!held && !fits(held));
    over(frame, held ? undefined : standing(picked));
    over($("prop-home"), nearest());
  }
  lay();

  return {
    isOpen,
    /** Which places are theirs, as our own server has it now. */
    mayFurnish(now: Box[]): void {
      if (!homes) return;
      homes = now;
      button.hidden = homes.length === 0;
      if (button.hidden && isOpen()) close();
      else if (isOpen()) {
        drawPlaced();
        const one = standing(picked ?? held?.moves);
        if (one && !mayTouch(one)) letGo();
      }
    },
    /** Somebody has a new home: show them what to put in it. */
    furnish: () => !button.hidden && !isOpen() && open(),
    /** Staff place things behind shut doors too. Somebody in their own home opens the door. */
    seesAll: () => isOpen() && !homes,
    enter(now: EditedRoom): void {
      room = now;
      homes = now.tags.some((tag) => tag === "admin" || tag === "editor")
        ? undefined
        : homesOf(now.wam, now.uuid);
      choices = [];
      undo.disabled = true;
      button.hidden = homes?.length === 0;
    },
    leave(): void {
      close();
      room = undefined;
      button.hidden = true;
      list.replaceChildren();
      placed.replaceChildren();
      search.value = "";
    },
    /** Somebody changed the room, perhaps what is picked. */
    look(): void {
      if (!isOpen()) return;
      drawPlaced();
      if (!held && picked && !standing(picked)) {
        letGo();
        show("Somebody took that away.");
      }
    },
    /** A press on the map. False when it is not for the editor. */
    press(x: number, y: number, isTouch: boolean): boolean {
      const at = isOpen() && room ? onMap(x, y) : undefined;
      if (!at) return false;
      if (wasDrag) return true;
      if (held) {
        if (isTouch && performance.now() - heldSince < TWICE_MS) return true;
        carry(x, y);
        if (!isTouch) putDown();
        else show();
        return true;
      }
      const isSame = pressedAt && Math.hypot(x - pressedAt.x, y - pressedAt.y) < SAME_SPOT_PX;
      const one = pressedProp(room!.placed.filter(mayTouch), at, isSame ? picked : undefined);
      pressedAt = { x, y };
      const before = picked;
      picked = one?.id;
      show();
      return !!one || !!before;
    },
  };
}
