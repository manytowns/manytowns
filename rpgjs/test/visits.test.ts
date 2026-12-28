import assert from "node:assert/strict";
import { test } from "node:test";
import { cameIn, forgetTickets, giveTicket, useTicket, wentOut } from "../src/server/visits.ts";

const MINUTE = 60_000;
const visit = (room: string, who = "a@b.c") => ({
  who,
  account: who,
  uuid: who,
  name: "Wick",
  picture: "",
  tags: [],
  token: "",
  room,
  address: room,
  at: { x: 0, y: 0 },
  propsVersion: "",
});

test("a ticket opens its room while they are inside, and not long after", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { ticket, id } = giveTicket(visit("town"));
  cameIn(id, "town");
  t.mock.timers.tick(600 * MINUTE);
  assert.equal(useTicket(ticket)?.room, "town");
  const next = giveTicket(visit("shop"), ticket);
  assert.equal(next.id, id, "they stay the same person");
  wentOut(id, "town");
  cameIn(id, "shop");
  t.mock.timers.tick(MINUTE);
  assert.equal(useTicket(ticket), undefined);
  assert.equal(useTicket(next.ticket)?.room, "shop");
});

test("a ticket nobody used runs out", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { ticket } = giveTicket(visit("town"));
  t.mock.timers.tick(4 * MINUTE);
  assert.ok(useTicket(ticket));
  t.mock.timers.tick(2 * MINUTE);
  assert.equal(useTicket(ticket), undefined);
});

test("somebody else's ticket gives nobody their id, and a removed player's opens nothing", () => {
  const { ticket, id } = giveTicket(visit("town"));
  assert.notEqual(giveTicket(visit("town", "x@y.z"), ticket).id, id);
  forgetTickets("a@b.c");
  assert.equal(useTicket(ticket), undefined);
});
