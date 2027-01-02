import {
  inject,
  provideClientGlobalConfig,
  provideClientModules,
  provideLoadMap,
  provideMmorpg,
  RpgClientEngine,
  RpgGui,
  startGame,
  WebSocketToken,
  withMobile,
  type MobileGuiOptions,
} from "@rpgjs/client";
import { Animation, Direction } from "@rpgjs/common";
import {
  allLayers,
  exitsOf,
  frontDoors,
  feetOf,
  fromMiddle,
  gridOf,
  type Box,
  MIDDLE_ABOVE_FEET,
  type Point,
  soundMapOf,
  standsIn,
  areaCalled,
  TILE,
  toMiddle,
  type PropChange,
  propWallsOf,
  squareAside,
  wallsOf,
  cellOf,
  middleOf,
} from "../world/room";
import {
  FIGURES_PATH,
  LIT_EVENT,
  LURK_EVENT,
  type LurkNews,
} from "../../../packages/api/src/chat/rp-lurk-view";
import { parseNoise } from "../shared/sounds";
import { waysThere } from "../world/crossings";
import { reaching } from "../world/paths";
import { roundCorner } from "../world/corners";
import { type Doorway, inPixels } from "../world/doors";
import { type Facing, facingOf } from "../world/facing";
import { quicken, WALK } from "../world/pace";
import { leaveTicket, loadAgain, placeBefore, rememberSpot } from "./again";
import { backButton, type Layer } from "./back";
import Anchor from "./anchor.ce";
import { drawRoom, readRoom } from "./draw";
import { hearingIn } from "./hearing";
import { EMOTES } from "../world/emotes";
import { propEditor } from "./editor";
import { emoteRow } from "./emotes";
import { HOMES_CHANGED, homesHere } from "./homes";
import { fallenHere } from "./fallen";
import { heldHere } from "./held";
import { indoorDoors } from "./indoor-doors";
import Room from "./room.ce";
import { roomLight } from "./room-light";
import { OVER_DARK, roomDark } from "./dark";
import { leading } from "./leading";
import { type CrossNote, crossings } from "./crossings";
import { crossingMarks, ropesOf } from "./crossing-marks";
import { lanternButton } from "./lantern";
import { look } from "./look";
import { lookingKeys } from "./looking";
import { roomTracks } from "./tracks";
import { controller } from "./controller";
import { LANTERN, PITCH_DARK_VARIABLE } from "../shared/dark";
import { skyOutside } from "../shared/outside";
import { spotsIn } from "../shared/room-light";
import { isWet } from "../shared/weather";
import { townMoves } from "./moves";
import { hasWheels, sizeOf } from "../../../packages/api/src/chat/rp-moves";
import { type Person, startScripts } from "./scripts";
import { cameraSwitch } from "./camera";
import { roomCurtain, whenDrawn } from "./curtain";
import { floatingCameras } from "./floating";
import { accountOf, isBlocked, microphone, VOICE_LOST } from "./people";
import {
  bodyOf,
  LOOK_MS,
  lookAsUsual,
  lookAt,
  moveView,
  onMap,
  showBubble,
  showBusy,
  showEmote,
  showPerson,
  showStill,
  showThin,
  showWhole,
  showCamera,
  showTalking,
  whoIsAt,
  isPersonShown,
} from "./screen";
import { seatsHere } from "./seats";
import { forGuest, forVisitor, settingsScreen, withoutVoice } from "./settings";
import { mobileControls, onMobileControlsChange, setWorldInteractionLayout } from "./interaction";
import { settle } from "./settle";
import { type NamedBox, roomSounds } from "./sounds";
import { gameSoundscapes } from "./soundscapes";
import { stageVoice } from "./stage";
import { walkSteadily } from "./steady";
import { touchStick } from "./stick";
import type { Busy } from "../server/busy";
import type { DragNote } from "../server/fallen";
import { UNSEEN } from "../server/unseen";
import type { VoicePass } from "../server/voice-server";
import { NORMAL, voices } from "./voice";
import { placing } from "./placing";
import { directFigures } from "./direct-figures.ts";
import {
  heightOf,
  heightPressed,
  onGroundOnly,
  overGround,
  roofsOf,
  standingAt,
  standingThere,
  zOf,
} from "../world/roofs";
import { reached } from "../world/reach";
import { SEATED, type Seat, type Seated, SITS } from "../world/seats";
import { walking } from "./walk";
import { watchedGround } from "./watched";
import { roomWeather } from "./weather";
import { weatherSound } from "./weather-sound";

/** As the server wrote it into the page. */
const SITE_NAME = document.title;
const PERSON = "person:";
/** The figures our server draws: a row for each way they face, a step to each side of standing. */
const ROWS: Record<string, number> = {
  [Direction.Down]: 0,
  [Direction.Left]: 1,
  [Direction.Right]: 2,
  [Direction.Up]: 3,
};
const STANDING = 1;
const STRIDE = [0, 1, 2, 1];
const STEP = 8;
/** The live game's keys: arrows, WASD, and ZQSD for French keyboards. */
const KEYS = {
  up: ["up", "w", "z"],
  left: ["left", "a", "q"],
  down: ["down", "s"],
  right: ["right", "d"],
  // Shift runs, and there is no dashing here.
  dash: [],
};
/** A single key, as a step to that side. */
const WAYS: Record<string, Point> = {
  [Direction.Up]: { x: 0, y: -1 },
  [Direction.Down]: { x: 0, y: 1 },
  [Direction.Left]: { x: -1, y: 0 },
  [Direction.Right]: { x: 1, y: 0 },
};
/** Anything longer or further than this was no tap. */
const TAP_MS = 250;
const TAP_PX = 10;
/** A page over the game that grows by a line at a time is only looked at once it is done. */
const PAGE_RESTS_MS = 250;
const stick = touchStick();
const TOUCH_STICK: MobileGuiOptions & { id: string } = {
  id: "touch-stick",
  joystick: { outerColor: look("panel"), innerColor: look("action"), ...stick.hears },
  buttons: { action: false, back: false, dash: false },
};
/**
 * Further than this from where the server has them, they are put right. It is as far as somebody who
 * ran glides on after their last step: the server only tells of that once they stand.
 */
const CORRECTED_PX = 30;
/** Whoever walks without a key held stands again this long after the last step, once they are still. */
const STANDS_MS = 160;
/** Longer than being put back takes. */
const BACK_MS = 3000;
/** The game hides them from others in the room. */
const HIDDEN =
  "Not everybody here can see you now. Whoever can't see you can't hear your voice either.";
const HIDDEN_MS = 8000;
/** An id nobody has, so that the view follows nobody. */
const NOBODY = "-";

/** What the server gives whoever it lets into a room. */
export interface Entrance {
  ticket: string;
  id: string;
  room: string;
  wamUrl: string;
  roomName: string;
  name: string;
  uuid: string;
  picture: string;
  /** Where our own screens are. */
  pagesUrl: string;
  tags: string[];
  /** From another world, without an account here. */
  isGuest: boolean;
  isVisitor: boolean;
  token: string;
  iceServers: RTCIceServer[];
  voicePass?: VoicePass;
  /** Whether browsers may call each other. Without a voice server either, nobody has a voice here. */
  directCalls: boolean;
  /** The world suggests a touch layout; Settings can override it for this browser. */
  interactionPromptLayout?: "bottom" | "thumb";
  /** They wake up here, so the picture comes slowly. */
  wakesUp?: boolean;
}

/** A figure nobody has seen yet is still being drawn when it is first asked for. */
async function drawn(picture: string): Promise<void> {
  for (const wait of [0, 500, 1500, 4000]) {
    await new Promise((go) => setTimeout(go, wait));
    if (
      await fetch(picture, { cache: "reload" }).then(
        ({ ok }) => ok,
        () => false,
      )
    )
      return;
  }
}

/** The creatures out of the books: eight steps after the one standing, on sheets our app keeps. */
const CREATURE_ROWS: Record<string, number> = {
  [Direction.Down]: 2,
  [Direction.Left]: 1,
  [Direction.Right]: 3,
  [Direction.Up]: 0,
};
const CREATURE_STRIDE = [1, 2, 3, 4, 5, 6, 7, 8];
const isCreature = (picture: string): boolean => picture.startsWith(`${FIGURES_PATH}/`);

const spritesheetResolver = (pagesUrl: () => string) => async (id: string) => {
  if (!id.startsWith(PERSON)) return undefined;
  const picture = id.slice(PERSON.length);
  const isWide = isCreature(picture);
  if (!isWide) await drawn(picture);
  const [rows, standing, stride, step] = isWide
    ? ([CREATURE_ROWS, 0, CREATURE_STRIDE, STEP / 2] as const)
    : ([ROWS, STANDING, STRIDE, STEP] as const);
  const { width, height } = sizeOf(picture);
  return {
    id,
    // From the feet, which stay as they are for everybody: so does where they fit through.
    displayScale: [width, height],
    image: isWide ? `${pagesUrl()}${picture}` : picture,
    width: isWide ? 576 : 192,
    height: 256,
    framesWidth: isWide ? 9 : 3,
    framesHeight: 4,
    textures: {
      [Animation.Stand]: {
        animations: ({ direction }: any) => [
          [{ time: 0, frameX: standing, frameY: rows[direction] }],
        ],
      },
      [Animation.Walk]: {
        animations: ({ direction }: any) => [
          [
            ...stride.map((frameX, i) => ({ time: i * step, frameX, frameY: rows[direction] })),
            { time: stride.length * step },
          ],
        ],
      },
    },
  };
};

/** Asks to be let into a room. Leaves the page when they have to sign in or belong elsewhere. */
export async function askIn(
  room: string,
  /** The ticket they have, at a door. Or the one the page before this had. */
  tickets: { ticket?: string; left?: string },
): Promise<Entrance | undefined> {
  const answer = await fetch("/enter", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ room, ...tickets }),
  });
  const said = await answer.json();
  if (said.ticket) return said;
  if (said.refused) throw new Refused(said.refused, said.title, said);
  location.href =
    said.goTo ?? `/login-screen?playUri=${encodeURIComponent(new URL(room, location.href).href)}`;
  return undefined;
}
export class Refused extends Error {
  constructor(
    message: string,
    readonly title = "You can't go in",
    readonly who: { isGuest?: boolean; isVisitor?: boolean; isOver?: boolean } = {},
  ) {
    super(message);
  }
}

interface Told {
  moved(door: Doorway): void;
  remembered(name: string): unknown;
}
async function prepare(entrance: Entrance, { moved, remembered }: Told) {
  const { wam, map, mapUrl, book } = await readRoom(entrance.wamUrl);
  const { props } = book;
  const drawn = await drawRoom(map, mapUrl, wam, book);
  for (const rope of ropesOf(map)) drawn.stand(rope);
  let grid = gridOf(map, wam, props);
  /** The same on the roofs, by how high they are. */
  const roofGrids = new Map<number, number[][]>();
  const gridAt = (height: number): number[][] => {
    if (!height) return grid;
    let known = roofGrids.get(height);
    if (!known) roofGrids.set(height, (known = gridOf(map, wam, props, height)));
    return known;
  };
  const fronts = frontDoors(map, wam);
  const doors = indoorDoors({
    map,
    wam,
    drawn,
    grid,
    sound: soundMapOf(map, wam, props),
    moved,
  });
  /** Every place with a name: drawn by staff, or in the map file. */
  const named = [
    ...wam.areas,
    ...[...allLayers(map.layers)].flatMap(([, { objects }]) => objects ?? []),
  ] as NamedBox[];
  const weather = roomWeather(map, drawn, remembered, named);
  const isIn = (shut: Box[], column: number, row: number) =>
    shut.some(
      ({ x, y, width, height }) =>
        x < (column + 1) * TILE &&
        x + width > column * TILE &&
        y < (row + 1) * TILE &&
        y + height > row * TILE,
    );
  return {
    entrance,
    /** What stops people this high, with these doors shut. Those are all on the ground. */
    gridWith: (shut: Box[], height = 0) =>
      gridAt(height).map((line, row) =>
        line.map((solid, column) => (solid || (!height && isIn(shut, column, row)) ? 1 : 0)),
      ),
    /** The same for one square. Off the map nobody can stand. */
    isSolid: (shut: Box[], height: number, column: number, row: number): boolean =>
      gridAt(height)[row]?.[column] !== 0 || (!height && isIn(shut, column, row)),
    wam,
    map,
    mapUrl,
    drawn,
    book,
    light: roomLight(map, drawn, remembered, weather),
    tracks: roomTracks(drawn),
    dark: roomDark(entrance.id, drawn, () => doors.sound()),
    weather,
    named,
    fronts,
    exits: exitsOf(wam, entrance.room, fronts),
    walls: wallsOf(map),
    propWalls: () => propWallsOf(map, wam, props),
    async changeProps(change: PropChange): Promise<void> {
      await drawn.changeProps(change);
      grid = gridOf(map, wam, props);
      roofGrids.clear();
      doors.placeAgain(grid, soundMapOf(map, wam, props));
    },
    doors,
  };
}
type Prepared = Awaited<ReturnType<typeof prepare>>;

/** What Back closes, the topmost first. */
function overMap(): Layer[] {
  const $ = (id: string) => document.getElementById(id)!;
  /** With the button that shuts it. */
  const box = (id: string, shuts: string): Layer => ({
    watched: $(id),
    isOpen: () => !$(id).hidden,
    close: () => $(shuts).click(),
  });
  const dialogs = [...document.querySelectorAll("dialog")].map((dialog) => ({
    watched: dialog,
    isOpen: () => dialog.open,
    close: () => dialog.requestClose(),
  }));
  return [
    ...dialogs.reverse(),
    box("person", "person-close"),
    box("menu", "menu-open"),
    box("emotes", "emote-open"),
    {
      watched: document.body,
      // Beside the map it is no more in the way than the map is.
      isOpen: () => $("side").offsetWidth > innerWidth / 2,
      close: () => $("side-close").click(),
    },
  ];
}

/** Resolves once they stand in the room. */
export async function play(
  first: Entrance,
  /** With a reason when staff removed them. */
  lost: (room: string, at: Point, removed?: string) => void,
): Promise<void> {
  setWorldInteractionLayout(first.interactionPromptLayout);
  const told: Told = {
    moved: ({ sound, open, opening }) =>
      void sounds.door(sound, open ? "open" : "shut", inPixels(opening)),
    remembered: (name) => scripts.remembered(name),
  };
  let here: Prepared = await prepare(first, told);
  let ticket = first.ticket;
  addEventListener("pagehide", () => leaveTicket(ticket));
  const curtain = roomCurtain(document.getElementById("curtain")!);
  let isMoving = false;
  let isInside = false;
  let stoodAt: Point = { x: 0, y: 0 };
  let shutDoors: Box[] = [];

  /** On the way in they stand nowhere yet: then they come back by the door. */
  const disconnected = () => lost(isInside ? here.entrance.room : "", stoodAt);
  await startGame({
    providers: [
      provideLoadMap((id) => {
        if (id !== here.entrance.id) throw new Error(`Not on the way to ${id}`);
        return {
          id,
          component: Room,
          width: here.map.width * TILE,
          height: here.map.height * TILE,
          hitboxes: here.walls,
          data: { ground: here.drawn.ground, standing: here.drawn.standing },
        };
      }),
      provideClientGlobalConfig({
        keyboardControls: KEYS,
        diagonalMovement: true,
        prediction: { correctionThreshold: CORRECTED_PX },
        // Others are drawn walking to where they are in as long as the next news takes, and no longer.
        remoteSmoothing: { factor: 1 },
      } as any),
      provideClientModules([
        {
          engine: { onConnectError: disconnected },
          spritesheetResolver: spritesheetResolver(() => here.entrance.pagesUrl),
          sprite: { componentsInFront: [Anchor] },
          // Each time RPG-JS loads a room's walls it forgets everything else that is solid there.
          sceneMap: {
            onPhysicsInit(scene: typeof engine.sceneMap) {
              scene.replaceStreamedStaticHitboxes("props", here.propWalls());
              scene.replaceStreamedStaticHitboxes("doors", onGroundOnly(here.map, shutDoors));
            },
          },
        } as any,
        withMobile(TOUCH_STICK),
      ]),
      // Each tab is its own visit. The ticket opens the socket of the room they were let into.
      provideMmorpg({
        connectionIdScope: "ephemeral",
        // Left alone it asks for wss anywhere but on localhost itself, and play.*.localhost is http.
        socketOptions: { protocol: location.protocol === "https:" ? "wss" : "ws" },
        query: () => ({ ticket }),
        onConnectionClosed: disconnected,
      }),
    ] as any,
  });
  const engine: any = inject(RpgClientEngine);
  walkSteadily(engine);
  const screens: RpgGui = inject(RpgGui);
  const stickOptions = (): MobileGuiOptions => {
    // Auto-display keeps these original options until the player's controls are ready.
    TOUCH_STICK.layout = { joystickMargin: mobileControls().margin };
    return { ...TOUCH_STICK };
  };
  const placeStick = () => screens.get<MobileGuiOptions>(TOUCH_STICK.id)?.data.set(stickOptions());
  onMobileControlsChange(placeStick);
  placeStick();
  const socket: any = inject(WebSocketToken);
  /** Players, and the NPCs among them. */
  const people = () =>
    Object.entries<any>({ ...engine.sceneMap.players(), ...engine.sceneMap.events() });
  const footOf = (one: any): Point => ({ x: one.x(), y: one.y(), z: one.z() });
  const feet = (): Point | undefined => {
    const me = engine.sceneMap.players()[engine.playerIdSignal()];
    return me && footOf(me);
  };

  const settling = settle({
    lastStep: () => (engine as any).prediction?.frameCounter ?? 0,
    at: () => (engine.sceneMap.getCurrentPlayer()?.canMove ? feet() : undefined),
    put(spot) {
      const before = feet();
      engine.applyAuthoritativeState(spot);
      const now = feet();
      if (!before || !now) return;
      const shift = { x: now.x - before.x, y: now.y - before.y };
      seats.shifted(shift);
      moves.shifted(shift);
      here.tracks.shifted(engine.playerIdSignal()!, shift);
    },
    furthest: CORRECTED_PX,
    nextPicture: (go) => void requestAnimationFrame(go),
  });
  socket.on("stands", settling.stands);

  /** Where the server says their feet are, whatever steps were still on the way. */
  const putHere = (spot: Point) => {
    settling.forget();
    engine.interruptCurrentPlayerMovement();
    engine.applyAuthoritativeState(spot);
    raise(spot.z);
  };
  /** RPG-JS leaves how high they are to the server's next news. */
  const raise = (z?: number) => {
    if (z !== undefined) engine.sceneMap.players()[engine.playerIdSignal()]?.z.set(z);
  };
  /** Puts their feet there, and has the server do the same. */
  const put = (to: Point) => {
    climbs.stop();
    const spot = standingThere(here.map, to);
    putHere(spot);
    socket.emit("teleport", spot);
  };
  const moves = townMoves({
    me: () => engine.playerIdSignal(),
    send: (value) => socket.emit("show", { name: SITS, value }),
    around: () => here.drawn,
  });
  const lantern = lanternButton((isLit) => {
    socket.emit("show", { name: LANTERN, value: isLit });
    if (isLit) scripts.event({ name: LIT_EVENT, data: {}, from: String(engine.playerIdSignal()) });
  });
  /** Whoever uses Stealth to get past something, by our own server's ids. */
  let hiding: readonly string[] = [];
  let moving: number | undefined;
  const pagesMoved = () => {
    clearTimeout(moving);
    moving = window.setTimeout(() => showStill(scripts.screen.free()), PAGE_RESTS_MS);
  };
  addEventListener("resize", pagesMoved);
  const scripts = startScripts({
    position: () => toMiddle(feet() ?? { x: 0, y: 0 }),
    chair() {
      const seat = seats.seatOf(engine.playerIdSignal());
      return seat && middleOf([seat.column, seat.row]);
    },
    picture: () => here.entrance.picture,
    teleport: (to) => put(fromMiddle(to)),
    walk: (to, speed) => legs.to(toMiddle(standingAt(here.map, fromMiddle(to))), speed),
    slow: (pace) => legs.slow(pace),
    sky: (asked) => {
      const { isOutside } = Object(asked) as { isOutside?: unknown };
      if (isOutside === true) return skyOutside(scripts.remembered, asked, Date.now());
      const { sky: tint, lamps } = here.light.state();
      return { tint, lamps, weather: here.weather.showing() };
    },
    lightOn: (asked) => spotsIn(asked).map((spot) => here.light.on(spot)),
    pointTo: (to) => {
      if (!isInside) return;
      const cell = to && ([Math.floor(to.x / TILE), Math.floor(to.y / TILE)] as [number, number]);
      way.show(here.drawn.ground, { eyes: [], hiding: [], goal: cell });
    },
    lead(to) {
      lead.to(to);
      // On a phone the panel lies over the map they are to walk on.
      if (to) scripts.screen.showMap();
    },
    leadsTo: () => lead.now(),
    follow: (id) => void (held.byDragger || held.byGame || legs.follow(id)),
    look(at, isSmooth) {
      isLookingAround = false;
      engine.setCameraFollow(at ? NOBODY : null, isSmooth ? { time: LOOK_MS } : false);
      const { width, height } = at ?? {};
      if (!at) lookAsUsual();
      else if (!width || !height) lookAt(at, isSmooth, scripts.screen.free);
      else {
        const [x, y] = [at.x - width / 2, at.y - height / 2];
        showWhole({ x, y, width, height }, scripts.screen.free(), isSmooth);
      }
    },
    moveView(by) {
      isLookingAround = false;
      lookFurther(by);
    },
    pagesMoved,
    pressToWalk: (on) => (mayPress = on),
    holdStill(on) {
      holdStill({ byScript: on });
      if (!on) lookBack();
    },
    noise(value) {
      const asked = parseNoise(value);
      const area = asked && here.named.find(({ name }) => name === asked.area);
      if (area) void sounds.door(asked.sound, asked.noise, area);
    },
    send: (message, data) => socket.emit(message, data),
    go,
    leaveFor,
    places: () => Object.fromEntries(people().map(([id, one]) => [id, toMiddle(footOf(one))])),
    hideBodies: (ids) => moves.fight(ids),
    offerFor: (id) => fallen.offerFor(id),
    choose: (look, within) => places.choose(look, within),
    cancelChoice: () => places.leave(),
    directFigures: (ids, restore) => director.start(ids, restore),
    stopDirecting: () => director.end(),
    selectedFigures: () => director.selected(),
    selectFigures: (ids) => director.select(ids),
  });
  const held = {
    ...{
      byScript: false,
      byDragger: false,
      byPlacing: false,
      byDoor: false,
      byCrossing: false,
      byDirect: false,
    },
    /** The game's own server keeps them there. */
    byGame: false,
  };
  function holdStill(change: Partial<typeof held>): void {
    Object.assign(held, change);
    engine.stopProcessingInput = Object.values(held).some(Boolean);
  }
  /** The game hides them from somebody here. */
  let amUnseen = false;
  /** They took the view off their own figure. It goes back there once they may walk again, or do. */
  let isLookingAround = false;
  const isFollowing = () => engine.cameraFollowTargetId() !== NOBODY;
  function lookFurther(by: Point): void {
    if (isFollowing()) engine.setCameraFollow(NOBODY, false);
    moveView(by, scripts.screen.free());
  }
  function lookAroundBy(by: Point): void {
    if (isFollowing()) isLookingAround = true;
    lookFurther(by);
  }
  function lookBack(): void {
    if (!isLookingAround) return;
    isLookingAround = false;
    engine.setCameraFollow(null, { time: LOOK_MS });
    lookAsUsual();
  }
  lookingKeys(KEYS, {
    mayLook: () =>
      isInside &&
      (held.byScript || held.byGame) &&
      !held.byDoor &&
      !document.querySelector("dialog[open]"),
    move: lookAroundBy,
  });
  const places = placing({
    me: () => middle(),
    reached: (at, within) => {
      if (within === "room") {
        const { width, height } = here.map;
        return at.x >= 0 && at.y >= 0 && at.x < width * TILE && at.y < height * TILE ? "ok" : "far";
      }
      const me = middle();
      return me ? reached(here.doors.sound(), me, at, here.map) : "far";
    },
    holdStill(on) {
      if (on) legs.stop();
      holdStill({ byPlacing: on });
    },
  });
  const fallen = fallenHere({
    me: () => engine.playerIdSignal(),
    nameOf: (id) => scripts.people().find((one) => one.id === id)?.name ?? "them",
    screen: scripts.screen,
    send: (message, data) => socket.emit(message, data),
    drags: (on) => legs.drag(on),
    held(on) {
      if (on) legs.stop();
      holdStill({ byDragger: on });
    },
    put(at) {
      engine.applyAuthoritativeState(at);
      raise(at.z);
    },
    come: async (url) => {
      await go(url, true);
      return isMoving;
    },
  });
  const kept = heldHere({
    feet,
    put: putHere,
    held(on) {
      if (on === held.byGame) return;
      if (on) legs.stop();
      holdStill({ byGame: on });
      if (!on) lookBack();
    },
    screen: scripts.screen,
    send: (message) => socket.emit(message),
  });
  socket.on("held", kept.told);
  /** The game's own server turned them, or had them sit down or stand up. */
  socket.on(
    "posed",
    async ({ at, faces, sits }: { at?: Point; faces?: Facing; sits?: boolean }) => {
      if (sits === false) return moves.sit(false);
      legs.stop();
      if (at) putHere(at);
      if (faces) engine.sceneMap.getCurrentPlayer()?.changeDirection(faces);
      if (!sits) return;
      // Once they are drawn there: a step would have them stand up again.
      for (let picture = 0; picture < 2; picture++)
        await new Promise((go) => requestAnimationFrame(go));
      moves.sit(true);
    },
  );
  socket.on("fallen", fallen.lie);
  let busy: Busy = {};
  socket.on("busy", (now: Busy) => (busy = now));
  socket.on("pulled", fallen.pulled);
  socket.on("drag", (note: DragNote) => void fallen.told(note));

  const climbs = crossings({
    map: () => here.map,
    feet: () => (isInside && !isMoving ? feet() : undefined),
    isHeld: () =>
      engine.stopProcessingInput ||
      moves.isFight() ||
      fallen.isDown(engine.playerIdSignal()) ||
      !!seats.seatOf(engine.playerIdSignal()),
    held: (on) => holdStill({ byCrossing: on }),
    put: putHere,
    send: (id) => socket.emit("climb", id),
    screen: scripts.screen,
  });
  socket.on("climb", (note: CrossNote) => climbs.told(note));

  const marks = crossingMarks({
    here: () => (isInside ? { map: here.map, ...here.drawn } : undefined),
    isHidden: () => moves.isFight() || held.byGame,
  });

  let toldSitting = (_isSitting: boolean) => {};
  const seats = seatsHere({
    me: () => String(engine.playerIdSignal()),
    feet: () => (isInside ? feet() : undefined),
    looks: () => engine.sceneMap.players()[engine.playerIdSignal()]?.direction() ?? "down",
    picture: () => here.entrance.picture,
    isHeld: () =>
      engine.stopProcessingInput || moves.isFight() || fallen.isDown(engine.playerIdSignal()),
    send: (seat) => socket.emit("sit", seat),
    walk: ({ column, row }) => legs.beside([column, row]),
    screen: scripts.screen,
    changed(isSitting) {
      if (isSitting) {
        legs.stop();
        moves.sit(false);
      }
      toldSitting(isSitting || moves.isSitting());
    },
  });

  /** Whoever is dragged along isn't told when the door is shut to them: who drags them is. */
  async function go(url: string, isDragged = false): Promise<void> {
    const to = new URL(url, here.entrance.room);
    if (to.origin !== location.origin) return void (location.href = to.href);
    if (isMoving) return;
    isMoving = true;
    try {
      const entrance = await askIn(to.pathname + to.hash, { ticket });
      if (!entrance) return;
      // They are let in. From here on they see nothing of the way, and don't walk on in the dark.
      legs.stop();
      holdStill({ byDoor: true });
      const [next] = await Promise.all([prepare(entrance, told), curtain.close()]);
      sounds.leave();
      soundscapes.leave();
      shutDoors = [];
      director.leave();
      scripts.leaveRoom();
      moves.leave();
      seats.leave();
      fallen.leave();
      kept.leave();
      climbs.stop();
      busy = {};
      amUnseen = false;
      lantern.leave();
      editor.leave();
      places.leave();
      homes.leave();
      watched.clear();
      way.clear();
      lead.leave();
      isInside = false;
      here = next;
      voice.enter(entrance.voicePass);
      ticket = entrance.ticket;
      back.moved(new URL(entrance.room).pathname);
      socket.emit("go", ticket);
    } catch (error) {
      isMoving = false;
      holdStill({ byDoor: false });
      void curtain.open();
      if (!(error instanceof Refused)) console.error(error);
      if (isDragged) return;
      scripts.screen.tell(
        error instanceof Refused ? error.title : "The door won't open",
        error instanceof Refused
          ? error.message
          : "Something went wrong on the way. Try again in a moment.",
      );
    }
  }
  /** Through a door to another world, on a site of its own. */
  async function leaveFor(to: string): Promise<void> {
    if (isMoving) return;
    isMoving = true;
    const { room } = here.entrance;
    try {
      const answer = await fetch("/leave", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to, ticket }),
      });
      const said = await answer.json();
      if (said.refused) throw new Refused(said.refused, said.title);
      legs.stop();
      holdStill({ byDoor: true });
      rememberSpot(room, stoodAt);
      await curtain.close();
      location.assign(said.go ?? `/login-screen?playUri=${encodeURIComponent(room)}`);
    } catch (error) {
      isMoving = false;
      if (!(error instanceof Refused)) console.error(error);
      scripts.screen.tell(
        error instanceof Refused ? (error.title ?? "This way is shut") : "The door won't open",
        error instanceof Refused ? error.message : "Something went wrong. Try again in a moment.",
      );
    }
  }
  // Back from there with the browser's own button: some browsers show the page as it was left.
  addEventListener("pageshow", ({ persisted }) => persisted && location.reload());

  // The server stops people at shut doors. Knowing where, our own steps stop there at once.
  socket.on("doors", (shut: Box[]) => {
    shutDoors = shut;
    engine.sceneMap.replaceStreamedStaticHitboxes("doors", onGroundOnly(here.map, shut));
  });
  const layProps = () => engine.sceneMap.replaceStreamedStaticHitboxes("props", here.propWalls());
  let propsLaid = Promise.resolve();
  socket.on("props", (change: PropChange) => {
    propsLaid = propsLaid
      .then(async () => {
        const there = here;
        if (change.room !== there.entrance.id) return;
        const height = () => heightOf(feet() ?? { x: 0, y: 0 });
        const [level, before] = [height(), there.gridWith([], height())];
        await there.changeProps(change);
        if (here !== there || !isInside) return;
        layProps();
        if (height() === level) stepAside(before, level);
        editor.look();
      })
      .catch((error) => console.error("Could not change the props", error));
  });
  /** Something solid was put down right on them. */
  function stepAside(before: number[][], height: number): void {
    const at = middle();
    if (!at) return;
    const [now, cell] = [here.gridWith([], height), cellOf(at)];
    const isUnder = (grid: number[][]) => grid[cell[1]]?.[cell[0]] === 1;
    const free = isUnder(now) && !isUnder(before) && squareAside(before, now, cell);
    if (free) put({ ...fromMiddle(middleOf(free)), z: zOf(height) });
  }
  socket.on("seats", seats.changed);
  const back = backButton(overMap(), () => location.reload());

  const arrived = Promise.withResolvers<void>();
  socket.on(
    "room",
    ({
      people,
      remembered,
      seats: free,
      z,
    }: {
      people: Person[];
      remembered: Record<string, unknown>;
      seats: Seat[];
      z: number;
    }) => {
      const { entrance, wam, map, mapUrl, drawn, dark, doors } = here;
      setWorldInteractionLayout(entrance.interactionPromptLayout);
      const { name, uuid, tags, token } = entrance;
      document.title = `${entrance.roomName} · ${SITE_NAME}`;
      isMoving = false;
      isInside = true;
      raise(z);
      holdStill({ byDoor: false });
      layProps();
      standingIn = undefined;
      scripts.enterRoom({
        me: { id: engine.playerIdSignal(), uuid, name, tags, token },
        url: entrance.room,
        pagesUrl: entrance.pagesUrl,
        mapUrl,
        map,
        wam,
        drawn,
        dark,
        doors,
        people,
        remembered,
      });
      director.enter({
        pagesUrl: entrance.pagesUrl,
        url: entrance.room,
        token,
        tags,
        width: map.width * TILE,
        height: map.height * TILE,
      });
      soundscapes.enter({ id: entrance.room, pagesUrl: entrance.pagesUrl, token });
      scripts.screen.addButton({ id: "manytowns-map", label: "Map" }, () => {
        scripts.screen.openModal(
          { title: "Map", src: `${here.entrance.pagesUrl}/chat/map`, allowApi: true },
          () => {},
        );
      });
      amUnseen = people.some(
        ({ id, state }) => id === String(engine.playerIdSignal()) && state[UNSEEN] === true,
      );
      seats.enter(free, people);
      editor.enter({
        wam,
        book: here.book,
        placed: drawn.placed,
        width: map.width * TILE,
        height: map.height * TILE,
        uuid,
        tags,
        token,
      });
      homes.enter({ wam, token, pagesUrl: entrance.pagesUrl });
      // At once, or a dark room shows bright for a moment.
      lookAround();
      legs.arrive();
      const isDrawn = whenDrawn(() => !!bodyOf(engine.playerIdSignal()));
      void curtain.open(isDrawn);
      void isDrawn.then(arrived.resolve);
      const before = placeBefore(entrance.room);
      if (!before) return;
      const { x, y } = toMiddle(before);
      const isSolid = here.isSolid([], heightOf(before), ...cellOf({ x, y }));
      // Something may stand there since the map changed: then they stay at the way in.
      if (isSolid) return;
      put(before);
      // They left by that door: finding themselves in it again is not going through it.
      const door = here.exits.find((exit) => standsIn(before, exit));
      if (door) backIn = { to: door.to, until: Date.now() + BACK_MS };
    },
  );
  const middle = () => {
    const at = isInside && feet();
    return at ? toMiddle(at) : undefined;
  };
  /** For the rain: over a roof they are under none. */
  const underRoof = () => {
    const at = middle();
    return at && !heightOf(at) ? at : undefined;
  };
  const lookAround = () => {
    if (!isInside) return;
    here.weather.look(underRoof(), here.light.darkness());
    here.light.look();
  };
  // Their own keys and stick come first: they end a walk of the figure's own.
  const walk = engine.processInput.bind(engine);
  /** Our server is sent the step as it was turned, so it walks them the same way as we do. */
  const process = (input: any) => {
    const at = isInside && feet();
    const { direction = input?.input, vector = WAYS[direction] } = Object(input?.input);
    const turned =
      at &&
      vector &&
      roundCorner(at, vector, (...square) => here.isSolid(shutDoors, heightOf(at), ...square));
    return walk(turned ? { input: { type: "move", direction, vector: turned } } : input);
  };
  engine.processInput = (input: any) => {
    if (!engine.stopProcessingInput) {
      legs.stop();
      lookBack();
      const { direction = input?.input, vector = WAYS[direction] } = Object(input?.input);
      if (vector && climbs.walks(vector)) return;
    }
    return process(input);
  };
  let faces: Facing | undefined;
  const towards = (vector: Point) => {
    const direction = (faces = facingOf(vector, faces));
    return { input: { type: "move", direction, vector } };
  };
  /**
   * RPG-JS counts somebody as walking while a key is held. Without one, their figure takes its first
   * step over and over, once for each picture, and seems to glide.
   */
  let stands: ReturnType<typeof setTimeout> | undefined;
  const moveLegs = () => {
    const me = engine.sceneMap.getCurrentPlayer();
    if (!me?.canMove) return;
    if (!me.animationPlayback()) me.animationPlayback.set({ name: Animation.Walk });
    clearTimeout(stands);
    stands = setTimeout(() => me.animationPlayback.set(null), STANDS_MS);
  };
  stick.walks((way) => {
    if (!isInside || engine.stopProcessingInput) return;
    moveLegs();
    void engine.processInput(towards(way));
  });
  const legs = walking({
    at: middle,
    map: () => here.map,
    grid: (height) => here.gridWith(shutDoors, height),
    cross: climbs.cross,
    placeOf: (id) => scripts.places()[id],
    put: (to) => put(fromMiddle(to)),
    setPace(pace) {
      const me = engine.sceneMap.players()[engine.playerIdSignal()];
      // At once here too, or our own steps run ahead of the server's.
      if (me) me.speed = WALK * pace;
      quicken(engine.sceneMap.getBody(engine.playerIdSignal()));
      socket.emit("pace", pace);
    },
    step(way) {
      // A script walks people who may not walk themselves.
      const isHeld = engine.stopProcessingInput;
      if (!isHeld) lookBack();
      engine.stopProcessingInput = false;
      moveLegs();
      void process(towards(way));
      engine.stopProcessingInput = isHeld;
    },
  });
  for (const [type, on] of [
    ["keydown", true],
    ["keyup", false],
  ] as const) {
    addEventListener(type, ({ key }) => key === "Shift" && legs.run(on));
  }
  addEventListener("blur", () => legs.run(false));
  controller({
    run: legs.run,
    act: () => scripts.screen.act(),
    back: () => document.querySelector<HTMLDialogElement>("dialog[open]")?.requestClose(),
    isBusy: () => document.querySelector("dialog[open]") !== null,
    ready: () =>
      scripts.screen.openBanner({
        text: "Controller ready. The stick walks. Of the four buttons, hold the left one to run, press the bottom one to open doors and talk.",
        timeToClose: 8000,
      }),
  });
  const hearing = hearingIn({
    walls: () => here.doors.sound(),
    muffler: (door) => here.doors.muffler(door),
  });
  const sounds = roomSounds({
    me: () => {
      const at = middle();
      return at && overGround(at);
    },
    areas: () => here.named,
    burning: () => here.light.burning(),
    hearing,
    token: () => here.entrance.token,
    fire: () => soundscapes.fire(),
  });
  const soundscapes = gameSoundscapes({
    me: () => {
      const at = middle();
      return at && overGround(at);
    },
    hearing,
    ducked: () => (document.getElementById("modal") as HTMLDialogElement).open,
  });
  settingsScreen(
    () => again(),
    () => camera.again(),
    () => here.entrance.pagesUrl,
  );
  if (first.isGuest) forGuest();
  if (first.isVisitor) forVisitor();
  if (!first.directCalls && !first.voicePass) withoutVoice();
  const editor = propEditor({
    me: middle,
    changed: () => socket.emit("props"),
    stepAside: scripts.screen.furnishing,
    look: {
      by: lookAroundBy,
      back: lookBack,
      isAway: () => isLookingAround,
      free: scripts.screen.free,
    },
  });
  const director = directFigures({
    visible() {
      const positions = new Map(people());
      return scripts.people().flatMap(({ id, uuid }) => {
        const one = positions.get(id);
        return one && uuid.startsWith("placed:") && isPersonShown(id)
          ? [{ id: uuid, at: feetOf(footOf(one)) }]
          : [];
      });
    },
    hit(x, y) {
      const id = whoIsAt(x, y, String(engine.playerIdSignal()));
      return scripts.people().find((one) => one.id === id)?.uuid;
    },
    blocked: () =>
      !isInside ||
      !!document.querySelector("dialog[open]") ||
      !document.getElementById("props")!.hidden ||
      !document.getElementById("placing")!.hidden,
    hold(on) {
      if (on) legs.stop();
      holdStill({ byDirect: on });
    },
    pan: lookFurther,
    look(at) {
      engine.setCameraFollow(NOBODY, false);
      showWhole({ ...at, width: 0, height: 0 }, scripts.screen.free(), false);
    },
    back() {
      engine.setCameraFollow(null, { time: LOOK_MS });
      lookAsUsual();
    },
    me: () => {
      const at = feet();
      return at && feetOf(at);
    },
    selected: (ids, notice) => scripts.figuresSelected(ids, notice),
  });
  const homes = homesHere({
    feet: () => (isInside ? feet() : undefined),
    screen: scripts.screen,
    tell: () => socket.emit("event", { name: HOMES_CHANGED, data: {} }),
    mayFurnish: editor.mayFurnish,
    furnish: editor.furnish,
  });
  emoteRow((which) => socket.emit("emote", which), {
    change() {
      const chair = seats.ahead();
      if (seats.seatOf(engine.playerIdSignal())) seats.getUp();
      else if (chair && !moves.isSitting()) seats.sit(chair);
      else moves.sit(!moves.isSitting());
    },
    isOffered: () =>
      moves.isSitting() ||
      !!seats.seatOf(engine.playerIdSignal()) ||
      !!seats.ahead() ||
      !hasWheels(here.entrance.picture),
    told(tell) {
      toldSitting = tell;
      moves.onSit(tell);
    },
  });
  const voice = voices({
    me: () => {
      const at = middle();
      return (
        at && {
          id: engine.playerIdSignal(),
          uuid: here.entrance.uuid,
          state: {},
          ...overGround(at),
        }
      );
    },
    others: () => {
      const places = isInside ? scripts.places() : {};
      return scripts.people().flatMap((one) => {
        const at = places[one.id];
        const { id, uuid, state } = one;
        return at && !one.isNpc ? [{ id, uuid, state, ...overGround(at) }] : [];
      });
    },
    hearing,
    fromStage: stageVoice(
      {
        areaCalled: (name) => areaCalled(name, here.map, here.wam),
        remembered: scripts.remembered,
        hearing,
      },
      NORMAL,
    ),
    together: () => scripts.together(),
    mayCall: () => here.entrance.directCalls,
    lost(isLost, isInUse) {
      showMicrophone();
      if (isLost && isInUse) scripts.screen.tell(VOICE_LOST.title, VOICE_LOST.went);
    },
    iceServers: () => here.entrance.iceServers,
    isBlocked,
    send: (to, data) => socket.emit("call", { to, data }),
    talking: showTalking,
    show: (id, video) => showCamera(id, video, id === engine.playerIdSignal()),
  });
  voice.enter(here.entrance.voicePass);
  socket.on("call", ({ from, data }: any) => voice.take(from, data));
  const {
    mute,
    again,
    show: showMicrophone,
  } = microphone(voice.speak, scripts.screen.tell, voice.isLost);
  socket.on("mute", mute);
  const camera = cameraSwitch(voice.film, scripts.screen.tell, voice.isLost);
  floatingCameras();
  // Not by itself: it would cut them off in the middle of a sentence or a fight.
  socket.on("changed", () =>
    scripts.screen.offer("changed", "This place has changed. See it now", () =>
      curtain.close().then(() => loadAgain(here.entrance.room, stoodAt)),
    ),
  );
  socket.on("removed", (message: string) => {
    lost(here.entrance.room, stoodAt, message);
  });
  Object.assign(window, { voiceLevels: voice.levels, soundLevels: sounds.levels });

  let mayPress = true;
  let pressed: PointerEvent | undefined;
  const walkTo = (x: number, y: number) => {
    const spot = onMap(x, y);
    const canWalk = mayPress && isInside && !engine.stopProcessingInput;
    // The spot is on the ground, and a figure's middle is above it.
    if (!spot || !canWalk) return;
    const [column, row] = [Math.floor(spot.x / TILE), Math.floor(spot.y / TILE)];
    const door = here.fronts.find(
      ({ x, y, width }) =>
        row === Math.round(y / TILE) &&
        column >= Math.round(x / TILE) &&
        column < Math.round((x + width) / TILE),
    );
    const from = heightOf(feet() ?? { x: 0, y: 0 });
    const height = door ? (door.level ?? 0) : heightPressed(here.map, [column, row], from);
    legs.near({ x: spot.x, y: spot.y - MIDDLE_ABOVE_FEET, z: zOf(height) }, !!door);
  };
  const ground = document.getElementById("rpg")!;
  ground.addEventListener("pointerdown", (event) => (pressed = event), true);
  // On a fight's board people move by pressing squares, and the stick would lie over some.
  let hasStick = true;
  const showStick = (isShown: boolean) => {
    if (isShown === hasStick) return;
    hasStick = isShown;
    if (isShown) screens.display(TOUCH_STICK.id, stickOptions());
    else {
      stick.letGo();
      screens.hide(TOUCH_STICK.id);
    }
  };
  const isOnStick = (x: number, y: number) => {
    const { center, radius } = mobileControls();
    return hasStick && Math.hypot(center.x - x, center.y - y) < radius;
  };
  ground.addEventListener("click", ({ clientX, clientY, timeStamp }) => {
    if (places.press(clientX, clientY)) return;
    const isTouch = pressed?.pointerType === "touch";
    const isForStick = isTouch && isOnStick(clientX, clientY);
    if (!isForStick && editor.press(clientX, clientY, isTouch)) return;
    const id = whoIsAt(clientX, clientY, engine.playerIdSignal());
    if (id) return scripts.press(id, new DOMPoint(clientX, clientY));
    if (!pressed || isForStick) return;
    if (Math.hypot(clientX - pressed.clientX, clientY - pressed.clientY) > TAP_PX) return;
    if (isTouch && timeStamp - pressed.timeStamp > TAP_MS) return;
    const spot = mayPress && isInside && onMap(clientX, clientY);
    if (spot && seats.press(spot)) return;
    const crossing = spot && !engine.stopProcessingInput && marks.at(spot);
    if (crossing) return legs.over(crossing);
    if (isTouch) walkTo(clientX, clientY);
  });
  ground.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (pressed?.pointerType === "mouse") walkTo(event.clientX, event.clientY);
  });
  const me = () => {
    const at = isInside && feet();
    return at ? toMiddle(at) : undefined;
  };
  /** Neither in the dark nor off the edge of the screen. */
  const canSee = ([column, row]: readonly [number, number]) => {
    const spot = { x: (column + 0.5) * TILE, y: row * TILE };
    const [from, to] = [onMap(0, 0), onMap(innerWidth, innerHeight)];
    const isOnScreen =
      !from || !to || (spot.x > from.x && spot.x < to.x && spot.y > from.y && spot.y < to.y);
    return isOnScreen && !here.dark.hides(spot);
  };
  const watched = watchedGround(me, canSee);
  /** To what a page says is next. It says so for as long as it is. */
  const way = watchedGround(me, undefined, 30_000);
  /** The crossing on the way there, or the goal itself when they can walk to it. */
  const crossingBefore = (goal: Box & { level?: number }, at: Point): Box => {
    const end = cellOf({
      x: goal.x + goal.width / 2,
      y: goal.y + goal.height / 2 - MIDDLE_ABOVE_FEET,
    });
    const isReached = reaching((height) => here.gridWith(shutDoors, height));
    const [way] =
      waysThere(
        here.map,
        { cell: cellOf(at), height: heightOf(at) },
        { cell: end, height: goal.level ?? roofsOf(here.map).at(...end) },
        // A door is a square no way ends on.
        (height, start, [column, row]) =>
          isReached(height, start, [column, row]) || isReached(height, start, [column, row + 1]),
      ) ?? [];
    if (!way) return goal;
    const [column, row] = way.near.cell;
    return { x: column * TILE, y: row * TILE, width: TILE, height: TILE };
  };
  const lead = leading({
    me,
    here: () => ({
      ground: here.drawn.ground,
      wamUrl: here.entrance.wamUrl,
      exits: here.exits,
      grid: here.gridWith(shutDoors, heightOf(me() ?? { x: 0, y: 0 })),
      stand: here.drawn.stand,
      first: crossingBefore,
    }),
    isLed: () => way.isGoalShown() || watched.isGoalShown(),
    changed: scripts.leadChanged,
  });
  socket.on("came", (person: Person) => {
    // Somebody who was hidden so far may sit there already.
    if (person.state[SEATED]) seats.told(person.id, person.state[SEATED] as Seated);
    scripts.came(person);
  });
  socket.on("left", ({ id }: { id: string }) => {
    seats.left(id);
    scripts.left(id);
  });
  socket.on("shows", (note: Parameters<typeof scripts.shows>[0]) => {
    if (note.name === SEATED) seats.told(note.id, note.value as Seated | null);
    if (note.name === UNSEEN && note.id === String(engine.playerIdSignal())) {
      amUnseen = !!note.value;
      const text = amUnseen ? HIDDEN : "Everybody here can see you again.";
      scripts.screen.openBanner({ text, timeToClose: HIDDEN_MS });
    }
    scripts.shows(note);
  });
  socket.on("remembers", scripts.remembers);
  socket.on("event", (note: Parameters<typeof scripts.event>[0]) => {
    scripts.event(note);
    if (note.name === "manytowns-game") void soundscapes.refresh();
    if (note.name === HOMES_CHANGED) homes.changed();
    if (note.name === LURK_EVENT && isInside) {
      // Nobody could keep off ground they can't see.
      const over = here.dark.isOn() ? { stand: here.drawn.stand, zIndex: OVER_DARK } : undefined;
      const news = note.data as LurkNews;
      const { uuid } = here.entrance;
      if (news.hiding.includes(uuid) && !hiding.includes(uuid)) lantern.putOut();
      hiding = news.hiding;
      watched.show(here.drawn.ground, news, over);
    }
  });
  socket.on("emoted", ({ id, which }: any) => {
    showEmote(id, EMOTES[which] ?? "");
    moves.gesture(id, which);
  });
  socket.on("said", ({ id, text, kind, ms }: any) => showBubble(id, text, kind, ms));

  // A door opens when somebody steps into it, not when they arrive standing in one.
  let standingIn: string | undefined;
  /** The door they are being put back in, until they stand there. */
  let backIn: { to: string; until: number } | undefined;
  const watchDoors = () => {
    requestAnimationFrame(watchDoors);
    const at = isInside && !isMoving && feet();
    if (!at) return;
    stoodAt = at;
    here.doors.look(toMiddle(at), editor.seesAll());
    const states = new Map(scripts.people().map(({ id, state }) => [id, state]));
    const players = new Set(scripts.people().flatMap(({ id, isNpc }) => (isNpc ? [] : [id])));
    const uuids = new Map(scripts.people().map(({ id, uuid }) => [id, uuid]));
    const mine = engine.playerIdSignal();
    here.dark.look({
      isDark: scripts.remembered(PITCH_DARK_VARIABLE) === true,
      people: people()
        .filter(([id]) => id === mine || players.has(id))
        .map(([id, one]) => ({
          id,
          ...toMiddle(footOf(one)),
          hasLantern: id === mine ? lantern.isLit() : states.get(id)?.[LANTERN] === true,
          isHiding: hiding.includes(uuids.get(id) ?? ""),
        })),
      lamps: here.light.pools(),
      isThin: here.entrance.tags.includes("lightkeeper") || moves.isFight(),
    });
    lantern.look(here.dark.isOn());
    watched.look();
    const walkers = new Map<string, Point>();
    const inSight = new Set<string>();
    const pictures = new Map(
      people().map(([id, one]) => [id, String(one.graphics()[0] ?? "").slice(PERSON.length)]),
    );
    for (const [id, one] of people()) {
      const spot = toMiddle(footOf(one));
      const isUp = heightOf(spot) > 0;
      const isIn = !isUp && here.doors.hides(spot);
      const isSeen = id === mine || (!isIn && !here.dark.hides(spot));
      if (id !== mine) showPerson(id, isSeen);
      if (isSeen) inSight.add(id);
      const isUnseen = id === mine ? amUnseen : states.get(id)?.[UNSEEN] === true;
      showThin(id, isUnseen);
      const does = busy[accountOf(id === mine ? here.entrance.uuid : (uuids.get(id) ?? ""))];
      showBusy(id, [isUnseen && "Unseen", does].filter(Boolean).join(", "));
      // Whoever hides, or fights on the board, must not be given away by their feet.
      if (isSeen && !isUp && !fallen.isDown(id) && !moves.isBoarded(id))
        walkers.set(id, { x: spot.x, y: spot.y + MIDDLE_ABOVE_FEET });
    }
    here.tracks.look(
      walkers,
      here.weather.showing().some(([kind]) => isWet(kind)),
      (id) => hasWheels(pictures.get(id) ?? ""),
    );
    moves.look(
      people().map(([id, one]) => ({
        id,
        picture: pictures.get(id)!,
        facing: ROWS[one.direction()] ?? 0,
        at: { x: one.x(), y: one.y() },
        sits: states.get(id)?.[SITS] === true,
        seat: seats.seatOf(id),
        isSeen: inSight.has(id),
        isDown: fallen.isDown(id),
        isThin: id === mine ? amUnseen : states.get(id)?.[UNSEEN] === true,
      })),
    );
    document.body.classList.toggle("fighting", moves.isFight());
    showStick(!moves.isBoarded(mine) && !editor.isOpen());
    const faces = engine.sceneMap.players()[mine]?.direction();
    const door =
      here.exits.find((exit) => standsIn(at, exit) && (!exit.isFront || faces === Direction.Up))
        ?.to ?? "";
    if (backIn && backIn.to !== door && Date.now() < backIn.until) return;
    backIn = undefined;
    const before = standingIn;
    standingIn = door;
    if (door && before === "" && !held.byDragger) void (door.startsWith("/") ? go : leaveFor)(door);
  };
  watchDoors();
  setInterval(lookAround, 100);
  const heard = weatherSound();
  setInterval(() => {
    const { showing, isOutdoors, isUnderRoof } = here.weather;
    heard.look(
      isInside ? showing() : [],
      !isOutdoors || isUnderRoof(),
      soundscapes.replacesWeatherRain(),
    );
  }, 200);
  setInterval(sounds.look, 200);
  setInterval(soundscapes.tick, 200);
  await arrived.promise;
}
