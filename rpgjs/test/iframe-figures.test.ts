import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../public/iframe_api.js", import.meta.url), "utf8");
async function frame() {
  const sent: { call: string; args: unknown[]; id: number }[] = [];
  let receive: (event: any) => void = () => {};
  const parent = { postMessage: (message: (typeof sent)[number]) => sent.push(message) };
  const window = {} as { WA: any };
  runInNewContext(source, {
    window,
    parent,
    console,
    queueMicrotask,
    addEventListener: (name: string, listener: typeof receive) => {
      if (name === "message") receive = listener;
    },
  });
  const reply = (value: unknown) =>
    receive({ source: parent, data: { manytowns: true, reply: sent.at(-1)!.id, value } });
  reply({ me: {}, room: {}, mine: {}, remembered: {}, people: [] });
  await window.WA.onInit();
  return {
    figures: window.WA.room.figures,
    sent,
    reply,
    publish: (ids: string[], from: unknown = parent) =>
      receive({ source: from, data: { manytowns: true, news: "figure-selection", data: { ids } } }),
  };
}

test("the figure bridge forwards selection and directing requests", async () => {
  const { figures, sent, reply } = await frame();
  const starting = figures.direct({ ids: ["placed:one"] });
  assert.equal(sent.at(-1)!.call, "directFigures");
  assert.equal(JSON.stringify(sent.at(-1)!.args), JSON.stringify([{ ids: ["placed:one"] }]));
  reply(true);
  assert.equal(await starting, true);
  const selecting = figures.select(["placed:two"]);
  assert.equal(sent.at(-1)!.call, "selectFigures");
  reply(undefined);
  await selecting;
  const selected = figures.getSelected();
  assert.equal(sent.at(-1)!.call, "selectedFigures");
  reply(["placed:two"]);
  assert.deepEqual(await selected, ["placed:two"]);
  const ending = figures.stopDirecting();
  assert.equal(sent.at(-1)!.call, "stopDirecting");
  reply(undefined);
  await ending;
});

test("selection events come from the host and can be unsubscribed", async () => {
  const { figures, publish } = await frame();
  const seen: string[][] = [];
  const subscription = figures.onSelectionChanged.subscribe(({ ids }: { ids: string[] }) =>
    seen.push(ids),
  );
  publish(["placed:other"], {});
  assert.equal(seen.length, 0);
  publish(["placed:one"]);
  assert.deepEqual(seen, [["placed:one"]]);
  subscription.unsubscribe();
  publish([]);
  assert.equal(seen.length, 1);
});
