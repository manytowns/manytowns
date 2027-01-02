/**
 * The game's map scripts and pages talk to whatever game they run in through `WA`, WorkAdventure's
 * scripting API. This is the part of it they use, asked of the RPG-JS game around them instead
 * (src/client/scripts.ts answers), so the same scripts and pages run in both.
 */
(() => {
  "use strict";
  const listeners = new Map();
  const asked = new Map();
  /** What this page holds the others' action messages back with. */
  const holds = new Set();
  let last = 0;
  let me;
  let room = {};
  const others = new Map();
  const mine = {};
  const remembered = {};
  const spotPicks = new Set();
  const spotPage = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let spotCount = 0;

  const ask = (call, ...args) =>
    new Promise((resolve, reject) => {
      const id = ++last;
      asked.set(id, { resolve, reject });
      parent.postMessage({ manytowns: true, id, call, args }, "*");
    });
  /** For calls that answer nothing. */
  const tell = (call, ...args) => {
    ask(call, ...args).catch((error) => console.error(call, error));
  };
  const chooseSpot = ({ look, within = "reach" }) => {
    const handle = `${spotPage}:${++spotCount}`;
    spotPicks.add(handle);
    const result = ask("chooseSpot", look, handle, within);
    const done = () => spotPicks.delete(handle);
    result.then(done, done);
    // Still a Promise for existing callers; each caller can cancel only its own choice.
    result.cancel = () => ask("cancelSpot", handle);
    return result;
  };
  addEventListener("pagehide", () => {
    for (const handle of spotPicks) tell("cancelSpot", handle);
    spotPicks.clear();
  });
  const on = (key, listener) => {
    const all = listeners.get(key) ?? new Set();
    listeners.set(key, all.add(listener));
    return { unsubscribe: () => all.delete(listener) };
  };
  const fire = (key, data) => {
    for (const listener of [...(listeners.get(key) ?? [])]) {
      try {
        listener(data);
      } catch (error) {
        console.error(key, error);
      }
    }
  };
  const stream = (key) => ({ subscribe: (listener) => on(key, listener) });
  const state = (values, key, save) =>
    new Proxy(
      {
        loadVariable: (name) => values[name],
        hasVariable: (name) => name in values,
        saveVariable: (name, value, options) => {
          values[name] = value;
          return ask(save, name, value, options);
        },
        onVariableChange: (name) => stream(`${key}:${name}`),
      },
      {
        get: (own, name) => own[name] ?? values[name],
        has: (own, name) => name in own || name in values,
      },
    );

  /** The game knows people as "p12", scripts as 12. */
  const numberOf = (id) => Number(id.slice(1));

  class Person {
    constructor(about) {
      Object.assign(this, about);
      this.playerId = numberOf(about.id);
      this.userUuid = about.uuid;
    }
    sendEvent(name, data) {
      return ask("sendTo", this.id, name, data);
    }
  }
  const meet = (about) => {
    const person = others.get(about.id);
    if (person) Object.assign(person, about);
    else others.set(about.id, new Person(about));
    return others.get(about.id);
  };

  // What the game tells every script and page.
  const news = {
    clicked: (about) => fire("clicked", new Person(about)),
    remembers: ({ name, value }) => {
      remembered[name] = value;
      fire(`state:${name}`, value);
    },
    mine: ({ name, value }) => {
      mine[name] = value;
      fire(`mine:${name}`, value);
    },
    came: (about) => fire("came", meet(about)),
    left: ({ id }) => {
      const person = others.get(id);
      others.delete(id);
      if (person) fire("left", person);
    },
    shows: ({ id, name, value }) => {
      const person = others.get(id);
      if (person) person.state = { ...person.state, [name]: value };
    },
    places: (places) => {
      for (const [id, position] of Object.entries(places)) {
        const person = others.get(id);
        if (person) person.position = position;
      }
    },
    fire: ({ key, data }) => fire(key, data),
    "figure-selection": (selection) => fire("figure-selection", selection),
    /** The frame loaded: what it held may have been the page before this one. */
    holds: () => holds.forEach((id) => tell("holdPrompts", id)),
    event: ({ name, data, from }) =>
      fire(`event:${name}`, { name, data, senderId: numberOf(from) }),
  };

  const ready = new Promise((resolve) => {
    addEventListener("message", ({ source, data }) => {
      if (source !== parent || data?.manytowns !== true) return;
      if (data.news) return news[data.news]?.(data.data);
      const waiting = asked.get(data.reply);
      asked.delete(data.reply);
      if (data.error) waiting?.reject(new Error(data.error));
      else waiting?.resolve(data.value);
    });
    ask("hello").then((hello) => {
      me = hello.me;
      room = hello.room;
      Object.assign(mine, hello.mine);
      Object.assign(remembered, hello.remembered);
      hello.people.forEach(meet);
      resolve();
    });
  });

  const areas = (kind) => ({
    onEnter: (name) => {
      queueMicrotask(() => tell("whereIs", kind, name));
      return stream(`enter:${kind}:${name}`);
    },
    onLeave: (name) => stream(`leave:${kind}:${name}`),
  });

  /** An open page. Setting `url`, `visible`, `position`, `size` or `margin` changes it. */
  function page(id, options) {
    const change = (what, value) => tell("changeWebsite", id, { [what]: value });
    const parts = (what, value = {}) =>
      new Proxy(
        { ...value },
        {
          // Older scripts read a size's width under `_width` as well.
          get: (own, name) => own[name === "_width" ? "width" : name],
          set: (own, name, next) => {
            own[name] = next;
            change(what, { ...own });
            return true;
          },
        },
      );
    const now = { ...options };
    const shown = { id, close: () => ask("closeWebsite", id) };
    for (const what of ["url", "visible", "position", "size", "margin"]) {
      const isParts = ["position", "size", "margin"].includes(what);
      if (isParts) now[what] = parts(what, now[what]);
      Object.defineProperty(shown, what, {
        enumerable: true,
        get: () => now[what],
        set: (value) => {
          now[what] = isParts ? parts(what, value) : value;
          change(what, value);
        },
      });
    }
    return shown;
  }

  const call = (key, callback) => (callback ? on(key, callback) : undefined);

  window.WA = {
    onInit: () => ready,
    player: {
      get id() {
        return me?.uuid;
      },
      get uuid() {
        return me?.uuid;
      },
      get name() {
        return me?.name;
      },
      get playerId() {
        return me && numberOf(me.id);
      },
      get tags() {
        return me?.tags ?? [];
      },
      get userRoomToken() {
        return me?.token;
      },
      language: "en-US",
      state: state(mine, "mine", "saveMine"),
      getPosition: () => ask("position"),
      getWokaPicture: () => ask("picture"),
      moveTo: (x, y, speed) => ask("moveTo", x, y, speed),
      teleport: (x, y) => ask("teleport", x, y),
      say: (message, type, duration) => ask("say", message, type, duration),
      onPlayerMove: (listener) => {
        tell("follow", "move");
        return on("move", listener);
      },
    },
    players: {
      list: () => others.values(),
      get: (id) => others.get(`p${id}`),
      getByUuid: (uuid) => [...others.values()].find((one) => one.uuid === uuid),
      /** Ours alone: this page draws them itself for as long as it is open. */
      hideBodies: (ids) =>
        tell(
          "hideBodies",
          ids.map((id) => `p${id}`),
        ),
      configureTracking: () => ask("follow", "places"),
      onPlayerEnters: stream("came"),
      onPlayerLeaves: stream("left"),
    },
    state: state(remembered, "state", "remember"),
    event: {
      on: (name) => stream(`event:${name}`),
      broadcast: (name, data) => ask("broadcast", name, data),
    },
    room: {
      // Staff's map controls. The server checks each figure order again.
      figures: {
        direct: (options = {}) => ask("directFigures", options),
        stopDirecting: () => ask("stopDirecting"),
        getSelected: () => ask("selectedFigures"),
        select: (ids) => ask("selectFigures", ids),
        onSelectionChanged: stream("figure-selection"),
        onReturnToList: stream("figure-list"),
      },
      get id() {
        return room.url;
      },
      get mapURL() {
        return room.mapUrl;
      },
      area: areas("map"),
      onEnterLayer: (name) => areas("layer").onEnter(name),
      onLeaveLayer: (name) => areas("layer").onLeave(name),
      getTiledMap: () => ask("map"),
      setProperty: (layer, name, value) => tell("setProperty", layer, name, value),
      showLayer: (name) => tell("showLayer", name, true),
      hideLayer: (name) => tell("showLayer", name, false),
      setTiles: (tiles) => tell("setTiles", tiles),
      website: {
        create: (options) => {
          tell("placeWebsite", options);
          const now = { ...options };
          return new Proxy(now, {
            set: (own, name, value) => {
              own[name] = value;
              tell("placeWebsite", { ...own });
              return true;
            },
          });
        },
        delete: (name) => ask("removeWebsite", name),
      },
      // Ours: something on the map that only this player's game shows (src/client/marks.ts).
      mark: {
        put: (mark) => tell("putMark", mark),
        lift: (id) => tell("liftMark", id),
        // A Promise for { x, y }, or null. within: "room" lets them pick anywhere in the room.
        // Call cancel() on that Promise to cancel only this request.
        choose: chooseSpot,
      },
      // Ours too: an arrow beside the player to a spot ({ x, y } in map pixels), or null for none.
      pointTo: (at) => tell("pointTo", at),
      // The light and the weather here just now: { tint, lamps, weather } (src/client/game.ts).
      // With { isOutside: true }, out of doors in the town this room belongs to, whatever this room
      // is lit by. { hour: "day" | "dusk" | "night" } and { weather: "rain" } put those in place of
      // the town's own. That answer has the `hour` too, by the same three names. A house in a town that
      // names no place for its weather isn't told what staff hold: it gets the real hour, and clear.
      sky: (asked) => ask("sky", asked),
      // The colour of the light at each of these spots ([{ x, y }] in map pixels), as [red, green, blue]:
      // the daylight of this room, the weather in it, and its burning lamps. For a page that draws
      // figures over the map. The dark of a pitch dark room isn't in it.
      lightOn: (spots) => ask("lightOn", spots),
      // And one that leads to a place in town, round the houses and through the doors, until they are
      // there or press Stop. `now` is the id of that place, and `onChange` is told each time.
      lead: {
        to: (place) => tell("lead", place),
        now: () => ask("leadsTo"),
        onChange: stream("lead"),
      },
    },
    mapEditor: { area: areas("drawn") },
    ui: {
      actionBar: {
        addButton: ({ callback, ...button }) => {
          listeners.delete(`button:${button.id}`);
          call(`button:${button.id}`, callback);
          tell("addButton", button);
        },
        removeButton: (id) => tell("removeButton", id),
      },
      modal: {
        openModal: (options, onClose) => {
          listeners.delete("modal-closed");
          call("modal-closed", onClose);
          tell("openModal", options);
        },
        closeModal: () => tell("closeModal"),
      },
      banner: {
        openBanner: (banner) => tell("openBanner", banner),
        closeBanner: () => tell("closeBanner"),
      },
      website: {
        open: async (options) => page(await ask("openWebsite", options), options),
        getAll: async () => (await ask("websites")).map(({ id, ...options }) => page(id, options)),
      },
      displayActionMessage: ({ callback, ...prompt }) => {
        const id = `${++last}`;
        call(`prompt:${id}`, callback);
        tell("prompt", id, prompt);
        return { remove: () => ask("removePrompt", id) };
      },
      // This game's own: until it is removed, or this page goes, only this page's messages show.
      holdActionMessages: () => {
        const id = `${++last}`;
        holds.add(id);
        tell("holdPrompts", id);
        return {
          remove: () => {
            holds.delete(id);
            return ask("letPrompts", id);
          },
        };
      },
      onRemotePlayerClicked: {
        subscribe: (listener) =>
          on("clicked", (about) =>
            listener(
              Object.assign(about, {
                addAction: (label, act) => {
                  // Each press offers it afresh.
                  listeners.set(`action:${about.id}:${label}`, new Set([act]));
                  tell("addAction", about.id, label);
                },
                // This game's own: one row that opens a list. `act` is told which was pressed.
                addChoices: (label, title, choices, act) => {
                  listeners.set(`action:${about.id}:${label}`, new Set([act]));
                  tell("addChoices", about.id, label, title, choices);
                },
              }),
            ),
          ),
      },
    },
    nav: {
      goToRoom: (url) => ask("goToRoom", url),
      goToPage: (url) => ask("goToPage", url),
      openTab: (url) => ask("openTab", url),
      openCoWebSite: async (url, allowApi, _allow, percentWidth, _position, closable = true) => {
        const id = await ask("openSide", { url, allowApi, percentWidth, closable });
        return { id, close: () => ask("closeSide", id) };
      },
      closeCoWebSite: () => ask("closeSide"),
    },
    controls: {
      disablePlayerControls: () => tell("holdStill", true),
      restorePlayerControls: () => tell("holdStill", false),
      disableRightClick: () => tell("pressToWalk", false),
      restoreRightClick: () => tell("pressToWalk", true),
      // Not in this game yet, so there is nothing to turn off.
      disableMapEditor: () => {},
      restoreMapEditor: () => {},
    },
    camera: {
      set: (x, y, width, height, lock, smooth) =>
        tell("lookAt", { x, y, width, height, lock, smooth }),
      followPlayer: (smooth) => tell("lookAt", null, smooth),
      // This game's own: moves the view this far over the map, until the next of the two above.
      panBy: (dx, dy) => tell("panBy", dx, dy),
    },
    chat: {
      sendChatMessage: (message, options) => tell("chatMessage", message, options),
    },
  };
})();
