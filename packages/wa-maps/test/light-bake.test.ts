import { describe, expect, it } from "vitest";
import {
  bakeLight,
  SHADOW_LAYER,
  TILE,
  type LightMode,
  type Pixels,
  type TmjLike,
} from "../src/light/bake.ts";
import { lightSources, lightTilesByTileset } from "../src/light/sources.ts";
import { RAISED_WINDOWS, WINDOW_LIFT } from "../packs/cabin-fronts.ts";
import { PROPS, facadePrefab } from "../packs/prop-prefabs.ts";

/** A 2-tile atlas: tile 0 clear, tile 1 solid. */
function atlas(): Pixels {
  const data = new Uint8Array(TILE * 2 * TILE * 4);
  for (let y = 0; y < TILE; y++) {
    for (let x = TILE; x < TILE * 2; x++) data[(y * TILE * 2 + x) * 4 + 3] = 255;
  }
  return { width: TILE * 2, height: TILE, data };
}

function room(): TmjLike {
  const empty = () => new Array<number>(36).fill(0);
  const props = empty();
  props[2 * 6 + 2] = 2; // a solid thing at (2,2)
  const lamp = empty();
  lamp[4 * 6 + 4] = 2; // a lamp tile at (4,4)
  return {
    width: 6,
    height: 6,
    nextlayerid: 10,
    layers: [
      { id: 1, type: "tilelayer", name: "ground", data: empty() },
      { id: 2, type: "tilelayer", name: "props@2", data: props },
      { id: 3, type: "objectgroup", name: "floorLayer" },
      {
        id: 4,
        type: "group",
        name: "above",
        layers: [{ id: 5, type: "tilelayer", name: "above-props@4", data: lamp }],
      },
    ],
    tilesets: [
      {
        firstgid: 1,
        name: "art",
        image: "tilesets/art.png",
        imagewidth: TILE * 2,
        imageheight: TILE,
        tilewidth: TILE,
        tileheight: TILE,
        columns: 2,
        tilecount: 2,
        margin: 0,
        spacing: 0,
      },
    ],
  };
}

const LAMP = new Map([["art", new Map([[1, { radius: 1.5, drop: 0, kind: "lamp" as const }]])]]);
const bake = (tmj: TmjLike, mode: LightMode = "sun") =>
  bakeLight(tmj, atlas, LAMP, [], { name: "room-light", image: "tilesets/room-light.png" }, mode);

const names = (tmj: TmjLike) => tmj.layers.map((layer) => layer.name);

describe("baked light", () => {
  it("puts the three sun shadows under the first standing layer, noon showing", () => {
    const tmj = room();
    bake(tmj);
    expect(names(tmj)).toEqual([
      "ground",
      `${SHADOW_LAYER}-am`,
      `${SHADOW_LAYER}-noon`,
      `${SHADOW_LAYER}-pm`,
      "props@2",
      "floorLayer",
      "above",
    ]);
    expect(tmj.layers.slice(1, 4).map((layer) => layer.visible)).toEqual([false, true, false]);
    const light = tmj.tilesets.at(-1)!;
    expect(light.name).toBe("room-light");
    expect(light.firstgid).toBe(3);
    expect(light.margin).toBe(1);
    expect(light.spacing).toBe(2);
  });

  it("throws the morning's shadow west and the afternoon's east", () => {
    const tmj = room();
    const { atlas: picture } = bake(tmj);
    const light = tmj.tilesets.at(-1)!;
    // How dark the ground is in the middle of a tile beside the thing at (2,2).
    const shade = (layer: number, tx: number) => {
      const gid = tmj.layers[layer]!.data![2 * 6 + tx]!;
      if (gid === 0) return 0;
      const id = gid - light.firstgid;
      const inTile = tx < 2 ? TILE - 10 : 10;
      const x = 1 + (id % light.columns) * (TILE + 2) + inTile;
      const y = 1 + Math.floor(id / light.columns) * (TILE + 2) + TILE / 2;
      return picture.data[(y * picture.width + x) * 4 + 3]!;
    };
    expect(shade(1, 1)).toBeGreaterThan(shade(1, 3));
    expect(shade(3, 3)).toBeGreaterThan(shade(3, 1));
    expect(shade(2, 1)).toBe(shade(2, 3));
    expect(tmj.layers[1]!.data![0]).toBe(0);
  });

  it("lists a lamp by the cell it is drawn on", () => {
    expect(bake(room()).lights).toContainEqual({
      x: 4.5 * TILE,
      y: 4.5 * TILE,
      radius: 1.5 * TILE,
      column: 4,
      row: 4,
      kind: "lamp",
    });
  });

  it("indoors, bakes one shadow and reports the masonry round the room", () => {
    const tmj = room();
    const { solid } = bake(tmj, "indoor");
    expect(names(tmj).filter((name) => name.startsWith(SHADOW_LAYER))).toEqual([SHADOW_LAYER]);
    // Everything but the two cells with art on them.
    expect(solid).toHaveLength(34);
    expect(solid).not.toContain(2 * 6 + 2);
    expect(solid).not.toContain(4 * 6 + 4);
    expect(bake(room()).solid).toEqual([]);
  });

  it("replaces an earlier bake, and the painted dusk of older maps", () => {
    const tmj = room();
    bake(tmj);
    tmj.layers.push({ id: 99, type: "tilelayer", name: "light-dusk", data: [] });
    bake(tmj, "indoor");
    expect(names(tmj)).toEqual(["ground", SHADOW_LAYER, "props@2", "floorLayer", "above"]);
    expect(tmj.tilesets.filter((tileset) => tileset.name === "room-light")).toHaveLength(1);
  });

  it("lit windows are lights, a cabin's lifted ones too, but not seen from inside", () => {
    const pane = PROPS["WINDOW_LIT_A"] as { pack: string; x: number; y: number; h: number };
    const lifted = RAISED_WINDOWS["WINDOW_LIT_A"]!;
    const tiles = lightTilesByTileset(() => 10);
    const plain = tiles.get(pane.pack)?.get((pane.y + pane.h - 1) * 10 + pane.x);
    expect(plain).toBe(lightSources().WINDOW_LIT_A);
    expect(plain!.kind).toBe("window");
    const raised = tiles.get(lifted.pack)?.get((lifted.y + lifted.h - 1) * 10 + lifted.x);
    expect(raised!.radius).toBe(plain!.radius);
    expect(raised!.drop).toBeCloseTo(plain!.drop - WINDOW_LIFT / TILE);
    // A dark window gives nothing.
    const dark = PROPS["WINDOW_DARKOAK_A"] as { pack: string; x: number; y: number; h: number };
    expect(tiles.get(dark.pack)?.get((dark.y + dark.h - 1) * 10 + dark.x)).toBeUndefined();

    const glass = new Map([
      ["art", new Map([[1, { radius: 1.5, drop: 0, kind: "window" as const }]])],
    ]);
    const lightsIn = (mode: LightMode) =>
      bakeLight(
        room(),
        atlas,
        glass,
        [],
        { name: "room-light", image: "tilesets/room-light.png" },
        mode,
      ).lights;
    expect(lightsIn("sun")).toHaveLength(2);
    expect(lightsIn("indoor")).toEqual([]);
  });

  it("a wide piece's light can be moved to the right, and is switched by the same tile", () => {
    const lightsWith = (more: { across?: number }) => {
      const lamp = { radius: 2, drop: 1, kind: "lamp" as const, ...more };
      const tiles = new Map([["art", new Map([[1, lamp]])]]);
      const sheet = { name: "room-light", image: "tilesets/room-light.png" };
      return bakeLight(room(), atlas, tiles, [], sheet, "sun").lights;
    };
    const plain = lightsWith({});
    expect(plain.length).toBeGreaterThan(0);
    expect(lightsWith({ across: 1.5 })).toEqual(
      plain.map((light) => ({ ...light, x: light.x + 1.5 * TILE })),
    );
  });

  it("takes no shadow or light from a hidden layer", () => {
    const shown = room();
    const hidden = room();
    const copy = (tmj: TmjLike, visible: boolean) =>
      tmj.layers.splice(2, 0, {
        id: 9,
        type: "tilelayer",
        name: "props-copy@2",
        visible,
        // One more of the lit, solid tile, at (1,4).
        data: tmj.layers[1]!.data!.map((_, i) => (i === 4 * 6 + 1 ? 2 : 0)),
      });
    copy(shown, true);
    copy(hidden, false);
    const plain = room();
    const lights = (tmj: TmjLike) => bake(tmj).lights.length;
    const shadow = (tmj: TmjLike) =>
      tmj.layers.find((layer) => layer.name === `${SHADOW_LAYER}-noon`)!.data!;
    const base = lights(plain);
    expect(lights(hidden)).toBe(base);
    expect(shadow(hidden)).toEqual(shadow(plain));
    expect(lights(shown)).toBe(base + 1);
    expect(shadow(shown)).not.toEqual(shadow(plain));
  });

  it("every listed light source is a real prop, found by its tile", () => {
    for (const name of Object.keys(lightSources())) expect(facadePrefab(name), name).toBeDefined();
    const brazier = PROPS["BRAZIER_LIT"] as { pack: string; x: number; y: number };
    const tiles = lightTilesByTileset(() => 10);
    expect(tiles.get(brazier.pack)?.get(brazier.y * 10 + brazier.x)).toBe(
      lightSources().BRAZIER_LIT,
    );
  });
});
