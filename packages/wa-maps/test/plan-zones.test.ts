import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { areaEcho, areaHum, isRadioArea, RADIO } from "../../../rpgjs/src/shared/sounds.ts";
import { emitChatPanelScript } from "../client/chat-panel-script.ts";
import { walkConcerns } from "../src/plan/edit.ts";
import type { MapPlan, PlanArea } from "../src/plan/map-plan.ts";
import {
  allZones,
  AREA_SOUNDS,
  areaTitle,
  builtAreas,
  drawZone,
  soundOf,
  setGameZones,
  withZoneNames,
  zoneNotes,
  zoneOf,
} from "../src/plan/zones.ts";
import { SAMPLE_GAME } from "./support/sample-game.ts";

const zone = (label: string) => allZones().find((one) => one.label === label)!;
const sound = (id: string) => AREA_SOUNDS.find((one) => one.id === id)!;
const rect = { x: 2, y: 2, w: 3, h: 3 };
const at = (name: string, x = 2): PlanArea => ({ name, ...rect, x });
const names = (areas: readonly PlanArea[]) => areas.map(({ name }) => name);

describe("zones and sounds", () => {
  beforeAll(() => setGameZones(SAMPLE_GAME.zones));
  afterAll(() => setGameZones([]));

  it("go by the names the game reads", () => {
    const script = emitChatPanelScript("https://app.example/chat/panel", { game: SAMPLE_GAME });
    for (const label of ["Forge", "Kitchen", "Stage", "Crowd", "Game table"]) {
      for (const name of zone(label).names) expect(script).toContain(`"${name}"`);
    }
    for (const { id, echo, carries } of AREA_SOUNDS) {
      expect(Boolean(areaEcho(id))).toBe(Boolean(echo));
      const played = isRadioArea(id) ? RADIO : areaHum(id);
      expect(Boolean(played)).toBe(!echo);
      expect(carries).toBe(played?.carries);
    }
  });

  it("list the game's before the engine's, and only the engine's without a game", () => {
    const labels = () => allZones().map(({ label }) => label);
    const ours = ["Stage", "Crowd", "Game table", "Post Office"];
    expect(labels()).toEqual(["Forge", "Kitchen", "Shrine", ...ours]);
    setGameZones([]);
    expect(labels()).toEqual(ours);
    setGameZones(SAMPLE_GAME.zones);
  });

  it("are neither once they lead somewhere", () => {
    expect(zoneOf(at("stage"))?.label).toBe("Stage");
    expect(zoneOf({ ...at("stage"), exit: { url: "" } })).toBeUndefined();
    expect(soundOf({ ...at("cave"), exit: { url: "" }, sound: "echo-mine" })).toBeUndefined();
  });

  it("can each be there without the other", () => {
    const quiet = drawZone([], zone("Kitchen"), undefined, rect)!;
    expect(quiet.areas).toEqual([at("Kitchen")]);
    const heard = drawZone([], undefined, sound("sound-fire"), rect)!;
    expect(heard.areas).toEqual([at("sound-fire")]);
    const both = drawZone([], zone("Forge"), sound("sound-fire"), rect)!;
    expect(both.areas).toEqual([{ ...at("Forge"), sound: "sound-fire" }]);
    expect([quiet, heard, both].map(({ areas }) => areaTitle(areas[0]!))).toEqual([
      "Kitchen",
      "Fire crackle",
      "Forge + Fire crackle",
    ]);
  });

  it("take the place of the spots of an older saved map", () => {
    const tiny = { ...at("smithy"), w: 1, h: 1 };
    expect(withZoneNames([at("Forge"), tiny])).toEqual([at("Forge")]);
    expect(withZoneNames([tiny, at("smithy", 20)])).toEqual([
      { ...tiny, name: "Forge" },
      at("Forge 2", 20),
    ]);
    const door = { ...tiny, exit: { url: "" } };
    expect(withZoneNames([door])).toEqual([door]);
  });

  it("give the game a sound of its own for each spot that has one", () => {
    const areas = [
      { ...at("Forge"), sound: "sound-fire" },
      at("sound-fire", 9),
      { ...at("The Rusty Mug", 20), sound: "sound-fire" },
    ];
    const built = builtAreas(areas);
    expect(names(built)).toEqual([
      "Forge",
      "sound-fire-2",
      "sound-fire",
      "The Rusty Mug",
      "sound-fire-3",
    ]);
    // Doors are told apart by which area they are, so the plan's own are passed on.
    expect(areas.every((area) => built.includes(area))).toBe(true);
  });

  it("change in place, and number themselves", () => {
    let areas: PlanArea[] = [];
    for (let i = 0; i < 4; i++) areas = drawZone(areas, zone("Game table"), undefined, rect)!.areas;
    expect(names(areas)).toEqual(zone("Game table").names);
    expect(drawZone(areas, zone("Game table"), undefined, rect)).toBeNull();
    const again = drawZone(areas, zone("Game table"), undefined, { ...rect, x: 9 }, 1)!;
    expect(again.areas.map(({ x }) => x)).toEqual([2, 9, 2, 2]);
    const turned = drawZone(areas, undefined, sound("sound-fire"), rect, 1)!;
    expect(names(turned.areas)[1]).toBe("sound-fire");
  });

  it("move a stage, and leave a way out of that name alone", () => {
    const moved = drawZone([at("stage")], zone("Stage"), undefined, { ...rect, x: 9 })!;
    expect(moved.areas).toEqual([at("stage", 9)]);
    const door = { ...at("stage"), exit: { url: "" } };
    expect(drawZone([door], zone("Stage"), undefined, rect)).toBeNull();
  });

  it("have one echo a tile, and keep the zone under it", () => {
    const areas = [
      at("echo-hall"),
      { ...at("Shrine"), sound: "echo-chapel" },
      at("echo-hall-2", 20),
    ];
    const drawn = drawZone(areas, undefined, sound("echo-mine"), rect)!;
    expect(drawn.gone).toBe("Big hall echo");
    expect(drawn.areas).toEqual([at("Shrine"), at("echo-hall-2", 20), at("echo-mine")]);
  });

  it("say when half a stage is missing or two get in each other's way", () => {
    const notes = (...areas: PlanArea[]) =>
      zoneNotes({ areas, rooms: [] } as unknown as MapPlan).map(({ text }) => text);
    expect(notes(at("stage"), at("stage-crowd"))).toEqual([]);
    expect(notes(at("stage"))[0]).toContain("no crowd");
    expect(notes(at("stage-crowd"))[0]).toContain("no stage");
    expect(notes(at("game-table"), at("game-table-2", 4))[0]).toContain("overlap");
    expect(notes(at("game-table"), at("game-table-2", 5))).toEqual([]);
  });

  it("say when nobody can get to one, by the name staff know", () => {
    const shut = (x: number) => x >= 2;
    const place = { width: 9, height: 9, areas: [at("game-table")] };
    expect(walkConcerns(place, [{ x: 0, y: 0 }], shut)[0]?.text).toBe(
      'Nobody can walk to "Game table".',
    );
    const forge = { ...place, areas: [at("sound-fire")] };
    expect(walkConcerns(forge, [{ x: 0, y: 0 }], shut)).toEqual([]);
  });
});
