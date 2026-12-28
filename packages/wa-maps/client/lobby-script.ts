import type { LobbyDoor } from "../src/rooms/module-lobby.ts";

/**
 * Emit the module lobby's own script: the names over the doors, the boards on the
 * spare ones, and what a door says to whoever stands at it. Plain self-contained
 * JS, like the other room scripts.
 *
 * The map only knows where the doors are. What is behind them comes from the
 * schedule: the hosted-game script asks the server and hands the answer to
 * `manytownsLobby.show`, so it changes while people stand here. None of this keeps
 * anybody out; the server checks again when a room is entered.
 */
export function emitLobbyScript(doors: readonly LobbyDoor[]): string {
  return `// Module lobby doors (generated) — do not edit by hand.
/* global WA */
(function () {
  const DOORS = ${JSON.stringify(doors, null, 2)};
  const SIGN_WIDTH = 92;
  const SIGN_HEIGHT = 48;
  const GATHER_MS = 15 * 60000;
  const PRESS = "Press SPACE or touch here to ";
  let behind = new Map();
  let open = 0;
  let signs;
  let here;
  let said;
  let prompt;
  const clock = (time) => {
    const at = new Date(time);
    const today = at.toDateString() === new Date().toDateString();
    return at.toLocaleString([], {
      ...(today ? {} : { weekday: "short" }),
      hour: "numeric",
      minute: "2-digit",
    });
  };
  const when = ({ state, startsAt }) =>
    state === "on" ? "On now" : state === "gathering" ? "Open, starts " + clock(startsAt) : clock(startsAt);
  const words = (door) => {
    const module = behind.get(door.door);
    if (!module || !module.name) {
      return door.boards && door.door > open ? "It's boarded up." : "Nothing is on behind this door.";
    }
    if (module.url) return module.name + ". " + PRESS + "go in";
    if (module.secret) return "A private meeting.";
    if (!module.mine) return module.name + ". You aren't signed up for this one.";
    return module.name + ". The door opens at " + clock(Date.parse(module.startsAt) - GATHER_MS) + ".";
  };
  const greet = () => {
    const message = here && words(here);
    if (message === said) return;
    said = message;
    if (prompt) prompt.remove();
    const door = here;
    prompt = message
      ? WA.ui.displayActionMessage({
          message,
          area: door.sensor,
          isNote: !behind.get(door.door)?.url,
          callback: () => {
            const module = behind.get(door.door);
            if (module && module.url) WA.nav.goToRoom(module.url);
          },
        })
      : undefined;
  };
  const drawSigns = (list, chatUrl) => {
    const left = DOORS[0].x - SIGN_WIDTH / 2;
    const named = DOORS.flatMap(({ door, x }) => {
      const module = list.find((one) => one.door === door);
      if (!module || !module.name) return [];
      return [{ x: x - SIGN_WIDTH / 2 - left, name: module.name, when: when(module), mine: module.mine }];
    });
    const url = chatUrl + "/game/signs#" + encodeURIComponent(JSON.stringify(named));
    if (signs) {
      if (signs.url !== url) signs.url = url;
      return;
    }
    if (named.length === 0) return;
    signs = WA.room.website.create({
      name: "manytowns-door-signs",
      url,
      position: {
        x: left,
        y: DOORS[0].y - SIGN_HEIGHT,
        width: DOORS[DOORS.length - 1].x + SIGN_WIDTH / 2 - left,
        height: SIGN_HEIGHT,
      },
      visible: true,
      allowApi: false,
      origin: "map",
      scale: 1,
    });
  };
  globalThis.manytownsLobby = {
    show(doors, chatUrl) {
      for (const { door, boards } of DOORS) {
        if (!boards || door <= open === door <= doors.open) continue;
        if (door <= doors.open) WA.room.hideLayer(boards);
        else WA.room.showLayer(boards);
      }
      open = doors.open;
      behind = new Map(doors.list.map((module) => [module.door, module]));
      drawSigns(doors.list, chatUrl);
      greet();
    },
  };
  WA.onInit()
    .then(() => {
      for (const door of DOORS) {
        WA.room.area.onEnter(door.sensor).subscribe(() => {
          here = door;
          greet();
        });
        WA.room.area.onLeave(door.sensor).subscribe(() => {
          // The next door's area may have been entered first.
          if (here !== door) return;
          here = undefined;
          greet();
        });
      }
    })
    .catch((e) => console.error("lobby script init failed", e));
})();
`;
}
