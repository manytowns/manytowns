import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_GAME_ROOMS } from "../src/game-rooms.ts";
import { emitHostedGameScript } from "../client/hosted-game-script.ts";
import { emitLobbyScript } from "../client/lobby-script.ts";
import { MODULE_DOORS } from "../src/module-doors.ts";
import { composeRoomClientScript } from "../src/room-finish.ts";
import { world } from "./support/room-world.ts";
import { SAMPLE_GAME } from "./support/sample-game.ts";

const CHAT = "https://app.example.test/chat";
const TOWN = "/~/maps/millbrook.wam";
const mine = (over: object = {}) => ({
  id: "mine",
  name: "Grave Silence",
  startsAt: "2026-12-25T00:00:00.000Z",
  url: "/~/maps/modules/door-2.wam",
  calledAt: null,
  ...over,
});
const game = (over: object = {}) => ({
  game: true,
  announcement: null,
  mine: null,
  behind: null,
  town: TOWN,
  ...over,
});

/** The buttons that belong to the game being hosted; Help is always there. */
const gameButtons = (buttons: Map<string, unknown>) =>
  [...buttons.keys()].filter((id) => id !== "manytowns-guide" && id !== "manytowns-cards");

const answers = vi.fn<() => object>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => answers() })),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as { manytownsLobby?: unknown }).manytownsLobby;
});

const settle = () => vi.advanceTimersByTimeAsync(1);
const nextLook = () => vi.advanceTimersByTimeAsync(30_000);

async function start(room: { table?: boolean } = {}, here = world()) {
  new Function("WA", emitHostedGameScript(CHAT, { ...room, game: SAMPLE_GAME }))(here.WA);
  await settle();
  return here;
}

describe("papers, in any room", () => {
  const papers = (over: object = {}) => ({
    game: false,
    papers: { ground: [], unread: 0, waiting: 0, offer: null, holding: null, ...over },
  });
  const asked = () =>
    vi
      .mocked(fetch)
      .mock.calls.flatMap(([, init]) => (init?.body ? [JSON.parse(String(init.body))] : []));
  const lying = (id: string, x: number, isShut = false) => ({
    ...{ id, x, y: 0, isShut },
    what: isShut ? "a sealed letter" : "a paper",
  });

  it("lays them out, and opens the one beside the player or the whole pile", async () => {
    answers.mockReturnValue(
      papers({ ground: [lying("a", 200, true), lying("b", 400), lying("c", 410)] }),
    );
    const here = await start();
    expect(here.marks.get("a")).toEqual({ id: "a", x: 200, y: 0, look: "letter" });
    expect(here.marks.get("b")).toMatchObject({ look: "note" });
    expect(here.prompt()).toBeUndefined();
    here.walkTo(190, 0);
    expect(here.prompt()?.message).toContain("the sealed letter here");
    here.prompt()!.callback();
    expect(here.WA.ui.modal.openModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ src: `${CHAT}/papers#found=a` }),
    );
    here.walkTo(402, 0);
    here.prompt()!.callback();
    expect(here.WA.ui.modal.openModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ src: `${CHAT}/papers#pile=b,c` }),
    );
    answers.mockReturnValue(papers());
    await nextLook();
    expect(here.marks.size).toBe(0);
    expect(here.prompt()).toBeUndefined();
  });

  it("puts one down where the player says, and tells the room", async () => {
    answers.mockReturnValue(papers());
    const here = await start();
    answers.mockReturnValue({
      id: "a",
      say: { verb: "pose", reach: "scene", body: "puts it down." },
    });
    here.hear("mine manytownsPaper", { put: "a", isShut: true });
    await settle();
    expect(here.WA.room.mark.choose).toHaveBeenCalledWith({ look: "letter" });
    expect(asked()).toEqual([{ do: "put", paper: "a", x: 40, y: 50 }]);
    expect(here.WA.event.broadcast.mock.calls).toEqual([
      ["dystopia:rp:msg:v1", expect.objectContaining({ v: 1, verb: "pose", x: 0, y: 0 })],
      ["manytowns-game", null],
    ]);
  });

  it("keeps it when the player thinks better of it", async () => {
    answers.mockReturnValue(papers());
    const here = await start();
    here.WA.room.mark.choose.mockResolvedValue(null);
    here.hear("mine manytownsPaper", { put: "a", isShut: false });
    await settle();
    expect(asked()).toEqual([]);
  });

  it("lets somebody take what is held out to them, and the other put it away", async () => {
    const offer = { id: "a", from: "Dell", outside: "x", what: "a sealed letter", isToRead: false };
    answers.mockReturnValue(papers({ offer }));
    const here = await start();
    expect(here.prompt()?.message).toBe(
      "Dell holds out a sealed letter. Press SPACE or touch here to take it",
    );
    here.prompt()!.callback();
    await settle();
    expect(asked()).toEqual([{ do: "accept", paper: "a" }]);
    answers.mockReturnValue(papers({ holding: { id: "b", isToRead: false } }));
    await nextLook();
    here.prompt()!.callback();
    await settle();
    expect(asked().at(-1)).toEqual({ do: "unoffer" });
    answers.mockReturnValue(papers());
    await nextLook();
    expect(here.prompt()).toBeUndefined();
  });

  it("offers a paper from the bag to somebody who is pressed", async () => {
    answers.mockReturnValue(papers());
    const here = await start();
    answers.mockReturnValue({ papers: [{ id: "a", outside: "To Dell" }] });
    const addChoices = vi.fn();
    here.hear("person clicked", { name: "Dell", userUuid: "d", addChoices });
    await settle();
    const [label, title, names, give] = addChoices.mock.calls[0]!;
    expect([label, title, names]).toEqual(["Give a paper", "Give Dell", ["To Dell"]]);
    give(0);
    await settle();
    expect(asked()).toEqual([{ do: "offer", paper: "a", to: "Dell", uuid: "d" }]);
  });

  it("marks the bag for mail that waits at the Post Office", async () => {
    answers.mockReturnValue(papers({ waiting: 1 }));
    const here = await start();
    expect(here.buttons.get("manytowns-satchel")).toMatchObject({
      imageSrc: `${CHAT}/satchel/satchel-dot.png`,
      toolTip: "Satchel. Mail is waiting for you at the Post Office",
    });
  });

  it("opens the Post Office at its counter, and marks a bag with something unread", async () => {
    answers.mockReturnValue(papers({ unread: 1, toNpcs: 2 }));
    const here = await start();
    expect(here.buttons.get("manytowns-satchel")).toMatchObject({
      imageSrc: `${CHAT}/satchel/satchel-dot.png`,
    });
    expect(here.buttons.get("manytowns-mail")).toMatchObject({
      toolTip: "Handouts and mail (2 to NPCs)",
    });
    here.hear("enter post-office");
    here.prompt()!.callback();
    expect(here.WA.ui.modal.openModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ src: `${CHAT}/papers#post` }),
    );
    here.hear("leave post-office", {});
    expect(here.prompt()).toBeUndefined();
  });
});

describe("the floor of a game, in any room", () => {
  it("has a Help button whose words follow the call", async () => {
    answers.mockReturnValue({ game: false, guide: null, cards: [] });
    const { WA, buttons } = await start();
    const tip = () => (buttons.get("manytowns-guide") as { toolTip?: string }).toolTip;
    expect(tip()).toBe("Help");
    expect(buttons.has("manytowns-cards")).toBe(false);
    buttons.get("manytowns-guide")!.callback();
    expect(WA.ui.modal.openModal).toHaveBeenCalledWith(
      expect.objectContaining({ src: `${CHAT}/guide`, position: "left" }),
    );
    answers.mockReturnValue({ game: false, guide: { taken: false }, cards: [] });
    await nextLook();
    expect(tip()).toBe("Help. Your call is in");
    answers.mockReturnValue({ game: false, guide: { taken: true }, cards: [] });
    await nextLook();
    expect(tip()).toBe("Help. A Guide has your call");
  });

  it("tells staff how many are waiting, and once about each new call", async () => {
    answers.mockReturnValue({ game: false, guide: { waiting: 0, newest: null }, cards: [] });
    const { WA, buttons } = await start();
    const tip = () => (buttons.get("manytowns-guide") as { toolTip?: string }).toolTip;
    expect(tip()).toBe("Calls for a Guide");
    expect(buttons.has("manytowns-cards")).toBe(true);
    const news = [{ id: "b", says: "Somebody is calling for a Guide." }];
    answers.mockReturnValue({ game: false, guide: { waiting: 2, newest: "b", news }, cards: [] });
    await nextLook();
    await nextLook();
    expect(tip()).toBe("Calls for a Guide (2)");
    expect(WA.ui.banner.openBanner).toHaveBeenCalledOnce();
  });

  it("keeps saying who is bleeding out, until they are healed or dead", async () => {
    const say = async (...news: object[]) => {
      answers.mockReturnValue({ game: false, guide: { waiting: news.length, news }, cards: [] });
      await nextLook();
    };
    answers.mockReturnValue({ game: false, guide: { waiting: 0, news: [] }, cards: [] });
    const { WA } = await start();
    const { openBanner, closeBanner } = WA.ui.banner;
    const ada = { id: "bleed a", says: "Ada is bleeding out in Millbrook.", stays: true };
    const bo = { id: "bleed b", says: "Bo is bleeding out in Millbrook.", stays: true };
    await say(ada);
    await say(ada);
    expect(openBanner).toHaveBeenCalledOnce();
    expect(openBanner).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: ada.says, timeToClose: 330_000 }),
    );
    await say(ada, bo);
    await say(bo);
    expect(openBanner).toHaveBeenLastCalledWith(expect.objectContaining({ text: bo.says }));
    await say({ id: "dead b", says: "Bo has died." });
    expect(openBanner).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Bo has died.", timeToClose: 30_000 }),
    );
    expect(closeBanner).not.toHaveBeenCalled();
    await say(ada);
    await say();
    expect(closeBanner).toHaveBeenCalledOnce();
  });

  it("asks for staff every ten seconds, and for a player every thirty", async () => {
    const asked = async (guide: object | null) => {
      answers.mockReturnValue({ game: false, guide, cards: [] });
      await start();
      vi.mocked(fetch).mockClear();
      await nextLook();
      return vi.mocked(fetch).mock.calls.length;
    };
    expect(await asked(null)).toBe(1);
    vi.clearAllTimers();
    expect(await asked({ waiting: 0, news: [] })).toBe(3);
  });

  it("asks whoever came how the game was, until they have answered", async () => {
    answers.mockReturnValue({ game: false, guide: null, asks: "Hosted Game" });
    const { WA, buttons } = await start();
    const ask = () => buttons.get("manytowns-feedback") as { label: string; callback: () => void };
    expect(ask().label).toBe("How was the game?");
    ask().callback();
    expect(WA.ui.modal.openModal).toHaveBeenCalledWith(
      expect.objectContaining({ src: `${CHAT}/game/feedback` }),
    );
    answers.mockReturnValue({ game: false, guide: null });
    await nextLook();
    await nextLook();
    expect(ask()).toBeUndefined();
  });

  it("marks where each card is and offers a closer look beside it", async () => {
    const card = { id: "c1", x: 320, y: 200, look: "tracks-up" };
    answers.mockReturnValue({ game: false, guide: null, cards: [card] });
    const { WA, marks, prompt, walkTo } = await start();
    expect([...marks.values()]).toEqual([{ ...card, isSecret: false }]);
    // Nothing changed, so it is not drawn again.
    await nextLook();
    expect(WA.room.mark.put).toHaveBeenCalledOnce();
    expect(prompt()).toBeUndefined();
    walkTo(330, 215);
    expect(prompt()!.message).toBe("Press SPACE or touch here to look closer");
    prompt()!.callback();
    expect(WA.ui.modal.openModal).toHaveBeenCalledWith(
      expect.objectContaining({ src: `${CHAT}/cards#c1` }),
    );
    walkTo(600, 600);
    expect(prompt()).toBeUndefined();
    // Staff move it, and pick it up.
    answers.mockReturnValue({ game: false, guide: null, cards: [{ ...card, x: 64 }] });
    await nextLook();
    expect(marks.get("c1")).toMatchObject({ x: 64 });
    answers.mockReturnValue({ game: false, guide: null, cards: [] });
    await nextLook();
    expect(marks.size).toBe(0);
  });

  it("tells whoever sees what others don't why they do", async () => {
    const card = { id: "c1", x: 9, y: 9, look: "sign", some: "Only you see this." };
    answers.mockReturnValue({ game: false, guide: null, cards: [card] });
    const { marks, prompt, walkTo } = await start();
    expect(marks.get("c1")).toMatchObject({ isSecret: true, label: undefined });
    walkTo(9, 9);
    expect(prompt()!.message).toBe("Only you see this. Press SPACE or touch here to look closer");
  });

  it("offers the nearest of two", async () => {
    const near = { id: "b", x: 40, y: 0, look: "blood", name: "Near" };
    const cards = [{ id: "a", x: 0, y: 0, look: "paper", name: "Far" }, near];
    answers.mockReturnValue({ game: false, guide: { waiting: 0, newest: null }, cards });
    const { prompt, walkTo } = await start();
    walkTo(30, 0);
    expect(prompt()!.message).toMatch(/^Near\./u);
    walkTo(10, 0);
    expect(prompt()!.message).toMatch(/^Far\./u);
  });

  it("shows staff each card's name", async () => {
    const card = { id: "c1", x: 320, y: 200, name: "Ferry ledger", for: "River Lore" };
    answers.mockReturnValue({ game: false, guide: { waiting: 0, newest: null }, cards: [card] });
    const { marks, prompt, walkTo } = await start();
    expect(marks.get("c1")!.label).toBe("Ferry ledger (only River Lore)");
    walkTo(320, 200);
    expect(prompt()!.message).toBe("Ferry ledger. Press SPACE or touch here to look closer");
  });
});

describe("a hosted game, in any room", () => {
  it("shows nothing when no game is on", async () => {
    answers.mockReturnValue({ game: false });
    const { WA, buttons } = await start();
    expect(fetch).toHaveBeenCalledWith(`${CHAT}/game/now.json`, {
      headers: { "x-room-token": "token" },
    });
    expect(gameButtons(buttons).length).toBe(0);
    expect(WA.ui.banner.openBanner).not.toHaveBeenCalled();
  });

  it("clears away what the room before left up", async () => {
    answers.mockReturnValue(game());
    const here = world();
    for (const id of ["manytowns-your-room", "manytowns-table"]) {
      here.buttons.set(id, { callback: () => undefined });
    }
    new Function("WA", emitHostedGameScript(CHAT))(here.WA);
    await settle();
    expect(gameButtons(here.buttons).length).toBe(0);
    expect(here.WA.ui.modal.closeModal).toHaveBeenCalledOnce();
  });

  it("offers the way to the player's own room for as long as it is open", async () => {
    answers.mockReturnValue(game({ mine: mine() }));
    const { WA, buttons } = await start();
    // Staff move the module to another door: the same button leads there.
    answers.mockReturnValue(game({ mine: mine({ url: "/~/maps/modules/door-5.wam" }) }));
    await nextLook();
    expect(WA.ui.actionBar.addButton).toHaveBeenCalledTimes(2);
    buttons.get("manytowns-your-room")!.callback();
    expect(WA.nav.goToRoom).toHaveBeenCalledWith("/~/maps/modules/door-5.wam");
    answers.mockReturnValue(game());
    await nextLook();
    expect(gameButtons(buttons).length).toBe(0);
  });

  it("shows a call to the table and staff's news once each", async () => {
    answers.mockReturnValue(
      game({
        announcement: { at: "2026-12-25T00:01:00.000Z", text: "Dinner is late." },
        mine: mine({ calledAt: "2026-12-25T00:02:00.000Z" }),
      }),
    );
    const { WA } = await start();
    for (let look = 0; look < 4; look++) await nextLook();
    const said = WA.ui.banner.openBanner.mock.calls.map(([banner]) => banner.text);
    expect(said).toEqual(["They're waiting for you at Grave Silence.", "Dinner is late."]);
  });

  it("looks at once when somebody in the room says something changed", async () => {
    answers.mockReturnValue(game());
    const { hear, buttons } = await start();
    answers.mockReturnValue(game({ mine: mine() }));
    hear("event manytowns-game");
    await settle();
    expect(gameButtons(buttons)).toEqual(["manytowns-your-room"]);
  });

  it("goes on after a look that failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    answers.mockReturnValue(game({ mine: mine() }));
    const { buttons } = await start();
    expect(gameButtons(buttons).length).toBe(0);
    await nextLook();
    expect(gameButtons(buttons).length).toBe(1);
  });
});

describe("a hosted game, in a module's room", () => {
  const atMine = game({ mine: mine(), behind: "mine" });

  it("opens the table on arrival, and again from its button", async () => {
    answers.mockReturnValue(atMine);
    const { WA, buttons } = await start({ table: true });
    await nextLook();
    expect(WA.ui.modal.openModal).toHaveBeenCalledOnce();
    expect(gameButtons(buttons)).toEqual(["manytowns-table"]);
    buttons.get("manytowns-table")!.callback();
    expect(WA.ui.modal.openModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ src: `${CHAT}/game/table`, position: "left", allowApi: true }),
    );
  });

  it("takes everybody to town once the module has ended", async () => {
    answers.mockReturnValue(atMine);
    const { WA } = await start({ table: true });
    answers.mockReturnValue(game({ behind: "the next one" }));
    await nextLook();
    await nextLook();
    expect(WA.nav.goToRoom.mock.calls).toEqual([[TOWN]]);
  });

  it("follows the module when staff give it another door", async () => {
    answers.mockReturnValue(atMine);
    const { WA } = await start({ table: true });
    answers.mockReturnValue(game({ mine: mine({ url: "/~/maps/modules/door-7.wam" }) }));
    await nextLook();
    expect(WA.nav.goToRoom.mock.calls).toEqual([["/~/maps/modules/door-7.wam"]]);
  });

  it("leaves staff alone in an empty room", async () => {
    answers.mockReturnValue(game());
    const { WA } = await start({ table: true });
    await nextLook();
    expect(WA.nav.goToRoom).not.toHaveBeenCalled();
    expect(WA.ui.modal.openModal).not.toHaveBeenCalled();
  });
});

describe("the module lobby's doors", () => {
  const DOORS = [
    { door: 1, sensor: "module-door-1", x: 304, y: 200 },
    { door: 2, sensor: "module-door-2", x: 400, y: 200 },
    { door: 3, sensor: "module-door-3", x: 496, y: 200, boards: "boards-3" },
  ];
  const door = (over: object = {}) => ({
    door: 1,
    name: "Grave Silence",
    state: "gathering",
    startsAt: "2026-12-25T00:00:00.000Z",
    mine: true,
    url: "/~/maps/modules/door-1.wam",
    ...over,
  });
  const doors = (open: number, ...list: object[]) => game({ doors: { open, list } });

  async function lobby() {
    const here = world();
    new Function("WA", `${emitLobbyScript(DOORS)}\n${emitHostedGameScript(CHAT)}`)(here.WA);
    await settle();
    return here;
  }

  it("writes the names over the doors, and only the player's own stands out", async () => {
    answers.mockReturnValue(
      doors(2, door({ state: "on" }), door({ door: 2, name: "Listening Post", mine: false })),
    );
    const { WA, signs } = await lobby();
    expect(signs[0]!.position).toEqual({ x: 258, y: 152, width: 284, height: 48 });
    const read = () => {
      const [page, hash] = signs[0]!.url.split("#");
      expect(page).toBe(`${CHAT}/game/signs`);
      return JSON.parse(decodeURIComponent(hash!));
    };
    expect(read()).toMatchObject([
      { x: 0, name: "Grave Silence", when: "On now", mine: true },
      { x: 96, name: "Listening Post", mine: false },
    ]);
    answers.mockReturnValue(doors(2, { door: 1, name: null }, { door: 2, name: null }));
    await nextLook();
    expect(read()).toEqual([]);
    expect(WA.room.website.create).toHaveBeenCalledOnce();
  });

  it("takes the boards off a spare door when it is needed, and puts them back", async () => {
    answers.mockReturnValue(doors(2));
    const { WA } = await lobby();
    expect(WA.room.hideLayer).not.toHaveBeenCalled();
    answers.mockReturnValue(doors(3));
    await nextLook();
    await nextLook();
    expect(WA.room.hideLayer.mock.calls).toEqual([["boards-3"]]);
    answers.mockReturnValue(doors(2));
    await nextLook();
    expect(WA.room.showLayer.mock.calls).toEqual([["boards-3"]]);
  });

  it("says who a door is for, and lets in only whom the server lets in", async () => {
    answers.mockReturnValue(
      doors(2, door(), door({ door: 2, name: "Listening Post", mine: false, url: null })),
    );
    const { WA, hear, prompt } = await lobby();
    hear("enter module-door-2");
    expect(prompt()!.message).toBe("Listening Post. You aren't signed up for this one.");
    prompt()!.callback();
    expect(WA.nav.goToRoom).not.toHaveBeenCalled();
    // Into the next door's area before the last one's is left.
    hear("enter module-door-1");
    hear("leave module-door-2");
    expect(prompt()!.message).toBe("Grave Silence. Press SPACE or touch here to go in");
    prompt()!.callback();
    expect(WA.nav.goToRoom).toHaveBeenCalledWith("/~/maps/modules/door-1.wam");
    hear("leave module-door-1");
    expect(prompt()).toBeUndefined();
    hear("enter module-door-3");
    expect(prompt()!.message).toBe("It's boarded up.");
  });

  it("lets a waiting player in as soon as the room opens", async () => {
    answers.mockReturnValue(doors(2, door({ state: "later", url: null })));
    const { hear, prompt } = await lobby();
    hear("enter module-door-1");
    expect(prompt()!.message).toMatch(/^Grave Silence\. The door opens at .*\d:45/u);
    answers.mockReturnValue(doors(2, door()));
    await nextLook();
    expect(prompt()!.message).toContain("go in");
  });
});

describe("what the game has to show in a room", () => {
  const buttonOf = (here: ReturnType<typeof world>, id: string) =>
    here.buttons.get(id) as
      { toolTip?: string; imageSrc?: string; label?: string; callback: () => void } | undefined;

  it("goes first, adds to the Help button and its news, and shows its own after it", async () => {
    answers.mockReturnValue({ game: false, guide: null, moon: "Full", hidden: "/~/maps/cave.wam" });
    const here = await start();
    expect(here.WA.nav.goToRoom).toHaveBeenCalledWith("/~/maps/cave.wam");
    expect(buttonOf(here, "manytowns-guide")!.toolTip).toBe("Help");
    expect([...here.buttons.keys()].slice(0, 2)).toEqual(["manytowns-guide", "moon"]);
    buttonOf(here, "moon")!.callback();
    expect(here.WA.ui.modal.openModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: CHAT, src: `${CHAT}/moon` }),
    );

    const omen = [{ id: "crow", says: "A crow lands." }];
    answers.mockReturnValue({ game: false, guide: null, moon: "Full", omen });
    await nextLook();
    await nextLook();
    expect(buttonOf(here, "manytowns-guide")).toMatchObject({
      toolTip: "Help. An omen",
      imageSrc: `${CHAT}/guide/hand-dot.png`,
    });
    expect(here.WA.ui.banner.openBanner).toHaveBeenCalledOnce();
  });

  it("takes the last room's button away", async () => {
    answers.mockReturnValue({ game: false, guide: null, moon: "Full" });
    const here = await start();
    here.WA.ui.actionBar.removeButton.mockClear();
    await start({}, here);
    expect(here.WA.ui.actionBar.removeButton).toHaveBeenCalledWith("moon");
  });

  it("is nothing in a town with no game: papers are kept behind a button of their own", async () => {
    answers.mockReturnValue({
      game: false,
      guide: null,
      papers: { ground: [], unread: 1, waiting: 0, offer: null, holding: null },
    });
    const here = world();
    new Function("WA", emitHostedGameScript(CHAT))(here.WA);
    await settle();
    expect(buttonOf(here, "manytowns-guide")!.toolTip).toBe("Help");
    expect(buttonOf(here, "manytowns-papers")).toMatchObject({
      toolTip: "Papers. You have a paper you haven't read",
      imageSrc: `${CHAT}/papers/mail-dot.png`,
    });
    expect(buttonOf(here, "moon")).toBeUndefined();
  });
});

describe("which rooms follow a hosted game", () => {
  const chatPanelUrl = `${CHAT}/panel`;
  const script = (path: string) =>
    composeRoomClientScript(path, { lobbyDoors: [], game: NO_GAME_ROOMS, chatPanelUrl });

  it("adds the script to every room, and the table only behind a lobby door", () => {
    expect(script("millbrook")).toContain("const IS_TABLE = false;");
    expect(MODULE_DOORS).toHaveLength(8);
    for (const { slug } of MODULE_DOORS) {
      expect(script(slug.slice("maps/".length, -".wam".length))).toContain(
        "const IS_TABLE = true;",
      );
    }
  });

  it("runs the game's own scripts in every room of a town, with where the pages are", () => {
    const run = (path: string, game = SAMPLE_GAME) =>
      composeRoomClientScript(path, { lobbyDoors: [], game, chatPanelUrl });
    const call = `})(${JSON.stringify(CHAT)});`;
    expect(run("millbrook")).toContain("The sample game is at");
    expect(run("millbrook")).toContain(call.replace("})", " })"));
    expect(run("millbrook", NO_GAME_ROOMS)).not.toContain("The sample game is at");
    // The hermetic build knows no address.
    expect(
      composeRoomClientScript("millbrook", { lobbyDoors: [], game: SAMPLE_GAME }),
    ).not.toContain("The sample game is at");
  });
});
