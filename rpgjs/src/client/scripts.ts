import type { Area, Layer, Point, TiledMap, Wam } from "../world/room";
import { allLayers, fromMiddle, frontDoors, middleOfBox, reachOf, standsIn } from "../world/room";
import { INDOOR_DOORS_LAYER } from "../shared/indoor-doors";
import { SOUNDS_LAYER } from "../shared/sounds";
import { readSpatialArea, type SpatialArea } from "../shared/spatial-audio";
import type { Drawn, TileChange } from "./draw";
import type { IndoorDoors, NamedPlace } from "./indoor-doors";
import type { RoomDark } from "./dark";
import { type Mark, marksOn } from "./marks";
import { personMenu } from "./people";
import { type Turn, TURNS } from "./offers";
import { hasVoice } from "./settings";
import { gameScreen } from "./ui";
import type { Walked } from "./walk";
import { spotChoices, type ChoiceScope } from "./spot-choices.ts";
import { trustedFigurePage } from "./figure-selection.ts";
import { figureDirectingPage } from "./figure-directing-page.ts";

type LookedAt = Point & { width?: number; height?: number; smooth?: boolean };

/** What the scripts need of the game around them. Places are a figure's middle, as they count it. */
export interface World {
  position(): Point;
  /** The middle of a figure standing where their chair is, while they sit on one. */
  chair(): Point | undefined;
  picture(): string;
  teleport(to: Point): void;
  /** Walks there, at the script's own speed if it names one. */
  walk(to: Point, speed?: number): Promise<Walked>;
  /** A hurt leg: 0.5 is half as fast. */
  slow(pace: unknown): void;
  follow(id: string): void;
  /** Turns the view to a spot, to all of the part of the map round it, or back to the player. */
  look(at: LookedAt | null, isSmooth?: boolean): void;
  /** Moves the view this far over the map, at once. */
  moveView(by: Point): void;
  /** Something that lies over the game came, went or changed its size. */
  pagesMoved(): void;
  pressToWalk(on: boolean): void;
  holdStill(on: boolean): void;
  /** What a door is to sound like, as the live game's scripts say it. */
  noise(asked: unknown): void;
  /** Shows the way to a spot on the map, or no longer. */
  pointTo(to: Point | null): void;
  /** The light and the weather here just now, for a page that draws its own picture of outside. */
  sky(asked: unknown): unknown;
  /** The colour of the light at each spot, for a page that draws over the map. */
  lightOn(asked: unknown): unknown;
  /** Leads them to a place in town (world/lead.ts), or no longer. */
  lead(to: unknown): void;
  /** The id of the place they are led to. */
  leadsTo(): string | null;
  send(message: string, data: unknown): void;
  go(url: string): Promise<void>;
  /** To another world, on a site of its own. */
  leaveFor(url: string): Promise<void>;
  places(): Record<string, Point>;
  /** Leaves out the bodies of these: a page draws them itself. */
  hideBodies(ids: string[]): void;
  /** They pick a spot within reach for something that looks like this. */
  choose(look: string, within: ChoiceScope): Promise<Point | null>;
  cancelChoice(): void;
  directFigures(ids?: string[], restore?: () => void): Promise<boolean>;
  stopDirecting(): void;
  selectedFigures(): string[];
  selectFigures(ids: string[]): void;
  /** What else the game offers for somebody they pressed. */
  offerFor(id: string): { label: string; act: () => void } | undefined;
}
export interface Person {
  id: string;
  uuid: string;
  name: string;
  state: Record<string, unknown>;
  /** Our own programs sent them in: they have no voice and walk alone. */
  isNpc?: boolean;
}
export interface Place {
  me: { id: string; uuid: string; name: string; tags: string[]; token: string };
  url: string;
  pagesUrl: string;
  mapUrl: string;
  map: TiledMap;
  wam: Wam;
  drawn: Drawn;
  dark: RoomDark;
  doors: IndoorDoors;
  people: Person[];
  remembered: Record<string, unknown>;
}

interface Frame {
  frame: HTMLIFrameElement;
  origin: string;
  follows: Set<string>;
  /** The areas it was told they are in. */
  inside: Set<string>;
  /** The areas it has asked about: it wasn't listening to what it was told of one before that. */
  asked: Set<string>;
  /** Where it was last told they stand. A slow phone loads a page before it knows. */
  spot?: string;
  /** Whose bodies it draws itself, for as long as it is open. */
  draws?: string[];
}

/** What a script says of something that can be done, beside the words (offers.ts). */
interface Prompt {
  message: string;
  label?: string;
  turn?: Turn;
  at?: Point;
  /** The name of the area it is in, instead of a spot. */
  area?: string;
  isNote?: boolean;
}

const LOOK_MS = 100;
const KEPT = "manytowns-mine:";
const spotOf = ({ x, y }: Point) => `${Math.round(x)},${Math.round(y)}`;
/** The room script names the area of a fight with this. */
const SCENE_VOICE = "manytowns-scene-voice";
/** The healing page says with this how fast somebody can still walk. */
const PACE_LAYER = "manytowns-pace";

/**
 * Runs a room's own script and every page that may talk to the game, and answers what they ask.
 * The other half is public/iframe_api.js. A page is only listened to in its own frame and from the
 * address it was opened at.
 */
export function startScripts(world: World) {
  const frames = new Map<HTMLIFrameElement, Frame>();
  const isFigurePage = (from: Frame): boolean =>
    !!place &&
    frames.get(from.frame) === from &&
    from.frame.isConnected &&
    trustedFigurePage(place.pagesUrl, from.frame.src, place.me.tags);
  const directing = figureDirectingPage<Frame>({
    start: (ids, restore) => world.directFigures(ids, restore),
    stop: () => world.stopDirecting(),
    aside(owner) {
      const restore = screen.pickMap();
      return () => {
        restore();
        if (isFigurePage(owner)) fire("figure-list", undefined, [owner]);
      };
    },
    valid: isFigurePage,
  });
  let returnToPage: (() => void) | undefined;
  const choices = spotChoices<Frame>({
    choose(look, within) {
      const restore = screen.pickMap();
      returnToPage = restore;
      return world.choose(look, within).finally(() => {
        restore();
        if (returnToPage === restore) returnToPage = undefined;
      });
    },
    cancel() {
      world.cancelChoice();
      returnToPage?.();
      returnToPage = undefined;
    },
  });
  const menu = personMenu();
  const screen = gameScreen(
    {
      add: (frame, origin) => {
        frames.set(frame, {
          frame,
          origin,
          follows: new Set(),
          inside: new Set(),
          asked: new Set(),
        });
        // A page may lead on to another one in the same frame. That one says again what it holds.
        frame.addEventListener("load", () => {
          const one = frames.get(frame);
          if (one) directing.end(one);
          if (one && screen.letOffers(promptKey(one, ""))) news("holds", undefined, [one]);
        });
      },
      drop: (frame) => {
        const gone = frames.get(frame);
        if (gone) {
          directing.end(gone);
          choices.drop(gone);
          screen.letOffers(promptKey(gone, ""));
        }
        frames.delete(frame);
        hideBodies();
      },
    },
    menu.close,
    world.position,
  );
  const hideBodies = () =>
    world.hideBodies([...frames.values()].flatMap(({ draws = [] }) => draws));
  let place: Place | undefined;
  const marks = marksOn();
  let together: SpatialArea | undefined;
  let mine: Record<string, unknown> = {};
  let areas: ({ kind: string } & NamedPlace)[] = [];
  let doorPlaces: typeof areas = [];
  const unknown = new Set<string>();

  const post = ({ frame, origin }: Frame, message: object) =>
    frame.contentWindow?.postMessage(
      { manytowns: true, ...message },
      origin === "null" ? "*" : origin,
    );
  const news = (kind: string, data: unknown, to: Iterable<Frame> = frames.values()) => {
    for (const one of to) post(one, { news: kind, data });
  };
  const fire = (key: string, data?: unknown, to?: Iterable<Frame>) =>
    news("fire", { key, data }, to);

  const notYet = (what: string) => {
    if (!unknown.has(what)) console.info(`Not in this game yet: ${what}`);
    unknown.add(what);
  };

  function enter(one: Frame, key: string) {
    if (one.inside.has(key)) return;
    one.inside.add(key);
    fire(`enter:${key}`, undefined, [one]);
  }
  function leave(one: Frame, key: string) {
    if (one.inside.delete(key)) fire(`leave:${key}`, {}, [one]);
  }

  /** The places round the doors move with them. Whoever isn't at one any more has left it. */
  function placeDoors(places: NamedPlace[]) {
    const now = new Set(places.map(({ name }) => `map:${name}`));
    for (const { name } of doorPlaces) {
      if (!now.has(`map:${name}`)) for (const one of frames.values()) leave(one, `map:${name}`);
    }
    areas = areas.filter((area) => !doorPlaces.includes(area));
    doorPlaces = places.map((one) => ({ kind: "map", ...one }));
    areas.push(...doorPlaces);
  }

  /** What a script or page may ask for, by the names in public/iframe_api.js. */
  const answers: Record<string, (from: Frame, ...args: any[]) => unknown> = {
    hello: (from) => {
      // A new page in an existing frame cannot inherit the old page's map choice.
      choices.drop(from);
      const { me, url, mapUrl, people, remembered } = place!;
      return {
        me,
        room: { url, mapUrl },
        people: people.filter(({ id }) => id !== me.id),
        mine,
        remembered,
      };
    },
    follow: (from, what: string) => {
      from.follows.add(what);
      from.spot ??= spotOf(world.position());
    },
    position: (from) => {
      const at = world.position();
      from.spot = spotOf(at);
      return at;
    },
    picture: () => world.picture(),
    moveTo: (_from, x: number, y: number, speed?: number) => world.walk({ x, y }, speed),
    teleport: (_from, x: number, y: number) => world.teleport({ x, y }),
    say: (_from, text: string, type?: string, ms?: number) =>
      world.send("say", { text, kind: /think/iu.test(String(type)) ? "think" : "say", ms }),
    saveMine: (from, name: string, value: unknown, options: any = {}) => {
      mine[name] = value;
      if (options.persist !== false) {
        const where = options.scope === "world" ? "" : `${place!.url}:`;
        localStorage.setItem(`${KEPT}${where}${name}`, JSON.stringify(value ?? null));
      }
      if (options.public) world.send("show", { name, value });
      news(
        "mine",
        { name, value },
        [...frames.values()].filter((one) => one !== from),
      );
      fire(`mine:${name}`, value, [from]);
    },
    remember: (_from, name: string, value: unknown) => world.send("remember", { name, value }),
    broadcast: (_from, name: string, data: unknown) => world.send("event", { name, data }),
    sendTo: (_from, to: string, name: string, data: unknown) =>
      world.send("event", { name, data, to }),
    whereIs: (from, kind: string, name: string) => {
      const at = world.position();
      const key = `${kind}:${name}`;
      if (!from.asked.has(key)) from.inside.delete(key);
      from.asked.add(key);
      if (areas.some((area) => area.kind === kind && area.name === name && isIn(area, at))) {
        enter(from, key);
      }
    },
    map: () => place!.map,
    hideBodies: (from, ids: unknown[]) => {
      from.draws = ids.map(String);
      hideBodies();
    },
    setProperty: (_from, layer: string, _name: string, value: unknown) => {
      if (layer === SCENE_VOICE) together = readSpatialArea(value);
      else if (layer === SOUNDS_LAYER) world.noise(value);
      else if (layer === INDOOR_DOORS_LAYER) placeDoors(place!.doors.set(value));
      else if (layer === PACE_LAYER) world.slow(value);
      else notYet(`the map property ${layer}`);
    },
    showLayer: (_from, name: string, shown: boolean) => place!.drawn.showLayer(name, shown),
    setTiles: (_from, tiles: TileChange[]) => place!.drawn.setTiles(tiles),
    placeWebsite: (_from, options) => screen.layPaper(options),
    removeWebsite: (_from, name: string) => screen.removePaper(name),
    putMark: (_from, mark: Mark) => marks.put(place!, mark),
    chooseSpot: (from, look: unknown, handle: unknown, within: unknown) => {
      directing.end();
      return choices.choose(from, handle, String(look), within === "room" ? "room" : "reach");
    },
    cancelSpot: (from, handle: unknown) => choices.cancel(from, handle),
    directFigures: (from, options: unknown) => {
      if (!isFigurePage(from)) throw new Error("Only staff can direct figures.");
      choices.clear();
      const ids = (options as { ids?: unknown } | null)?.ids;
      if (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")))
        throw new Error("Pick the figures again.");
      return directing.start(from, ids as string[] | undefined);
    },
    stopDirecting: (from) => directing.end(from),
    selectedFigures: (from) => {
      if (!isFigurePage(from)) throw new Error("Only staff can direct figures.");
      return world.selectedFigures();
    },
    selectFigures: (from, ids: unknown) => {
      if (!isFigurePage(from)) throw new Error("Only staff can direct figures.");
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))
        throw new Error("Pick the figures again.");
      world.selectFigures(ids);
    },
    liftMark: (_from, id: string) => marks.lift(id),
    pointTo: (_from, to: Point | null) => world.pointTo(to),
    sky: (_from, asked: unknown) => world.sky(asked),
    lightOn: (_from, asked: unknown) => world.lightOn(asked),
    lead: (_from, to: unknown) => world.lead(to),
    leadsTo: () => world.leadsTo(),
    addButton: (from, button) =>
      screen.addButton(button, () => fire(`button:${button.id}`, undefined, [from])),
    removeButton: (_from, id: string) => screen.removeButton(id),
    openModal: (from, options) => {
      directing.end();
      return screen.openModal(options, () => fire("modal-closed", undefined, [from]));
    },
    closeModal: () => screen.closeModal(),
    openBanner: (_from, banner) => screen.openBanner(banner),
    closeBanner: () => screen.closeBanner(),
    openWebsite: (_from, options) => {
      world.pagesMoved();
      return screen.openWebsite(options);
    },
    changeWebsite(_from, id: string, change) {
      screen.changeWebsite(id, change);
      world.pagesMoved();
    },
    closeWebsite(_from, id: string) {
      screen.closeWebsite(id);
      world.pagesMoved();
    },
    websites: () => screen.websites(),
    prompt: (from, id: string, { message, label, turn, at, area, isNote }: Prompt) => {
      const key = promptKey(from, id);
      const press = () => {
        screen.withdraw(key);
        fire(`prompt:${id}`, undefined, [from]);
      };
      const isSpot = Number.isFinite(at?.x) && Number.isFinite(at?.y);
      screen.offer(key, message, press, TURNS.includes(turn!) ? turn : "usual", {
        ...(isSpot && { at: () => at }),
        ...(!isSpot && area && { at: () => middleOfArea(area) }),
        ...(typeof label === "string" && label.trim() && { label: label.trim() }),
        isNote: isNote === true,
      });
    },
    removePrompt: (from, id: string) => screen.withdraw(promptKey(from, id)),
    holdPrompts: (from, id: string) => screen.holdOffers(promptKey(from, String(id))),
    letPrompts: (from, id: string) => screen.letOffers(promptKey(from, String(id))),
    addAction: (from, id: string, label: string) =>
      menu.offer(id, label, () => fire(`action:${id}:${label}`, undefined, [from])),
    addChoices: (from, id: string, label: string, title: string, choices: string[]) =>
      menu.offerChoices(
        id,
        label,
        title,
        choices.map((choice, at) => ({
          label: choice,
          act: () => fire(`action:${id}:${label}`, at, [from]),
        })),
      ),
    goToRoom: (_from, url: string) =>
      new URL(url, location.href).origin === location.origin ? world.go(url) : world.leaveFor(url),
    goToPage: (_from, url: string) => {
      if (/^https?:$/u.test(new URL(url, location.href).protocol)) location.href = url;
    },
    openTab: (_from, url: string) => {
      if (/^https?:$/u.test(new URL(url, location.href).protocol))
        window.open(url, "_blank", "noopener");
    },
    openSide: (_from, options) => screen.openSide(options),
    closeSide: (_from, id?: string) => screen.closeSide(id),
    holdStill: (_from, on: boolean) => world.holdStill(on),
    lookAt: (_from, at: LookedAt | null, isSmooth?: boolean) =>
      world.look(at, at ? at.smooth : isSmooth),
    panBy(_from, x: unknown, y: unknown) {
      if (![x, y].every(Number.isFinite)) throw new Error("panBy needs two numbers");
      world.moveView({ x: Number(x), y: Number(y) });
    },
    pressToWalk: (_from, on: boolean) => world.pressToWalk(on),
    chatMessage: () => notYet("lines in the out-of-character chat"),
  };
  /** On a chair they are where they stood, and where the chair is. */
  function isIn({ holds }: { holds(at: Point): boolean }, at: Point): boolean {
    const chair = world.chair();
    return holds(at) || (chair !== undefined && holds(chair));
  }
  /** Where they stand in the middle of it: in the nearest, if several go by that name. */
  function middleOfArea(name: string): Point | undefined {
    const me = world.position();
    const far = ({ x, y }: Point) => Math.hypot(x - me.x, y - me.y);
    return areas
      .filter((area) => area.name === name)
      .map(({ middle }) => middle)
      .sort((a, b) => far(a) - far(b))[0];
  }
  const numbers = new WeakMap<HTMLIFrameElement, number>();
  let counted = 0;
  function promptKey({ frame }: Frame, id: string) {
    if (!numbers.has(frame)) numbers.set(frame, ++counted);
    return `${numbers.get(frame)}:${id}`;
  }

  addEventListener("message", async ({ source, origin, data }) => {
    if (data?.manytowns !== true || !data.call) return;
    const from = [...frames.values()].find(({ frame }) => frame.contentWindow === source);
    if (!from || from.origin !== origin) return;
    try {
      const answer = Object.hasOwn(answers, data.call) ? answers[data.call] : undefined;
      if (!answer || !place) throw new Error(`The game can't do "${data.call}"`);
      post(from, { reply: data.id, value: await answer(from, ...data.args) });
    } catch (error) {
      post(from, { reply: data.id, error: String((error as Error).message ?? error) });
    }
  });

  setInterval(() => {
    if (!place) return;
    const at = world.position();
    for (const { kind, name, holds } of areas) {
      const key = `${kind}:${name}`;
      const now = isIn({ holds }, at);
      for (const one of frames.values()) (now ? enter : leave)(one, key);
    }
    const now = spotOf(at);
    const following = (what: string) =>
      [...frames.values()].filter(({ follows }) => follows.has(what));
    const moved = following("move").filter(({ spot }) => spot !== now);
    for (const one of moved) one.spot = now;
    if (moved.length) fire("move", { ...at, oldX: at.x, oldY: at.y }, moved);
    const watchers = following("places");
    if (watchers.length) news("places", world.places(), watchers);
  }, LOOK_MS);

  function runScript(url: string) {
    const frame = document.createElement("iframe");
    frame.sandbox.add("allow-scripts");
    frame.hidden = true;
    const from = (src: string) => {
      const script = document.createElement("script");
      script.src = src;
      return script.outerHTML;
    };
    frame.srcdoc = `<!doctype html>${from(new URL("/iframe_api.js", location.href).href)}${from(url)}`;
    frames.set(frame, {
      frame,
      origin: "null",
      follows: new Set(),
      inside: new Set(),
      asked: new Set(),
    });
    $scripts().append(frame);
  }
  /** Their card in "Who is online", where staff are told. */
  const report = ({ name }: Person) =>
    screen.openModal(
      {
        title: "Who is online",
        src: `${place!.pagesUrl}/chat/disguise#report=${encodeURIComponent(name)}`,
        allowApi: true,
      },
      () => {},
    );
  const $scripts = () => document.getElementById("scripts")!;

  return {
    screen,
    figuresSelected(ids: string[], notice?: string) {
      news("figure-selection", { ids, notice }, [...frames.values()].filter(isFigurePage));
    },
    people: () => place?.people.filter(({ id }) => id !== place!.me.id) ?? [],
    places: () => world.places(),
    together: () => together,
    leadChanged: (id: string | null) => fire("lead", id),
    remembered: (name: string) => place?.remembered[name],
    press(id: string, at: DOMPoint) {
      const person = place?.people.find((one) => one.id === id);
      if (!person || id === place!.me.id) return;
      menu.open(person, at);
      news("clicked", person);
      const { me } = place!;
      if (person.isNpc) {
        if (person.uuid.startsWith("placed:"))
          menu.offer(id, "Report them", () => {
            screen.openModal(
              {
                title: "Report figure",
                src: `${place!.pagesUrl}/chat/npc/report#${new URLSearchParams({ id: person.uuid, name: person.name })}`,
                allowApi: true,
              },
              () => {},
            );
          });
        return;
      }
      // The menu puts the last one offered on top.
      if (!me.tags.includes("lightkeeper")) menu.offer(id, "Report them", () => report(person));
      if (me.tags.includes("admin") && hasVoice())
        menu.offer(id, "Turn off their microphone", () => world.send("mute", id));
      menu.offer(id, "Follow them", () => world.follow(id));
      const more = world.offerFor(id);
      if (more) menu.offer(id, more.label, more.act);
    },
    leaveRoom() {
      directing.end();
      choices.clear();
      together = undefined;
      menu.close();
      marks.clear();
      place = undefined;
      areas = doorPlaces = [];
      screen.clear();
      $scripts().replaceChildren();
      frames.clear();
      hideBodies();
      world.holdStill(false);
      world.pressToWalk(true);
    },
    enterRoom(next: Place) {
      place = next;
      mine = {};
      for (const [key, value] of Object.entries(localStorage)) {
        if (!key.startsWith(KEPT)) continue;
        const name = key.slice(KEPT.length);
        const here = `${next.url}:`;
        if (name.startsWith("http") && !name.startsWith(here)) continue;
        mine[name.startsWith(here) ? name.slice(here.length) : name] = JSON.parse(value);
      }
      const fronts = frontDoors(next.map, next.wam);
      areas = [
        ...next.wam.areas.map((area: Area) => ({
          kind: "drawn",
          name: area.name,
          middle: middleOfBox(area),
          holds: (at: Point) => holdsMiddle(at, reachOf(area, fronts)),
        })),
        ...objectsOf(next.map.layers).map((area) => ({
          kind: "map",
          name: area.name,
          middle: middleOfBox(area),
          holds: (at: Point) => holdsMiddle(at, area),
        })),
      ];
      const script = next.map.properties?.find(({ name }) => name === "script")?.value;
      if (typeof script === "string" && script) runScript(new URL(script, next.mapUrl).href);
    },
    came(person: Person) {
      if (!place || person.id === place.me.id) return;
      place.people = [...place.people.filter(({ id }) => id !== person.id), person];
      news("came", person);
    },
    left(id: string) {
      menu.left(id);
      if (!place) return;
      place.people = place.people.filter((person) => person.id !== id);
      news("left", { id });
    },
    shows(note: { id: string; name: string; value: unknown }) {
      const person = place?.people.find(({ id }) => id === note.id);
      if (person) person.state = { ...person.state, [note.name]: note.value };
      news("shows", note);
    },
    remembers(note: { name: string; value: unknown }) {
      if (place) place.remembered[note.name] = note.value;
      news("remembers", note);
    },
    event: (note: { name: string; data: unknown; from: string }) => news("event", note),
  };
}

const objectsOf = (layers: Layer[]) =>
  [...allLayers(layers)]
    .flatMap(([, { objects }]) => objects ?? [])
    .filter((one) => (one.class || one.type) === "area");

/** As `standsIn`, for a place counted from the middle. */
function holdsMiddle(at: Point, area: Parameters<typeof standsIn>[1]): boolean {
  return standsIn(fromMiddle(at), area);
}
