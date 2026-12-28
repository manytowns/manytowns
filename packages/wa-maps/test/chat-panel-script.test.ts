import { afterEach, describe, expect, it, vi } from "vitest";
import { emitChatPanelScript } from "../client/chat-panel-script.ts";
import { SAMPLE_GAME } from "./support/sample-game.ts";

describe("chat panel opener fragment", () => {
  const url = "http://app.manytowns.localhost/chat/panel";
  const script = emitChatPanelScript(url, { game: SAMPLE_GAME });

  it("opens the panel co-website with the API enabled, once, on init", () => {
    expect(script).toContain(JSON.stringify(url));
    expect(script).toMatch(/openCoWebSite\(CHAT_PANEL_URL,\s*true,/);
    expect(script).toContain("WA.onInit()");
    expect(script).toContain("chatPanelOpened = true");
  });

  it("adds a button for each screen that opens its page with the API enabled", async () => {
    const addButton = vi.fn();
    const openModal = vi.fn();
    const openCoWebSite = vi.fn(async () => undefined);
    const WA = {
      onInit: async () => undefined,
      nav: { openCoWebSite },
      ui: { actionBar: { addButton }, modal: { openModal } },
    };
    new Function("WA", script)(WA);
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());

    const chat = "http://app.manytowns.localhost/chat";
    const buttons = addButton.mock.calls.map(([button]) => button);
    expect(buttons).toMatchObject([
      {
        id: "manytowns-satchel",
        toolTip: "Satchel",
        imageSrc: `${chat}/satchel/satchel.png`,
      },
      {
        id: "manytowns-contest",
        toolTip: "Contest",
        imageSrc: `${chat}/contest/ticket.png`,
      },
      {
        id: "manytowns-people",
        toolTip: "Who is about",
        imageSrc: `${chat}/guests/people.png`,
      },
      { id: "manytowns-voice", imageSrc: `${chat}/voice/normal.png` },
    ]);
    expect(openModal).not.toHaveBeenCalled();
    for (const button of buttons.slice(0, 3)) button.callback();
    expect(openModal.mock.calls.map(([modal]) => modal)).toMatchObject([
      { title: "Satchel", src: `${chat}/satchel`, allowApi: true },
      { title: "Contest", src: `${chat}/contest`, allowApi: true },
      { title: "Who is about", src: `${chat}/guests`, allowApi: true },
    ]);
  });

  it("has only the papers and the voice where no game adds a button", async () => {
    const addButton = vi.fn();
    const openCoWebSite = vi.fn(async () => undefined);
    new Function("WA", emitChatPanelScript(url))({
      onInit: async () => undefined,
      nav: { openCoWebSite },
      ui: { actionBar: { addButton } },
    });
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());
    expect(addButton.mock.calls.map(([{ id }]) => id)).toEqual([
      "manytowns-papers",
      "manytowns-voice",
    ]);
  });

  it("steps from normal to a whisper to a shout, and tells the room where it stops", async () => {
    vi.useFakeTimers();
    const addButton = vi.fn();
    const saveVariable = vi.fn(async () => undefined);
    const openCoWebSite = vi.fn(async () => undefined);
    new Function("WA", script)({
      onInit: async () => undefined,
      nav: { openCoWebSite },
      player: { state: { saveVariable } },
      ui: { actionBar: { addButton } },
    });
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());
    const button = () =>
      addButton.mock.calls.map(([one]) => one).findLast(({ id }) => id === "manytowns-voice");
    const shows = () => button().imageSrc.split("/").at(-1);
    const toRoom = { public: true, persist: false, scope: "room" };

    button().callback();
    expect(shows()).toBe("whisper.png");
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveVariable.mock.calls).toEqual([["manytownsVoice", "whisper", toRoom]]);

    // Past the shout, back to normal: nobody hears one.
    button().callback();
    button().callback();
    expect(shows()).toBe("normal.png");
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveVariable.mock.calls.slice(1)).toEqual([["manytownsVoice", "normal", toRoom]]);

    // A shout ends by itself.
    button().callback();
    button().callback();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveVariable).toHaveBeenLastCalledWith("manytownsVoice", "shout", toRoom);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(shows()).toBe("normal.png");
    expect(saveVariable).toHaveBeenLastCalledWith("manytownsVoice", "normal", toRoom);
    vi.useRealTimers();
  });

  it("gives somebody a key to one's own door when they are pressed", async () => {
    const doors = [
      { id: "home", name: "Hanne's home", owner: true, keys: ["Old Bram"] },
      { id: "shop", name: "Hanne's shop", owner: true, keys: ["Tess"] },
      { id: "cellar", name: "Cellar", owner: false, keys: [] },
    ];
    const given = vi.fn();
    vi.stubGlobal("fetch", async (url: string, { body }: { body?: string } = {}) => {
      if (url.endsWith("/give")) given(JSON.parse(body!));
      if (url.includes("/keys.json") || url.endsWith("/give"))
        return new Response(JSON.stringify({ doors, here: ["Tess", "Old Bram"] }));
      return new Response("{}", { status: 404 });
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const shown: string[] = [];
    let press = async (_player: object) => undefined;
    const heard: Record<string, (event: { data: unknown }) => Promise<void>> = {};
    new Function("WA", script)({
      onInit: async () => undefined,
      nav: { openCoWebSite: vi.fn(async () => undefined) },
      player: { userRoomToken: "token" },
      event: { on: (name: string) => ({ subscribe: (run: never) => (heard[name] = run) }) },
      ui: {
        actionBar: { addButton: vi.fn() },
        displayActionMessage: ({ message }: { message: string }) => {
          shown.push(message);
          return { remove: vi.fn() };
        },
        onRemotePlayerClicked: { subscribe: (run: typeof press) => (press = run) },
      },
    });
    await vi.waitFor(() => expect(heard["manytowns-key"]).toBeDefined());

    const sendEvent = vi.fn(async () => undefined);
    const addAction = vi.fn();
    await press({ name: "Tess", userUuid: "tess-1", addAction, sendEvent });
    expect(addAction.mock.calls.map(([label]) => label)).toEqual(["Give a key to Hanne's home"]);
    await addAction.mock.calls[0]![1]();
    expect(given).toHaveBeenCalledWith({
      door: "home",
      target: "Tess",
      uuid: "tess-1",
    });
    expect(sendEvent).toHaveBeenCalledWith("manytowns-key", "home");
    expect(shown).toEqual(["Tess has a key to Hanne's home now."]);

    // With more doors it is still one row, which opens the list of them.
    doors[1]!.keys = [];
    const addChoices = vi.fn();
    await press({ name: "Tess", userUuid: "tess-1", addAction, addChoices, sendEvent });
    expect(addAction).toHaveBeenCalledOnce();
    expect(addChoices.mock.calls[0]!.slice(0, 3)).toEqual([
      "Give a key",
      "Give Tess a key to",
      ["Hanne's home", "Hanne's shop"],
    ]);
    await addChoices.mock.calls[0]![3](1);
    expect(given).toHaveBeenLastCalledWith(expect.objectContaining({ door: "shop" }));
    shown.length = 1;

    // Somebody our server doesn't know to be here can't be given one.
    await press({ name: "A guard", addAction, sendEvent });
    expect(addAction).toHaveBeenCalledOnce();

    // Told of a key, the game asks whether it is there. A made-up one says nothing.
    await heard["manytowns-key"]!({ data: "cellar" });
    await heard["manytowns-key"]!({ data: "vault" });
    expect(shown.slice(1)).toEqual(["You have a key to Cellar now."]);
    vi.unstubAllGlobals();
  });

  it("opens the game's pages in the corners, hidden, and elsewhere on a touch screen", async () => {
    const opened = async (isTouch: boolean) => {
      const open = vi.fn(async (_page: object) => undefined);
      const openCoWebSite = vi.fn(async () => undefined);
      new Function("WA", "matchMedia", script)(
        {
          onInit: async () => undefined,
          nav: { openCoWebSite },
          ui: { actionBar: { addButton: vi.fn() }, website: { open } },
        },
        () => ({ matches: isTouch }),
      );
      await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());
      return open.mock.calls;
    };
    const page = {
      url: "http://app.manytowns.localhost/chat/moon",
      visible: false,
      allowApi: true,
      size: { width: "10px", height: "20px" },
    };
    expect(await opened(false)).toEqual([
      [{ ...page, position: { vertical: "bottom", horizontal: "left" } }],
    ]);
    expect(await opened(true)).toEqual([
      [{ ...page, position: { vertical: "top", horizontal: "left" } }],
    ]);
  });

  it("offers the work of a zone, and steps aside for other prompts", async () => {
    const seen: Record<string, (event?: { reason: string }) => void> = {};
    const areas = (where: string) => {
      const on = (when: string) => (name: string) => ({
        subscribe: (run: () => void) => (seen[`${where} ${when} ${name}`] = run),
      });
      return { onEnter: on("enter"), onLeave: on("leave") };
    };
    const up: { message: string; turn?: string; callback: () => void }[] = [];
    const displayActionMessage = vi.fn((shown: (typeof up)[number]) => {
      up.push(shown);
      return { remove: () => up.splice(up.indexOf(shown) >>> 0, 1) };
    });
    // What the game does (rpgjs/src/client/offers.ts): this one is offered, and SPACE takes it.
    const offered = () => up.findLast(({ turn }) => turn !== "everywhere") ?? up.at(-1);
    const press = () => up.splice(up.indexOf(offered()!), 1)[0]!.callback();
    const openModal = vi.fn();
    const openCoWebSite = vi.fn(async () => undefined);
    new Function("WA", script)({
      onInit: async () => undefined,
      nav: { openCoWebSite },
      room: { area: areas("map") },
      mapEditor: { area: areas("editor") },
      ui: { actionBar: { addButton: vi.fn() }, displayActionMessage, modal: { openModal } },
    });
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());
    const says = (...messages: string[]) =>
      vi.waitFor(() => expect(offered() ? [offered()!.message] : []).toEqual(messages));

    seen["editor enter Forge 2"]!();
    await says("Press SPACE or touch here to smith");
    expect(openModal).not.toHaveBeenCalled();
    seen["map enter Kitchen"]!();
    await says("Press SPACE or touch here to cook");
    seen["map leave Kitchen"]!({ reason: "move" });
    await says("Press SPACE or touch here to smith");

    seen["map enter game-table"]!();
    await says("Press SPACE or touch here to sit at the game table");
    press();
    expect(openModal).toHaveBeenCalledOnce();
    expect(openModal.mock.calls[0]![0].src).toContain("/chat/game-table");
    // Whoever closes the table still stands at it, and can go back.
    await says("Press SPACE or touch here to sit at the game table");
    seen["map leave game-table"]!({ reason: "move" });

    await says("Press SPACE or touch here to smith");
    press();
    expect(openModal).toHaveBeenLastCalledWith(
      expect.objectContaining({
        src: "http://app.manytowns.localhost/chat/workshop",
        allowApi: true,
      }),
    );
    // Still in the shop, so it is offered again once the form is closed.
    await says("Press SPACE or touch here to smith");
    seen["editor leave Forge 2"]!({ reason: "initial" });
    await says("Press SPACE or touch here to smith");
    seen["editor leave Forge 2"]!({ reason: "move" });
    await says();
  });

  it("says who plays at a table to whoever comes to it", async () => {
    const seen: Record<string, (event?: { reason: string }) => void> = {};
    const area = {
      onEnter: (name: string) => ({
        subscribe: (run: () => void) => (seen[`enter ${name}`] = run),
      }),
      onLeave: (name: string) => ({
        subscribe: (run: () => void) => (seen[`leave ${name}`] = run),
      }),
    };
    const shown: string[] = [];
    const displayActionMessage = ({ message }: { message: string }) => {
      shown.push(message);
      return { remove: async () => void shown.splice(shown.indexOf(message), 1) };
    };
    const openCoWebSite = vi.fn(async () => undefined);
    const fetch = vi.fn(async (_address: string) => ({
      ok: true,
      json: async () => ({ says: "watch Ada and Bo at Chess" }),
    }));
    new Function("WA", "fetch", script)(
      {
        onInit: async () => undefined,
        nav: { openCoWebSite },
        player: { userRoomToken: "token" },
        room: { area },
        mapEditor: { area },
        ui: { actionBar: { addButton: vi.fn() }, displayActionMessage, modal: {} },
      },
      fetch,
    );
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(seen["enter game-table"]).toBeDefined());
    seen["enter game-table"]!();
    await vi.waitFor(() =>
      expect(shown).toEqual(["Press SPACE or touch here to watch Ada and Bo at Chess"]),
    );
    const asked = () => fetch.mock.calls.filter(([url]) => url.includes("/game-table/peek.json"));
    expect(asked()[0]![0]).toContain("?area=game-table");
    // Whoever walked on before the answer came isn't offered anything.
    seen["leave game-table"]!({ reason: "move" });
    seen["enter game-table"]!();
    seen["leave game-table"]!({ reason: "move" });
    await vi.waitFor(() => expect(asked()).toHaveLength(2));
    await new Promise((done) => setTimeout(done, 20));
    expect(shown).toEqual([]);
  });

  it("opens the table somebody stands at, drawn in the map or in the map editor", async () => {
    const seen: Record<string, (event?: { reason: string }) => void> = {};
    const areas = (where: string) => ({
      onEnter: (name: string) => ({
        subscribe: (run: () => void) => (seen[`${where} enter ${name}`] = run),
      }),
      onLeave: (name: string) => ({
        subscribe: (run: () => void) => (seen[`${where} leave ${name}`] = run),
      }),
    });
    const remove = vi.fn();
    const displayActionMessage = vi.fn((_message: { callback: () => void }) => ({ remove }));
    const openModal = vi.fn();
    const openCoWebSite = vi.fn(async () => undefined);
    new Function("WA", script)({
      onInit: async () => undefined,
      nav: { openCoWebSite },
      room: { area: areas("map") },
      mapEditor: { area: areas("editor") },
      ui: { actionBar: { addButton: vi.fn() }, displayActionMessage, modal: { openModal } },
    });
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());

    seen["map enter game-table"]!();
    seen["editor leave game-table"]!({ reason: "initial" });
    expect(remove).not.toHaveBeenCalled();
    seen["map leave game-table"]!();
    expect(remove).toHaveBeenCalledOnce();
    seen["editor enter game-table-2"]!();
    displayActionMessage.mock.calls[1]![0].callback();
    expect(openModal).toHaveBeenCalledWith(
      expect.objectContaining({
        src: "http://app.manytowns.localhost/chat/game-table?area=game-table-2",
        allowApi: true,
      }),
      expect.any(Function),
    );
  });

  it.each([
    [["admin"], true],
    [["editor"], true],
    [["module:lost-mine"], false],
    [undefined, false],
  ])("shows a staff screen's button to staff tags only: %j", async (tags, shown) => {
    const addButton = vi.fn();
    const openModal = vi.fn();
    const openCoWebSite = vi.fn(async () => undefined);
    const WA = {
      onInit: async () => undefined,
      player: { tags },
      nav: { openCoWebSite },
      ui: { actionBar: { addButton }, modal: { openModal } },
    };
    new Function("WA", script)(WA);
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());

    const button = addButton.mock.calls
      .map(([options]) => options)
      .find(({ id }) => id === "manytowns-notes");
    expect(Boolean(button)).toBe(shown);
    if (!button) return;
    expect(button.imageSrc).toBe("http://app.manytowns.localhost/chat/notes/notes.png");
    button.callback();
    expect(openModal).toHaveBeenCalledWith(
      expect.objectContaining({
        src: "http://app.manytowns.localhost/chat/notes",
        position: "left",
        allowApi: true,
      }),
    );
  });

  it.each([
    [{ lights: true }, ["lightkeeper"], true],
    [{ lights: true }, ["module:lost-mine"], false],
    [{}, ["lightkeeper"], false],
    // Any room of the RPG-JS version can be made pitch dark.
    [{ dark: true }, ["lightkeeper"], true],
    [{ dark: true }, ["module:lost-mine"], false],
  ])("shows the lights button in %j to tags %j: %j", async (room, tags, shown) => {
    const addButton = vi.fn();
    const openModal = vi.fn();
    const openCoWebSite = vi.fn(async () => undefined);
    new Function("WA", emitChatPanelScript(url, { lights: "lights" in room }))({
      onInit: async () => undefined,
      state: { hasVariable: (name: string) => name === "pitchDark" && "dark" in room },
      player: { tags },
      nav: { openCoWebSite },
      ui: { actionBar: { addButton }, modal: { openModal } },
    });
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());

    const button = addButton.mock.calls
      .map(([options]) => options)
      .find(({ id }) => id === "manytowns-light");
    expect(Boolean(button)).toBe(shown);
    if (!button) return;
    expect(button.imageSrc).toBe("http://app.manytowns.localhost/chat/light/lamp.png");
    button.callback();
    expect(openModal).toHaveBeenCalledWith(
      expect.objectContaining({
        src: "http://app.manytowns.localhost/chat/light",
        position: "left",
        allowApi: true,
      }),
    );
  });

  it("still opens the chat panel when the buttons and the zones cannot be added", async () => {
    const openCoWebSite = vi.fn(async () => undefined);
    const error = vi.fn();
    new Function("WA", "console", script)(
      { onInit: async () => undefined, nav: { openCoWebSite }, ui: {} },
      { error },
    );
    await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());
    // Once for the buttons, once for the zones, once each for the corner page,
    // game tables, NPCs, the doors, the keys, the voice, the stage and for what can be touched.
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(10));
  });

  describe("locked doors", () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    /** Run the script in a room whose doors route answers `replies` by path. */
    async function room(replies: Record<string, unknown>) {
      const seen: Record<string, () => void> = {};
      const areas = (where: string) => ({
        onEnter: (name: string) => ({
          subscribe: (run: () => void) => (seen[`${where} enter ${name}`] = run),
        }),
        onLeave: (name: string) => ({
          subscribe: (run: () => void) => (seen[`${where} leave ${name}`] = run),
        }),
      });
      const prompts: Array<{ message: string; callback: () => void; remove: () => void }> = [];
      const goToRoom = vi.fn();
      const openModal = vi.fn();
      const setProperty = vi.fn();
      const broadcast = vi.fn(async () => undefined);
      const setTiles = vi.fn();
      const saveVariable = vi.fn(async () => undefined);
      const heard = new Map<string, (event?: unknown) => void>();
      const tellPage = vi.fn(async (_name: string, _value: object, _how: object) => undefined);
      let pageSays: (work: object) => void = () => undefined;
      const openPage = vi.fn(async (_page: { url: string }) => undefined);
      let look: () => void = () => undefined;
      let tick: () => void = () => undefined;
      const fetch = vi.fn(async (address: string, _init?: RequestInit) => {
        const path = address.replace("http://app.manytowns.localhost/chat", "");
        const reply = path.startsWith("/touch")
          ? (replies[path] ?? { lights: [], panels: [] })
          : replies[path.replace("/doors", "")];
        return { ok: reply !== undefined, status: 500, json: async () => reply };
      });
      const openCoWebSite = vi.fn(async () => undefined);
      new Function("WA", "fetch", "setInterval", "setTimeout", "clearTimeout", "console", script)(
        {
          onInit: async () => undefined,
          player: {
            tags: [],
            userRoomToken: "room-token",
            playerId: 1,
            state: {
              saveVariable: tellPage,
              onVariableChange: () => ({
                subscribe: (run: (work: object) => void) => (pageSays = run),
              }),
            },
          },
          event: {
            broadcast,
            on: (name: string) => ({
              subscribe: (run: (event?: unknown) => void) => heard.set(name, run),
            }),
          },
          state: { loadVariable: () => ({}), saveVariable },
          nav: { openCoWebSite, goToRoom },
          room: {
            area: areas("map"),
            setProperty,
            setTiles,
            getTiledMap: async () => ({ width: 3, height: 2, layers: LAYERS }),
          },
          mapEditor: { area: areas("editor") },
          ui: {
            actionBar: { addButton: vi.fn() },
            modal: { openModal },
            website: { open: openPage },
            displayActionMessage: (options: { message: string; callback: () => void }) => {
              const prompt = { ...options, remove: vi.fn() };
              prompts.push(prompt);
              return prompt;
            },
          },
        },
        fetch,
        (run: () => void) => (look = run),
        (run: () => void) => (tick = run),
        () => undefined,
        { error: vi.fn() },
      );
      await vi.waitFor(() => expect(openCoWebSite).toHaveBeenCalledOnce());
      await flush();
      return {
        seen,
        prompts,
        goToRoom,
        openModal,
        fetch,
        setProperty,
        broadcast,
        look: () => look(),
        tick: () => tick(),
        hear: (name = "manytowns-doors", event?: unknown) => heard.get(name)?.(event),
        setTiles,
        saveVariable,
        openPage,
        /** Where the page over the game was last told that the player stands. */
        toldPage: () => tellPage.mock.calls.at(-1)?.[1],
        pageSays: (work: object) => pageSays(work),
      };
    }
    /** A wall of one row over a floor, and what stops people. */
    const LAYERS = [
      { type: "tilelayer", name: "walls", width: 3, height: 2, data: [7, 8, 9, 0, 0, 0] },
      { type: "tilelayer", name: "collisions", width: 3, height: 2, data: [1, 1, 1, 0, 0, 0] },
    ];
    const list = { areas: ["door-a"], sounds: { "door-a": "creaky" }, inside: false, knocks: [] };
    /** What the game is asked to play. */
    const noise = (area: string, sound: string, noise: string) => [
      "manytowns-sounds",
      "noise",
      JSON.stringify({ area, sound, noise }),
    ];

    it("plays what others do to a door it knows, and nothing it is made up to", async () => {
      const { hear, setProperty, tick } = await room({ ".json": list });
      const from = (senderId: number, data: unknown) =>
        hear("manytowns-door-noise", { senderId, data });
      from(1, { area: "door-a", noise: "open" });
      from(2, { area: "elsewhere", noise: "open" });
      from(2, undefined);
      expect(setProperty).not.toHaveBeenCalled();
      from(2, { area: "door-a", noise: "open" });
      expect(setProperty.mock.calls).toEqual([noise("door-a", "creaky", "open")]);
      // It shuts behind them.
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 1200);
      tick();
      clock.mockRestore();
      expect(setProperty).toHaveBeenLastCalledWith(...noise("door-a", "creaky", "shut"));
    });

    it("hears a knock on the room's own door", async () => {
      const knock = { id: "k1", who: "Wick", door: "Vault", behind: null, sound: "metal" };
      const { setProperty } = await room({
        ".json": { areas: [], inside: true, knocks: [knock] },
      });
      expect(setProperty.mock.calls).toEqual([noise("door-out", "metal", "knock")]);
    });

    it("goes straight in when the server opens the door", async () => {
      const url = "/~/maps/vault.wam#stairs";
      const { seen, prompts, goToRoom, openModal, fetch } = await room({
        ".json": list,
        "/try": { state: "open", url },
      });
      seen["map enter door-a"]!();
      expect(prompts[0]!.message).toBe("Press SPACE or touch here to try the door");
      expect(goToRoom).not.toHaveBeenCalled();
      prompts[0]!.callback();
      await flush();
      expect(goToRoom).toHaveBeenCalledWith(url);
      expect(openModal).not.toHaveBeenCalled();
      const [, init] = fetch.mock.calls.at(-1)!;
      expect(init).toMatchObject({
        method: "POST",
        headers: { "x-room-token": "room-token" },
        body: JSON.stringify({ area: "door-a", go: false }),
      });
      seen["map leave door-a"]!();
      expect(prompts[0]!.remove).toHaveBeenCalledOnce();
    });

    it("says a door is locked in the prompt, also at one staff drew, and takes a knock", async () => {
      const url = "/~/maps/vault.wam";
      const replies: Record<string, unknown> = {
        ".json": list,
        "/try": { state: "locked" },
        "/knock": { state: "locked" },
        "/wait": { state: "locked" },
      };
      const { seen, prompts, goToRoom, openModal, tick } = await room(replies);
      seen["editor enter door-a"]!();
      prompts[0]!.callback();
      await flush();
      expect(prompts[0]!.remove).toHaveBeenCalledOnce();
      expect(prompts[1]!.message).toBe("It's locked. Press SPACE or touch here to knock");
      prompts[1]!.callback();
      await flush();
      expect(prompts[2]!.message).toBe("You knock, and wait.");
      tick();
      await flush();
      expect(goToRoom).not.toHaveBeenCalled();
      replies["/wait"] = { state: "open", url };
      tick();
      await flush();
      expect(goToRoom).toHaveBeenCalledWith(url);
      expect(openModal).not.toHaveBeenCalled();
    });

    it("has a word for whoever knocks and gets no answer, and goes on waiting", async () => {
      const replies: Record<string, unknown> = {
        ".json": list,
        "/try": { state: "locked" },
        "/knock": { state: "locked" },
        "/wait": { state: "locked" },
      };
      const { seen, prompts, goToRoom, tick } = await room(replies);
      seen["editor enter door-a"]!();
      for (const at of [0, 1]) {
        prompts[at]!.callback();
        await flush();
      }
      // A note: there is nothing to press while they wait.
      expect(prompts[2]).toMatchObject({ message: "You knock, and wait.", isNote: true });
      for (let times = 0; times < 5; times++) {
        tick();
        await flush();
      }
      expect(prompts.at(-1)!.message).toMatch(/^Nobody has come yet\. Press SPACE/);
      expect(prompts.at(-1)).toMatchObject({ area: "door-a" });
      replies["/wait"] = { state: "open", url: "/~/maps/vault.wam" };
      tick();
      await flush();
      expect(goToRoom).toHaveBeenCalledOnce();
    });

    describe("with a lock or a trap", () => {
      const pages = (open: { mock: { calls: Array<[{ url: string }]> } }) =>
        open.mock.calls.map(([{ url }]) => url.split("/").at(-1));
      const said = (prompts: Array<{ message: string }>) => prompts.at(-1)!.message;

      it("opens the page over the game only where there is a door", async () => {
        expect(pages((await room({ ".json": list })).openPage)).toContain("crowbar");
        const none = await room({ ".json": { areas: [], inside: false, knocks: [] } });
        expect(pages(none.openPage)).not.toContain("crowbar");
      });

      it("tells that page where the player stands, and that the door was tried", async () => {
        const { seen, prompts, toldPage } = await room({
          ".json": list,
          "/try": { state: "locked" },
        });
        seen["map enter door-a"]!();
        expect(toldPage()).toMatchObject({ area: "door-a", tried: false });
        prompts[0]!.callback();
        await flush();
        expect(toldPage()).toMatchObject({ area: "door-a", tried: true });
        seen["map leave door-a"]!();
        expect(toldPage()).toMatchObject({ area: null, tried: false });
      });

      it("offers the way in when the lock gives, and takes it back when it is locked", async () => {
        const replies: Record<string, unknown> = { ".json": list, "/try": { state: "locked" } };
        const { seen, prompts, pageSays, goToRoom, fetch } = await room(replies);
        seen["map enter door-a"]!();
        prompts[0]!.callback();
        await flush();
        pageSays({ area: "elsewhere", isOpen: true, gave: true });
        expect(said(prompts)).toBe("It's locked. Press SPACE or touch here to knock");
        pageSays({ area: "door-a", isOpen: true, gave: true });
        expect(said(prompts)).toBe("The lock gives. Press SPACE or touch here to go in");
        pageSays({ area: "door-a", isOpen: false });
        expect(said(prompts)).toBe("Press SPACE or touch here to try the door");
        prompts.at(-1)!.callback();
        await flush();
        pageSays({ area: "door-a", isOpen: true, isTrapped: true });
        expect(said(prompts)).toContain("It's open, and trapped.");
        replies["/try"] = { state: "open", url: "/~/maps/vault.wam" };
        prompts.at(-1)!.callback();
        await flush();
        expect(JSON.parse(String(fetch.mock.calls.at(-1)![1]!.body))).toMatchObject({ go: true });
        expect(goToRoom).toHaveBeenCalledWith("/~/maps/vault.wam");
      });

      it("leaves whoever set a trap off at the door, and has the page say what it did", async () => {
        const { seen, prompts, goToRoom, toldPage } = await room({
          ".json": list,
          "/try": { state: "ajar", sprung: true },
        });
        seen["map enter door-a"]!();
        const before = toldPage();
        prompts[0]!.callback();
        await flush();
        expect(goToRoom).not.toHaveBeenCalled();
        expect(toldPage()).not.toEqual(before);
        expect(said(prompts)).toBe("It's open. Press SPACE or touch here to go in");
      });

      it("opens a picked doorway inside the map, for everybody", async () => {
        const door = { id: "d1", area: "doorway", open: false, freeInside: true, sound: "wood" };
        const replies: Record<string, unknown> = {
          ".json": { areas: [], inside: false, indoor: [door], knocks: [] },
          "/try": { state: "locked" },
        };
        const { seen, prompts, pageSays, broadcast } = await room(replies);
        seen["map enter manytowns-door:d1:outside"]!();
        prompts.at(-1)!.callback();
        await flush();
        pageSays({ area: "doorway", isOpen: true, gave: true });
        expect(said(prompts)).toBe("The lock gives. Press SPACE or touch here to open the door");
        replies["/try"] = { state: "open" };
        prompts.at(-1)!.callback();
        await flush();
        expect(broadcast).toHaveBeenCalledWith("manytowns-doors", null);
      });
    });

    it("stops waiting when the player walks away from the door", async () => {
      const { seen, prompts, goToRoom, tick } = await room({
        ".json": list,
        "/try": { state: "locked" },
        "/knock": { state: "locked" },
        "/wait": { state: "open", url: "/~/maps/vault.wam" },
      });
      seen["map enter door-a"]!();
      prompts[0]!.callback();
      await flush();
      prompts[1]!.callback();
      await flush();
      seen["map leave door-a"]!();
      expect(prompts[2]!.remove).toHaveBeenCalledOnce();
      tick();
      await flush();
      expect(goToRoom).not.toHaveBeenCalled();
      expect(prompts).toHaveLength(3);
    });

    it.each([[{ state: "unsure" }], [undefined]])(
      "offers another try when the server can't tell (%j)",
      async (answer) => {
        const { seen, prompts, goToRoom } = await room({ ".json": list, "/try": answer });
        seen["map enter door-a"]!();
        prompts[0]!.callback();
        await flush();
        expect(goToRoom).not.toHaveBeenCalled();
        expect(prompts[1]!.message).toContain("couldn't check your character");
      },
    );

    it("shows people inside each knock once, until it is answered or gone", async () => {
      const knock = { id: "k1", who: "Wick", door: "Cellar" };
      const replies: Record<string, unknown> = {
        ".json": { areas: [], inside: true, knocks: [knock] },
        "/answer": { opened: true },
      };
      const { prompts, fetch, look } = await room(replies);
      look();
      await flush();
      expect(prompts).toHaveLength(1);
      expect(prompts[0]!.message).toContain("Wick is knocking (Cellar)");
      prompts[0]!.callback();
      await flush();
      expect(fetch.mock.calls.at(-1)![1]).toMatchObject({ body: JSON.stringify({ knock: "k1" }) });

      replies[".json"] = { areas: [], inside: true, knocks: [{ ...knock, id: "k2" }] };
      look();
      await flush();
      expect(prompts).toHaveLength(2);
      replies[".json"] = { areas: [], inside: true, knocks: [] };
      look();
      await flush();
      expect(prompts[1]!.remove).toHaveBeenCalledOnce();
    });

    describe("what anybody can touch", () => {
      const seenAs = (lit: boolean, open?: object) => ({
        lights: [{ area: "Left", light: "1,0", lit }],
        panels: ["Panel one", "Panel two"],
        panelText: "Names.",
        ...(open ? { open } : {}),
      });
      const said = (prompts: Array<{ message: string }>) => prompts.at(-1)!.message;
      const nothing = { ".json": { areas: [], inside: false, knocks: [] } };
      const posted = (fetch: { mock: { calls: Array<[string, RequestInit?]> } }) =>
        fetch.mock.calls
          .filter(([, init]) => init?.method === "POST")
          .map(([, init]) => init!.body);

      it("puts a light out for the whole room and offers to light it again", async () => {
        const replies: Record<string, unknown> = {
          ...nothing,
          "/touch.json": seenAs(true),
          "/touch": {},
        };
        const { seen, prompts, fetch, broadcast, saveVariable } = await room(replies);
        expect(saveVariable).not.toHaveBeenCalled();
        seen["map enter Left"]!();
        expect(said(prompts)).toBe("Press SPACE or touch here to put out the flame");
        replies["/touch.json"] = seenAs(false);
        prompts.at(-1)!.callback();
        await vi.waitFor(() => expect(saveVariable).toHaveBeenCalledOnce());
        expect(saveVariable).toHaveBeenCalledWith("lightSwitches", { "1,0": "off" });
        expect(posted(fetch)).toEqual([JSON.stringify({ area: "Left" })]);
        expect(broadcast).toHaveBeenCalledWith("manytowns-touched", null);
        expect(said(prompts)).toBe("Press SPACE or touch here to light it again");
      });

      it("reads every panel alike", async () => {
        const { seen, prompts, goToRoom, setTiles } = await room({
          ...nothing,
          "/touch.json": seenAs(true),
          "/touch": {},
        });
        const words = [];
        for (const panel of ["Panel one", "Panel two"]) {
          seen[`map enter ${panel}`]!();
          const before = said(prompts);
          prompts.at(-1)!.callback();
          await flush();
          words.push([before, said(prompts)]);
          seen[`map leave ${panel}`]!();
        }
        expect(words[0]).toEqual([
          "Press SPACE or touch here to look closer",
          "Names. Press SPACE or touch here to look again",
        ]);
        expect(words[1]).toEqual(words[0]);
        expect(goToRoom).not.toHaveBeenCalled();
        expect(setTiles).not.toHaveBeenCalled();
      });

      it("opens the wall for everybody in the room, lets them through, and shuts it", async () => {
        const url = "/~/built/abc/lower.wam";
        const replies: Record<string, unknown> = {
          ...nothing,
          "/touch.json": seenAs(true),
          "/touch": { url },
        };
        const { seen, prompts, goToRoom, setTiles, hear, tick } = await room(replies);
        seen["map enter Panel two"]!();
        const open = { area: "Panel two", opening: { x: 1, y: 0, w: 2, h: 1 }, shutsIn: 15_000 };
        replies["/touch.json"] = seenAs(true, open);
        hear("manytowns-touched");
        await vi.waitFor(() => expect(said(prompts)).toContain("There is a way through here."));
        // Only the picture goes: what stops people stays where it is.
        expect(setTiles.mock.calls).toEqual([
          [
            [
              { x: 1, y: 0, tile: null, layer: "walls" },
              { x: 2, y: 0, tile: null, layer: "walls" },
            ],
          ],
        ]);
        prompts.at(-1)!.callback();
        await flush();
        expect(goToRoom).toHaveBeenCalledWith(url);

        replies["/touch.json"] = seenAs(true);
        tick();
        await vi.waitFor(() => expect(setTiles).toHaveBeenCalledTimes(2));
        expect(setTiles.mock.calls[1]).toEqual([
          [
            { x: 1, y: 0, tile: 8, layer: "walls" },
            { x: 2, y: 0, tile: 9, layer: "walls" },
          ],
        ]);
        expect(said(prompts)).toBe("Press SPACE or touch here to look closer");
      });
    });

    describe("inside a map", () => {
      const door = {
        id: "d1",
        area: "doorway",
        open: false,
        freeInside: true,
        shutsIn: null,
        sound: "metal",
      };
      const listed = (over: object = {}, knocks: unknown[] = []) => ({
        areas: [],
        indoor: [{ ...door, ...over }],
        inside: false,
        knocks,
      });
      const said = (prompts: Array<{ message: string }>) => prompts.at(-1)!.message;

      it("tells the game which doorways are shut, and the room when one changes", async () => {
        const replies: Record<string, unknown> = { ".json": listed(), "/try": { state: "open" } };
        const { seen, prompts, fetch, setProperty, broadcast, hear } = await room(replies);
        const state = (open: boolean) => [
          "manytowns-indoor-doors",
          "doors",
          JSON.stringify([{ id: "d1", area: "doorway", open, sound: "metal" }]),
        ];
        expect(setProperty.mock.calls).toEqual([state(false)]);

        seen["map enter manytowns-door:d1:inside"]!();
        expect(said(prompts)).toBe("Press SPACE or touch here to open the door");
        seen["map enter manytowns-door:d1:outside"]!();
        seen["map leave manytowns-door:d1:inside"]!();
        expect(said(prompts)).toBe("Press SPACE or touch here to try the door");
        replies[".json"] = listed({ open: true });
        prompts.at(-1)!.callback();
        await flush();
        expect(fetch.mock.calls.find(([url]) => url.endsWith("/try"))![1]).toMatchObject({
          body: JSON.stringify({ area: "doorway", inside: false, go: false }),
        });
        expect(broadcast).toHaveBeenCalledWith("manytowns-doors", null);
        expect(setProperty).toHaveBeenLastCalledWith(...state(true));
        expect(said(prompts)).toBe("Press SPACE or touch here to shut the door");

        // Somebody else shuts it.
        replies[".json"] = listed();
        hear();
        await flush();
        expect(setProperty).toHaveBeenLastCalledWith(...state(false));
        expect(said(prompts)).toBe("Press SPACE or touch here to try the door");
        seen["map leave manytowns-door:d1:outside"]!();
        expect(prompts.every(({ remove }) => vi.mocked(remove).mock.calls.length === 1)).toBe(true);
      });

      it("takes a knock at a locked one", async () => {
        const { seen, prompts, broadcast, setProperty } = await room({
          ".json": listed(),
          "/try": { state: "locked" },
          "/knock": { state: "locked" },
        });
        seen["map enter manytowns-door:d1:outside"]!();
        prompts.at(-1)!.callback();
        await flush();
        expect(said(prompts)).toBe(
          "It's locked. Press SPACE or touch here to knock, or stand still to listen",
        );
        const rattle = { area: "doorway", noise: "rattle" };
        expect(broadcast.mock.calls).toEqual([["manytowns-door-noise", rattle]]);
        expect(setProperty).toHaveBeenLastCalledWith(...noise("doorway", "metal", "rattle"));
        broadcast.mockClear();
        prompts.at(-1)!.callback();
        await flush();
        expect(said(prompts)).toBe("You knock, and wait.");
        expect(broadcast).toHaveBeenCalledWith("manytowns-doors", null);
        expect(broadcast).toHaveBeenCalledWith("manytowns-door-noise", {
          area: "doorway",
          noise: "knock",
        });
      });

      it("lets only the people behind it hear the knock, and nobody in a cell", async () => {
        const knock = { id: "k1", who: "Wick", door: "Cellar", behind: "d1" };
        const replies: Record<string, unknown> = {
          ".json": listed({}, [knock]),
          "/answer": { opened: true },
        };
        const { seen, prompts, look, broadcast } = await room(replies);
        expect(prompts).toHaveLength(0);
        replies[".json"] = listed({ freeInside: false }, [knock]);
        seen["map enter manytowns-door:d1:room"]!();
        look();
        await flush();
        expect(prompts).toHaveLength(0);
        replies[".json"] = listed({}, [knock]);
        look();
        await flush();
        expect(said(prompts)).toContain("Wick is knocking (Cellar)");
        prompts[0]!.callback();
        await flush();
        expect(broadcast).toHaveBeenCalledOnce();
      });

      it("looks again when a door is about to shut by itself", async () => {
        const replies: Record<string, unknown> = { ".json": listed({ open: true, shutsIn: 900 }) };
        const { setProperty, tick } = await room(replies);
        replies[".json"] = listed();
        tick();
        await flush();
        expect(setProperty).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("playing an NPC", () => {
    const chat = "http://app.manytowns.localhost/chat";
    const bare = { id: null, wearing: null, canDisguise: false, ask: null, notes: [], muted: [] };
    const free = {
      isStaff: false,
      playing: null,
      go: null,
      arrive: null,
      told: null,
      face: bare,
    };
    const at = { x: 32, y: 32 };
    const marta = { npc: "marta", name: "Old Marta" };

    /** Run the script, with the server answering `answers` in turn and then the last again. */
    async function play(answers: object[], tags: string[] = []) {
      vi.useFakeTimers();
      const asked: unknown[] = [];
      vi.stubGlobal("fetch", async (address: string, init: { body?: string }) => {
        if (address !== `${chat}/npc/here`) throw new Error("not this test's business");
        asked.push(JSON.parse(init.body!));
        const answer = answers.length > 1 ? answers.shift() : answers[0];
        return { ok: true, json: async () => answer };
      });
      const heard: Record<string, () => void> = {};
      const events = (name: string) => ({
        subscribe: (run: () => void) => (heard[name] = run),
      });
      const WA = {
        onInit: async () => undefined,
        event: { on: events, broadcast: vi.fn(async () => undefined) },
        nav: { openCoWebSite: vi.fn(async () => undefined), goToPage: vi.fn() },
        player: {
          tags,
          getPosition: async () => at,
          userRoomToken: "token",
          state: { saveVariable: vi.fn(async () => undefined) },
          teleport: vi.fn(async () => undefined),
        },
        ui: {
          actionBar: { addButton: vi.fn(), removeButton: vi.fn() },
          modal: { openModal: vi.fn() },
          displayActionMessage: vi.fn((_: { message: string; callback: () => void }) => ({
            remove: vi.fn(),
          })),
        },
      };
      new Function("WA", script)(WA);
      await vi.advanceTimersByTimeAsync(10);
      const hasButton = (wanted = "manytowns-npc") =>
        WA.ui.actionBar.addButton.mock.calls.filter(([{ id }]) => id === wanted).length >
        WA.ui.actionBar.removeButton.mock.calls.filter(([id]) => id === wanted).length;
      return { WA, asked, heard, hasButton };
    }

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("gives a player the button while staff have an NPC assigned to them", async () => {
      const quiet = { ...free, assigned: [] };
      const { asked, heard, hasButton } = await play([
        quiet,
        { ...free, assigned: [marta] },
        quiet,
      ]);
      expect(hasButton()).toBe(false);
      expect(asked).toEqual([{ at }]);
      // However many times the room is told, it looks once.
      for (let times = 0; times < 5; times++) heard["manytowns-npc"]!();
      await vi.advanceTimersByTimeAsync(4000);
      expect(asked).toEqual([{ at }, { shown: null, face: null, at }]);
      expect(hasButton()).toBe(true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(hasButton()).toBe(false);
    });

    it("always gives staff the button", async () => {
      expect((await play([{ ...free, isStaff: true, assigned: [] }], ["admin"])).hasButton()).toBe(
        true,
      );
    });

    it("puts a new page in the right spot, and loads again when the play is over", async () => {
      const playing = { id: "play-1", ...marta };
      const { WA, asked } = await play([
        { ...free, playing, arrive: { x: 64, y: 96 }, assigned: [marta] },
        { ...free, playing, assigned: [marta] },
        { ...free, go: "/chat/npc/turn#name=Dell", assigned: [] },
      ]);
      expect(WA.player.teleport.mock.calls).toEqual([[64, 96]]);
      expect(WA.player.state.saveVariable).toHaveBeenCalledWith(
        "manytownsNpc",
        expect.objectContaining({ playing }),
        { public: false, persist: false, scope: "room" },
      );
      await vi.advanceTimersByTimeAsync(30_000);
      expect(WA.nav.goToPage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(asked).toEqual([
        { at },
        { shown: "play-1", face: null, at },
        { shown: "play-1", face: null, at },
      ]);
      expect(WA.nav.goToPage).toHaveBeenCalledWith(`${chat}/npc/turn#name=Dell`);
      expect(WA.player.teleport).toHaveBeenCalledOnce();
    });

    it("shows a disguise's button, and asks for an answer once for each question", async () => {
      const ask = { id: "ask-1", line: "Rook checks you for a disguise." };
      const wearing = { name: "Hollis Crane", endsAt: null };
      const { WA, asked, heard, hasButton } = await play([
        { ...free, assigned: [], arrive: at, face: { ...bare, id: "wear-1", wearing, ask } },
        { ...free, assigned: [], face: { ...bare, id: "wear-1", wearing, ask } },
        { ...free, assigned: [] },
      ]);
      expect(hasButton("manytowns-disguise")).toBe(true);
      // Told once on arriving with another face, so that a mute finds the new name.
      expect(WA.event.broadcast.mock.calls).toEqual([["manytowns-npc", null]]);
      heard["manytowns-npc"]!();
      await vi.advanceTimersByTimeAsync(4000);
      expect(asked).toEqual([{ at }, { shown: null, face: "wear-1", at }]);
      expect(WA.ui.displayActionMessage).toHaveBeenCalledOnce();
      const [prompt] = WA.ui.displayActionMessage.mock.calls[0]!;
      expect(prompt.message).toBe(
        "Rook checks you for a disguise. Press SPACE or touch here to answer",
      );
      prompt.callback();
      expect(WA.ui.modal.openModal).toHaveBeenCalledWith(
        expect.objectContaining({ src: `${chat}/disguise#ask` }),
      );
      await vi.advanceTimersByTimeAsync(30_000);
      expect(hasButton("manytowns-disguise")).toBe(false);
    });
  });

  it("is IIFE-wrapped so it composes after another room script safely", () => {
    expect(script.trimStart()).toMatch(/^\/\/[^\n]*\n\/\* global WA \*\/\n\(function \(\) \{/);
    expect(script.trimEnd()).toMatch(/\}\)\(\);$/);
  });

  it("rejects a non-panel or relative URL at emit time", () => {
    expect(() => emitChatPanelScript("/chat/panel")).toThrow();
    expect(() => emitChatPanelScript("http://app/other")).toThrow();
    expect(() => emitChatPanelScript("ftp://x/chat/panel")).toThrow();
  });

  describe("a stage", () => {
    afterEach(() => vi.useRealTimers());

    async function stageRoom(tags: string[] = [], variables: Record<string, unknown> = {}) {
      vi.useFakeTimers();
      const seen: Record<string, (event?: { reason?: string }) => void> = {};
      const changed: Record<string, () => void> = {};
      const areas = (kind: string) => {
        const on = (when: string) => (name: string) => ({
          subscribe: (run: () => void) => (seen[`${kind} ${when} ${name}`] = run),
        });
        return { onEnter: on("enter"), onLeave: on("leave") };
      };
      const state: Record<string, unknown> = { stageRules: "", stageLive: "", ...variables };
      const set = (name: string, value: unknown) => {
        state[name] = value;
        changed[name]?.();
      };
      const ui = {
        actionBar: { addButton: vi.fn(), removeButton: vi.fn() },
        modal: { openModal: vi.fn() },
        banner: { openBanner: vi.fn(), closeBanner: vi.fn() },
        displayActionMessage: vi.fn(),
      };
      new Function("WA", script)({
        onInit: async () => undefined,
        nav: { openCoWebSite: async () => undefined },
        player: { uuid: "ada", playerId: 7, tags },
        room: { area: areas("map") },
        mapEditor: { area: areas("drawn") },
        state: {
          hasVariable: (name: string) => name in state,
          loadVariable: (name: string) => state[name],
          saveVariable: async (name: string, value: unknown) => set(name, value),
          onVariableChange: (name: string) => ({
            subscribe: (run: () => void) => (changed[name] = run),
          }),
        },
        ui,
      });
      await vi.advanceTimersByTimeAsync(0);
      const said = () => ui.banner.openBanner.mock.lastCall?.[0].text;
      return { seen, state, set, ui, said };
    }

    it("tells the room who is up there once they have stayed three seconds", async () => {
      const { seen, state, ui, said } = await stageRoom([], { stageLive: { bo: 9 } });
      seen["map enter stage"]!();
      expect(said()).toContain("You're stepping up");
      expect(state.stageLive).toEqual({ bo: 9 });
      await vi.advanceTimersByTimeAsync(3000);
      expect(state.stageLive).toEqual({ bo: 9, ada: 7 });
      expect(said()).toContain("You're on stage");
      seen["map leave stage"]!();
      expect(state.stageLive).toEqual({ bo: 9 });
      expect(ui.banner.closeBanner).toHaveBeenCalledOnce();
    });

    it("says nothing to the room when somebody only walks across", async () => {
      const { seen, state } = await stageRoom();
      seen["drawn enter stage"]!();
      await vi.advanceTimersByTimeAsync(2900);
      seen["drawn leave stage"]!();
      await vi.advanceTimersByTimeAsync(5000);
      expect(state.stageLive).toBe("");
    });

    it("puts itself back when two people stepping up overwrite each other", async () => {
      const { seen, state, set } = await stageRoom();
      seen["map enter stage"]!();
      // The other kind of area says "outside" once as it starts.
      seen["drawn leave stage"]!({ reason: "initial" });
      await vi.advanceTimersByTimeAsync(3000);
      set("stageLive", { bo: 9 });
      expect(state.stageLive).toEqual({ bo: 9, ada: 7 });
    });

    it("forgets a player who left from up there and came back", async () => {
      const { state } = await stageRoom([], { stageLive: { ada: 3 } });
      expect(state.stageLive).toEqual({});
    });

    it("tells somebody staff did not call up that they are not heard", async () => {
      const { seen, set, said } = await stageRoom();
      seen["map enter stage"]!();
      await vi.advanceTimersByTimeAsync(3000);
      set("stageRules", { at: Date.now(), called: [] });
      expect(said()).toContain("Staff are choosing who speaks");
      set("stageRules", { at: Date.now(), called: [{ uuid: "ada", name: "Ada" }] });
      expect(said()).toContain("You're on stage");
      set("stageRules", { at: Date.now(), called: [] });
      // The minute's look comes round after the three hours are up.
      await vi.advanceTimersByTimeAsync(3 * 60 * 60_000 + 60_000);
      expect(said()).toContain("You're on stage");
    });

    it.each([
      [["lightkeeper"], true],
      [["module:lost-mine"], false],
    ])("gives tags %j the stage button beside a stage: %j", async (tags, shown) => {
      const { seen, ui } = await stageRoom(tags);
      const button = () =>
        ui.actionBar.addButton.mock.calls.find(
          ([options]) => options.id === "manytowns-stage",
        )?.[0];
      expect(button()).toBeUndefined();
      ui.actionBar.removeButton.mockClear();
      seen["map enter stage-crowd"]!();
      seen["map enter stage"]!();
      expect(Boolean(button())).toBe(shown);
      if (!shown) return;
      expect(button().imageSrc).toBe("http://app.manytowns.localhost/chat/stage/stage.png");
      button().callback();
      expect(ui.modal.openModal).toHaveBeenCalledWith(
        expect.objectContaining({
          src: "http://app.manytowns.localhost/chat/stage",
          allowApi: true,
        }),
      );
      seen["map leave stage"]!();
      expect(ui.actionBar.removeButton).not.toHaveBeenCalled();
      seen["map leave stage-crowd"]!();
      expect(ui.actionBar.removeButton).toHaveBeenCalledWith("manytowns-stage");
    });
  });
});
