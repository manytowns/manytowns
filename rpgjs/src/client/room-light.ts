/**
 * The light in a room: day and night, a warm pool at every lit lamp, and lights that somebody
 * switched. One small picture is multiplied over the map, people included, and outdoors a second
 * one adds a glow to the lamps. The arithmetic is the live game's.
 */
import type { Sprite } from "pixi.js";
import {
  isLit,
  LIGHT_SWITCHES_VARIABLE,
  lightAt,
  lightOn,
  type LightKind,
  type LightState,
  type LightSwitches,
  parseLightSwitches,
  parseRoomLight,
  parseTownClock,
  placedPool,
  type Pool,
  type Rgb,
  POOL_REACH,
  poolFalloff,
  ROOM_LIGHT_PROPERTY,
  type Spot,
  TOWN_CLOCK_VARIABLE,
  TownClock,
} from "../shared/room-light";
import { lightUnder } from "../shared/weather";
import { allLayers, GID, property, TILE, type TiledMap } from "../world/room";
import { canvasSprite, type Drawn } from "./draw";
import type { RoomWeather } from "./weather";

/** Map pixels to one pixel of light. The picture is smoothed when stretched. */
const CELL = 4;
/** Over the roofs, under the dark of a room behind a shut door. */
const LIGHT_AT = 2 ** 60;
const REST_MS = 500;
const OUTDOORS: Rgb = [255, 226, 166];
const INDOORS: Rgb = [255, 250, 242];
const STRENGTH = 0.94;
const GLOW = "70,38,10";
const GLOW_REACH = 0.6;
const GLOW_STRENGTH = 0.8;

/** Something that makes a sound while it is on. */
export interface Burning {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly kind: "fire" | "generator" | "radio";
}
interface LightTile {
  layer: string;
  x: number;
  y: number;
  lit: number;
  unlit: number;
  id: string;
  kind: LightKind;
  isBurning: boolean;
}

function drawPool(
  context: CanvasRenderingContext2D,
  [x, y, radius]: Pool,
  reach: number,
  colour: string,
  strength: number,
): void {
  const size = (radius * reach) / CELL;
  const [centreX, centreY] = [x / CELL, y / CELL];
  const gradient = context.createRadialGradient(centreX, centreY, 0, centreX, centreY, size);
  for (let step = 0; step <= 8; step++) {
    gradient.addColorStop(step / 8, `rgba(${colour},${strength * poolFalloff(step / 8)})`);
  }
  context.fillStyle = gradient;
  context.fillRect(centreX - size, centreY - size, size * 2, size * 2);
}

const NOON: LightState = { sky: [255, 255, 255], lamps: 0 };

/** `remembered` is what the room keeps for everybody: the hour staff picked, and the switches. */
export function roomLight(
  map: TiledMap,
  drawn: Drawn,
  remembered: (name: string) => unknown,
  weather: Pick<RoomWeather, "showing" | "isTurning">,
) {
  const found = parseRoomLight(property(map, ROOM_LIGHT_PROPERTY));
  if (!found) {
    const none = (): readonly never[] => [];
    return {
      look() {},
      burning: none as () => readonly Burning[],
      pools: none as () => readonly Pool[],
      darkness: () => 0,
      state: (): LightState => NOON,
      on: (): Rgb => NOON.sky,
    };
  }
  const room = found;
  const lamplight = room.dim ? INDOORS : OUTDOORS;

  const size = [
    Math.ceil((map.width * TILE) / CELL),
    Math.ceil((map.height * TILE) / CELL),
  ] as const;
  const light = canvasSprite(...size, CELL, LIGHT_AT);
  light.sprite.blendMode = "multiply";
  const glow = room.dim ? undefined : canvasSprite(...size, CELL, LIGHT_AT * 2);
  if (glow) glow.sprite.blendMode = "add";

  const clock = new TownClock();
  const tiles = findTiles();
  let burning: Burning[] = [];
  let shining: readonly Pool[] = [];
  let drawnLight = "";
  let shown = NOON;
  let drawnPools: string | undefined;
  let lookedAt = 0;
  let darkness = 0;

  /** The tiles of each lamp's drawing, with the ones that show it put out. */
  function findTiles(): LightTile[] {
    const drawings = new Map(room.tiles.map((tile) => [tile[0], tile]));
    const all: LightTile[] = [];
    for (const [layer, { data }] of allLayers(map.layers)) {
      data?.forEach((raw, at) => {
        const gid = (raw & GID) >>> 0;
        const drawing = drawings.get(gid);
        if (!raw || !drawing) return;
        const [, unlit, kind, right, up] = drawing;
        const [x, y] = [at % map.width, Math.floor(at / map.width)];
        // A tile that is turned stays turned.
        const other = unlit && raw - gid + unlit;
        const id = `${x - right},${y + up}`;
        all.push({ layer, x, y, lit: raw, unlit: other, id, kind, isBurning: true });
      });
    }
    return all;
  }

  function switchTiles(lit: (id: string, kind: LightKind) => boolean): void {
    const changed = tiles.filter((one) => one.isBurning !== lit(one.id, one.kind));
    if (!changed.length) return;
    for (const one of changed) one.isBurning = !one.isBurning;
    void drawn.setTiles(
      changed.map(({ layer, x, y, isBurning, lit, unlit }) => ({
        layer,
        x,
        y,
        tile: isBurning ? lit : unlit,
      })),
    );
  }

  function litPools(lit: (id: string, kind: LightKind) => boolean): Pool[] {
    const pools: Pool[] = [];
    burning = [];
    for (const [x, y, radius, column, row, kind] of room.lights) {
      if (!lit(`${column},${row}`, kind)) continue;
      pools.push([x, y, radius]);
      if (kind === "fire") burning.push({ id: `tile:${column},${row}`, x, y, radius, kind });
    }
    for (const prop of drawn.placed) {
      const name = prop.prefab.slice(prop.prefab.lastIndexOf(":") + 1);
      const lamp = Object.hasOwn(room.props, name) ? room.props[name] : undefined;
      if (!lamp) continue;
      const [radius, kind, , across] = lamp;
      const isOn = lit(prop.id, kind);
      prop.light(isOn);
      if (!isOn) continue;
      const pool = placedPool(prop, radius, across);
      const [x, y] = pool;
      pools.push(pool);
      const source = { id: `prop:${prop.id}`, x, y, radius: pool[2] };
      if (kind === "fire") burning.push({ ...source, kind });
      if (name.startsWith("GENERATOR_RUNNING")) burning.push({ ...source, kind: "generator" });
      if (name === "RADIO_DESK_ON_AIR") burning.push({ ...source, kind: "radio" });
    }
    return pools;
  }

  function draw({ sky, lamps, shadows }: LightState, pools: readonly Pool[]): void {
    const { context } = light;
    context.fillStyle = `rgb(${sky.join(",")})`;
    context.fillRect(0, 0, ...size);
    // Painting lamplight over the sky, rather than adding it, keeps its colour where pools overlap.
    for (const pool of lamps > 0 ? pools : []) {
      drawPool(context, pool, POOL_REACH, lamplight.join(","), STRENGTH * lamps);
    }
    const cell = TILE / CELL;
    context.fillStyle = `rgb(${sky.join(",")})`;
    for (const [first, count] of room.solid) {
      for (let at = first; at < first + count; at++) {
        context.fillRect((at % map.width) * cell, Math.floor(at / map.width) * cell, cell, cell);
      }
    }
    light.changed();
    if (glow) {
      glow.sprite.alpha = GLOW_STRENGTH * lamps;
      glow.sprite.visible = lamps > 0;
    }
    if (!shadows) return;
    for (const time of ["am", "noon", "pm"] as const) {
      drawn.fadeLayer(`light-shadow-${time}`, shadows[time]);
    }
  }

  function drawGlow(pools: readonly Pool[]): void {
    if (!glow) return;
    const { context } = glow;
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "#000";
    context.fillRect(0, 0, ...size);
    // Lighten, not add: two lamps side by side should not burn white.
    context.globalCompositeOperation = "lighten";
    for (const pool of pools) drawPool(context, pool, GLOW_REACH, GLOW, 1);
    glow.changed();
  }

  const put = (sprite: Sprite) => {
    if (!sprite.parent) drawn.stand(sprite);
  };
  return {
    /** What crackles and hums now. */
    burning: (): readonly Burning[] => burning,
    /** What the lamps that burn now light up. */
    pools: () => shining,
    /** 0 by day, 1 at night. */
    darkness: () => darkness,
    /** What the daylight is multiplied by, the weather in it. */
    state: () => shown,
    /** What whoever stands there is multiplied by, the lamps near them in it. */
    on: ({ x, y }: Spot): Rgb => {
      const cell = Math.floor(y / TILE) * map.width + Math.floor(x / TILE);
      // No lamp shines into the walls.
      const isSolid = room.solid.some(([first, count]) => cell >= first && cell < first + count);
      const near = isSolid ? [] : shining;
      return lightOn({ x, y }, shown.sky, near, lamplight, STRENGTH * shown.lamps);
    },
    /** Several times a second. An ordinary minute costs next to nothing. */
    look(): void {
      const now = Date.now();
      const isChanging = clock.isRunning(now) || (!room.dim && weather.isTurning());
      if (now - lookedAt < REST_MS && !isChanging) return;
      lookedAt = now;
      put(light.sprite);
      if (glow) put(glow.sprite);
      clock.ask(parseTownClock(remembered(TOWN_CLOCK_VARIABLE)), now);
      const hour: LightState = room.dim ? { sky: room.dim, lamps: 1 } : lightAt(clock.shown(now));
      darkness = hour.lamps;
      const state = room.dim ? hour : lightUnder(hour, weather.showing());
      const switches: LightSwitches = parseLightSwitches(remembered(LIGHT_SWITCHES_VARIABLE));
      const lit = (id: string, kind: LightKind) => isLit(id, kind, switches, state.lamps);
      shown = state;
      switchTiles(lit);
      const pools = litPools(lit);
      shining = pools;
      const poolsNow = pools.join(";");
      const lightNow = JSON.stringify(state);
      if (poolsNow === drawnPools && lightNow === drawnLight) return;
      if (poolsNow !== drawnPools) drawGlow(pools);
      drawnPools = poolsNow;
      drawnLight = lightNow;
      draw(state, pools);
    },
  };
}
export type RoomLight = ReturnType<typeof roomLight>;
