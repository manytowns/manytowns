/** Sitting down: where the seats are, who may have one, and when it is free again. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SeatList } from "../../packages/api/src/seat-list.ts";
import { seating } from "../src/server/seats.ts";
import { feetOf, type Point, TILE, type TiledMap, type Wam } from "../src/world/room.ts";
import { isNear, type Seat, seatAhead, seatsOf } from "../src/world/seats.ts";

const LIST: SeatList = {
  props: {
    sofa: {
      faces: "down",
      places: [
        [0, 1],
        [1, 1],
      ],
    },
  },
  tiles: { "props-chairs": { 3: "left", 4: "any" } },
};
const layer = (name: string, data: number[], more = {}) => ({
  name,
  type: "tilelayer",
  data,
  ...more,
});
const mapOf = (...layers: unknown[]) =>
  ({
    width: 3,
    height: 3,
    layers,
    tilesets: [
      { name: "floors", firstgid: 1, tilecount: 10 },
      { name: "props-chairs", firstgid: 11, tilecount: 10 },
    ],
  }) as unknown as TiledMap;

/** The place RPG-JS has for somebody whose feet are here. */
const standing = (x: number, y: number): Point => {
  const zero = feetOf({ x: 0, y: 0 });
  return { x: x - zero.x, y: y - zero.y };
};
const inSquare = (column: number, row: number) =>
  standing((column + 0.5) * TILE, (row + 0.5) * TILE);

test("seats are found among a map's tiles by their sheet, and not when hidden", () => {
  const map = mapOf(
    layer("floor", [4, 5, 0, 0, 0, 0, 0, 0, 0]),
    layer("props@1", [0, 0, 0, 0, 14, 0, 0, 0, 15]),
    layer("props@2", [14, 0, 0, 0, 0, 0, 0, 0, 0], { visible: false }),
  );
  assert.deepEqual(seatsOf(map, {} as Wam, LIST), [
    { column: 1, row: 1, faces: "left" },
    { column: 2, row: 2, faces: "any" },
  ]);
});

test("a sofa put down as a prop seats one person on each square, inside the map", () => {
  const wam = { entities: { a: { x: 2 * TILE, y: 0, prefabRef: { id: "sofa" } } } };
  assert.deepEqual(seatsOf(mapOf(), wam as unknown as Wam, LIST), [
    { column: 2, row: 1, faces: "down" },
  ]);
});

test("they sit on what they look at, and only from beside it", () => {
  const seats: Seat[] = [
    { column: 1, row: 0, faces: "down" },
    { column: 2, row: 1, faces: "left" },
  ];
  const at = inSquare(1, 1);
  assert.equal(seatAhead(at, "up", seats), seats[0]);
  assert.equal(seatAhead(at, "right", seats), seats[1]);
  assert.equal(seatAhead(at, "down", seats), undefined);
  assert.equal(isNear(inSquare(1, 2), seats[0]!), false);
});

test("a seat is for one person, until they get up", () => {
  const seats: Seat[] = [{ column: 1, row: 0, faces: "down" }];
  const chairs = seating();
  const ask = { column: 1, row: 0 };
  const near = { at: inSquare(1, 1) };
  assert.deepEqual(chairs.take("inn", seats, { id: "a", ...near }, ask), {
    column: 1,
    row: 0,
    faces: "down",
    isBehind: false,
  });
  assert.equal(chairs.take("inn", seats, { id: "b", ...near }, ask), undefined);
  // The same square of another room is another chair.
  assert.ok(chairs.take("shop", seats, { id: "b", ...near }, ask));
  assert.equal(chairs.leave("inn", "a"), true);
  assert.equal(chairs.leave("inn", "a"), false);
  assert.ok(chairs.take("inn", seats, { id: "b", ...near }, ask));
});

test("nobody sits from afar, on what is no seat, or by sending nonsense", () => {
  const seats: Seat[] = [{ column: 1, row: 0, faces: "any" }];
  const chairs = seating();
  const far = { id: "a", at: inSquare(1, 2) };
  const near = { ...far, at: inSquare(1, 1) };
  assert.equal(chairs.take("inn", seats, far, { column: 1, row: 0 }), undefined);
  assert.equal(chairs.take("inn", seats, near, { column: 0, row: 0 }), undefined);
  assert.equal(chairs.take("inn", seats, near, { column: "1", row: null }), undefined);
  // On a stool they look the way they came.
  const seated = chairs.take("inn", seats, near, { column: 1, row: 0 });
  assert.equal(seated?.faces, "up");
  // It has no back to hide them.
  assert.equal(seated.isBehind, false);
});

test("a seat is free again when they walk off, leave, or lose the chair", () => {
  const seats: Seat[] = [{ column: 1, row: 0, faces: "down" }];
  const chairs = seating();
  const at = inSquare(1, 1);
  chairs.take("inn", seats, { id: "a", at }, { column: 1, row: 0 });
  assert.deepEqual(
    chairs.gone("inn", seats, () => ({ ...at, x: at.x + 5 })),
    [],
  );
  assert.deepEqual(
    chairs.gone("inn", seats, () => ({ ...at, x: at.x + 20 })),
    ["a"],
  );
  assert.deepEqual(
    chairs.gone("inn", seats, () => undefined),
    ["a"],
  );
  assert.deepEqual(
    chairs.gone("inn", [], () => at),
    ["a"],
  );
});
