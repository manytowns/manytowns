import {
  Assets,
  CanvasSource,
  Container,
  Matrix,
  Rectangle,
  type SCALE_MODE,
  Sprite,
  Texture,
} from "pixi.js";
import { getPropFlickerCycle, setGameFlicker } from "../shared/prop-flicker";
import { parseRoomLight, ROOM_LIGHT_PROPERTY } from "../shared/room-light";
import {
  allLayers,
  beside,
  type Box,
  type Entity,
  GID,
  isAddedArt,
  markLevels,
  type Point,
  type Prop,
  type PropChange,
  property,
  TILE,
  type TiledMap,
  type Tileset,
  type Wam,
} from "../world/room";
import { WATER_MS, waterFrames } from "../shared/water";
import type { Colour } from "../world/soil";
import { roofsOf, zOf } from "../world/roofs";
import { has, isRug, isSolid, topUnder } from "../world/props";
import { stageFloor } from "../world/stage";

const FLIP_H = 0x80_00_00_00;
const FLIP_V = 0x40_00_00_00;
const FLIP_D = 0x20_00_00_00;
/** Tell the game where walls and arrivals are; nobody is meant to see them. */
const NEVER_SHOWN = new Set(["collisions", "start"]);

const stillPlease = matchMedia("(prefers-reduced-motion: reduce)");
const FURNITURE = /^(?:props|structures)@/u;

export interface TileChange {
  x: number;
  y: number;
  /** A number in the map's own count, a tile's name, or nothing at all. */
  tile: number | string | null;
  layer: string;
}

/** Something staff put down in the map editor. */
export interface Placed extends Box {
  /** What the light switches know it by. */
  id: string;
  prefab: string;
  /** What is lower on the picture is in front of what is higher. */
  depth: number;
  /** Burning, or put out with its flame held still. */
  light(isOn: boolean): void;
}

/** One layer of tiles, however many boxes it takes to hold them. */
interface Layer {
  /** What Pixi draws of it. */
  boxes: Container[];
  tiles: Map<number, Sprite>;
  add(sprite: Sprite, place: number): void;
  show(isShown: boolean): void;
  fade(strength: number): void;
}

/** Tiles to a side of one piece of the ground. */
const PIECE = 16;
/**
 * What lies under people's feet, in square pieces. A town has some twenty thousand tiles there, and
 * Pixi goes through everything it draws together each time anything in it moves to another depth,
 * as whoever walks does. A piece is drawn by itself, and only while it is in sight.
 */
function groundOf(mapWidth: number) {
  const ground = new Container({ isRenderGroup: true });
  const pieces = new Map<number, Container>();
  const across = Math.ceil(mapWidth / PIECE);
  const size = PIECE * TILE;
  function pieceAt(place: number): Container {
    const row = Math.floor(place / mapWidth / PIECE);
    const at = row * across + Math.floor((place % mapWidth) / PIECE);
    const known = pieces.get(at);
    if (known) return known;
    const piece = new Container({ isRenderGroup: true, sortableChildren: true });
    pieces.set(at, piece);
    // Under the marks that are laid on the ground later.
    ground.addChildAt(piece, 0);
    return piece;
  }
  ground.onRender = ({ screen }) => {
    const from = ground.toLocal({ x: 0, y: 0 });
    const to = ground.toLocal({ x: screen.width, y: screen.height });
    for (const [at, piece] of pieces) {
      const [x, y] = [(at % across) * size, Math.floor(at / across) * size];
      piece.visible = x < to.x && x + size > from.x && y < to.y && y + size > from.y;
    }
  };
  /** The lowest layer first. */
  const layer = (order: number, isShown: boolean, strength: number): Layer => {
    const inPiece = new Map<Container, Container>();
    const boxes: Container[] = [];
    const now = { visible: isShown, alpha: strength };
    const change = (to: Partial<typeof now>) => {
      Object.assign(now, to);
      for (const box of boxes) Object.assign(box, now);
    };
    return {
      boxes,
      tiles: new Map(),
      add(sprite, place) {
        const piece = pieceAt(place);
        let box = inPiece.get(piece);
        if (!box) {
          box = piece.addChild(new Container({ ...now, zIndex: order }));
          inPiece.set(piece, box);
          boxes.push(box);
        }
        box.addChild(sprite);
      },
      show: (visible) => change({ visible }),
      fade: (alpha) => change({ alpha, visible: alpha > 0 }),
    };
  };
  return { ground, layer };
}

/** What people walk behind, all of it at one depth. */
function standingLayer(isShown: boolean, strength: number): Layer {
  const box = new Container({ visible: isShown, alpha: strength });
  return {
    boxes: [box],
    tiles: new Map(),
    add: (sprite) => void box.addChild(sprite),
    show: (visible) => void (box.visible = visible),
    fade: (alpha) => void Object.assign(box, { alpha, visible: alpha > 0 }),
  };
}

/** The pictures players drew. */
const ART_LIST = "/editor-assets/art.json";

/** Every prop there is a list of, by its name. The lists are read once, and again for new art. */
function propBook(wamUrl: string) {
  const props = new Map<string, Prop>();
  const known = new Set<string>();
  async function add(url: string): Promise<void> {
    known.add(url);
    const from = new URL(url, wamUrl).href;
    const list = await readJson(from).catch(() => ({ collection: [] }));
    for (const prop of list.collection as Prop[])
      props.set(prop.id, { ...prop, imagePath: beside(from, prop.imagePath) });
  }
  return {
    props: props as ReadonlyMap<string, Prop>,
    /** Makes sure of these, and of everything else in the same lists. */
    async learn(collections: Wam["entityCollections"], used: string[]): Promise<void> {
      if (used.every((id) => props.has(id))) return;
      await Promise.all(
        collections.filter(({ url }) => !known.has(url)).map(({ url }) => add(url)),
      );
      const isNew = used.some((id) => isAddedArt(id) && !props.has(id));
      if (isNew) await add(new URL(ART_LIST, location.href).href);
    },
  };
}
export type PropBook = ReturnType<typeof propBook>;

/** A picture to paint on, laid over the map with this many map pixels to one of its own. */
export function canvasSprite(
  width: number,
  height: number,
  scale: number,
  zIndex: number,
  scaleMode: SCALE_MODE = "linear",
) {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const texture = new Texture({ source: new CanvasSource({ resource: canvas, scaleMode }) });
  const sprite = new Sprite(texture);
  sprite.scale.set(scale);
  sprite.zIndex = zIndex;
  sprite.once("destroyed", () => texture.destroy(true));
  return { sprite, context: canvas.getContext("2d")!, changed: () => texture.source.update() };
}

/** The other drawings of the same thing: its flame in other shapes, and put out. */
function drawingsOf(prefab: string, map: TiledMap) {
  const split = prefab.lastIndexOf(":") + 1;
  const lamps = parseRoomLight(property(map, ROOM_LIGHT_PROPERTY))?.props ?? {};
  const name = prefab.slice(split);
  const unlit = Object.hasOwn(lamps, name) ? lamps[name]![2] : undefined;
  const cycle = getPropFlickerCycle(prefab);
  return {
    flames: cycle?.prefabIds ?? [prefab],
    duration: cycle?.duration ?? 1,
    unlit: unlit && prefab.slice(0, split) + unlit,
  };
}

/**
 * Smoothed when it is enlarged, as figures are. With one of them smooth and the other in hard pixels,
 * people look as if they came from another game.
 */
async function picture(url: string): Promise<Texture | undefined> {
  try {
    const texture = await Assets.load<Texture>(url);
    texture.source.scaleMode = "linear";
    return texture;
  } catch (error) {
    // One missing picture leaves a gap, not a room nobody can enter.
    console.error(`No picture at ${url}`, error);
    return undefined;
  }
}

async function readJson(url: string): Promise<any> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return answer.json();
}

/** Read once. Without it everybody can still come in, and the game's own props stand still. */
let gameFlicker: Promise<void> | undefined;
const learnGameFlicker = () =>
  (gameFlicker ??= readJson("/editor-assets/moving-props.json")
    .then(setGameFlicker)
    .catch((error) => {
      console.error("Which props move can't be read:", error);
      gameFlicker = undefined;
    }));

const prefabsOf = (entities: Record<string, Entity | null>) =>
  Object.values(entities).flatMap((entity) => (entity ? [entity.prefabRef.id] : []));

export async function readRoom(wamUrl: string) {
  const wam = (await readJson(wamUrl)) as Wam;
  wam.entities ??= {};
  const mapUrl = beside(wamUrl, wam.mapUrl);
  const map = (await readJson(mapUrl)) as TiledMap;
  const book = propBook(wamUrl);
  await Promise.all([
    book.learn(wam.entityCollections, prefabsOf(wam.entities)),
    learnGameFlicker(),
  ]);
  markLevels(map, wam);
  return { wam, map, mapUrl, book };
}

/** Which numbers a map really uses, so only those pictures are fetched. */
function usedTiles(map: TiledMap): Set<number> {
  const used = new Set<number>();
  for (const [, { data }] of allLayers(map.layers))
    for (const raw of data ?? []) if (raw) used.add((raw & GID) >>> 0);
  return used;
}

/**
 * A room out of its map files. RPG-JS's own drawing of Tiled maps skips turned tiles and puts whole
 * layers above or below everybody. In our maps what comes before "floorLayer" is under people's feet
 * and what comes after goes over their heads. The overhead layers are named after the row they stand
 * on ("above-props@22"), so whoever is in front of that row is drawn in front of them.
 */
export async function drawRoom(map: TiledMap, mapUrl: string, wam: Wam, book: PropBook) {
  const used = [...usedTiles(map)];
  const sheets = new Map<Tileset, Texture>();
  const fetchSheet = async (set: Tileset) => {
    const sheet = sheets.get(set) ?? (await picture(beside(mapUrl, set.image)));
    if (!sheet) return;
    // Smoothing looks a pixel past each tile. Ours have a rim for it, others would show their neighbors.
    if ((set.spacing ?? 0) < 2) sheet.source.scaleMode = "nearest";
    sheets.set(set, sheet);
  };
  const setOf = (gid: number) => map.tilesets.findLast(({ firstgid }) => firstgid <= gid)!;
  await Promise.all([...new Set(used.map(setOf))].map(fetchSheet));

  const cut = new Map<number, Texture>();
  const textureOf = (gid: number): Texture => {
    const known = cut.get(gid);
    if (known) return known;
    const set = setOf(gid);
    const sheet = sheets.get(set);
    if (!sheet) return Texture.EMPTY;
    const index = gid - set.firstgid;
    const step = TILE + (set.spacing ?? 0);
    const texture = new Texture({
      source: sheet.source,
      frame: new Rectangle(
        (set.margin ?? 0) + (index % set.columns) * step,
        (set.margin ?? 0) + Math.floor(index / set.columns) * step,
        TILE,
        TILE,
      ),
    });
    cut.set(gid, texture);
    return texture;
  };

  function tileSprite(raw: number, column: number, row: number): Sprite {
    const gid = (raw & GID) >>> 0;
    const sprite = new Sprite(textureOf(gid));
    sprite.anchor.set(0.5);
    const across = raw & FLIP_H ? -1 : 1;
    const down = raw & FLIP_V ? -1 : 1;
    const x = (column + 0.5) * TILE;
    const y = (row + 0.5) * TILE;
    sprite.setFromMatrix(
      raw & FLIP_D ? new Matrix(0, down, across, 0, x, y) : new Matrix(across, 0, 0, down, x, y),
    );
    const set = setOf(gid);
    const frames = set.tiles?.find(({ id }) => id === gid - set.firstgid)?.animation;
    if (frames) {
      const length = frames.reduce((sum, { duration }) => sum + duration, 0);
      sprite.onRender = () => {
        let left = performance.now() % length;
        const frame = frames.find(({ duration }) => (left -= duration) < 0) ?? frames[0]!;
        sprite.texture = textureOf(set.firstgid + frame.tileid);
      };
    }
    const water = frames ? undefined : waterFrames(set.name, gid - set.firstgid);
    if (water) {
      let shown = 0;
      sprite.onRender = () => {
        // All of it moves together, or its edges would come apart.
        const now = stillPlease.matches
          ? 0
          : Math.floor(performance.now() / WATER_MS) % water.length;
        if (now === shown) return;
        shown = now;
        sprite.texture = textureOf(set.firstgid + water[now]!);
      };
    }
    return sprite;
  }

  const { ground, layer: groundLayer } = groundOf(map.width);
  /** Marks where people stand, so that more can be put among them later. */
  const among = new Container();
  const standing: Container[] = [among];
  /** What is drawn as standing about, such as the top of a table, by the row it stands on. */
  const overhead: Array<{ depth: number; tiles: Map<number, Sprite> }> = [];
  const drawn = new Map<string, Layer>();
  /** The tiles on the bare ground, the topmost layer first. */
  const floors: Array<Map<number, Sprite>> = [];
  /** The lower part of what stands about, the lowest layer first. */
  const furniture: Array<Map<number, Sprite>> = [];

  const order = map.layers.map(({ name }) => name);
  const offsets = new Map<string, number>();
  // A map without one has everything under their feet.
  const people = order.includes("floorLayer") ? order.indexOf("floorLayer") : order.length;
  for (const [path, layer, visible] of allLayers(map.layers)) {
    if (layer.type !== "tilelayer" || NEVER_SHOWN.has(layer.name)) continue;
    const isGround = order.indexOf(path.split("/")[0]!) < people;
    const strength = layer.opacity ?? 1;
    const one = isGround
      ? groundLayer(drawn.size, visible, strength)
      : standingLayer(visible, strength);
    const { tiles } = one;
    drawn.set(path, one);
    offsets.set(path, layer.offsety ?? 0);
    layer.data?.forEach((raw, i) => {
      if (!raw) return;
      const sprite = tileSprite(raw, i % map.width, Math.floor(i / map.width));
      sprite.y += layer.offsety ?? 0;
      tiles.set(i, sprite);
      one.add(sprite, i);
    });
    if (isGround) {
      if (visible && !layer.name.includes("@")) floors.unshift(tiles);
      if (visible && FURNITURE.test(layer.name)) furniture.push(tiles);
      continue;
    }
    const box = one.boxes[0]!;
    const row = /@(\d+)$/u.exec(layer.name)?.[1];
    box.zIndex = row === undefined ? Number.MAX_SAFE_INTEGER : (Number(row) + 1) * TILE;
    standing.push(box);
    if (row !== undefined && layer.name.includes("props"))
      overhead.push({ depth: box.zIndex, tiles });
  }

  /** How much further in front something is that stands on a roof there. */
  const liftAt = ({ x, y }: Point) =>
    zOf(roofsOf(map).at(Math.floor(x / TILE), Math.floor(y / TILE)));
  const isFloor = stageFloor(map, wam);
  const placed: Placed[] = [];
  const sprites = new Map<string, Sprite>();
  /** What can stand on a table, with the depth it has on the ground. */
  const small = new Map<string, number>();
  const pictureOf = (id: string) => {
    const prop = book.props.get(id);
    return prop ? picture(prop.imagePath) : undefined;
  };
  const stand = (one: Container): void => {
    if (among.parent) among.parent.addChild(one);
    else standing.push(one);
  };
  /** On a table, a small thing is in front of it, and behind whoever is in front of the table. */
  function stack(): void {
    for (const one of placed) {
      const onGround = small.get(one.id);
      if (onGround === undefined) continue;
      const top = topUnder(one, placed);
      one.depth = top ? Math.max(onGround, top.depth + 0.5) : onGround;
      sprites.get(one.id)!.zIndex = one.depth;
    }
  }
  function takeAway(id: string): void {
    sprites.get(id)?.destroy();
    sprites.delete(id);
    small.delete(id);
    const at = placed.findIndex((one) => one.id === id);
    if (at >= 0) placed.splice(at, 1);
  }
  async function putDown(id: string, { x, y, prefabRef }: Entity): Promise<void> {
    const { flames, duration, unlit } = drawingsOf(prefabRef.id, map);
    const [out, ...shapes] = await Promise.all(
      [unlit, ...flames].map((one) => (one ? pictureOf(one) : undefined)),
    );
    takeAway(id);
    const texture = shapes[0];
    if (!texture) return;
    const { width, height } = texture;
    const sprite = new Sprite(texture);
    sprite.position.set(x, y);
    const prop = book.props.get(prefabRef.id)!;
    const isFlat = isFloor({ x, y }, prop) || isRug(prefabRef.id);
    const lift = liftAt({ x: x + width / 2, y: y + height - 1 });
    const depth = lift + (isFlat ? y : y + height + (prop.depthOffset ?? 0));
    sprite.zIndex = depth;
    if (!isFlat && !isSolid(prop)) small.set(id, depth);
    let isOn = true;
    if (shapes.length > 1) {
      sprite.onRender = () => {
        const shape = isOn && shapes[Math.floor(performance.now() / duration) % shapes.length];
        if (shape) sprite.texture = shape;
      };
    }
    const light = (on: boolean) => {
      if (on === isOn) return;
      isOn = on;
      const shown = on ? texture : (out ?? texture);
      sprite.texture = shown;
      // Put out, it may be drawn smaller. It stays on its foot.
      sprite.y = y + height - shown.height;
    };
    placed.push({ id, prefab: prefabRef.id, x, y, width, height, depth, light });
    sprites.set(id, sprite);
    stand(sprite);
  }
  await Promise.all(Object.entries(wam.entities).map(([id, one]) => putDown(id, one)));
  stack();

  const named = new Map<string, number>();
  for (const { firstgid, tiles = [] } of map.tilesets) {
    for (const tile of tiles) {
      const name = property(tile, "name");
      if (typeof name === "string") named.set(name, firstgid + tile.id);
    }
  }

  const terrain = new Set<unknown>();
  for (const [{ name }, sheet] of sheets)
    if (/terrain/u.test(name ?? "")) terrain.add(sheet.source);
  const dot = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  /** The colour of the earth there, or nothing on floors, pavements and rugs. */
  function colourAt({ x, y }: { x: number; y: number }): Colour | undefined {
    const [column, row] = [Math.floor(x / TILE), Math.floor(y / TILE)];
    const [left, top] = [Math.floor(x) - column * TILE, Math.floor(y) - row * TILE];
    for (const tiles of floors) {
      const texture = tiles.get(row * map.width + column)?.texture;
      if (!texture) continue;
      const { frame, source } = texture;
      dot.clearRect(0, 0, 1, 1);
      dot.drawImage(source.resource, frame.x + left, frame.y + top, 1, 1, 0, 0, 1, 1);
      const [red, green, blue, alpha] = dot.getImageData(0, 0, 1, 1).data;
      if (alpha! < 128) continue;
      return terrain.has(source) ? [red!, green!, blue!] : undefined;
    }
    return undefined;
  }

  return {
    ground,
    standing,
    colourAt,
    placed,
    /**
     * What is painted into the map on this square, once more. People are drawn over all of the
     * ground, and whoever sits facing away has the back of their chair in front of them.
     */
    backOf({ column, row }: { column: number; row: number }): Sprite[] {
      return furniture.flatMap((tiles) => {
        const tile = tiles.get(row * map.width + column);
        if (!tile) return [];
        const again = new Sprite(tile.texture);
        again.anchor.set(0.5);
        again.position.copyFrom(tile.position);
        return [again];
      });
    },
    liftAt,
    /** How far in front the thing is that stands on this spot. */
    depthAt({ x, y }: Point): number {
      const cell = Math.floor(y / TILE) * map.width + Math.floor(x / TILE);
      const things = placed.filter((one) => has(one, { x, y })).map(({ depth }) => depth);
      const tiles = overhead.filter((one) => one.tiles.has(cell)).map(({ depth }) => depth);
      return Math.max(-1, ...things, ...tiles);
    },
    /** Staff, or somebody at home, changed what stands about. One change after the other. */
    async changeProps({ props, collections }: PropChange): Promise<void> {
      await book.learn(collections, prefabsOf(props));
      wam.entityCollections = collections;
      await Promise.all(
        Object.entries(props).map(([id, entity]) => {
          if (entity) {
            wam.entities[id] = entity;
            return putDown(id, entity);
          }
          delete wam.entities[id];
          return takeAway(id);
        }),
      );
      stack();
    },
    /** How strongly one layer shows, from 0 to 1. */
    fadeLayer(name: string, strength: number): void {
      drawn.get(name)?.fade(strength);
    },
    /** Puts something among the people, sorted with them by its zIndex. */
    stand,
    /** The picture of a tileset, also of one that no tile of the map uses. */
    async sheetCalled(name: string): Promise<Texture | undefined> {
      const set = map.tilesets.find((one) => one.name === name);
      if (set) await fetchSheet(set);
      return set && sheets.get(set);
    },
    /** One layer by its whole name, or everything in a folder. */
    showLayer(name: string, shown: boolean): void {
      for (const [path, one] of drawn) {
        if (path === name || path.startsWith(`${name}/`)) one.show(shown);
      }
    },
    async setTiles(changes: TileChange[]): Promise<void> {
      const numbered = changes.map((change) => ({
        ...change,
        raw: typeof change.tile === "string" ? (named.get(change.tile) ?? 0) : (change.tile ?? 0),
      }));
      const sets = new Set(
        numbered.filter(({ raw }) => raw).map(({ raw }) => setOf((raw & GID) >>> 0)),
      );
      await Promise.all([...sets].map(fetchSheet));
      for (const { x, y, layer, raw } of numbered) {
        const on = drawn.get(layer);
        if (!on || x < 0 || y < 0 || x >= map.width || y >= map.height) continue;
        const place = y * map.width + x;
        on.tiles.get(place)?.destroy();
        on.tiles.delete(place);
        if (!raw) continue;
        const sprite = tileSprite(raw, x, y);
        sprite.y += offsets.get(layer) ?? 0;
        on.tiles.set(place, sprite);
        on.add(sprite, place);
      }
    },
  };
}
export type Drawn = Awaited<ReturnType<typeof drawRoom>>;
