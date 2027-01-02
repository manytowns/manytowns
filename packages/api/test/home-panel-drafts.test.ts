import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { HomePanel } from "../src/chat/rp-home.ts";

class Element {
  id = "";
  value = "";
  defaultValue = "";
  type = "";
  className = "";
  hidden = false;
  open = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: Array<Element | string> = [];
  parentElement: Element | null = null;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  listeners = new Map<string, Array<(event: { preventDefault(): void }) => void>>();

  constructor(
    readonly tag: string,
    readonly document: Document,
  ) {}

  get textContent(): string {
    return this.children
      .map((child) => (typeof child === "string" ? child : child.textContent))
      .join("");
  }
  set textContent(value: string) {
    this.replaceChildren(value);
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "id") this.id = value;
  }
  append(...children: Array<Element | string>): void {
    for (const child of children) {
      if (typeof child !== "string") child.parentElement = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children: Array<Element | string>): void {
    for (const child of this.children) if (typeof child !== "string") child.parentElement = null;
    this.children = [];
    this.append(...children);
  }
  addEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ preventDefault() {} });
  }
  focus(): void {
    this.document.activeElement = this;
  }
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = Math.min(start, this.value.length);
    this.selectionEnd = Math.min(end, this.value.length);
  }
  querySelector(tag: string): Element | null {
    return this.document.all(this).find((node) => node.tag === tag) ?? null;
  }
}

class Input extends Element {}
class Textarea extends Element {}
class Select extends Element {
  get options(): Element[] {
    return this.children.filter((child): child is Element => child instanceof Element);
  }
}
class Details extends Element {}

class Document {
  body = new Element("body", this);
  activeElement = this.body;

  createElement(tag: string): Element {
    const kinds: Record<string, typeof Element> = {
      input: Input,
      textarea: Textarea,
      select: Select,
      details: Details,
    };
    const kind = kinds[tag];
    return new (kind ?? Element)(tag, this);
  }
  all(root = this.body): Element[] {
    return [
      root,
      ...root.children.flatMap((child) => (typeof child === "string" ? [] : this.all(child))),
    ];
  }
  getElementById(id: string): Element | null {
    return this.all().find((node) => node.id === id) ?? null;
  }
  querySelectorAll(selectors: string): Element[] {
    const tags = selectors.split(",").map((selector) => selector.replace("[id]", ""));
    return this.all().filter((node) => node.id && tags.includes(node.tag));
  }
  addEventListener(): void {}
}

const source = (name: string) =>
  ts.transpileModule(readFileSync(new URL(`../src/chat/${name}.ts`, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
const SCREEN = source("rp-screen");
const HOME = source("rp-home");
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function panel() {
  const document = new Document();
  const home = document.createElement("main");
  home.id = "home";
  for (const id of ["title", "say", "place", "message"]) {
    const node = document.createElement("div");
    node.id = id;
    home.append(node);
  }
  document.body.append(home);
  const server: HomePanel = {
    ...{ id: "a-shop", area: "shop", kind: "shop", isTaken: true, isMine: true, isFree: false },
    ...{ name: "The mill", door: "front-door", sign: { isOpen: false, offers: "Bread" } },
    ...{ letsIn: "anyone", isStaff: false, owner: null, plainName: null },
    ...{ keys: { door: "front-door", holders: ["A cook"] }, here: ["A cook", "A clerk"] },
    most: { name: 60, offers: 200 },
  };
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  let failNext = false;
  let gate: Promise<void> | undefined;
  const fetch = async (path: string, init?: RequestInit) => {
    const answer = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (init?.method !== "POST") return answer(server);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push({ path, body });
    const wait = gate;
    gate = undefined;
    if (wait) await wait;
    if (failNext) {
      failNext = false;
      return answer({ message: "Nothing was saved." }, 409);
    }
    if (path.startsWith("/chat/doors/take")) {
      server.keys!.holders = server.keys!.holders.filter((name) => name !== body.name);
      return answer({});
    }
    if (typeof body.name === "string") server.name = body.name;
    if (typeof body.offers === "string") server.sign!.offers = body.offers;
    if (typeof body.isOpen === "boolean") server.sign!.isOpen = body.isOpen;
    if (body.letsIn) server.letsIn = body.letsIn as HomePanel["letsIn"];
    return answer(server);
  };
  const context = {
    document,
    fetch,
    setTimeout,
    clearTimeout,
    AbortController,
    location: { search: "?place=a-shop" },
    URLSearchParams,
    HTMLInputElement: Input,
    HTMLTextAreaElement: Textarea,
    HTMLSelectElement: Select,
    HTMLDetailsElement: Details,
    window: { WA: { onInit: async () => undefined, player: { userRoomToken: "test-room-token" } } },
  };
  const screen = { exports: {} };
  runInNewContext(SCREEN, { ...context, module: screen, exports: screen.exports });
  const module = { exports: {} };
  runInNewContext(HOME, {
    ...context,
    module,
    exports: module.exports,
    require: (name: string) => {
      if (name !== "./rp-screen.ts") throw new Error(`Unexpected browser import: ${name}`);
      return screen.exports;
    },
  });
  await settle();
  const field = (label: string) => {
    const node = document
      .all()
      .find((node) => node.tag === "input" && node.attributes.get("aria-label") === label);
    expect(node, label).toBeDefined();
    return node!;
  };
  const saveButton = (label: string) => field(label).parentElement!.children[1] as Element;
  return {
    document,
    server,
    requests,
    field,
    saveButton,
    type(label: string, value: string) {
      const node = field(label);
      node.value = value;
      node.fire("input");
      node.focus();
    },
    async click(label: string) {
      const button = document
        .all()
        .find((node) => node.tag === "button" && node.textContent === label);
      expect(button, label).toBeDefined();
      button!.fire("click");
      await settle();
    },
    async save(label: string) {
      field(label).parentElement!.fire("submit");
      await settle();
    },
    failNext() {
      failNext = true;
    },
    holdNext() {
      let resume!: () => void;
      gate = new Promise<void>((resolve) => (resume = resolve));
      return resume;
    },
  };
}

describe("home and shop text drafts", () => {
  it("keeps dirty text and Save buttons after changing door access", async () => {
    const page = await panel();
    page.type("Name", "A new name");
    page.type("What you offer", "Hot bread");
    await page.click("Only you");
    expect(page.field("Name").value).toBe("A new name");
    expect(page.field("What you offer").value).toBe("Hot bread");
    expect(page.saveButton("Name").hidden).toBe(false);
    expect(page.saveButton("What you offer").hidden).toBe(false);
    expect(page.requests.at(-1)!.body).toEqual({ letsIn: "owner" });
    expect([page.server.name, page.server.sign!.offers]).toEqual(["The mill", "Bread"]);
  });

  it("keeps empty drafts when the shop sign changes", async () => {
    const page = await panel();
    page.type("Name", "");
    page.type("What you offer", "");
    await page.click("Open");
    expect(page.field("Name").value).toBe("");
    expect(page.field("What you offer").value).toBe("");
    expect(page.requests.at(-1)!.body).toEqual({ isOpen: true });
    expect([page.server.name, page.server.sign!.offers]).toEqual(["The mill", "Bread"]);
  });

  it("saves one text field without submitting or dropping the other draft", async () => {
    const page = await panel();
    page.type("Name", "  A new name  ");
    page.type("What you offer", "Hot bread");
    await page.save("Name");
    expect(page.requests.at(-1)!.body).toEqual({ name: "A new name" });
    expect(page.field("Name").value).toBe("A new name");
    expect(page.saveButton("Name").hidden).toBe(true);
    expect(page.field("What you offer").value).toBe("Hot bread");
    expect(page.saveButton("What you offer").hidden).toBe(false);
    expect(page.server.sign!.offers).toBe("Bread");
    await page.save("What you offer");
    expect(page.requests.at(-1)!.body).toEqual({ offers: "Hot bread" });
    expect(page.saveButton("What you offer").hidden).toBe(true);
  });

  it("preserves dirty text and Save buttons when a request is refused", async () => {
    const page = await panel();
    page.type("Name", "A new name");
    page.type("What you offer", "Hot bread");
    page.failNext();
    await page.save("Name");
    expect(page.field("Name").value).toBe("A new name");
    expect(page.field("What you offer").value).toBe("Hot bread");
    expect(page.saveButton("Name").hidden).toBe(false);
    expect(page.document.getElementById("say")!.textContent).toBe("Nothing was saved.");
    expect([page.server.name, page.server.sign!.offers]).toEqual(["The mill", "Bread"]);
    await page.click("Open");
    expect(page.field("Name").value).toBe("A new name");
    expect(page.field("What you offer").value).toBe("Hot bread");
    expect(page.saveButton("Name").hidden).toBe(false);
  });

  it("keeps text typed while an unrelated setting is being saved", async () => {
    const page = await panel();
    const resume = page.holdNext();
    await page.click("Only you");
    page.type("Name", "A later draft");
    page.type("What you offer", "Fresh bread");
    resume();
    await settle();
    expect(page.field("Name").value).toBe("A later draft");
    expect(page.field("What you offer").value).toBe("Fresh bread");
    expect([page.server.name, page.server.sign!.offers]).toEqual(["The mill", "Bread"]);
  });

  it("keeps a newer draft typed while the same field is being saved", async () => {
    const page = await panel();
    page.type("Name", "First name");
    const resume = page.holdNext();
    await page.save("Name");
    page.type("Name", "Latest name");
    page.field("Name").setSelectionRange(2, 2);
    resume();
    await settle();
    expect(page.server.name).toBe("First name");
    expect(page.field("Name").value).toBe("Latest name");
    expect(page.saveButton("Name").hidden).toBe(false);
    expect(page.document.activeElement).toBe(page.field("Name"));
    expect(page.field("Name").selectionStart).toBe(2);
    expect(page.field("Name").selectionEnd).toBe(2);
  });

  it("keeps text changed back to its earlier value while a save is pending", async () => {
    const page = await panel();
    page.type("Name", "First name");
    const resume = page.holdNext();
    await page.save("Name");
    page.type("Name", "The mill");
    resume();
    await settle();
    expect(page.server.name).toBe("First name");
    expect(page.field("Name").value).toBe("The mill");
    expect(page.saveButton("Name").hidden).toBe(false);
  });

  it("keeps a pending draft through another response before its own acknowledgement", async () => {
    const page = await panel();
    page.type("Name", "First name");
    const resume = page.holdNext();
    await page.save("Name");
    page.server.name = "First name";
    page.type("Name", "The mill");
    await page.click("Open");
    expect(page.field("Name").value).toBe("The mill");
    expect(page.saveButton("Name").hidden).toBe(false);
    resume();
    await settle();
    expect(page.field("Name").value).toBe("The mill");
    expect(page.saveButton("Name").hidden).toBe(false);
  });

  it("preserves drafts when changing keys needs a separate panel reload", async () => {
    const page = await panel();
    page.type("Name", "A new name");
    page.type("What you offer", "Hot bread");
    await page.click("Take back");
    expect(page.server.keys!.holders).toEqual([]);
    expect(page.field("Name").value).toBe("A new name");
    expect(page.field("What you offer").value).toBe("Hot bread");
    expect(page.saveButton("Name").hidden).toBe(false);
  });

  it("accepts current server values for text fields that have no draft", async () => {
    const page = await panel();
    page.server.name = "A fresh name";
    page.server.sign!.offers = "Flowers";
    await page.click("Open");
    expect(page.field("Name").value).toBe("A fresh name");
    expect(page.field("What you offer").value).toBe("Flowers");
    expect(page.saveButton("Name").hidden).toBe(true);
    expect(page.saveButton("What you offer").hidden).toBe(true);
  });
});
