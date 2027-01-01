/** What a browser gets once RPG-JS has had its say: the real packets of a map, not only our filter. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { RpgMap } from "@rpgjs/server";
import { keepUnseen } from "../src/server/unseen.ts";

const conn = {};
/** A map as far as sending needs it, with RPG-JS's own `interceptorPacket`. */
function town() {
  const figure = (id: string) => ({
    ...{ id, name: id, x: () => 32, y: () => 48, direction: () => "down" },
    isConnected: () => true,
  });
  const players: Record<string, ReturnType<typeof figure>> = {};
  const events: Record<string, { id: string }> = {};
  const map: any = Object.create(RpgMap.prototype, {
    players: { value: () => players },
    events: { value: () => events },
    spatialVisiblePlayerIds: { value: new Map() },
    spatialVisibleEventIds: { value: new Map() },
    getBodyPosition: { value: () => ({ x: 32, y: 48 }) },
    getTick: { value: () => 1 },
    isEventVisibleForPlayer: { value: () => true },
    interceptorPacket: { value: RpgMap.prototype.interceptorPacket, writable: true },
  });
  for (const id of ["p1", "p2", "p9"]) players[id] = figure(id);
  for (const id of ["n1", "n9"]) events[id] = { id };
  const hidden = new Set<string>();
  // Like the game: who has left the room is no longer among those it hides.
  const here = () => new Set([...hidden].filter((id) => players[id] || events[id]));
  keepUnseen<any>(
    map,
    () => ({ hidden: here(), hiddenUuids: new Set() }),
    () => {},
  );
  const sync = (value: object, more = {}) =>
    map.interceptorPacket(players.p1, { type: "sync", value, ...more }, conn);
  return { players, events, hidden, sync };
}
const all = () => ({
  players: { p1: { x: 1 }, p2: { x: 2 }, p9: { x: 9 } },
  events: { n1: { x: 3 }, n9: { x: 9 } },
});

test("a browser never hears of somebody who was hidden before it came", () => {
  const { players, events, hidden, sync } = town();
  hidden.add("p9").add("n9");
  const heard: unknown[] = [
    sync({ pId: "p1", ...all() }),
    sync({ players: { p2: { x: 4 } } }),
    sync({ events: { n1: { x: 4 } } }),
    sync({ players: { p2: { x: 5 }, p9: { x: 10 } }, events: { n1: { x: 5 }, n9: { x: 10 } } }),
    sync({ players: { p2: { x: 6 } } }, { events: { "players.p9.flash": [1] } }),
  ];
  assert.ok(heard.every(Boolean), "the others still move");
  assert.doesNotMatch(JSON.stringify(heard), /p9|n9|"events":\{\}/u);

  const moves = [
    sync({ players: { p9: { x: 11 } } }),
    sync({ events: { n9: { x: 11 } } }),
    sync({ players: {} }, { events: { "players.p9.flash": [1] } }),
  ];
  delete players.p9;
  delete events.n9;
  const goes = [sync({ players: { p9: "$delete" } }), sync({ events: { n9: "$delete" } })];
  assert.deepEqual([...moves, ...goes], [null, null, null, null, null], "nor by an empty packet");
});

test("somebody hidden while in view goes from the screen once, and comes back whole", () => {
  const { hidden, sync } = town();
  assert.ok(sync({ pId: "p1", ...all() }).value.players.p9);
  hidden.add("p9").add("n9");
  const gone = sync({ players: { p9: "$delete" }, events: { n9: "$delete" } }).value;
  assert.deepEqual([gone.players, gone.events], [{ p9: "$delete" }, { n9: "$delete" }]);
  const after = [sync({ players: { p2: { x: 3 } } }), sync({ events: { n1: { x: 3 } } })];
  assert.doesNotMatch(JSON.stringify(after), /p9|n9/u);
  assert.equal(sync({ players: { p9: { x: 12 } }, events: { n9: { x: 12 } } }), null);

  hidden.clear();
  const back = sync({ players: { p9: { x: 13 } }, events: { n9: {} } }).value;
  assert.equal(back.players.p9.isConnected, true, "a whole figure, not only its last step");
  assert.ok(back.events.n9);
});

test("somebody hidden in the same moment as they move is taken away, not moved", () => {
  const { hidden, sync } = town();
  sync({ pId: "p1", ...all() });
  hidden.add("p9");
  assert.deepEqual(sync({ players: { p9: { x: 14 } } }).value.players, { p9: "$delete" });
});

test("whoever is not hidden leaves as before", () => {
  const { players, sync } = town();
  sync({ pId: "p1", ...all() });
  delete players.p2;
  assert.deepEqual(sync({ players: { p2: "$delete" } }).value.players, { p2: "$delete" });
});
