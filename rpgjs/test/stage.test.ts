import assert from "node:assert/strict";
import { test } from "node:test";
import { stageVoice } from "../src/client/stage.ts";
import { gridOf, type TiledMap, type Wam } from "../src/world/room.ts";

const area = (name: string, x: number, width: number) => ({
  id: name,
  name,
  x,
  y: 0,
  width,
  height: 64,
  properties: [],
});
const map = { width: 40, height: 2, layers: [], tilesets: [] } as unknown as TiledMap;
const wam = {
  mapUrl: "",
  entities: {
    floor: { x: 0, y: 0, prefabRef: { collectionName: "", id: "floor" } },
    lectern: { x: 32, y: 0, prefabRef: { collectionName: "", id: "lectern" } },
  },
  entityCollections: [],
  areas: [area("stage", 0, 64), area("stage-crowd", 0, 320)],
} as Wam;

test("people walk over the floor of a stage, not over what stands on it", () => {
  const solid = [
    [1, 1],
    [1, 1],
  ];
  const props = new Map([
    ["floor", { id: "floor", imagePath: "", collisionGrid: solid }],
    ["lectern", { id: "lectern", imagePath: "", collisionGrid: [[1]] }],
  ]);
  const grid = gridOf(map, wam, props);
  assert.deepEqual(
    grid.map((row) => row.slice(0, 3)),
    [
      [0, 1, 0],
      [0, 0, 0],
    ],
  );
});

test("a speaker on the stage is heard all over the crowd, and only while staff let them", () => {
  const kept: Record<string, unknown> = { stageLive: { ann: "p1" } };
  const from = stageVoice(
    {
      areaCalled: (name) => wam.areas.find((one) => one.name === name),
      remembered: (name) => kept[name],
      hearing: { wayFrom: () => undefined, isInWall: () => false },
    },
    { nearRadius: 96, farRadius: 384 },
  );
  const ann = { x: 10, y: 10, uuid: "ann" };
  assert.equal(from({ x: 310, y: 10 }, ann)?.gain, 1);
  assert.equal(from({ x: 1000, y: 10 }, ann), undefined);
  assert.equal(from({ x: 310, y: 10 }, { ...ann, uuid: "bob" }), undefined);
  kept.stageRules = { at: Date.now(), called: [] };
  assert.equal(from({ x: 310, y: 10 }, ann), undefined);
});
