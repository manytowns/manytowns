import type { GameRooms } from "../../src/game-rooms.ts";
import { numbered } from "../../src/plan/zones.ts";

/** A made-up game with something in every part a game can fill. */
export const SAMPLE_GAME: GameRooms = {
  town: "crossing",
  zones: [
    {
      names: numbered("Forge"),
      was: "smithy",
      label: "Forge",
      about: "Players make things here.",
      forPlayers: "Make things here",
      group: "rules",
      work: "smith",
    },
    {
      names: numbered("Kitchen"),
      label: "Kitchen",
      about: "Players cook here.",
      group: "rules",
      work: "cook",
    },
    { names: ["Shrine"], label: "Shrine", about: "A quiet place.", group: "rules" },
  ],
  workPage: { path: "workshop", title: "Workshop" },
  screens: [
    { path: "satchel", title: "Satchel", icon: "satchel.png", isBag: true },
    { path: "contest", title: "Contest", icon: "ticket.png" },
    { path: "notes", title: "Notes", icon: "notes.png", position: "left", isForStaff: true },
  ],
  whoIsOnline: { path: "guests", title: "Who is about", icon: "guests/people.png" },
  corners: [
    {
      path: "moon",
      place: {
        position: { vertical: "bottom", horizontal: "left" },
        size: { width: "10px", height: "20px" },
      },
      onTouch: { position: { vertical: "top", horizontal: "left" } },
    },
  ],
  doors: { workPage: "crowbar", otherWay: { path: "disguise", title: "A false beard" } },
  floor: `function ({ CHAT_URL, openLeft }) {
    let moon;
    return {
      first: async (now) => {
        if (now.hidden) await WA.nav.goToRoom(now.hidden);
      },
      help: ({ omen }) => ({ says: omen ? ". An omen" : "", hasDot: Boolean(omen), news: omen }),
      then: (now) => {
        if (now.moon === moon) return;
        moon = now.moon;
        WA.ui.actionBar.addButton({ id: "moon", label: moon, callback: () => openLeft(CHAT_URL, "/moon") });
      },
      clear: () => WA.ui.actionBar.removeButton("moon"),
    };
  }`,
  scripts: ['function (CHAT_URL) { console.log("The sample game is at " + CHAT_URL); }'],
};
