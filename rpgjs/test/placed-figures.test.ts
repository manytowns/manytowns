import assert from "node:assert/strict";
import { test } from "node:test";
import {
  placedFigures,
  FIGURE_LIMITS,
  readPlacedCommand,
  type FigureActor,
  type PlacedCommand,
} from "../src/server/placed-figures.ts";
import { followRoute, cellOf } from "../src/server/figure-route.ts";
import type { Stage } from "../src/server/npc-line.ts";
import type { RoomMap } from "../../packages/spatial-bot/src/room-map.ts";

const room = "https://play.example.com/~/maps/room.wam";
const staff: FigureActor = { id: "staff", uuid: "staff-uuid", isStaff: true };
const other: FigureActor = { id: "other", uuid: "other-uuid", isStaff: true };
function scene(width = 10, height = 8) {
  const map: RoomMap = {
    width,
    height,
    tileWidth: 32,
    tileHeight: 32,
    costs: new Float64Array(width * height).fill(1),
    entryPoints: [],
    crossings: new Map(),
    lamps: [],
  };
  const moves: { x: number; y: number }[] = [];
  let online = true;
  let time = 0;
  let ids = 0;
  let entered = 0;
  let left = 0;
  const stage: Stage = {
    routeMap: () => map,
    hasPlayer: () => true,
    isStaff: (uuid) => uuid !== "player",
    isOnline: () => online,
    remembered: () => [],
    people: () => [],
    onRemember: () => () => {},
    enter: async () => {
      entered++;
      return {
        move: (at) => {
          moves.push(at);
        },
        say() {},
        tell() {},
        remember() {},
        leave() {
          left++;
        },
      };
    },
  };
  const cast = placedFigures(async () => stage, {
    id: () => String(++ids),
    now: () => time,
    pause: async () => {},
  });
  const doIt = (command: PlacedCommand, actor = staff) => cast.command(room, actor, command);
  const place = (count = 1, actor = staff) =>
    doIt({ do: "place", name: "Cook", picture: "/cook.png", at: { x: 48, y: 32 }, count }, actor);
  const selected = (doWhat: PlacedCommand["do"], actor = staff): PlacedCommand => {
    const figures = cast.list(room, actor);
    return {
      do: doWhat,
      ids: figures.map(({ id }) => id),
      revisions: Object.fromEntries(figures.map(({ id, revision }) => [id, revision])),
    };
  };
  return {
    map,
    cast,
    stage,
    moves,
    doIt,
    place,
    selected,
    offline: () => {
      online = false;
    },
    advance: (ms: number) => {
      time += ms;
    },
    counts: () => ({ entered, left }),
  };
}
const settled = async () => {
  for (let i = 0; i < 500; i++) await Promise.resolve();
};

test("walking shares the townsfolk route around a wall", async () => {
  const s = scene();
  for (let y = 0; y < 5; y++) s.map.costs[y * 10 + 3] = Infinity;
  await s.place();
  const answer = await s.doIt({ ...s.selected("walk"), at: { x: 208, y: 32 } });
  assert.equal(answer.ok, true);
  await settled();
  const [figure] = s.cast.list(room);
  assert.equal(figure!.at.x, 208);
  assert.ok(s.moves.some(({ y }) => y >= 160));
  assert.ok(s.moves.every((at) => s.map.costs[cellOf(s.map, at)] !== Infinity));
  s.cast.close();
});

test("a spot nobody can reach leaves a figure where it stands and gives a reason", async () => {
  const s = scene();
  for (let y = 0; y < 8; y++) s.map.costs[y * 10 + 3] = Infinity;
  await s.place();
  const before = s.cast.list(room)[0]!.at;
  const answer = await s.doIt({ ...s.selected("walk"), at: { x: 208, y: 32 } });
  assert.equal(answer.ok, false);
  assert.match(answer.why!, /clear way/u);
  assert.deepEqual(s.cast.list(room)[0]!.at, before);
  s.cast.close();
});

test("four figures keep different destination tiles", async () => {
  const s = scene();
  assert.equal((await s.place(4)).ok, true);
  assert.equal((await s.doIt({ ...s.selected("walk"), at: { x: 208, y: 128 } })).ok, true);
  await settled();
  assert.equal(new Set(s.cast.list(room).map(({ at }) => cellOf(s.map, at))).size, 4);
  assert.ok(s.cast.list(room).every(({ isWalking }) => !isWalking));
  s.cast.close();
});

test("a group can be sent to its nearby spot again without trading occupied tiles", async () => {
  for (const reverse of [false, true]) {
    const s = scene(24, 18);
    for (const at of [
      { x: 520, y: 168 },
      { x: 584, y: 168 },
      { x: 552, y: 168 },
      { x: 552, y: 200 },
    ])
      await s.doIt({ do: "place", name: "Cook", picture: "/cook.png", at });
    for (const at of [
      { x: 552, y: 200 },
      { x: 560, y: 210 },
      { x: 552, y: 200 },
    ]) {
      const command = s.selected("walk");
      if (reverse) command.ids!.reverse();
      assert.equal((await s.doIt({ ...command, at })).ok, true);
      await settled();
      const figures = s.cast.list(room);
      assert.ok(figures.every(({ isWalking, why }) => !isWalking && why === null));
      assert.equal(new Set(figures.map(({ at }) => cellOf(s.map, at))).size, 4);
    }
    s.cast.close();
  }
});

test("four or eight figures can finish repeated group walks in a different selection order", async () => {
  for (const count of [4, FIGURE_LIMITS.owner]) {
    const s = scene(24, 18);
    await s.place(count);
    for (const at of [
      { x: 552, y: 200 },
      { x: 552, y: 200 },
      { x: 560, y: 210 },
      { x: 552, y: 200 },
    ]) {
      const command = s.selected("walk");
      command.ids!.reverse();
      assert.equal((await s.doIt({ ...command, at })).ok, true);
      await settled();
      const figures = s.cast.list(room);
      assert.ok(figures.every(({ isWalking, why }) => !isWalking && why === null));
      assert.equal(new Set(figures.map(({ at }) => cellOf(s.map, at))).size, count);
    }
    s.cast.close();
  }
});

/** A passage one tile wide, with a figure on each of these tiles. */
async function passage(columns: number[], width = 12, height = 1) {
  const s = scene(width, height);
  const middle = (column: number) => ({ x: column * 32 + 16, y: 0 });
  for (const column of columns)
    await s.doIt({ do: "place", name: "Cook", picture: "/cook.png", at: middle(column) });
  const walked = async () => {
    for (let i = 0; i < 200 && s.cast.list(room).some(({ isWalking }) => isWalking); i++)
      await settled();
    return s.cast.list(room).map(({ at, why }) => [cellOf(s.map, at), why]);
  };
  return { ...s, middle, walked };
}

test("a group queues through a passage one tile wide, whichever was picked first", async () => {
  for (const [columns, ends] of [
    [
      [0, 1],
      [4, 5],
    ],
    [
      [1, 0],
      [5, 4],
    ],
    [
      [9, 10],
      [5, 6],
    ],
    [
      [0, 9],
      [4, 5],
    ],
    [
      [0, 1, 2, 3],
      [2, 3, 4, 5],
    ],
  ] as const) {
    const s = await passage([...columns]);
    assert.equal((await s.doIt({ ...s.selected("walk"), at: s.middle(5) })).ok, true);
    assert.deepEqual(
      await s.walked(),
      ends.map((cell) => [cell, null]),
      columns.join(),
    );
    s.cast.close();
  }
});

test("a group goes one by one through a gap with no other way round", async () => {
  const s = await passage([0, 1, 2], 10, 5);
  for (let y = 0; y < 5; y++) if (y !== 2) s.map.costs[y * 10 + 5] = Infinity;
  assert.equal((await s.doIt({ ...s.selected("walk"), at: { x: 240, y: 64 } })).ok, true);
  const ends = await s.walked();
  assert.ok(ends.every(([, why]) => why === null));
  assert.equal(new Set(ends.map(([cell]) => cell)).size, 3);
  assert.ok(
    s.moves.every((at) => s.map.costs[cellOf(s.map, at)] !== Infinity),
    "never through the wall",
  );
  s.cast.close();
});

test("a figure waits for another for a while, walks around it where it can, and then gives up", async () => {
  const s = await passage([0, 3]);
  const [first] = s.cast.list(room);
  const order: PlacedCommand = { do: "walk", ids: [first!.id], at: s.middle(7) };
  const walk = () => {
    const { revision } = s.cast.list(room)[0]!;
    return s.doIt({ ...order, revisions: { [first!.id]: revision } });
  };
  assert.equal((await walk()).ok, true);
  assert.deepEqual(await s.walked(), [
    [2, "Another figure is in the way."],
    [3, null],
  ]);
  s.cast.close();

  const open = await passage([0, 3], 12, 3);
  const [one] = open.cast.list(room);
  await open.doIt({
    ...{ do: "walk", ids: [one!.id], at: open.middle(7) },
    revisions: { [one!.id]: one!.revision },
  });
  assert.deepEqual(await open.walked(), [
    [7, null],
    [3, null],
  ]);
  open.cast.close();
});

test("a wall that comes up stops a queue at once", async () => {
  const s = await passage([0, 1]);
  await s.doIt({ ...s.selected("walk"), at: s.middle(9) });
  s.map.costs[4] = Infinity;
  const ends = await s.walked();
  assert.ok(ends.every(([cell, why]) => (cell as number) < 4 && /clear way/u.test(String(why))));
  s.cast.close();
});

test("facing a spot turns each figure from its own server position", async () => {
  const s = scene();
  const places = [
    { at: { x: 48, y: 96 }, faces: "right" },
    { at: { x: 240, y: 96 }, faces: "left" },
    { at: { x: 144, y: 0 }, faces: "down" },
    { at: { x: 144, y: 192 }, faces: "up" },
  ];
  for (const { at } of places)
    assert.equal((await s.doIt({ do: "place", name: "Cook", picture: "/cook.png", at })).ok, true);
  const before = s.cast.list(room);
  const answer = await s.doIt({ ...s.selected("face"), at: { x: 144, y: 96 } });
  assert.equal(answer.ok, true);
  assert.deepEqual(
    answer.figures.map(({ faces }) => faces),
    places.map(({ faces }) => faces),
  );
  assert.deepEqual(
    answer.figures.map(({ at }) => at),
    before.map(({ at }) => at),
  );
  assert.ok(answer.figures.every(({ movedBy }) => movedBy === staff.id));
  s.cast.close();
});

test("facing an invalid spot or invalid group leaves every figure unchanged", async () => {
  const s = scene();
  await s.place(4);
  const before = s.cast.list(room);
  for (const at of [
    { x: -1, y: 32 },
    { x: 320, y: 32 },
    { x: 32, y: -17 },
    { x: 32, y: 240 },
    { x: Number.MAX_VALUE, y: 32 },
    { x: NaN, y: 32 },
    { x: 32, y: Infinity },
    { x: 32, y: 32, z: 1 },
  ]) {
    assert.equal((await s.doIt({ ...s.selected("face"), at })).ok, false);
    assert.deepEqual(s.cast.list(room), before);
  }
  const command = s.selected("face");
  assert.equal(
    (await s.doIt({ ...command, ids: [...command.ids!, "placed:gone"], at: { x: 80, y: 32 } })).ok,
    false,
  );
  assert.deepEqual(s.cast.list(room), before);
  // The topmost valid feet coordinate belongs to this room too.
  assert.equal((await s.doIt({ ...s.selected("face"), at: { x: 32, y: -16 } })).ok, true);
  s.cast.close();
});

test("facing a spot checks staff, ownership and revisions for the entire group", async () => {
  const s = scene();
  await s.place(4);
  const command = { ...s.selected("face"), at: { x: 80, y: 32 } };
  const before = s.cast.list(room);
  for (const actor of [
    { id: "player", uuid: "player", isStaff: false },
    { id: "player", uuid: "player", isStaff: true },
    other,
  ]) {
    assert.equal((await s.doIt(command, actor)).ok, false);
    assert.deepEqual(s.cast.list(room), before);
  }
  const answers = await Promise.all([
    s.doIt(command),
    s.doIt({ ...command, at: { x: 16, y: 160 } }),
  ]);
  assert.equal(answers.filter(({ ok }) => ok).length, 1);
  assert.match(answers.find(({ ok }) => !ok)!.why!, /figure changed/u);
  s.cast.close();
});

test("a door that shuts during a walk stops the figure before the door", async () => {
  const s = scene(8, 1);
  const part = await s.stage.enter(
    {
      uuid: "cook",
      name: "Cook",
      picture: "/cook.png",
      tags: [],
      at: { x: 16, y: 0 },
      facing: "RIGHT",
    },
    () => {},
  );
  let pauses = 0;
  const why = await followRoute(
    s.stage,
    part,
    { x: 16, y: 0 },
    { x: 240, y: 0 },
    () => true,
    () => {},
    async () => {
      if (++pauses === 2) s.map.costs[4] = Infinity;
    },
  );
  assert.match(why!, /clear way/u);
  assert.ok(s.moves.every(({ x }) => x < 128));
});

test("two staff cannot overwrite a changed figure with stale revisions", async () => {
  const s = scene();
  await s.place();
  const stale = s.selected("stop");
  assert.equal((await s.doIt({ ...stale, do: "take" }, other)).ok, true);
  assert.match((await s.doIt(stale)).why!, /figure changed/u);
  assert.equal(s.cast.list(room)[0]!.ownerId, other.id);
  s.cast.close();
});

test("step in removes the figure and step out restores its id at the new position", async () => {
  const s = scene();
  await s.place();
  const id = s.cast.list(room)[0]!.id;
  assert.equal((await s.doIt(s.selected("step in"))).ok, true);
  assert.equal(s.cast.list(room)[0]!.steppedInBy, staff.id);
  assert.deepEqual(s.counts(), { entered: 1, left: 1 });
  assert.equal(
    (await s.doIt({ ...s.selected("step out"), at: { x: 176, y: 128 }, leave: true })).ok,
    true,
  );
  assert.equal(s.cast.list(room)[0]!.id, id);
  assert.deepEqual(s.cast.list(room)[0]!.at, { x: 176, y: 128 });
  assert.deepEqual(s.counts(), { entered: 2, left: 1 });
  await s.doIt(s.selected("step in"));
  assert.equal(
    (await s.doIt({ ...s.selected("step out"), at: { x: 176, y: 128 }, leave: false })).ok,
    true,
  );
  assert.equal(s.cast.list(room).length, 0);
});

test("limits are eight per owner and sixteen in a room, including simultaneous placements", async () => {
  const s = scene();
  assert.equal((await s.place(8)).ok, true);
  assert.equal((await s.place()).ok, false);
  assert.equal((await s.place(8, other)).ok, true);
  assert.equal((await s.place(1, { ...other, id: "third" })).ok, false);
  s.cast.close();
  const concurrent = scene();
  const answers = await Promise.all([concurrent.place(8), concurrent.place(8)]);
  assert.equal(answers.filter(({ ok }) => ok).length, 1);
  concurrent.cast.close();
});

test("a player cannot call staff actions, even with a forged staff flag", async () => {
  const s = scene();
  assert.equal((await s.place(1, { id: "player", uuid: "player", isStaff: false })).ok, false);
  assert.equal((await s.place(1, { id: "player", uuid: "player", isStaff: true })).ok, false);
});

test("figures leave fifteen minutes after their owner signs off and a restart starts empty", async () => {
  const s = scene();
  await s.place();
  const restarted = placedFigures(async () => s.stage);
  assert.equal(restarted.list(room).length, 0);
  assert.equal(s.cast.list(room).length, 1);
  restarted.close();
  s.cast.sweep();
  s.advance(FIGURE_LIMITS.awayMs * 2);
  s.cast.sweep();
  assert.equal(s.cast.list(room).length, 1);
  s.offline();
  s.cast.sweep();
  s.advance(FIGURE_LIMITS.awayMs - 1);
  s.cast.sweep();
  assert.equal(s.cast.list(room).length, 1);
  s.advance(1);
  s.cast.sweep();
  assert.equal(s.cast.list(room).length, 0);
  assert.equal(scene().cast.list(room).length, 0);
});

test("hidden figures stay out of observer lists", async () => {
  const s = scene();
  await s.place();
  s.stage.isHiddenFrom = (viewer) => !viewer.isStaff;
  assert.equal(s.cast.list(room, { id: "player", uuid: "player", isStaff: false }).length, 0);
});

test("malformed staff commands are refused", () => {
  for (const value of [
    undefined,
    { do: "walk", ids: [], at: { x: 0, y: 0 } },
    {
      do: "place",
      name: "Cook",
      picture: "/cook.png",
      at: { x: 0, y: 0 },
      count: FIGURE_LIMITS.room + 1,
    },
    { do: "turn", ids: ["one"], to: "north" },
    { do: "face", ids: ["one"] },
    { do: "face", ids: ["one"], at: { x: Infinity, y: 0 } },
    { do: "face", ids: ["one"], at: { x: 0, y: NaN } },
    { do: "face", ids: ["one"], at: { x: 0, y: 0, z: 1 } },
    { do: "step out", ids: ["one"], at: { x: NaN, y: 0 }, leave: true },
  ])
    assert.equal(readPlacedCommand(value), null);
});

test("separate staff orders reserve different final tiles before either walk ends", async () => {
  const s = scene();
  await s.place(1, staff);
  await s.place(1, other);
  const own = (actor: FigureActor): PlacedCommand => {
    const one = s.cast.list(room).find(({ ownerId }) => ownerId === actor.id)!;
    return {
      do: "walk",
      ids: [one.id],
      revisions: { [one.id]: one.revision },
      at: { x: 240, y: 160 },
    };
  };
  const answers = await Promise.all([s.doIt(own(staff), staff), s.doIt(own(other), other)]);
  assert.ok(answers.every(({ ok }) => ok));
  await settled();
  assert.equal(new Set(s.cast.list(room).map(({ at }) => cellOf(s.map, at))).size, 2);
  s.cast.close();
});

test("stopping a walk cancels its pending steps", async () => {
  const s = scene();
  let release: (() => void) | undefined;
  const cast = placedFigures(async () => s.stage, {
    pause: () =>
      new Promise<void>((done) => {
        release = done;
      }),
  });
  await cast.command(room, staff, {
    do: "place",
    name: "Cook",
    picture: "/cook.png",
    at: { x: 48, y: 32 },
  });
  const select = (doWhat: PlacedCommand["do"]): PlacedCommand => {
    const one = cast.list(room)[0]!;
    return { do: doWhat, ids: [one.id], revisions: { [one.id]: one.revision } };
  };
  await cast.command(room, staff, { ...select("walk"), at: { x: 240, y: 128 } });
  await cast.command(room, staff, select("stop"));
  const stopped = cast.list(room)[0]!.at;
  release!();
  await settled();
  assert.deepEqual(cast.list(room)[0]!.at, stopped);
  assert.equal(cast.list(room)[0]!.isWalking, false);
  cast.close();
});

test("facing a spot stops a walk and keeps facing at a coincident target", async () => {
  const s = scene();
  let release!: () => void;
  const cast = placedFigures(async () => s.stage, {
    pause: () => new Promise<void>((done) => (release = done)),
  });
  await cast.command(room, staff, {
    do: "place",
    name: "Cook",
    picture: "/cook.png",
    at: { x: 48, y: 32 },
  });
  const select = (doWhat: PlacedCommand["do"]): PlacedCommand => {
    const one = cast.list(room)[0]!;
    return { do: doWhat, ids: [one.id], revisions: { [one.id]: one.revision } };
  };
  await cast.command(room, staff, { ...select("walk"), at: { x: 240, y: 128 } });
  const walking = cast.list(room)[0]!;
  assert.equal(walking.isWalking, true);
  assert.equal((await cast.command(room, staff, { ...select("face"), at: walking.at })).ok, true);
  release();
  await settled();
  const stopped = cast.list(room)[0]!;
  assert.deepEqual(stopped.at, walking.at);
  assert.equal(stopped.faces, walking.faces);
  assert.equal(stopped.isWalking, false);
  cast.close();
});

test("a single NPC cannot be placed twice, also while somebody is in it", async () => {
  const s = scene();
  const one: PlacedCommand = {
    do: "place",
    npcId: "cook",
    single: true,
    name: "Cook",
    picture: "/cook.png",
    at: { x: 48, y: 32 },
  };
  const results = await Promise.all([s.doIt(one), s.doIt(one, other)]);
  assert.equal(results.filter(({ ok }) => ok).length, 1);
  await s.doIt(s.selected("step in"));
  assert.equal((await s.doIt(one, other)).ok, false);
  s.cast.close();
  const group = scene();
  assert.equal((await group.doIt({ ...one, count: 2 })).ok, false);
});

test("other staff can take over a figure that somebody is playing", async () => {
  const s = scene();
  await s.place();
  const id = s.cast.list(room)[0]!.id;
  await s.doIt(s.selected("step in"));
  s.stage.playerAt = () => ({ x: 208, y: 128 });
  const one = s.cast.list(room)[0]!;
  const result = await s.doIt({ do: "take", ids: [id], revisions: { [id]: one.revision } }, other);
  assert.equal(result.ok, true);
  const taken = s.cast.list(room)[0]!;
  assert.equal(taken.ownerId, other.id);
  assert.equal(taken.steppedInBy, null);
  assert.deepEqual(taken.at, { x: 208, y: 128 });
  assert.deepEqual(s.counts(), { entered: 2, left: 1 });
  s.cast.close();
});

/** Two staff each play a figure, and a third takes over both. */
async function twoPlayed() {
  const s = scene();
  const third: FigureActor = { id: "third", uuid: "third-uuid", isStaff: true };
  const ended: string[] = [];
  s.stage.playingVisibility = (_source, owner, isIn) => void (isIn || ended.push(owner));
  for (const actor of [staff, other]) {
    const { createdIds } = await s.place(1, actor);
    const one = s.cast.list(room).find(({ id }) => id === createdIds![0])!;
    await s.doIt({ do: "step in", ids: [one.id], revisions: { [one.id]: one.revision } }, actor);
  }
  const at: Record<string, { x: number; y: number }> = {
    [staff.uuid]: { x: 208, y: 128 },
    [other.uuid]: { x: 112, y: 128 },
  };
  s.stage.playerAt = (uuid) => at[uuid];
  return { ...s, at, ended, takeBoth: () => s.doIt(s.selected("take", third), third) };
}

test("taking over a group leaves every figure as it was when one has no space", async () => {
  const s = await twoPlayed();
  const before = s.cast.list(room);
  s.at[other.uuid] = { x: 5000, y: 5000 };
  const counts = s.counts();
  const answer = await s.takeBoth();
  assert.equal(answer.ok, false);
  assert.match(answer.why!, /clear space/u);
  assert.deepEqual(s.cast.list(room), before);
  assert.deepEqual(s.counts(), counts, "nobody was stood in the room");
  assert.deepEqual(s.ended, []);
  s.cast.close();
});

test("taking over a group leaves every figure as it was when one cannot come in", async () => {
  const s = await twoPlayed();
  const before = s.cast.list(room);
  const enter = s.stage.enter;
  let asked = 0;
  s.stage.enter = async (...who) => {
    if (++asked === 2) throw new Error("No picture");
    return enter(...who);
  };
  const { entered, left } = s.counts();
  await assert.rejects(s.takeBoth(), /No picture/u);
  assert.deepEqual(s.cast.list(room), before);
  assert.deepEqual(s.counts(), { entered: entered + 1, left: left + 1 }, "the first went again");
  assert.deepEqual(s.ended, []);

  s.stage.enter = enter;
  assert.equal((await s.takeBoth()).ok, true);
  assert.ok(s.cast.list(room).every((one) => one.ownerId === "third" && !one.steppedInBy));
  assert.deepEqual(s.ended.sort(), [other.uuid, staff.uuid]);
  s.cast.close();
});

test("taking over a group stops when one of them is taken out meanwhile", async () => {
  const s = await twoPlayed();
  const [first, second] = s.cast.list(room);
  const enter = s.stage.enter;
  let asked = 0;
  s.stage.enter = async (who, removed) => {
    const part = await enter(who, removed);
    if (++asked === 2) removed();
    return part;
  };
  const { entered, left } = s.counts();
  assert.equal((await s.takeBoth()).ok, false);
  assert.deepEqual(s.cast.list(room), [first]);
  assert.ok(!s.cast.metadata(second!.id));
  assert.deepEqual(s.counts(), { entered: entered + 2, left: left + 2 }, "no body stays behind");
  s.cast.close();
});

test("two figures played in one spot are left in two", async () => {
  const s = await twoPlayed();
  s.at[other.uuid] = s.at[staff.uuid]!;
  assert.equal((await s.takeBoth()).ok, true);
  assert.equal(new Set(s.cast.list(room).map(({ at }) => cellOf(s.map, at))).size, 2);
  s.cast.close();
});

test("a figure is known by its id from who plays it, until it is taken over or out", async () => {
  const s = scene();
  await s.place();
  const [{ id }] = s.cast.list(room) as [{ id: string }];
  assert.equal(s.cast.playedBy(staff.uuid), undefined);
  await s.doIt(s.selected("step in"));
  assert.equal(s.cast.playedBy(staff.uuid)?.id, id);
  assert.equal(s.cast.playedBy(`npc:${staff.uuid}`)?.id, id, "also in the NPC's body");
  assert.equal(s.cast.playedBy(other.uuid), undefined);
  await s.doIt(s.selected("take", other), other);
  assert.equal(s.cast.playedBy(staff.uuid), undefined);
  assert.equal(s.cast.metadata(id)?.ownerId, other.id, "the same id, somebody else's");
  await s.doIt(s.selected("step in", other), other);
  assert.equal(s.cast.playedBy(other.uuid)?.id, id);
  await s.doIt(s.selected("remove", other), other);
  assert.equal(s.cast.playedBy(other.uuid), undefined);
  assert.equal(s.cast.metadata(id), undefined);
  s.cast.close();
});

test("placed handoffs keep the visibility source until the worn body retires", async () => {
  const s = scene();
  const changes: boolean[] = [];
  s.stage.playingVisibility = (_source, _owner, isIn) => {
    changes.push(isIn);
  };
  await s.place();
  await s.doIt(s.selected("step in"));
  await s.doIt({ ...s.selected("step out"), at: { x: 176, y: 128 }, leave: true });
  assert.deepEqual(changes, [true, false]);
  await s.doIt(s.selected("step in"));
  const one = s.cast.list(room)[0]!;
  await s.doIt({ do: "take", ids: [one.id], revisions: { [one.id]: one.revision } }, other);
  assert.deepEqual(changes, [true, false, true, false]);
  await s.doIt(s.selected("step in", other), other);
  await s.doIt(s.selected("remove", other), other);
  assert.deepEqual(changes, [true, false, true, false, true, false]);
  s.cast.close();
});

test("two panels cannot step the same staff member into two figures, also across rooms", async () => {
  for (const separateRooms of [false, true]) {
    const s = scene();
    const secondRoom = separateRooms ? `${room}?room=second` : room;
    await s.place();
    await s.cast.command(secondRoom, staff, {
      do: "place",
      name: "Miller",
      picture: "/miller.png",
      at: { x: 176, y: 96 },
    });
    const first = s.cast.list(room)[0]!;
    const second = s.cast.list(secondRoom).find(({ id }) => id !== first.id)!;
    const answers = await Promise.all([
      s.cast.command(room, staff, {
        do: "step in",
        ids: [first.id],
        revisions: { [first.id]: first.revision },
      }),
      s.cast.command(secondRoom, staff, {
        do: "step in",
        ids: [second.id],
        revisions: { [second.id]: second.revision },
      }),
    ]);
    assert.equal(answers.filter(({ ok }) => ok).length, 1);
    assert.match(answers.find(({ ok }) => !ok)!.why!, /Step out/u);
    const figures = new Map(
      [...s.cast.list(room), ...s.cast.list(secondRoom)].map((one) => [one.id, one]),
    );
    assert.equal(
      [...figures.values()].filter(({ steppedInBy }) => steppedInBy === staff.id).length,
      1,
    );
    s.cast.close();
  }
});

test("placement returns exactly its new ids when two requests run together", async () => {
  const s = scene();
  const [first, second] = await Promise.all([s.place(2), s.place(2, other)]);
  assert.equal(first.createdIds!.length, 2);
  assert.equal(second.createdIds!.length, 2);
  assert.equal(new Set([...first.createdIds!, ...second.createdIds!]).size, 4);
  assert.ok(
    first.createdIds!.every(
      (id) => s.cast.list(room).find((one) => one.id === id)!.placedBy === staff.id,
    ),
  );
  assert.ok(
    second.createdIds!.every(
      (id) => s.cast.list(room).find((one) => one.id === id)!.placedBy === other.id,
    ),
  );
  s.cast.close();
});

test("a removed figure stays reportable with its prior staff attribution for fifteen minutes", async () => {
  const s = scene();
  const placed = await s.place();
  const id = placed.createdIds![0]!;
  const reporter: FigureActor = { id: "player", uuid: "player", isStaff: false };
  const before = s.cast.list(room)[0]!;
  await s.doIt({ do: "take", ids: [id], revisions: { [id]: before.revision } }, other);
  const moved = s.cast.list(room)[0]!;
  await s.doIt({ do: "remove", ids: [id], revisions: { [id]: moved.revision } });
  assert.equal(s.cast.list(room).length, 0);
  const reports = await s.doIt({ do: "reports", ids: [id] }, reporter);
  assert.equal(reports.ok, true);
  assert.equal(reports.figures.length, 1);
  assert.equal(reports.figures[0]!.placedBy, staff.id);
  assert.equal(
    reports.figures[0]!.movedBy,
    other.id,
    "a moderator removing it does not become the subject",
  );
  s.advance(15 * 60_000 - 1);
  assert.equal((await s.doIt({ do: "reports", ids: [id] }, reporter)).figures.length, 1);
  s.advance(1);
  assert.equal((await s.doIt({ do: "reports", ids: [id] }, reporter)).figures.length, 0);
  s.cast.close();
});

test("removed figure reports keep the same room and visibility checks as active figures", async () => {
  const s = scene();
  const placed = await s.place();
  const id = placed.createdIds![0]!;
  const reporter: FigureActor = { id: "player", uuid: "player", isStaff: false };
  await s.doIt(s.selected("remove"));
  s.stage.isHiddenFrom = (viewer) => !viewer.isStaff;
  assert.equal((await s.doIt({ do: "reports", ids: [id] }, reporter)).figures.length, 0);
  assert.equal((await s.doIt({ do: "reports", ids: [id] })).figures.length, 1);
  assert.equal(
    (await s.cast.command(`${room}?room=another`, reporter, { do: "reports", ids: [id] })).figures
      .length,
    0,
  );
  assert.equal((await s.doIt({ do: "list" }, reporter)).figures.length, 0);
  s.cast.close();
});

test("removed report history keeps at most the latest 128 figures and clears on restart", async () => {
  const s = scene();
  let firstId = "";
  let lastId = "";
  for (let i = 0; i < 129; i++) {
    const answer = await s.place();
    lastId = answer.createdIds![0]!;
    if (i === 0) firstId = lastId;
    await s.doIt(s.selected("remove"));
  }
  assert.equal((await s.doIt({ do: "reports" })).figures.length, 128);
  assert.equal((await s.doIt({ do: "reports", ids: [firstId] })).figures.length, 0);
  assert.equal((await s.doIt({ do: "reports", ids: [lastId] })).figures.length, 1);
  const restarted = placedFigures(async () => s.stage);
  assert.equal((await restarted.command(room, staff, { do: "reports" })).figures.length, 0);
  restarted.close();
  s.cast.close();
});

test("report lookups accept only bounded id lists", () => {
  assert.deepEqual(readPlacedCommand({ do: "reports" }), { do: "reports" });
  assert.deepEqual(readPlacedCommand({ do: "reports", ids: ["one", "one"] }), {
    do: "reports",
    ids: ["one"],
  });
  for (const ids of [[], [1], Array(17).fill("one"), "one"])
    assert.equal(readPlacedCommand({ do: "reports", ids }), null);
});

test("the game server has the room limit without a staff member's personal quota", async () => {
  const s = scene();
  const server: FigureActor = { id: "server", uuid: "server", isStaff: true };
  const order: PlacedCommand = {
    do: "place",
    name: "Cook",
    picture: "/cook.png",
    at: { x: 48, y: 32 },
    count: FIGURE_LIMITS.room,
  };
  assert.equal(readPlacedCommand(order)?.count, FIGURE_LIMITS.room);
  assert.equal((await s.doIt(order, server)).ok, true);
  assert.equal(s.cast.list(room).length, FIGURE_LIMITS.room);
  assert.equal((await s.doIt({ ...order, count: 1 }, server)).ok, false);
  const elsewhere = "https://play.example.com/~/maps/other.wam";
  assert.equal((await s.cast.command(elsewhere, server, { ...order, count: 1 })).ok, true);
  assert.equal(s.cast.list(elsewhere).length, 1);
  s.cast.close();
});

test("the next action after a completed walk uses the revision returned by that order", async () => {
  const s = scene();
  await s.place();
  const ordered = await s.doIt({ ...s.selected("walk"), at: { x: 208, y: 128 } });
  const figure = ordered.figures[0]!;
  await settled();
  assert.equal(s.cast.list(room)[0]!.isWalking, false);
  const turned = await s.doIt({
    do: "turn",
    ids: [figure.id],
    revisions: { [figure.id]: figure.revision },
    to: "left",
  });
  assert.equal(turned.ok, true);
  assert.equal(turned.figures[0]!.faces, "left");
  s.cast.close();
});

test("leaving a figure here keeps the exact authoritative position near a tile edge", async () => {
  const s = scene();
  await s.place();
  await s.doIt(s.selected("step in"));
  const at = { x: 196, y: 194 };
  const left = await s.doIt({ ...s.selected("step out"), at, leave: true });
  assert.equal(left.ok, true);
  assert.deepEqual(left.figures[0]!.at, at);
  s.cast.close();
});

test("leaving in a smaller room validates the current position without routing from the old room", async () => {
  const s = scene();
  await s.place();
  const id = s.cast.list(room)[0]!.id;
  await s.doIt(s.selected("step in"));
  s.stage.routeMap = () => ({ ...s.map, width: 1, height: 1, costs: new Float64Array([1]) });
  const elsewhere = "https://play.example.com/~/maps/small.wam";
  const current = s.cast.list(room)[0]!;
  const at = { x: 16, y: 0 };
  const left = await s.cast.command(elsewhere, staff, {
    do: "step out",
    ids: [id],
    revisions: { [id]: current.revision },
    at,
    leave: true,
  });
  assert.equal(left.ok, true);
  assert.deepEqual(s.cast.list(elsewhere)[0]!.at, at);
  assert.equal(s.cast.list(room).length, 0);
  s.cast.close();
});

test("group names stay distinct and within the report target bound, including full Unicode characters", async () => {
  const s = scene();
  const answer = await s.doIt({
    do: "place",
    name: "😀".repeat(40),
    picture: "/cook.png",
    at: { x: 48, y: 32 },
    count: 4,
  });
  assert.equal(answer.ok, true);
  assert.equal(new Set(answer.figures.map(({ name }) => name)).size, 4);
  assert.ok(answer.figures.every(({ name }) => name.length <= 80 && !name.includes("\uFFFD")));
  assert.ok(
    answer.figures.every(({ name }) =>
      Array.from(name)
        .slice(0, -2)
        .every((letter) => letter === "😀"),
    ),
  );
  s.cast.close();
});
