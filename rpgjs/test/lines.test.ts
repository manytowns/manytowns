import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { type TestContext, test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { playerLines } from "../src/server/lines.ts";
import { giveTicket } from "../src/server/visits.ts";

const ASK_MS = 20;
const visit = (who: string) => ({
  ...{ who, account: who, uuid: who, name: "Wick", picture: "", tags: [], token: "" },
  ...{ room: "town", address: "town", at: { x: 0, y: 0 }, propsVersion: "" },
});
const wait = (ms: number) => new Promise((go) => setTimeout(go, ms));

async function door(t: TestContext) {
  const lines = playerLines(ASK_MS);
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => {
    server.clients.forEach((one) => one.terminate());
    server.close();
  });
  server.on("connection", (line, { url }) => lines.take(line, url!.slice(1)));
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  async function call(ticket: string, autoPong = true) {
    const line = new WebSocket(`ws://127.0.0.1:${port}/${ticket}`, { autoPong });
    line.on("error", () => {});
    await once(line, "open");
    return line;
  }
  return { lines, call };
}
const isOpen = (line: WebSocket) => line.readyState === WebSocket.OPEN;

test("a line that says nothing any more is ended, and one that answers or speaks stays", async (t) => {
  const { call } = await door(t);
  const [silent, quiet, talking] = [
    await call(giveTicket(visit("ann")).ticket, false),
    await call(giveTicket(visit("ben")).ticket),
    await call(giveTicket(visit("cas")).ticket, false),
  ];
  const talk = setInterval(() => talking.send("step"), ASK_MS / 2);
  t.after(() => clearInterval(talk));
  await once(silent, "close");
  await wait(5 * ASK_MS);
  assert.ok(isOpen(quiet));
  assert.ok(isOpen(talking));
});

test("a few answers may fail to come", async (t) => {
  const { call } = await door(t);
  const slow = await call(giveTicket(visit("ann")).ticket, false);
  let asked = 0;
  slow.on("ping", () => ++asked % 3 === 0 && slow.pong());
  await wait(15 * ASK_MS);
  assert.ok(isOpen(slow));
});

test("a page that loads again ends the line it had, and no other tab's", async (t) => {
  const { lines, call } = await door(t);
  const [one, other] = [giveTicket(visit("ann")), giveTicket(visit("ann"))];
  const [before, tab] = [await call(one.ticket), await call(other.ticket)];
  // Through a door since: another ticket, the same line.
  const next = giveTicket(visit("ann"), one.ticket);
  lines.endLeft(next.ticket, "ann");
  await once(before, "close");
  await wait(ASK_MS);
  assert.ok(isOpen(tab));
});

test("nobody ends somebody else's line, whatever they name", async (t) => {
  const { lines, call } = await door(t);
  const { ticket, id } = giveTicket(visit("ann"));
  const line = await call(ticket);
  lines.endLeft(ticket, "ben");
  for (const made of [id, "", undefined, null, {}, [ticket, ticket]]) lines.endLeft(made, "ann");
  await wait(3 * ASK_MS);
  assert.ok(isOpen(line));
});
