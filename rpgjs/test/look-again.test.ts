import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { lookWhenAsked } from "../src/server/look-again.ts";

test("only our own server can have a room read again, by its address", async (t) => {
  const looked: string[] = [];
  const app = express();
  lookWhenAsked(app, { apiToken: "ours" }, (room) => looked.push(room));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((done) => server.once("listening", done));
  const { port } = server.address() as AddressInfo;
  const ask = async (authorization: string, body: unknown) => {
    const answer = await fetch(`http://127.0.0.1:${port}/look-again`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return answer.status;
  };
  const room = "https://play.example/~/maps/mill.wam";
  assert.equal(await ask("", { room }), 401);
  assert.equal(await ask("yours", { room }), 401);
  for (const odd of [{}, { room: 3 }, { room: "mill" }]) assert.equal(await ask("ours", odd), 400);
  assert.deepEqual(looked, []);
  assert.equal(await ask("ours", { room }), 202);
  assert.deepEqual(looked, [room]);
});
