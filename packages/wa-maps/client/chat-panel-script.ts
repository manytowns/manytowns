/**
 * Emit the map-script fragment that opens the roleplay chat panel as an
 * page beside the game with the scripting API. The game loads
 * a room's `.js` map script inside a page that already has the `WA` global; this
 * fragment is IIFE-wrapped so it can be appended after another room script (e.g.
 * the module-lobby door script) without any top-level-name collision.
 *
 * The panel itself is served by the platform API at `<app>/chat/panel` and holds
 * the scripting API via allowApi=true, driving WA.event / WA.players /
 * WA.player.state (see packages/api/src/chat).
 *
 * The fragment also adds the buttons of the town's pages and of the game's own, the light
 * controls for staff, the game's pages in the corners, the NPCs a player can step into, who is
 * online and the player's disguises, how loud they speak, the prompt in a zone with work to do,
 * a room's locked doors, its stage, and the lights and panels anybody can touch. They belong
 * here rather than in the panel because this script lives as long as the room does, while the
 * panel can be closed and would take them with it.
 */

import { NO_GAME_ROOMS, type GameRooms } from "../src/game-rooms.ts";
import { LIGHT_KEEPER_TAG, LIGHT_SWITCHES_VARIABLE } from "../src/light/room-light.ts";
import { workZones } from "../src/plan/zones.ts";
import { VOICE_VARIABLE } from "../src/voice.ts";
import {
  STAGE_AREA,
  STAGE_CROWD_AREA,
  STAGE_LIMIT_MS,
  STAGE_LIVE_VARIABLE,
  STAGE_RULES_VARIABLE,
  STAGE_STEP_UP_MS,
} from "../src/stage.ts";

/**
 * @param panelUrl absolute `<app-origin>/chat/panel` URL, baked in at emit time.
 * @param room `lights`: the room has lights, and perhaps a clock, that staff can set.
 * `game`: what the game of this town adds.
 */
export function emitChatPanelScript(
  panelUrl: string,
  room: { lights?: boolean; game?: GameRooms } = {},
): string {
  const { zones, workPage, screens, whoIsOnline, corners, doors } = room.game ?? NO_GAME_ROOMS;
  if (!/^https?:\/\/.+\/chat\/panel$/.test(panelUrl)) {
    throw new Error(
      `emitChatPanelScript: expected an absolute .../chat/panel URL, got ${panelUrl}`,
    );
  }
  return `// Roleplay chat panel opener (generated) — do not edit by hand.
/* global WA */
(function () {
  const CHAT_PANEL_URL = ${JSON.stringify(panelUrl)};
  const CHAT_URL = ${JSON.stringify(panelUrl.replace(/\/panel$/, ""))};
  const SCREENS = ${JSON.stringify(screens)};
  const WHO_IS_ONLINE = ${JSON.stringify(whoIsOnline ?? null)};
  // Set by the build only for a room whose lights can be switched. The server
  // holds the settings and lets nobody without the tag change them.
  const LIGHT_TAG = ${JSON.stringify(room.lights ? LIGHT_KEEPER_TAG : null)};
  const LIGHT_SCREEN = {
    path: "light",
    title: "Time and lights",
    icon: "lamp.png",
    position: "left",
  };
  // [name of the area, what somebody there can do]
  const WORK_ZONES = ${JSON.stringify(workPage ? workZones(zones) : [])};
  const WORK_PAGE = ${JSON.stringify(workPage ?? null)};
  // The game's small pages, open in every room.
  const CORNERS = ${JSON.stringify(corners)};
  const DOOR_EXTRAS = ${JSON.stringify(doors ?? null)};
  const TABLE_POLL_MS = 20000;
  // The api takes the same names (routes/game-table.ts).
  const GAME_TABLES = ["game-table", "game-table-2", "game-table-3", "game-table-4"];
  const openScreen = (name, title, position = "center", ...onClosed) => {
    WA.ui.modal.openModal(
      { title, src: CHAT_URL + "/" + name, position, allow: null, allowApi: true },
      ...onClosed,
    );
  };
  // The game offers one thing at a time (rpgjs/src/client/offers.ts). A zone can fill a whole
  // shop, so anything else there comes before its work.
  const zonesHere = new Map();
  let zonePrompt;
  const offerZone = () => {
    if (zonePrompt) zonePrompt.remove();
    zonePrompt = undefined;
    const work = [...zonesHere.values()].pop();
    if (!work) return;
    zonePrompt = WA.ui.displayActionMessage({
      message: "Press SPACE or touch here to " + work,
      turn: "everywhere",
      callback: () => {
        zonePrompt = undefined;
        openScreen(WORK_PAGE.path, WORK_PAGE.title);
        offerZone();
      },
    });
  };
  /** Without anything to do it is a note, which a press leaves where it is. */
  const showPrompt = ({ message, area, callback }) =>
    WA.ui.displayActionMessage({
      message,
      ...(area ? { area } : {}),
      ...(callback ? { callback } : { isNote: true, callback: () => {} }),
    });
  const KNOCK_POLL_MS = 6000;
  const KNOCK_ASK_MS = 3000;
  const KNOCK_WAIT_MS = 120000;
  // Nobody stands at a door for two minutes without a word.
  const KNOCK_WORD_MS = 15000;
  const NO_WORD = "Nobody has come yet. Press SPACE or touch here to knock again, or wait";
  const askServer = async (path, body) => {
    const response = await fetch(CHAT_URL + path, {
      method: body ? "POST" : "GET",
      headers: {
        "x-room-token": WA.player.userRoomToken,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const { message } = await response.json().catch(() => ({}));
      throw Object.assign(new Error(path + ": " + response.status), { said: message });
    }
    return response.json();
  };
  const askDoors = (path, body) => askServer("/doors" + path, body);
  // A door's noise is heard by whoever is near it, over the walls and doors between
  // (rpgjs/src/client/scripts.ts). Everybody plays it for themselves,
  // and only for a door they know, so a made-up message makes no new noise.
  const NOISE = "manytowns-door-noise";
  const NOISE_AGAIN_MS = 700;
  const doorSounds = new Map();
  const lastNoises = new Map();
  // What a room built by our map tools calls its own door.
  const WAY_OUT = "door-out";
  const SHUTS_BEHIND_MS = 1200;
  const playNoise = (area, noise, sound = doorSounds.get(area)) => {
    if (!sound || Date.now() - (lastNoises.get(area) ?? 0) < NOISE_AGAIN_MS) return;
    lastNoises.set(area, Date.now());
    WA.room.setProperty("manytowns-sounds", "noise", JSON.stringify({ area, sound, noise }));
  };
  const makeNoise = (area, noise) => {
    playNoise(area, noise);
    WA.event.broadcast(NOISE, { area, noise }).catch((error) => {
      console.error("Doors: could not make a noise", error);
    });
  };
  // What a game lets people do to a lock has a page of its own over the game. It is told at
  // which door the player stands, and tells when that door is open to them.
  const DOOR_AT = "manytowns-door-at";
  const DOOR_WORK = "manytowns-door-work";
  let doorHere = null;
  let doorLooks = 0;
  let onDoorWork = () => {};
  // Counted, so that the page looks each time, also when nothing else is new.
  const tellPage = async () => {
    try {
      await WA.player.state.saveVariable(
        DOOR_AT,
        { area: doorHere?.area ?? null, tried: Boolean(doorHere?.tried), look: ++doorLooks },
        { public: false, persist: false, scope: "room" },
      );
    } catch (error) {
      console.error("Doors: could not tell the page", error);
    }
  };
  const standAt = (area, tried, onWork) => {
    doorHere = { area, tried };
    onDoorWork = onWork;
    tellPage();
  };
  const walkOff = (area) => {
    if (doorHere?.area !== area) return;
    doorHere = null;
    onDoorWork = () => {};
    tellPage();
  };
  const openDoorPage = async () => {
    const isTouch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    await WA.ui.website.open({
      url: CHAT_URL + "/" + DOOR_EXTRAS.workPage,
      visible: false,
      allowApi: true,
      position: { vertical: "bottom", horizontal: "middle" },
      size: { width: "440px", height: "66px" },
      // Over the line at the foot that says what SPACE does; on a phone, over the stick too.
      margin: { bottom: isTouch ? "190px" : "110px" },
    });
    WA.player.state.onVariableChange(DOOR_WORK).subscribe((work) => {
      if (work && doorHere && work.area === doorHere.area) onDoorWork(work);
    });
  };
  const watchDoor = (area) => {
    let prompt;
    // Counts arrivals at the door, so nothing is said to somebody who has walked off.
    let visit = 0;
    // Counts knocks and what ends one, so an older knock says nothing any more.
    let knocks = 0;
    let isAjar = false;
    const say = (message, callback) => {
      // The next one first, so nothing else is offered in between.
      const before = prompt;
      prompt = message ? showPrompt({ message, area: area, callback }) : undefined;
      if (before) before.remove();
    };
    // The server decides, and only a door that opens says where it leads.
    const ask = async (path, more = {}) => {
      try {
        return await askDoors(path, { area, ...more });
      } catch (error) {
        console.error("Doors: " + path + " failed", error);
        return { state: "unsure" };
      }
    };
    const sayAjar = (here, { gave, isTrapped }) => {
      knocks += 1;
      isAjar = true;
      say(
        isTrapped
          ? "It's open, and trapped. Press SPACE or touch here to go in anyway"
          : (gave ? "The lock gives. " : "It's open. ") + "Press SPACE or touch here to go in",
        () => tryDoor(here, true),
      );
    };
    const tryDoor = async (here, go = false) => {
      const { state, url, papers, trapped, sprung } = await ask("/try", { go });
      if (here !== visit) return sprung && tellPage();
      if (state === "ajar") {
        if (sprung) makeNoise(area, "rattle");
        standAt(area, true, (work) => onWork(here, work));
        return sayAjar(here, { isTrapped: trapped });
      }
      if (state === "open") {
        makeNoise(area, "open");
        return WA.nav.goToRoom(url);
      }
      if (state === "locked") {
        makeNoise(area, "rattle");
        isAjar = false;
        standAt(area, true, (work) => onWork(here, work));
        if (papers && DOOR_EXTRAS) {
          const { path, title } = DOOR_EXTRAS.otherWay;
          openScreen(path + "#door=" + encodeURIComponent(area), title, "left");
        }
        return say("It's locked. Press SPACE or touch here to knock", () => knock(here));
      }
      say("We couldn't check your character. Press SPACE or touch here to try again", () =>
        tryDoor(here),
      );
    };
    const knock = async (here) => {
      const mine = ++knocks;
      const isOver = () => here !== visit || mine !== knocks;
      const again = () => knock(here);
      const { state } = await ask("/knock");
      if (isOver()) return;
      if (state !== "unsure") makeNoise(area, "knock");
      if (state === "unsure") {
        return say("That didn't go through. Press SPACE or touch here to knock again", again);
      }
      say("You knock, and wait.");
      for (let waited = 0; waited < KNOCK_WAIT_MS; waited += KNOCK_ASK_MS) {
        await new Promise((resolve) => setTimeout(resolve, KNOCK_ASK_MS));
        if (isOver()) return;
        if (waited + KNOCK_ASK_MS === KNOCK_WORD_MS) say(NO_WORD, again);
        const answer = await ask("/wait");
        if (isOver()) return;
        if (answer.state === "open") {
          makeNoise(area, "open");
          return WA.nav.goToRoom(answer.url);
        }
      }
      say("Nobody comes to the door. Press SPACE or touch here to knock again", again);
    };
    // A lock gave, somebody locked it again, or a trap was found or is gone.
    const onWork = (here, work) => {
      if (here !== visit || !doorHere.tried) return;
      if (work.isOpen) return sayAjar(here, work);
      if (isAjar) enter();
    };
    const enter = () => {
      const here = ++visit;
      isAjar = false;
      standAt(area, false, (work) => onWork(here, work));
      say("Press SPACE or touch here to try the door", () => tryDoor(here));
    };
    const leave = () => {
      visit += 1;
      walkOff(area);
      say();
    };
    // An area drawn in the map file, or by staff in the map editor.
    for (const areas of [WA.room.area, WA.mapEditor.area]) {
      areas.onEnter(area).subscribe(enter);
      // The kind of area this door isn't reports "outside" once at the start: not a move.
      areas.onLeave(area).subscribe((event) => {
        if (event?.reason !== "initial") leave();
      });
    }
  };
  // Doors inside this map. The server says which stand open; the game client shuts
  // the doorways and darkens the rooms behind them, and marks where to stand
  // (rpgjs/src/client).
  const INDOOR_LAYER = "manytowns-indoor-doors";
  const DOORS_CHANGED = "manytowns-doors";
  const INDOOR_POLL_MS = 30000;
  const indoorDoors = new Map();
  let lookAgain = async () => {};
  // The others look for themselves, so a made-up message opens nothing.
  const tellRoom = () => {
    WA.event.broadcast(DOORS_CHANGED, null).catch((error) => {
      console.error("Doors: could not tell the room", error);
    });
    return lookAgain();
  };
  const watchIndoorDoor = (door) => {
    const { id, area } = door;
    const watched = { door, inRoom: false };
    // Which side the player stands at, and a count of the times that changed.
    let side;
    let visit = 0;
    let prompt;
    const say = (message, callback) => {
      // The next one first, so nothing else is offered in between.
      const before = prompt;
      prompt = message ? showPrompt({ message, area: "manytowns-door:" + id + ":" + side, callback }) : undefined;
      if (before) before.remove();
    };
    const ask = async (path, more = {}) => {
      try {
        return await askDoors(path, { area, inside: side === "inside", ...more });
      } catch (error) {
        console.error("Doors: " + path + " failed", error);
        return { state: "unsure" };
      }
    };
    let isAjar = false;
    // Counts knocks and what ends one, so an older knock says nothing any more.
    let knocks = 0;
    const sayAjar = ({ gave, isTrapped }) => {
      knocks += 1;
      isAjar = true;
      say(
        isTrapped
          ? "It's not locked, and trapped. Press SPACE or touch here to open it anyway"
          : (gave ? "The lock gives. " : "It's not locked. ") +
              "Press SPACE or touch here to open the door",
        () => tryDoor(true),
      );
    };
    // A lock gave, somebody locked it again, or a trap was found or is gone.
    const onWork = (work) => {
      if (!doorHere.tried || watched.door.open) return;
      if (work.isOpen) return sayAjar(work);
      if (isAjar) greet();
    };
    const greet = () => {
      visit += 1;
      isAjar = false;
      if (!side) {
        walkOff(area);
        return say();
      }
      standAt(area, false, onWork);
      if (watched.door.open) return say("Press SPACE or touch here to shut the door", shut);
      const free = side === "inside" && watched.door.freeInside;
      say("Press SPACE or touch here to " + (free ? "open" : "try") + " the door", () => tryDoor());
    };
    const shut = async () => {
      const here = visit;
      const { state } = await ask("/shut");
      if (state !== "unsure") return tellRoom();
      if (here === visit) say("It won't shut. Press SPACE or touch here to try again", shut);
    };
    const tryDoor = async (go = false) => {
      const here = visit;
      const { state, trapped, sprung } = await ask("/try", { go });
      if (sprung) tellPage();
      if (state === "open") return tellRoom();
      if (here !== visit) return;
      if (state === "ajar") {
        standAt(area, true, onWork);
        return sayAjar({ isTrapped: trapped });
      }
      if (state === "locked") {
        makeNoise(area, "rattle");
        standAt(area, true, onWork);
        return say("It's locked. Press SPACE or touch here to knock, or stand still to listen", knock);
      }
      say("We couldn't check your character. Press SPACE or touch here to try again", () =>
        tryDoor(),
      );
    };
    const knock = async () => {
      const here = visit;
      const mine = ++knocks;
      const isOver = () => here !== visit || mine !== knocks;
      const { state } = await ask("/knock");
      if (state !== "unsure") {
        makeNoise(area, "knock");
        tellRoom();
      }
      if (isOver()) return;
      if (state === "unsure") {
        return say("That didn't go through. Press SPACE or touch here to knock again", knock);
      }
      say("You knock, and wait.");
      await new Promise((resolve) => setTimeout(resolve, KNOCK_WORD_MS));
      if (isOver()) return;
      say(NO_WORD, knock);
      await new Promise((resolve) => setTimeout(resolve, KNOCK_WAIT_MS - KNOCK_WORD_MS));
      if (isOver()) return;
      say("Nobody comes to the door. Press SPACE or touch here to knock again", knock);
    };
    const on = (place, enter, leave) => {
      const name = "manytowns-door:" + id + ":" + place;
      WA.room.area.onEnter(name).subscribe(enter);
      WA.room.area.onLeave(name).subscribe(leave);
    };
    for (const place of ["inside", "outside"]) {
      on(
        place,
        () => {
          side = place;
          greet();
        },
        () => {
          if (side !== place) return;
          side = undefined;
          greet();
        },
      );
    }
    on(
      "room",
      () => (watched.inRoom = true),
      () => (watched.inRoom = false),
    );
    watched.update = (now) => {
      const changed = now.open !== watched.door.open;
      watched.door = now;
      if (changed) greet();
    };
    return watched;
  };
  const setIndoorDoors = (doors) => {
    WA.room.setProperty(
      INDOOR_LAYER,
      "doors",
      JSON.stringify(doors.map(({ id, area, open, sound }) => ({ id, area, open, sound }))),
    );
    for (const door of doors) {
      doorSounds.set(door.area, door.sound);
      const watched = indoorDoors.get(door.id);
      if (watched) watched.update(door);
      else indoorDoors.set(door.id, watchIndoorDoor(door));
    }
  };
  // Behind a locked door, somebody may knock. At a door inside this map, only the
  // people in the room behind it hear.
  const hears = ({ behind }) => {
    if (!behind) return true;
    const watched = indoorDoors.get(behind);
    return Boolean(watched && watched.inRoom && watched.door.freeInside);
  };
  const showKnocks = (shown, knocks) => {
    for (const [id, prompt] of shown) {
      if (knocks.some((knock) => knock.id === id)) continue;
      if (prompt) prompt.remove();
      shown.delete(id);
    }
    for (const { id, who, door, behind, sound } of knocks) {
      if (shown.has(id)) continue;
      // Whoever knocks on a door inside this map is heard from there already.
      if (!behind) playNoise(WAY_OUT, "knock", sound);
      const prompt = showPrompt({
        message: who + " is knocking (" + door + "). Press SPACE or touch here to let them in",
        callback: () => {
          shown.set(id, undefined);
          askDoors("/answer", { knock: id })
            .then(({ sprung }) => {
              if (sprung) tellPage();
              if (indoorDoors.size > 0) return tellRoom();
            })
            .catch((error) => {
              // Ask again on the next look.
              shown.delete(id);
              console.error("Doors: answer failed", error);
            });
        },
      });
      shown.set(id, prompt);
    }
  };
  // A key is handed over in person, wherever the two of them meet: press somebody to give them
  // one to a door of your own. Their game is told which door, and asks the server about it.
  const KEY_GIVEN = "manytowns-key";
  const NOTE_MS = 6000;
  let keyNote;
  const noteKey = (message) => {
    if (keyNote) keyNote.remove();
    const note = (keyNote = showPrompt({ message }));
    setTimeout(() => note === keyNote && note.remove(), NOTE_MS);
  };
  const giveKey = async (player, { id, name }) => {
    try {
      await askDoors("/give", { door: id, target: player.name, uuid: player.userUuid });
      noteKey(player.name + " has a key to " + name + " now.");
      await player.sendEvent(KEY_GIVEN, id);
    } catch (error) {
      console.error("Keys: could not give one", error);
      noteKey(error.said || "That didn't go through. Try again.");
    }
  };
  const startKeys = () => {
    WA.ui.onRemotePlayerClicked.subscribe(async (player) => {
      try {
        const { doors, here } = await askDoors("/keys.json");
        if (!here.includes(player.name)) return;
        const mine = doors.filter((door) => door.owner && !door.keys.includes(player.name));
        // One row in the menu however many doors there are. A game that can't open
        // a list leaves it to the bag's Keys.
        if (mine.length === 1) {
          player.addAction("Give a key to " + mine[0].name, () => giveKey(player, mine[0]));
        } else if (mine.length > 1 && player.addChoices) {
          const names = mine.map(({ name }) => name);
          const title = "Give " + player.name + " a key to";
          player.addChoices("Give a key", title, names, (at) => giveKey(player, mine[at]));
        }
      } catch (error) {
        console.error("Keys: could not look", error);
      }
    });
    WA.event.on(KEY_GIVEN).subscribe(async ({ data }) => {
      try {
        const door = (await askDoors("/keys.json")).doors.find(({ id }) => id === data);
        if (door && !door.owner) noteKey("You have a key to " + door.name + " now.");
      } catch (error) {
        console.error("Keys: could not look", error);
      }
    });
  };
  const startDoors = async () => {
    const shown = new Map();
    let shutting;
    const show = ({ indoor = [], knocks }) => {
      if (indoor.length > 0 || indoorDoors.size > 0) setIndoorDoors(indoor);
      showKnocks(shown, knocks.filter(hears));
      // Doors that shut by themselves: look when the next one does.
      clearTimeout(shutting);
      const next = Math.min(...indoor.map(({ shutsIn }) => shutsIn ?? Infinity));
      if (next < Infinity) shutting = setTimeout(() => lookAgain(), Math.max(next, 0) + 250);
    };
    const first = await askDoors(".json");
    for (const area of first.areas) {
      doorSounds.set(area, first.sounds?.[area]);
      watchDoor(area);
    }
    WA.event.on(NOISE).subscribe(({ data, senderId }) => {
      if (senderId === WA.player.playerId || !data) return;
      playNoise(data.area, data.noise);
      // A door to another room shuts behind whoever went in.
      if (data.noise === "open") setTimeout(() => playNoise(data.area, "shut"), SHUTS_BEHIND_MS);
    });
    show(first);
    const indoors = first.indoor?.length > 0;
    if (DOOR_EXTRAS && (first.areas.length > 0 || indoors || first.inside)) {
      openDoorPage().catch((error) => console.error("Locks: unavailable", error));
    }
    if (!first.inside && !indoors) return;
    // One look at a time; news that comes meanwhile asks for one more.
    let looking = false;
    let stale = false;
    lookAgain = async () => {
      stale = true;
      if (looking) return;
      looking = true;
      try {
        while (stale) {
          stale = false;
          show(await askDoors(".json"));
        }
      } catch (error) {
        console.error("Doors: could not look", error);
      } finally {
        looking = false;
      }
    };
    if (indoors) WA.event.on(DOORS_CHANGED).subscribe(() => lookAgain());
    setInterval(() => lookAgain(), first.inside ? KNOCK_POLL_MS : INDOOR_POLL_MS);
  };
  // Lights and panels that anybody in the room can touch. The server keeps how they
  // stand and says what came of a touch; everybody then looks for themselves.
  const TOUCHED = "manytowns-touched";
  const LIGHT_SWITCHES = ${JSON.stringify(LIGHT_SWITCHES_VARIABLE)};
  const PRESS = "Press SPACE or touch here to ";
  const showLights = async (lights) => {
    const saved = WA.state.loadVariable(LIGHT_SWITCHES);
    const switches = saved && typeof saved === "object" ? { ...saved } : {};
    let changed = false;
    for (const { light, lit } of lights) {
      const position = lit ? "on" : "off";
      if ((switches[light] ?? "on") === position) continue;
      switches[light] = position;
      changed = true;
    }
    if (changed) await WA.state.saveVariable(LIGHT_SWITCHES, switches);
  };
  // Take a piece of wall out of the picture, and put it back. It stays solid.
  const openWall = async ({ x, y, w, h }) => {
    const map = await WA.room.getTiledMap();
    const before = [];
    const read = (layers, path) => {
      for (const layer of layers) {
        const name = path + layer.name;
        if (layer.layers) read(layer.layers, name + "/");
        if (layer.type !== "tilelayer" || layer.name === "collisions") continue;
        for (let row = y; row < y + h; row++) {
          for (let column = x; column < x + w; column++) {
            const tile = layer.data[row * layer.width + column];
            if (tile) before.push({ x: column, y: row, tile, layer: name });
          }
        }
      }
    };
    read(map.layers, "");
    WA.room.setTiles(before.map((cell) => ({ ...cell, tile: null })));
    return () => WA.room.setTiles(before);
  };
  const startTouching = async () => {
    const first = await askServer("/touch.json");
    if (first.lights.length + first.panels.length === 0) return;
    let room = { ...first, open: undefined };
    let here;
    // Counts moves and changes, so an answer that comes late says nothing.
    let visit = 0;
    let prompt;
    let shutWall;
    let shutting;
    const say = (message, callback) => {
      // The next one first, so nothing else is offered in between.
      const before = prompt;
      prompt = message ? showPrompt({ message, area: here, callback }) : undefined;
      if (before) before.remove();
    };
    const lightHere = () => room.lights.find(({ area }) => area === here);
    const isWay = () => Boolean(here && room.open && room.open.area === here);
    const greet = () => {
      visit += 1;
      const light = lightHere();
      if (light) return say(PRESS + (light.lit ? "put out the flame" : "light it again"), touch);
      if (isWay()) return say("There is a way through here. " + PRESS + "take it", touch);
      say(here && PRESS + "look closer", touch);
    };
    const show = async (next) => {
      const lit = lightHere()?.lit;
      const way = isWay();
      const wasOpen = Boolean(room.open);
      room = next;
      clearTimeout(shutting);
      if (room.open) shutting = setTimeout(() => look(), Math.max(room.open.shutsIn ?? 0, 0) + 250);
      if (room.open && !wasOpen) shutWall = await openWall(room.open.opening);
      if (!room.open && shutWall) shutWall = shutWall();
      if (lightHere()?.lit !== lit || isWay() !== way) greet();
    };
    // One look at a time, in the order they were asked for.
    let looks = show(first);
    const look = () => {
      looks = looks
        .then(() => askServer("/touch.json"))
        .then(show)
        .catch((error) => console.error("Touch: could not look", error));
      return looks;
    };
    const touch = async () => {
      const now = visit;
      const light = lightHere();
      let answer;
      try {
        answer = await askServer("/touch", { area: here });
      } catch (error) {
        console.error("Touch: failed", error);
        if (now === visit) say("Nothing comes of it. " + PRESS + "try again", touch);
        return;
      }
      if (answer.url) return WA.nav.goToRoom(answer.url);
      WA.event.broadcast(TOUCHED, null).catch((error) => {
        console.error("Touch: could not tell the room", error);
      });
      await look();
      if (light) await showLights(room.lights);
      else if (now === visit) say(room.panelText + " " + PRESS + "look again", touch);
    };
    for (const area of [...room.lights.map((light) => light.area), ...room.panels]) {
      for (const areas of [WA.room.area, WA.mapEditor.area]) {
        areas.onEnter(area).subscribe(() => {
          here = area;
          greet();
        });
        areas.onLeave(area).subscribe((event) => {
          if (event?.reason === "initial" || here !== area) return;
          here = undefined;
          greet();
        });
      }
    }
    WA.event.on(TOUCHED).subscribe(look);
    await looks;
    await showLights(room.lights);
  };
  // Whoever stands on a stage is heard by everybody around it (src/stage.ts). This says
  // so to the room, and to them: up there a private word is not private.
  const startStage = () => {
    const RULES = ${JSON.stringify(STAGE_RULES_VARIABLE)};
    const LIVE = ${JSON.stringify(STAGE_LIVE_VARIABLE)};
    if (!WA.state.hasVariable(RULES) || !WA.state.hasVariable(LIVE)) return;
    const me = WA.player.uuid;
    const isStaff = WA.player.tags.includes(${JSON.stringify(LIGHT_KEEPER_TAG)});
    let isUp = false;
    // They have been up there long enough to mean it.
    let isSettled = false;
    let settling;
    let shown;
    const read = (name) => {
      const value = WA.state.loadVariable(name);
      return value && typeof value === "object" ? value : {};
    };
    const maySpeak = () => {
      const { at, called } = read(RULES);
      if (!called || Date.now() - at >= ${STAGE_LIMIT_MS}) return true;
      return called.some(({ uuid }) => uuid === me);
    };
    const show = () => {
      let text;
      if (isUp && !maySpeak()) {
        text = "Staff are choosing who speaks. Your voice doesn't carry from here right now.";
      } else if (isSettled) {
        text = "You're on stage. If your mic is on, everybody around it hears you. They see what you say in chat too.";
      } else if (isUp) {
        text = "You're stepping up. In a moment everybody around the stage hears you.";
      }
      if (text === shown) return;
      shown = text;
      if (!text) return WA.ui.banner.closeBanner();
      WA.ui.banner.openBanner({
        id: "manytowns-stage",
        text,
        bgColor: "var(--accent)",
        textColor: "var(--on-accent)",
        closable: true,
      });
    };
    // Two people stepping up at once overwrite each other, so this runs on every change.
    const update = () => {
      const live = { ...read(LIVE) };
      const id = isSettled ? WA.player.playerId : undefined;
      if (live[me] !== id) {
        if (isSettled) live[me] = id;
        else delete live[me];
        WA.state
          .saveVariable(LIVE, live)
          .catch((error) => console.error("Stage: could not tell the room", error));
      }
      show();
    };
    const stepUp = () => {
      isUp = true;
      clearTimeout(settling);
      settling = setTimeout(() => {
        isSettled = true;
        update();
      }, ${STAGE_STEP_UP_MS});
      show();
    };
    const stepDown = () => {
      isUp = isSettled = false;
      clearTimeout(settling);
      update();
    };
    const near = new Set();
    const offerScreen = (area, isNear) => {
      const had = near.size > 0;
      if (isNear) near.add(area);
      else near.delete(area);
      if (!isStaff || had === near.size > 0) return;
      if (had) return WA.ui.actionBar.removeButton("manytowns-stage");
      WA.ui.actionBar.addButton({
        id: "manytowns-stage",
        imageSrc: CHAT_URL + "/stage/stage.png",
        toolTip: "The stage",
        callback: () => openScreen("stage", "The stage", "left"),
      });
    };
    const STAGE = ${JSON.stringify(STAGE_AREA)};
    for (const area of [STAGE, ${JSON.stringify(STAGE_CROWD_AREA)}]) {
      for (const [kind, areas] of Object.entries({ map: WA.room.area, drawn: WA.mapEditor.area })) {
        areas.onEnter(area).subscribe(() => {
          offerScreen(kind + area, true);
          if (area === STAGE) stepUp();
        });
        areas.onLeave(area).subscribe((event) => {
          if (event?.reason === "initial") return;
          offerScreen(kind + area, false);
          if (area === STAGE) stepDown();
        });
      }
    }
    // The game keeps the last room's buttons when somebody changes rooms.
    if (near.size === 0) WA.ui.actionBar.removeButton("manytowns-stage");
    for (const name of [RULES, LIVE]) WA.state.onVariableChange(name).subscribe(update);
    // A limit runs out without a word.
    setInterval(show, 60000);
    update();
  };
  // Who this player is playing. The server ends a play, and lets staff give one, at any
  // time; the game shows it by loading again. Saying "still here" is also what keeps an
  // NPC taken: one whose player has gone quiet is free for somebody else.
  const NPC_CHANGED = "manytowns-npc";
  const NPC_STATE = "manytownsNpc";
  const NPC_HERE_MS = 30000;
  const NPC_AGAIN_MS = 3000;
  // The disguise a player wears works the same way: "face" is the one this page loaded
  // with, and the server says when it should be another. The chat panel shows the rest.
  const FACE_STATE = "manytownsFace";
  const startNpcs = async (staff) => {
    let shown;
    let face;
    let asking;
    let askPrompt;
    let hasDisguises = false;
    if (WHO_IS_ONLINE) {
      const { path, title, icon } = WHO_IS_ONLINE;
      WA.ui.actionBar.addButton({
        id: "manytowns-people",
        imageSrc: CHAT_URL + "/" + icon,
        toolTip: title,
        callback: () => openScreen(path, title, "left"),
      });
    }
    const showDisguises = (wanted) => {
      if (wanted === hasDisguises) return;
      hasDisguises = wanted;
      if (!wanted) return WA.ui.actionBar.removeButton("manytowns-disguise");
      WA.ui.actionBar.addButton({
        id: "manytowns-disguise",
        imageSrc: CHAT_URL + "/disguise/disguise.png",
        toolTip: "Your disguises",
        callback: () => openScreen("disguise#mine", "Your disguises", "left"),
      });
    };
    // Somebody wants an answer: one prompt for each question.
    const showAsk = (ask) => {
      if (asking === ask?.id) return;
      asking = ask?.id;
      if (askPrompt) askPrompt.remove();
      askPrompt =
        ask &&
        showPrompt({
          message: ask.line + " Press SPACE or touch here to answer",
          callback: () => {
            askPrompt = undefined;
            openScreen("disguise#ask", "Somebody asks", "left");
          },
        });
    };
    let npcTip;
    const showButton = (wanted, deaths = 0) => {
      const tip = wanted ? "Play an NPC" + (deaths ? ". A death to answer" : "") : undefined;
      if (tip === npcTip) return;
      if (npcTip) WA.ui.actionBar.removeButton("manytowns-npc");
      npcTip = tip;
      if (!tip) return;
      WA.ui.actionBar.addButton({
        id: "manytowns-npc",
        imageSrc: CHAT_URL + (deaths ? "/npc/mask-dot.png" : "/npc/mask.png"),
        toolTip: tip,
        callback: () => openScreen("npc", "Play an NPC", "left"),
      });
    };
    showButton(staff);
    const look = async () => {
      const here = await askServer("/npc/here", {
        ...(shown === undefined ? {} : { shown, face }),
        at: await WA.player.getPosition(),
      });
      if (here.go) return WA.nav.goToPage(new URL(here.go, CHAT_URL).href);
      const isFirst = shown === undefined;
      shown = here.playing ? here.playing.id : null;
      face = here.face.id;
      showDisguises(here.face.canDisguise || Boolean(here.face.wearing));
      showAsk(here.face.ask);
      await WA.player.state.saveVariable(FACE_STATE, here.face, {
        public: false,
        persist: false,
        scope: "room",
      });
      showButton(staff || here.isStaff || here.assigned.length > 0, here.deaths);
      // The chat panel reads this for its strip.
      await WA.player.state.saveVariable(NPC_STATE, here, {
        public: false,
        persist: false,
        scope: "room",
      });
      if (isFirst && here.arrive) await WA.player.teleport(here.arrive.x, here.arrive.y);
      // Whoever muted this player learns the new name to mute.
      if (isFirst && here.arrive) WA.event.broadcast(NPC_CHANGED, null).catch(() => {});
    };
    // One look at a time, and no more than one every few seconds however many are asked
    // for: any client can send the event.
    let looks = Promise.resolve();
    let waiting = false;
    const lookSoon = (wait) => {
      if (waiting) return;
      waiting = true;
      setTimeout(() => {
        waiting = false;
        looks = looks.then(look).catch((error) => console.error("NPCs: could not look", error));
      }, wait);
    };
    WA.event.on(NPC_CHANGED).subscribe(() => lookSoon(NPC_AGAIN_MS));
    setInterval(() => lookSoon(0), NPC_HERE_MS);
    lookSoon(0);
  };
  // How loud this player speaks. Everybody else's game reads it and makes their voice carry
  // that far (rpgjs/src/shared/spatial-audio.ts).
  const VOICE = ${JSON.stringify(VOICE_VARIABLE)};
  const VOICES = [
    ["normal", "You speak normally. Press to whisper"],
    ["whisper", "You whisper: only people right beside you hear. Press to shout"],
    ["shout", "You shout for a moment: people far off hear. Press to speak normally"],
  ];
  // Long enough to press on past a shout without shouting.
  const VOICE_SETTLES_MS = 600;
  const SHOUT_MS = 15000;
  const startVoice = () => {
    let at = 0;
    let settling;
    let ending;
    const show = () => {
      const [level, toolTip] = VOICES[at];
      WA.ui.actionBar.addButton({
        id: "manytowns-voice",
        imageSrc: CHAT_URL + "/voice/" + level + ".png",
        toolTip,
        callback: () => set((at + 1) % VOICES.length),
      });
    };
    const tell = () =>
      WA.player.state
        .saveVariable(VOICE, VOICES[at][0], { public: true, persist: false, scope: "room" })
        .catch((error) => console.error("Voice: could not tell the room", error));
    const set = (next) => {
      at = next;
      show();
      clearTimeout(settling);
      clearTimeout(ending);
      settling = setTimeout(tell, VOICE_SETTLES_MS);
      // Nobody means to shout all evening.
      if (VOICES[at][0] === "shout") ending = setTimeout(() => set(0), SHOUT_MS);
    };
    show();
  };
  // Each page decides itself when to show and how big to be. Changing rooms takes it away, so
  // every room opens it, and it can't be moved later: it has to open where it stays.
  const openCorner = async ({ path, place, onTouch }) => {
    const isTouch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    return WA.ui.website.open({
      url: CHAT_URL + "/" + path,
      visible: false,
      allowApi: true,
      ...place,
      ...(isTouch ? onTouch : {}),
    });
  };
  let chatPanelOpened = false;
  WA.onInit()
    .then(async () => {
      if (chatPanelOpened) return;
      chatPanelOpened = true;
      try {
        // The tag only decides who sees a button; the api checks for staff itself.
        const tags = WA.player?.tags ?? [];
        const staff = tags.includes("admin") || tags.includes("editor");
        const screens = SCREENS.filter(({ isForStaff }) => staff || !isForStaff);
        // In the RPG-JS version any room can be made pitch dark, also one without lamps.
        const canDarken = !!WA.state?.hasVariable?.("pitchDark");
        if ((LIGHT_TAG || canDarken) && tags.includes("lightkeeper")) screens.push(LIGHT_SCREEN);
        for (const { path, title, icon, position } of screens) {
          WA.ui.actionBar.addButton({
            id: "manytowns-" + path,
            imageSrc: CHAT_URL + "/" + path + "/" + icon,
            toolTip: title,
            callback: () => openScreen(path, title, position),
          });
        }
      } catch (error) {
        console.error("Screens: button failed", error);
      }
      for (const corner of CORNERS) {
        openCorner(corner).catch((error) => console.error(corner.path + ": unavailable", error));
      }
      const isStaffTag = (tag) => tag === "admin" || tag === "editor";
      startNpcs((WA.player?.tags ?? []).some(isStaffTag)).catch((error) =>
        console.error("NPCs: unavailable", error),
      );
      // The zones a game sets aside for work.
      try {
        for (const [name, work] of WORK_ZONES) {
          for (const areas of [WA.room.area, WA.mapEditor.area]) {
            areas.onEnter(name).subscribe(() => {
              zonesHere.set(name, work);
              offerZone();
            });
            areas.onLeave(name).subscribe((event) => {
              if (event?.reason === "initial") return;
              zonesHere.delete(name);
              offerZone();
            });
          }
        }
      } catch (error) {
        console.error("Zones: area failed", error);
      }
      // Game tables open the same way: draw an area by one of these names round a table.
      try {
        let prompt;
        let at;
        let said;
        const offer = (area, says) => {
          const before = prompt;
          said = says;
          prompt = showPrompt({
            message: "Press SPACE or touch here to " + says,
            area,
            // A press uses the message up. Whoever closes the table still stands at it.
            callback: () => {
              offer(area, says);
              openScreen("game-table?area=" + area, "Game table", "center", () => {
                if (at === area) lookWho(area);
              });
            },
          });
          if (before) before.remove();
        };
        // Whoever walks past reads who plays there, and what.
        const lookWho = async (area) => {
          try {
            const { says } = await askServer("/game-table/peek.json?area=" + area);
            if (says && at === area && says !== said) offer(area, says);
          } catch (error) {
            console.error("Game tables: could not see who plays", error);
          }
        };
        // Somebody who stays there sees when another game starts.
        setInterval(() => {
          if (at) lookWho(at);
        }, TABLE_POLL_MS);
        for (const area of GAME_TABLES) {
          for (const areas of [WA.room.area, WA.mapEditor.area]) {
            areas.onEnter(area).subscribe(() => {
              at = area;
              offer(area, "sit at the game table");
              lookWho(area);
            });
            areas.onLeave(area).subscribe((event) => {
              if (event?.reason === "initial") return;
              if (prompt) prompt.remove();
              prompt = undefined;
              at = undefined;
            });
          }
        }
      } catch (error) {
        console.error("Game tables: area failed", error);
      }
      // Not awaited: the chat panel should not wait for the doors.
      startDoors().catch((error) => console.error("Doors: unavailable", error));
      try {
        startKeys();
      } catch (error) {
        console.error("Keys: unavailable", error);
      }
      try {
        startVoice();
      } catch (error) {
        console.error("Voice: unavailable", error);
      }
      try {
        startStage();
      } catch (error) {
        console.error("Stage: unavailable", error);
      }
      startTouching().catch((error) => console.error("Touch: unavailable", error));
      // allowApi=true → the panel iframe holds the game scripting API.
      // widthPercent 30, closable so players can dismiss + reopen the comms panel.
      try {
        await WA.nav.openCoWebSite(CHAT_PANEL_URL, true, undefined, 30, undefined, true);
      } catch (error) {
        console.error("Chat panel: openCoWebSite failed", error);
      }
    })
    .catch((error) => console.error("Chat panel: init failed", error));
})();
`;
}
