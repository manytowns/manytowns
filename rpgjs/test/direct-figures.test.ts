import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as selection from "../src/client/figure-selection.ts";
import { canDirectFigures } from "../src/shared/placed-figures.ts";

const source = ts.transpileModule(
  await readFile(new URL("../src/client/direct-figures.ts", import.meta.url), "utf8"),
  {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  },
).outputText;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const id = "placed:one";
const figure = (revision: number, isWalking = false) => ({
  id,
  name: "Cook",
  isMine: true,
  revision,
  steppedInBy: null,
  isWalking,
  why: null,
});

function fixture() {
  let focused: Node | undefined;
  const visible: { id: string; at: { x: number; y: number } }[] = [];
  const nodes: Node[] = [];
  class Node {
    children: Node[] = [];
    listeners = new Map<string, ((event: any) => void)[]>();
    style = {};
    dataset = {};
    hidden = false;
    disabled = false;
    id = "";
    value = "";
    className = "";
    textContent = "";
    classList = { add() {}, remove() {}, toggle() {} };
    tag: string;
    constructor(tag: string) {
      this.tag = tag;
      nodes.push(this);
    }
    append(...children: Node[]) {
      this.children.push(...children);
      if (this.tag === "select" && !this.value) this.value = children[0]?.value ?? "";
    }
    replaceChildren(...children: Node[]) {
      this.children = [];
      this.value = "";
      this.append(...children);
    }
    addEventListener(type: string, listener: (event: any) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    setAttribute() {}
    focus() {
      focused = this;
    }
    closest() {
      return null;
    }
    remove() {}
    fire(type: string) {
      for (const listener of this.listeners.get(type) ?? [])
        listener({ target: this, preventDefault() {} });
    }
  }
  const ground = new Node("canvas"),
    body = new Node("body");
  const events = new Map<string, ((event: any) => void)[]>();
  const polls: (() => void)[] = [];
  type Request = {
    method: string;
    body: any;
    url: string;
    headers: any;
    reply(status: number, body: any): void;
  };
  const requests: Request[] = [];
  const notices: { ids: string[]; notice?: string }[] = [];
  const holds: boolean[] = [];
  const exports: any = {};
  runInNewContext(source, {
    exports,
    require: (name: string) => {
      if (name === "./screen")
        return {
          onScreen: (at: any) => ({ ...at, scale: 1 }),
          onMap: (x: number, y: number) => ({ x, y }),
        };
      if (name.endsWith("figure-selection.ts")) return selection;
      if (name.endsWith("shared/placed-figures.ts")) return { canDirectFigures };
      throw new Error(name);
    },
    document: { body, createElement: (tag: string) => new Node(tag), getElementById: () => ground },
    innerWidth: 320,
    innerHeight: 600,
    Element: Node,
    Option: class extends Node {
      constructor(name: string, value: string) {
        super("option");
        this.textContent = name;
        this.value = value;
      }
    },
    addEventListener: (type: string, listener: (event: any) => void) =>
      events.set(type, [...(events.get(type) ?? []), listener]),
    requestAnimationFrame: () => 0,
    setInterval: (poll: () => void) => polls.push(poll),
    setTimeout: () => 0,
    clearTimeout() {},
    AbortController,
    URL,
    performance,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: (url: URL, options: any) =>
      new Promise((resolve) =>
        requests.push({
          url: String(url),
          method: options.method,
          headers: options.headers,
          body: options.body ? JSON.parse(options.body) : undefined,
          reply: (status, body) =>
            resolve({ ok: status >= 200 && status < 300, status, json: async () => body }),
        }),
      ),
  });
  const director = exports.directFigures({
    visible: () => visible,
    hit: () => undefined,
    blocked: () => false,
    hold: (on: boolean) => holds.push(on),
    pan() {},
    look() {},
    back() {},
    me: () => ({ x: 100, y: 100 }),
    selected: (ids: string[], notice?: string) => notices.push({ ids: [...ids], notice }),
  });
  const room = {
    url: "https://play.example.com/town",
    pagesUrl: "https://app.example.com",
    token: "test-token",
    tags: ["admin"],
    width: 640,
    height: 640,
  };
  return {
    director,
    requests,
    notices,
    holds,
    room,
    nodes,
    button: (name: string) =>
      nodes.find((node) => node.tag === "button" && node.textContent === name)!,
    visible,
    focused: () => focused,
    key: (key: string, ctrlKey = false) => {
      for (const listener of events.get("keydown") ?? [])
        listener({
          key,
          ctrlKey,
          target: ground,
          preventDefault() {},
          stopImmediatePropagation() {},
        });
    },
    poll: () => polls[0]!(),
  };
}
async function started() {
  const f = fixture();
  f.director.enter(f.room);
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  await tick();
  const entering = f.director.start([id]);
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  assert.equal(await entering, true);
  return f;
}

test("new panel selections survive an inactive cached empty roster", async () => {
  const f = fixture();
  f.director.enter(f.room);
  f.requests.at(-1)!.reply(200, { figures: [] });
  await tick();
  f.director.select([id]);
  assert.deepEqual(Array.from(f.director.selected()), [id]);
  const entering = f.director.start([id]);
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  assert.equal(await entering, true);
  assert.deepEqual(Array.from(f.director.selected()), [id]);
  assert.equal(f.button("Move").disabled, false);
});

test("a dialogue draft stays through the list but clears when the room changes", async () => {
  const f = await started();
  const line = f.nodes.find((node) => node.id === "direct-line")!;
  line.value = "For this scene.";
  f.button("Back to list").fire("click");
  assert.equal(line.value, "For this scene.");
  f.director.enter({ ...f.room, url: "https://play.example.com/other" });
  assert.equal(line.value, "");
});

test("an old background snapshot cannot supply post-order revisions", async () => {
  const f = await started();
  f.poll();
  const old = f.requests.at(-1)!;
  f.button("Move").fire("click");
  f.key("Enter");
  const before = f.requests.at(-1)!;
  assert.notEqual(before, old);
  before.reply(200, { figures: [figure(1)] });
  await tick();
  const walk = f.requests.at(-1)!;
  assert.equal(walk.body.do, "walk");
  walk.reply(200, { done: "Walking." });
  await tick();
  const after = f.requests.at(-1)!;
  assert.notEqual(after, old);
  assert.equal(after.method, "GET");
  after.reply(200, { figures: [figure(2, true)] });
  await tick();
  old.reply(200, { figures: [figure(1)] });
  await tick();
  f.button("Move").fire("click");
  f.key("Enter");
  f.requests.at(-1)!.reply(200, { figures: [figure(2, true)] });
  await tick();
  assert.equal(f.requests.at(-1)!.body.revisions[id], 2);
});

for (const code of [200, 503])
  test(`Stop survives Back to list while a walk reply is delayed (${code})`, async () => {
    const f = await started();
    f.button("Move").fire("click");
    f.key("Enter");
    f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
    await tick();
    const walk = f.requests.at(-1)!;
    f.button("Stop").fire("click");
    const fresh = f.requests.at(-1)!;
    assert.equal(fresh.method, "GET");
    f.button("Back to list").fire("click");
    assert.equal(f.director.active(), false);
    fresh.reply(200, { figures: [figure(2, true)] });
    await tick();
    const stop = f.requests.at(-1)!;
    assert.equal(stop.body.do, "stop");
    assert.equal(stop.body.revisions[id], 2);
    stop.reply(code, code === 200 ? { done: "Stopped." } : { error: "unavailable" });
    await tick();
    f.requests.at(-1)!.reply(200, { figures: [figure(3)] });
    await tick();
    const notice = f.notices.at(-1)!.notice!;
    assert.match(notice, code === 200 ? /Stopped Cook/ : /could not confirm Stop/);
    const count = f.requests.length;
    walk.reply(200, { done: "Walking." });
    await tick();
    assert.equal(f.requests.length, count);
    assert.equal(f.notices.at(-1)!.notice, notice);
    assert.equal(f.requests.filter((request) => request.body?.do === "stop").length, 1);
  });

test("Stop never follows a changed room or identity", async () => {
  const f = await started();
  f.button("Stop").fire("click");
  const old = f.requests.at(-1)!;
  f.director.enter({ ...f.room, token: "different-token" });
  old.reply(200, { figures: [figure(1)] });
  await tick();
  assert.equal(f.requests.filter((request) => request.body?.do === "stop").length, 0);
});

test("an HTTP5xx dialogue reply is uncertain and retains the draft without retry", async () => {
  const f = await started();
  const line = f.nodes.find((node) => node.id === "direct-line")!;
  line.value = "Keep this line.";
  f.nodes.find((node) => node.tag === "form")!.fire("submit");
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  await tick();
  assert.equal(f.requests.at(-1)!.body.do, "say");
  f.requests.at(-1)!.reply(503, { error: "unavailable" });
  await tick();
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  await tick();
  assert.equal(line.value, "Keep this line.");
  assert.ok(f.nodes.some((node) => node.textContent.includes("could not confirm the line")));
  assert.equal(f.requests.filter((request) => request.body?.do === "say").length, 1);
});

test("a refused map order explains the server's reason instead of its error code", async () => {
  const f = await started();
  f.button("Move").fire("click");
  f.key("Enter");
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  await tick();
  f.requests
    .at(-1)!
    .reply(409, { error: "refused", message: "There is no clear way to that spot." });
  await tick();
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  await tick();
  assert.ok(f.nodes.some((node) => node.textContent === "There is no clear way to that spot."));
});

test("losing access clears the draft, ends directing and tells the restored list", async () => {
  const f = await started();
  const line = f.nodes.find((node) => node.id === "direct-line")!;
  line.value = "An unfinished line.";
  f.poll();
  f.requests.at(-1)!.reply(403, { error: "staff_only" });
  await tick();
  assert.equal(line.value, "");
  assert.equal(f.director.active(), false);
  assert.equal(f.holds.at(-1), false);
  assert.match(f.notices.at(-1)!.notice!, /no longer direct/);
});

test("movement and a blocked reason are present outside the decorative overlay", async () => {
  const f = await started();
  f.poll();
  f.requests.at(-1)!.reply(200, { figures: [{ ...figure(2), why: "There is no clear way." }] });
  await tick();
  const summary = f.nodes.find((node) => node.id === "direct-summary")!;
  assert.match(summary.textContent, /1 stopped: There is no clear way/);
});

for (const code of [200, 503])
  test(`a delayed dialogue reply survives closing and reopening the UI (${code})`, async () => {
    const f = await started();
    const line = f.nodes.find((node) => node.id === "direct-line")!;
    const form = f.nodes.find((node) => node.tag === "form")!;
    line.value = "A line sent once.";
    form.fire("submit");
    f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
    await tick();
    const say = f.requests.at(-1)!;
    f.button("Back to list").fire("click");
    const entering = f.director.start([id]);
    f.requests.at(-1)!.reply(200, { figures: [figure(2)] });
    await entering;
    assert.equal(f.button("Say as Cook").disabled, true);
    const count = f.requests.length;
    form.fire("submit");
    await tick();
    assert.equal(f.requests.length, count);
    f.button("Back to list").fire("click");
    say.reply(code, code === 200 ? { done: "Line sent." } : { error: "unavailable" });
    await tick();
    assert.equal(line.value, code === 200 ? "" : "A line sent once.");
    assert.match(
      f.notices.at(-1)!.notice!,
      code === 200 ? /earlier line was sent/ : /could not confirm/,
    );
    assert.equal(f.requests.filter((request) => request.body?.do === "say").length, 1);
  });

test("a confirmed delayed line clears only the exact submitted draft", async () => {
  const f = await started();
  const line = f.nodes.find((node) => node.id === "direct-line")!;
  line.value = "First line.";
  f.nodes.find((node) => node.tag === "form")!.fire("submit");
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  await tick();
  const say = f.requests.at(-1)!;
  f.button("Back to list").fire("click");
  line.value = "Another unsent line.";
  say.reply(200, { done: "Line sent." });
  await tick();
  assert.equal(line.value, "Another unsent line.");
});

test("closing while a confirmed line's metadata reloads still clears the delivered draft", async () => {
  const f = await started();
  const line = f.nodes.find((node) => node.id === "direct-line")!;
  line.value = "A confirmed line.";
  f.nodes.find((node) => node.tag === "form")!.fire("submit");
  f.requests.at(-1)!.reply(200, { figures: [figure(1)] });
  await tick();
  f.requests.at(-1)!.reply(200, { done: "Line sent." });
  await tick();
  const read = f.requests.at(-1)!;
  assert.equal(read.method, "GET");
  f.button("Back to list").fire("click");
  read.reply(200, { figures: [figure(2)] });
  await tick();
  assert.equal(line.value, "");
  assert.match(f.notices.at(-1)!.notice!, /earlier line was sent/);
});

test("select all skips figures outside the current viewport", async () => {
  const f = await started();
  f.visible.push({ id, at: { x: 320, y: 100 } }, { id: "placed:two", at: { x: 90, y: 100 } });
  f.poll();
  f.requests.at(-1)!.reply(200, { figures: [figure(1), { ...figure(1), id: "placed:two" }] });
  await tick();
  f.key("a", true);
  assert.deepEqual(Array.from(f.director.selected()), ["placed:two"]);
});

test("cancelling a keyboard target returns focus to the action before leaving the map", async () => {
  const f = await started();
  f.button("Face here").fire("click");
  f.key("Escape");
  assert.equal(f.focused(), f.button("Face here"));
  assert.equal(f.director.active(), true);
  f.key("Escape");
  assert.equal(f.director.active(), false);
});
