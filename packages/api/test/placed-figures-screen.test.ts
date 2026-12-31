import { afterEach, describe, expect, it, vi } from "vitest";
import { askScreen, postScreen } from "../src/chat/rp-screen.ts";
import {
  figurePermissions,
  figureActionFocus,
  placementRecovery,
  figureViewKey,
  fixedFigureFor,
  lineAfterSending,
  figureLoadSequence,
  figureSelection,
  sameFigureSelection,
  selectedFigures,
  type PlacedFigure,
} from "../src/chat/rp-placed-figures.ts";

const figure = (id: string, steppedInBy: string | null = null): PlacedFigure => ({
  id,
  npcId: "cook",
  characterId: "body",
  name: "Cook",
  picture: "/cook.png",
  ownerId: "staff",
  isMine: true,
  revision: 1,
  steppedInBy,
  isWalking: false,
  why: null,
});

describe("the staff figure selection", () => {
  it("drops removed figures and keeps a played figure available for staff to take out", () => {
    const available = [figure("one"), figure("two", "staff"), figure("four")];
    expect(
      selectedFigures(available, new Set(["one", "two", "three"])).map(({ id }) => id),
    ).toEqual(["one", "two"]);
  });
});

describe("figure command choices", () => {
  it("offers direction only for figures the staff member owns and nobody is playing", () => {
    expect(figurePermissions([])).toMatchObject({ canDirect: false, needsTakeover: false });
    expect(figurePermissions([figure("one")])).toMatchObject({
      canDirect: true,
      needsTakeover: false,
    });
    expect(figurePermissions([figure("one"), { ...figure("two"), isMine: false }])).toMatchObject({
      canDirect: false,
      needsTakeover: true,
      isPlayed: false,
    });
    expect(figurePermissions([figure("one", "staff")])).toMatchObject({
      canDirect: false,
      needsTakeover: true,
      isPlayed: true,
    });
  });

  it("confirms only the original figure ids and revisions, even when the selected count stays the same", () => {
    const first = figure("one");
    const second = figure("two");
    const confirmed = figureSelection([first, second]);
    expect(sameFigureSelection([first, second], confirmed)).toBe(true);
    expect(sameFigureSelection([second, first], confirmed)).toBe(true);
    expect(sameFigureSelection([first, figure("three")], confirmed)).toBe(false);
    expect(sameFigureSelection([first, { ...second, revision: 2 }], confirmed)).toBe(false);
    expect(sameFigureSelection([first], confirmed)).toBe(false);
  });

  it("keeps a confirmation independent of later changes to the figure list", () => {
    const current = figure("one");
    const confirmed = figureSelection([current]);
    current.revision = 2;
    current.name = "Mill worker";
    expect(confirmed).toEqual({ ids: ["one"], revisions: { one: 1 }, names: ["Cook"] });
    expect(sameFigureSelection([current], confirmed)).toBe(false);
  });
});

describe("source cards and live room controls", () => {
  it("offers the existing single figure and keeps ready-made kinds available to place again", () => {
    const placed = figure("one");
    expect(fixedFigureFor({ id: "cook", places: 1 }, [placed])).toBe(placed);
    expect(fixedFigureFor({ id: "cook", places: 8 }, [placed])).toBeUndefined();
    expect(fixedFigureFor({ id: "worker", places: 1 }, [placed])).toBeUndefined();
  });

  it("clears only the exact line sent, keeping a refused or newer draft", () => {
    expect(lineAfterSending("The meal is ready.", "The meal is ready.", true)).toBe("");
    expect(lineAfterSending("The meal is ready.", "The meal is ready.", false)).toBe(
      "The meal is ready.",
    );
    expect(lineAfterSending("Meet us outside.", "The meal is ready.", true)).toBe(
      "Meet us outside.",
    );
  });

  it("ignores walking coordinates for redraws but notices a stop, its reason and ownership", () => {
    const walking = { ...figure("one"), isWalking: true, at: { x: 32, y: 48 } };
    const view = (shown: PlacedFigure & { at?: { x: number; y: number } }) => ({
      figures: [shown],
      playingPlaced: null,
    });
    const key = figureViewKey(view(walking));
    expect(figureViewKey(view({ ...walking, revision: 2, at: { x: 96, y: 48 } }))).toBe(key);
    expect(
      figureViewKey(view({ ...walking, isWalking: false, why: "The door is shut." })),
    ).not.toBe(key);
    expect(figureViewKey(view({ ...walking, isMine: false }))).not.toBe(key);
  });

  it("does not apply a late poll after an action has invalidated it", async () => {
    const loads = figureLoadSequence();
    const slow = Promise.withResolvers<string>();
    let shown = "before";
    const ticket = loads.start();
    const pending = slow.promise.then((next) => {
      if (loads.isCurrent(ticket)) shown = next;
    });
    loads.invalidate();
    slow.resolve("old poll");
    await pending;
    expect(shown).toBe("before");
  });

  it("keeps the newer response when requests finish in the opposite order", async () => {
    const loads = figureLoadSequence();
    const old = Promise.withResolvers<string>();
    const fresh = Promise.withResolvers<string>();
    let shown = "before";
    const apply = async (response: Promise<string>) => {
      const ticket = loads.start();
      const next = await response;
      if (loads.isCurrent(ticket)) shown = next;
    };
    const older = apply(old.promise);
    const newer = apply(fresh.promise);
    fresh.resolve("new figure state");
    await newer;
    old.resolve("old figure state");
    await older;
    expect(shown).toBe("new figure state");
  });
});

describe("uncertain figure requests", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("recovers a committed placement whose reply was lost without retrying or guessing its new selection", async () => {
    const added = figure("new");
    let placements = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path: string, init: RequestInit) => {
        if (init.method === "POST") {
          placements++;
          throw new Error("The reply was lost");
        }
        return Response.json({ figures: [added], playingPlaced: null });
      }),
    );
    const result = await postScreen("/chat/npc/place", { npc: "cook", count: 1 }, false, {
      timeoutMs: 1000,
      reportUncertain: true,
    });
    expect(result).toMatchObject({ ok: false, uncertain: true });
    const recovered = await askScreen("/chat/npc/figures.json", { timeoutMs: 1000 });
    expect(recovered).toMatchObject({ ok: true, body: { figures: [added] } });
    expect(placementRecovery(undefined, !result.ok && result.uncertain === true)).toEqual({
      showRoom: true,
      selected: [],
    });
    expect(placements).toBe(1);
  });

  it("bounds a stalled mutation and marks its outcome uncertain", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn((_path: string, _init: RequestInit) => new Promise(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const pending = postScreen("/chat/npc/place", { npc: "cook" }, false, {
      timeoutMs: 25,
      reportUncertain: true,
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toMatchObject({ ok: false, uncertain: true });
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ signal: expect.any(AbortSignal) });
    expect((fetcher.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
  });

  it("bounds the recovery GET and allows the next load after a stalled service", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(Response.json({ figures: [], playingPlaced: null }));
    vi.stubGlobal("fetch", fetcher);
    const pending = askScreen("/chat/npc/figures.json", { timeoutMs: 25 });
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toMatchObject({ ok: false });
    expect((fetcher.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
    expect(await askScreen("/chat/npc/figures.json", { timeoutMs: 25 })).toMatchObject({
      ok: true,
      body: { figures: [] },
    });
  });

  it("bounds reading the reply as well as opening the connection", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })),
    );
    const pending = postScreen("/chat/npc/place", {}, false, {
      timeoutMs: 25,
      reportUncertain: true,
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toMatchObject({ ok: false, uncertain: true });
  });

  it("keeps validation refusals certain and does not opt existing callers into uncertainty flags", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "This room is full." }, { status: 409 })),
    );
    const refused = await postScreen("/chat/npc/place", {}, false, { reportUncertain: true });
    expect(refused).toEqual({ ok: false, message: "This room is full." });
    expect(placementRecovery(undefined, false)).toEqual({ showRoom: false, selected: [] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Offline");
      }),
    );
    expect(await postScreen("/old-caller", {})).not.toHaveProperty("uncertain");
  });

  it("marks malformed successful replies and server errors uncertain when requested", async () => {
    for (const response of [
      new Response("not JSON"),
      Response.json({ error: "unavailable" }, { status: 503 }),
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      expect(
        await postScreen("/chat/npc/place", {}, false, { reportUncertain: true }),
      ).toMatchObject({ ok: false, uncertain: true });
    }
  });
});

describe("the keyboard after a figure action", () => {
  it("returns to the requested figure when its stale confirmation button is gone", () => {
    const available = new Set(["figure-one", "figure-controls"]);
    expect(figureActionFocus("figure-act-yes-take-out", ["one"], (id) => available.has(id))).toBe(
      "figure-one",
    );
    available.delete("figure-one");
    expect(figureActionFocus("figure-act-yes-take-out", ["one"], (id) => available.has(id))).toBe(
      "figure-controls",
    );
  });

  it("returns to the line field after speech and keeps a surviving requested figure in reach", () => {
    const available = new Set(["figure-line", "figure-two", "figure-controls"]);
    expect(figureActionFocus("figure-line", ["one", "two"], (id) => available.has(id))).toBe(
      "figure-line",
    );
    expect(figureActionFocus("gone", ["one", "two"], (id) => available.has(id))).toBe("figure-two");
  });
});
