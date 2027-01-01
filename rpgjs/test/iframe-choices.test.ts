import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const api = await readFile(new URL("../public/iframe_api.js", import.meta.url), "utf8");

async function frame() {
  const sent: { call: string; args: unknown[]; id: number }[] = [];
  const listeners = new Map<string, (data: any) => void>();
  const parent = { postMessage: (data: (typeof sent)[number]) => sent.push(data) };
  const window = {} as { WA: any };
  runInNewContext(api, {
    window,
    parent,
    console,
    queueMicrotask,
    addEventListener: (name: string, listener: (data: unknown) => void) =>
      listeners.set(name, listener),
  });
  const reply = (request: (typeof sent)[number], value: unknown) =>
    listeners.get("message")!({
      source: parent,
      data: { manytowns: true, reply: request.id, value },
    });
  reply(sent[0]!, { me: {}, room: {}, mine: {}, remembered: {}, people: [] });
  await window.WA.onInit();
  return {
    sent,
    reply,
    choose: window.WA.room.mark.choose,
    hide: () => listeners.get("pagehide")!({}),
  };
}

test("the public choice works without a secure context and has a request-specific cancel", async () => {
  const { sent, choose, reply } = await frame();
  const picked = choose({ look: "person" });
  const request = sent.at(-1)!;
  assert.equal(request.call, "chooseSpot");
  assert.equal(request.args[0], "person");
  assert.equal(request.args[2], "reach");
  assert.equal(typeof request.args[1], "string");
  const cancelling = picked.cancel();
  const cancellation = sent.at(-1)!;
  assert.equal(cancellation.call, "cancelSpot");
  assert.equal(cancellation.args[0], request.args[1]);
  reply(cancellation, true);
  reply(request, null);
  assert.equal(await cancelling, true);
  assert.equal(await picked, null);
});

test("a room choice uses a distinct handle and returns the chosen map spot", async () => {
  const { sent, choose, reply } = await frame();
  const old = choose({ look: "person" });
  const first = sent.at(-1)!;
  const next = choose({ look: "person", within: "room" });
  const second = sent.at(-1)!;
  assert.notEqual(first.args[1], second.args[1]);
  assert.equal(second.args[2], "room");
  reply(first, null);
  reply(second, { x: 100, y: 120 });
  assert.equal(await old, null);
  assert.deepEqual(await next, { x: 100, y: 120 });
});

test("a page leaving cancels only its pending requests", async () => {
  const { sent, choose, reply, hide } = await frame();
  const completed = choose({ look: "person" });
  const first = sent.at(-1)!;
  reply(first, { x: 10, y: 12 });
  await completed;
  choose({ look: "person", within: "room" });
  const pending = sent.at(-1)!;
  const before = sent.length;
  hide();
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1)!.call, "cancelSpot");
  assert.equal(sent.at(-1)!.args[0], pending.args[1]);
  hide();
  assert.equal(sent.length, before + 1);
});
