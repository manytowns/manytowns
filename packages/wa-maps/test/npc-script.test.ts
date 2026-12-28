import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { emitNpcScript } from "../client/npc-script.ts";

type Subscription = () => void;

interface NpcPayload {
  npcs: {
    key: string;
    displayName: string;
    areaName: string;
    lines: { text: string }[];
  }[];
}

const validPayload: NpcPayload = {
  npcs: [
    {
      key: "gate-guide",
      displayName: "Gate Guide",
      areaName: "millbrook-gate-guide",
      lines: [{ text: "First line." }, { text: "Second line." }],
    },
    {
      key: "market-crier",
      displayName: "Market Crier",
      areaName: "millbrook-market-crier",
      lines: [{ text: "Market line." }],
    },
  ],
};

function scriptHarness(options: {
  endpointUrl?: string;
  payload?: unknown;
  responseOk?: boolean;
  fetchError?: Error;
  initError?: Error;
  token?: string;
}) {
  const enters = new Map<string, Subscription>();
  const leaves = new Map<string, Subscription>();
  const banners: Record<string, unknown>[] = [];
  const chatMessages: unknown[][] = [];
  const consoleMessages: unknown[][] = [];
  const fetchCalls: { input: unknown; init: unknown }[] = [];
  let closeCount = 0;

  const sandbox = {
    console: {
      error: (...args: unknown[]) => consoleMessages.push(args),
      log: (...args: unknown[]) => consoleMessages.push(args),
      warn: (...args: unknown[]) => consoleMessages.push(args),
    },
    fetch: async (input: unknown, init: unknown) => {
      fetchCalls.push({ input, init });
      if (options.fetchError) throw options.fetchError;
      return {
        ok: options.responseOk ?? true,
        json: async () => options.payload,
      };
    },
    WA: {
      onInit: () =>
        options.initError ? Promise.reject(options.initError) : Promise.resolve(undefined),
      player: { userRoomToken: options.token ?? "signed-room-token" },
      room: {
        area: {
          onEnter: (name: string) => ({
            subscribe: (callback: Subscription) => enters.set(name, callback),
          }),
          onLeave: (name: string) => ({
            subscribe: (callback: Subscription) => leaves.set(name, callback),
          }),
        },
      },
      ui: {
        banner: {
          openBanner: (banner: Record<string, unknown>) => banners.push(banner),
          closeBanner: () => {
            closeCount += 1;
          },
        },
      },
      chat: {
        sendChatMessage: (...args: unknown[]) => chatMessages.push(args),
      },
    },
  };

  runInNewContext(emitNpcScript(options.endpointUrl), sandbox);
  return {
    banners,
    chatMessages,
    closeCount: () => closeCount,
    consoleMessages,
    enters,
    fetchCalls,
    leaves,
  };
}

describe("registry-backed NPC map script", () => {
  it("emits self-contained plain JavaScript with no imports", () => {
    expect(emitNpcScript()).not.toMatch(/^\s*import\b/mu);
    expect(emitNpcScript().trimEnd()).toMatch(/\}\)\(\);$/u);
  });

  it("fetches with the room token and wires every valid NPC area", async () => {
    const harness = scriptHarness({
      endpointUrl: "https://app.example.com/chat/npcs.json",
      payload: validPayload,
    });
    await nextTurn();

    expect(harness.fetchCalls).toHaveLength(1);
    expect(harness.fetchCalls[0]).toEqual({
      input: "https://app.example.com/chat/npcs.json",
      init: { headers: { "X-Room-Token": "signed-room-token" } },
    });
    expect([...harness.enters.keys()]).toEqual(["millbrook-gate-guide", "millbrook-market-crier"]);
    expect([...harness.leaves.keys()]).toEqual(["millbrook-gate-guide", "millbrook-market-crier"]);

    // Everybody has "left" every area when they come in, which closes nobody else's banner.
    harness.leaves.get("millbrook-gate-guide")?.();
    expect(harness.closeCount()).toBe(0);
    harness.enters.get("millbrook-gate-guide")?.();
    harness.enters.get("millbrook-market-crier")?.();
    expect(harness.banners).toMatchObject([
      {
        id: "npc-gate-guide",
        text: "Gate Guide — First line. Second line.",
        closable: true,
      },
      {
        id: "npc-market-crier",
        text: "Market Crier — Market line.",
        closable: true,
      },
    ]);
    expect(harness.chatMessages).toEqual([]);

    harness.leaves.get("millbrook-gate-guide")?.();
    expect(harness.closeCount()).toBe(0);
    harness.leaves.get("millbrook-market-crier")?.();
    expect(harness.closeCount()).toBe(1);
  });

  it("keeps the relative endpoint only as the hermetic emitter fallback", async () => {
    const harness = scriptHarness({ payload: { npcs: [] } });
    await nextTurn();

    expect(harness.fetchCalls[0]?.input).toBe("/chat/npcs.json");
  });

  it.each([
    ["a non-object envelope", []],
    ["a missing npcs array", {}],
    [
      "one malformed NPC among valid entries",
      {
        npcs: [validPayload.npcs[0], { ...validPayload.npcs[1], lines: [{ message: "wrong" }] }],
      },
    ],
    ["an empty dialogue line", { npcs: [{ ...validPayload.npcs[0], lines: [{ text: "   " }] }] }],
  ])("fails closed for %s", async (_caseName, payload) => {
    const harness = scriptHarness({ payload });
    await nextTurn();

    expect(harness.enters.size).toBe(0);
    expect(harness.leaves.size).toBe(0);
    expect(harness.banners).toEqual([]);
    expect(harness.consoleMessages).toEqual([]);
  });

  it("silently degrades when fetch, HTTP, token, or initialization fails", async () => {
    const cases = [
      scriptHarness({ payload: validPayload, fetchError: new Error("offline") }),
      scriptHarness({ payload: validPayload, responseOk: false }),
      scriptHarness({ payload: validPayload, token: "" }),
      scriptHarness({ payload: validPayload, initError: new Error("init failed") }),
    ];
    await nextTurn();

    for (const harness of cases) {
      expect(harness.enters.size).toBe(0);
      expect(harness.leaves.size).toBe(0);
      expect(harness.banners).toEqual([]);
      expect(harness.consoleMessages).toEqual([]);
    }
    expect(cases[2]!.fetchCalls).toEqual([]);
    expect(cases[3]!.fetchCalls).toEqual([]);
  });
});

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
