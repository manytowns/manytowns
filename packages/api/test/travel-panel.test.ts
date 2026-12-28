import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  TRAVEL_CACHE_TTL_MS,
  travelHubHeaderSearchValues,
  travelRoomSearchValues,
  travelSearchMatches,
  travelTreeIsStale,
  type TravelRoom,
  type TravelTree,
  validatedRecentDestinations,
} from "../src/chat/rp-travel.ts";

const room = (name: string, roomUrl: string, description: string): TravelRoom => ({
  name,
  description,
  roomUrl,
  path: roomUrl.replace("/~/", ""),
  isEntry: true,
  visibility: "public",
  source: "compiler",
  isCurrent: false,
});

const mainStreet = room("Main Street", "/~/maps/demo/mainstreet.wam", "Oldtown's main drag.");
const eastGate = room("East Gate", "/~/maps/demo/east-gate.wam", "A dusty secondary entrance.");
const moduleGate = room(
  "Listening Station",
  "/~/maps/modules/listening-station.wam",
  "A gated radio module.",
);
const tree: TravelTree = {
  world: "Test / Dev",
  currentPath: null,
  staffView: false,
  personalModules: true,
  hubs: [
    {
      slug: "oldtown",
      name: "Oldtown",
      description: "The primary settlement.",
      visibility: "public",
      entries: [mainStreet, eastGate],
      rooms: [],
    },
  ],
  modules: [moduleGate],
};

describe("travel panel client contracts", () => {
  it("resolves recents only through destinations in the freshly fetched tree", () => {
    const recent = validatedRecentDestinations(tree, [
      "/~/maps/revoked-room.wam",
      moduleGate.roomUrl,
      moduleGate.roomUrl,
      mainStreet.roomUrl,
      42,
    ]);
    expect(recent).toEqual([moduleGate, mainStreet]);
    expect(recent.map((destination) => destination.roomUrl)).not.toContain(
      "/~/maps/revoked-room.wam",
    );
  });

  it("matches names, paths, and descriptions without case sensitivity", () => {
    expect(
      travelSearchMatches("RADIO", [moduleGate.name, moduleGate.description, moduleGate.path]),
    ).toBe(true);
    expect(
      travelSearchMatches("maps/modules", [
        moduleGate.name,
        moduleGate.description,
        moduleGate.path,
      ]),
    ).toBe(true);
    expect(travelSearchMatches("clinic", [mainStreet.name, mainStreet.description])).toBe(false);
  });

  it("indexes the landing description separately from sibling destinations", () => {
    const hub = tree.hubs[0]!;
    const landingValues = travelHubHeaderSearchValues(hub, mainStreet);
    const siblingValues = travelRoomSearchValues(eastGate);
    expect(landingValues).toContain("Oldtown's main drag.");
    expect(travelSearchMatches("main drag", landingValues)).toBe(true);
    expect(travelSearchMatches("main drag", siblingValues)).toBe(false);
    expect(travelSearchMatches("secondary entrance", siblingValues)).toBe(true);
  });

  it("refreshes at the 60-second boundary and after a backwards clock jump", () => {
    expect(travelTreeIsStale(0, 1)).toBe(true);
    expect(travelTreeIsStale(1_000, 1_000 + TRAVEL_CACHE_TTL_MS - 1)).toBe(false);
    expect(travelTreeIsStale(1_000, 1_000 + TRAVEL_CACHE_TTL_MS)).toBe(true);
    expect(travelTreeIsStale(1_000, 999)).toBe(true);
  });

  it("keeps all rendered travel content on the textContent path", () => {
    const source = readFileSync(new URL("../src/chat/rp-travel.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\.innerHTML\s*=/u);
    expect(source).toContain("node.textContent = text");
    expect(source).toContain('tree.personalModules ? "Your modules"');
    expect(source).toContain('section.dataset.travelGroup = "hub"');
    expect(source).toContain('header.dataset.travelHeader = "true"');
    expect(source).toContain("if (header) header.hidden = false");
  });
});
