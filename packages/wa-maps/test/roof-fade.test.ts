import { describe, expect, it, vi } from "vitest";
import { NO_GAME_ROOMS } from "../src/game-rooms.ts";
import type { BuildingRecord } from "../packs/building-bands.ts";
import { PACK_CABIN_DOORS, PACK_CABIN_WINDOWS } from "../packs/cabin-fronts.ts";
import { PACK_CABIN_PORCH } from "../packs/cabin-porch.ts";
import { PACK_LPCT_FENCE_MED, PACK_LPCT_ROOFS, PACK_LPCT_WALLS } from "../packs/lpc-imported.ts";
import { PACK_LPCR_BUILDINGS, PACK_LPCR_TERRAIN } from "../packs/lpc-revised.ts";
import { PROP_PACKS } from "../packs/prop-prefabs.ts";
import { emitRoofFadeScript, ROOF_FADE_STEP_MS } from "../client/roof-fade-script.ts";
import { composeRoomClientScript } from "../src/build-lib.ts";
import { applyBuildingRecords } from "../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../src/builder.ts";
import {
  fadingRoofs,
  ROOF_FADE_OPACITIES,
  roofFadeAreaName,
  type FadingRoof,
} from "../src/roof-fade.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjGroupLayer, TmjMap, TmjObjectLayer, TmjTileLayer } from "../src/tmj.ts";

const pavilion: BuildingRecord = {
  kind: "timber",
  x: 4,
  y: 20,
  width: 12,
  depth: 1,
  roofRecipe: "pavilion",
  roofFamily: "plank-brown",
  floors: [{ family: "log" }],
};
const cabin: BuildingRecord = {
  kind: "timber",
  x: 22,
  y: 20,
  width: 6,
  depth: 1,
  roofRecipe: "steep-gable",
  roofFamily: "plank-brown",
  floors: [{ family: "log" }],
  door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
  windows: { prefab: "WINDOW_LIT_A" },
};

function build(records: readonly BuildingRecord[]): TmjMap {
  const room = new RoomBuilder(32, 24);
  for (const pack of [
    PACK_LPCR_TERRAIN,
    PACK_LPCT_FENCE_MED,
    PACK_CABIN_PORCH,
    PACK_CABIN_DOORS,
    PACK_CABIN_WINDOWS,
    PACK_LPCT_ROOFS,
    PACK_LPCT_WALLS,
    PACK_LPCR_BUILDINGS,
    ...PROP_PACKS,
  ]) {
    room.registerPack(pack.pack);
  }
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  applyBuildingRecords(room, records);
  return room.build();
}

const above = (map: TmjMap) =>
  (map.layers.find((layer) => layer.type === "group") as TmjGroupLayer).layers as TmjTileLayer[];
/** Every layer by the path the engine knows it by, in drawing order. */
const tileLayers = (map: TmjMap) =>
  new Map(
    map.layers.flatMap((layer) =>
      layer.type === "group"
        ? (layer.layers as TmjTileLayer[]).map((l) => [`${layer.name}/${l.name}`, l] as const)
        : [[layer.name, layer as TmjTileLayer] as const],
    ),
  );
const named = (map: TmjMap, path: string) => tileLayers(map).get(path)!;

describe("a roof that clears for the walker under it", () => {
  const map = build([pavilion, cabin]);
  const roofs = fadingRoofs(map);

  it("gives a pavilion's slopes and gable face layers of their own, solid first", () => {
    expect(roofs).toHaveLength(1);
    const [roof] = roofs as [FadingRoof];
    expect(roof.area).toBe(roofFadeAreaName("4-20"));
    expect(roof.stages).toHaveLength(1 + ROOF_FADE_OPACITIES.length);
    // The face stands with the things on the ground, the slopes hang overhead.
    const stems = ["structures-roof-4-20", "above/above-roof-4-20"];
    for (const stage of roof.stages) {
      expect(stage).toHaveLength(stems.length);
      stage.forEach((path, part) => expect(path.startsWith(stems[part]!), path).toBe(true));
    }
    const solid = roof.stages[0]!.map((path) => named(map, path));
    for (const layer of solid) {
      expect(layer.visible).toBe(true);
      expect(layer.opacity).toBe(1);
      expect(layer.data.some((gid) => gid !== 0)).toBe(true);
    }
    ROOF_FADE_OPACITIES.forEach((opacity, index) => {
      roof.stages[index + 1]!.forEach((path, part) => {
        const ghost = named(map, path);
        expect(ghost.visible).toBe(false);
        expect(ghost.opacity).toBe(opacity);
        // The same roof, tile for tile.
        expect(ghost.data).toEqual(solid[part]!.data);
      });
    });
    // Nothing else is hidden or see-through, and the cabin keeps its wall.
    const faded = new Set(roof.stages.flat());
    for (const [path, layer] of tileLayers(map)) {
      if (!faded.has(path)) expect(layer.visible && layer.opacity === 1, path).toBe(true);
    }
    expect(tileLayers(map).has(`structures@${cabin.y}`)).toBe(true);
  });

  it("keeps the gable's face solid to walk into and under the slopes", () => {
    const blocked = named(map, "collisions").data;
    const face = named(map, roofs[0]!.stages[0]![0]!).data;
    const cells = face.flatMap((gid, i) => (gid ? [i] : []));
    expect(cells.length).toBeGreaterThan(0);
    for (const i of cells) expect(blocked[i]).not.toBe(0);
    const layers = [...tileLayers(map).keys()];
    expect(layers.indexOf(roofs[0]!.stages[0]![0]!)).toBeLessThan(layers.indexOf("floorLayer"));
  });

  it("lays the area over the roof and the deck, and nowhere else", () => {
    const floor = map.layers.find((layer) => layer.name === "floorLayer") as TmjObjectLayer;
    const area = floor.objects.find((object) => object.name === roofs[0]!.area)!;
    expect(area.type).toBe("area");
    const rows = roofs[0]!.stages[0]!.flatMap((path) =>
      named(map, path).data.flatMap((gid, i) => (gid ? [Math.floor(i / map.width)] : [])),
    );
    expect(area.x).toBe(pavilion.x * 32);
    expect(area.width).toBe(pavilion.width * 32);
    expect(area.y).toBe(Math.min(...rows) * 32);
    // Down to the front of the deck.
    expect(area.y + area.height).toBe((pavilion.y + 1) * 32);
  });

  it("leaves a walled building's roof where it was", () => {
    const only = build([cabin]);
    expect(fadingRoofs(only)).toEqual([]);
    expect([...tileLayers(only).keys()].some((path) => path.includes("-roof-"))).toBe(false);
    expect(above(only).every((layer) => layer.visible && layer.opacity === 1)).toBe(true);
    const floor = only.layers.find((layer) => layer.name === "floorLayer") as TmjObjectLayer;
    expect(floor.objects).toEqual([]);
  });

  it("finds none in a map with no layers", () => {
    expect(fadingRoofs({})).toEqual([]);
  });
});

describe("the roof script", () => {
  const roof: FadingRoof = {
    area: "under-roof-4-20",
    stages: [["above/solid"], ["above/half"], ["above/faint"]],
  };

  /** Run the emitted script against a stand-in for the engine's API. */
  function run() {
    const visible = new Map<string, boolean>(
      roof.stages.flatMap((stage, i) => stage.map((layer) => [layer, i === 0] as const)),
    );
    const handlers = new Map<string, () => void>();
    const on = (kind: string) => (area: string) => ({
      subscribe: (handler: () => void) => void handlers.set(`${kind}:${area}`, handler),
    });
    const WA = {
      onInit: () => ({
        then: (ready: () => void) => {
          ready();
          return { catch: () => undefined };
        },
      }),
      room: {
        showLayer: (layer: string) => void visible.set(layer, true),
        hideLayer: (layer: string) => void visible.set(layer, false),
        area: { onEnter: on("enter"), onLeave: on("leave") },
      },
    };
    new Function("WA", emitRoofFadeScript([roof]))(WA);
    const shown = () => [...visible].filter(([, on]) => on).map(([layer]) => layer);
    return {
      shown,
      enter: handlers.get(`enter:${roof.area}`)!,
      leave: handlers.get(`leave:${roof.area}`)!,
    };
  }

  it("steps to the faintest roof on the way in and back to solid on the way out", () => {
    vi.useFakeTimers();
    try {
      const { shown, enter, leave } = run();
      expect(shown()).toEqual(["above/solid"]);
      enter();
      expect(shown()).toEqual(["above/half"]);
      vi.advanceTimersByTime(ROOF_FADE_STEP_MS);
      expect(shown()).toEqual(["above/faint"]);
      vi.advanceTimersByTime(ROOF_FADE_STEP_MS * 5);
      expect(shown()).toEqual(["above/faint"]);
      leave();
      vi.advanceTimersByTime(ROOF_FADE_STEP_MS * 5);
      expect(shown()).toEqual(["above/solid"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("turns round mid-fade without losing its place", () => {
    vi.useFakeTimers();
    try {
      const { shown, enter, leave } = run();
      enter();
      leave();
      vi.advanceTimersByTime(ROOF_FADE_STEP_MS * 5);
      expect(shown()).toEqual(["above/solid"]);
      enter();
      vi.advanceTimersByTime(ROOF_FADE_STEP_MS * 5);
      expect(shown()).toEqual(["above/faint"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is added only to a room that has such a roof", () => {
    const plain = composeRoomClientScript("demo/mainstreet", {
      lobbyDoors: [],
      game: NO_GAME_ROOMS,
    });
    expect(
      composeRoomClientScript("demo/mainstreet", {
        lobbyDoors: [],
        game: NO_GAME_ROOMS,
        roofs: [],
      }),
    ).toBe(plain);
    const roofed = composeRoomClientScript("demo/mainstreet", {
      lobbyDoors: [],
      game: NO_GAME_ROOMS,
      roofs: [roof],
    });
    expect(roofed.startsWith(plain)).toBe(true);
    expect(roofed).toContain(roof.area);
    expect(roofed).toContain("WA.room.hideLayer");
  });
});
