import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Only the IndexedDB operations used here, with serialized transactions and atomic commits. */
function memoryDatabase() {
  let values = new Map<string, string>();
  let queued = Promise.resolve();
  let created = false;
  const faults = { open: false, commit: false };
  const db = {
    createObjectStore: vi.fn(),
    close: vi.fn(),
    onversionchange: null as (() => void) | null,
    transaction: vi.fn(() => {
      const jobs: (() => void)[] = [];
      let staged: Map<string, string>;
      const fails = faults.commit;
      faults.commit = false;
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => ({
          get(key: string) {
            const request = { result: undefined as string | undefined, onsuccess: () => {} };
            jobs.push(() => {
              request.result = staged.get(key);
              request.onsuccess();
            });
            return request;
          },
          put(value: string, key: string) {
            jobs.push(() => staged.set(key, value));
          },
          delete(key: string) {
            jobs.push(() => staged.delete(key));
          },
        }),
      };
      queued = queued.then(
        () =>
          new Promise<void>((resolve) => {
            staged = new Map(values);
            const next = () => {
              const job = jobs.shift();
              if (job) {
                job();
                queueMicrotask(next);
                return;
              }
              if (fails) {
                tx.error = new Error("Draft storage is full.");
                tx.onabort?.();
              } else {
                values = staged;
                tx.oncomplete?.();
              }
              resolve();
            };
            next();
          }),
      );
      return tx;
    }),
  };
  const indexedDB = {
    open: vi.fn(() => {
      const request = {
        result: db,
        error: null as Error | null,
        onupgradeneeded: () => {},
        onerror: () => {},
        onblocked: () => {},
        onsuccess: () => {},
      };
      queueMicrotask(() => {
        if (faults.open) {
          faults.open = false;
          request.error = new Error("Draft storage is unavailable.");
          request.onerror();
          return;
        }
        if (!created) {
          request.onupgradeneeded();
          created = true;
        }
        request.onsuccess();
      });
      return request;
    }),
  };
  return { indexedDB, db, faults };
}

let memory: ReturnType<typeof memoryDatabase>;
beforeEach(() => {
  vi.resetModules();
  memory = memoryDatabase();
  vi.stubGlobal("indexedDB", memory.indexedDB);
});
afterEach(() => vi.unstubAllGlobals());

it("keeps a complete draft and its pictures when an editor reopens", async () => {
  const { paperDrafts } = await import("../src/chat/rp-paper-drafts.ts");
  const draft = {
    text: "A note about the mill.",
    outside: "The mill ledger",
    lore: "cook",
    extra: "The next page is missing.",
    pictures: [1, "data:image/jpeg;base64,large-picture"],
  };
  await paperDrafts("author", "handout:one").write(draft);
  expect(await paperDrafts("author", "handout:one").read()).toEqual(draft);
  expect(memory.indexedDB.open).toHaveBeenCalledTimes(1);
});

it("separates authors, new and edited handouts, and different replies", async () => {
  const { paperDrafts } = await import("../src/chat/rp-paper-drafts.ts");
  const contexts = [
    ["author", "handout:new"],
    ["other", "handout:new"],
    ["author", "handout:one"],
    ["author", "reply:one"],
    ["author", "reply:two"],
  ] as const;
  await Promise.all(
    contexts.map(([owner, item], at) => paperDrafts(owner, item).write({ text: String(at) })),
  );
  for (const [at, [owner, item]] of contexts.entries()) {
    expect(await paperDrafts(owner, item).read()).toEqual({ text: String(at) });
  }
  expect(await paperDrafts("absent", "handout:new").read()).toBeNull();
  expect(() => paperDrafts("", "handout:new")).toThrow("author");
  expect(() => paperDrafts("author", "")).toThrow("paper");
});

it("captures inputs immediately and keeps writes in order while storage opens", async () => {
  const { paperDrafts } = await import("../src/chat/rp-paper-drafts.ts");
  const store = paperDrafts<{ text: string }>("author", "handout:new");
  const draft = { text: "First" };
  const first = store.write(draft);
  draft.text = "Second";
  const second = store.write(draft);
  draft.text = "Not kept yet";
  await Promise.all([first, second]);
  expect(await store.read()).toEqual({ text: "Second" });
});

it("clears the submitted draft but preserves edits written before the reply arrives", async () => {
  const { paperDrafts } = await import("../src/chat/rp-paper-drafts.ts");
  const store = paperDrafts<{ text: string }>("author", "reply:one");
  const submitted = { text: "Sent" };
  await store.write(submitted);
  const later = { text: "Changed while sending" };
  const write = store.write(later);
  const clear = store.clear(submitted);
  await write;
  expect(await clear).toBe(false);
  expect(await store.read()).toEqual(later);
  expect(await store.clear(later)).toBe(true);
  expect(await store.read()).toBeNull();
});

it("does not lose a new draft queued after clearing the submitted one", async () => {
  const { paperDrafts } = await import("../src/chat/rp-paper-drafts.ts");
  const store = paperDrafts<{ text: string }>("author", "handout:new");
  const submitted = { text: "Made" };
  await store.write(submitted);
  const clear = store.clear(submitted);
  const write = store.write({ text: "The next handout" });
  expect(await clear).toBe(true);
  await write;
  expect(await store.read()).toEqual({ text: "The next handout" });
});

it("reports opening failures and allows a later attempt", async () => {
  const { paperDrafts } = await import("../src/chat/rp-paper-drafts.ts");
  const store = paperDrafts("author", "reply:one");
  memory.faults.open = true;
  await expect(store.read()).rejects.toThrow("unavailable");
  await store.write({ text: "Still here" });
  expect(await store.read()).toEqual({ text: "Still here" });
});

it("reports failed commits without clearing or replacing the previous draft", async () => {
  const { paperDrafts } = await import("../src/chat/rp-paper-drafts.ts");
  const store = paperDrafts("author", "reply:one");
  const draft = { text: "Keep this" };
  await store.write(draft);
  memory.faults.commit = true;
  await expect(store.write({ text: "Not kept" })).rejects.toThrow("full");
  expect(await store.read()).toEqual(draft);
  memory.faults.commit = true;
  await expect(store.clear(draft)).rejects.toThrow("full");
  expect(await store.read()).toEqual(draft);
});
