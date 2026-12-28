import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  NO_DOOR,
  pathTo,
  spreadFrom,
  type SoundMap,
} from "../../../rpgjs/src/shared/sound-paths.ts";
import * as client from "../../../rpgjs/src/shared/sounds.ts";
import * as core from "../../../rpgjs/src/shared/spatial-audio.ts";
import { DOOR_SOUNDS } from "../src/plan/doors.ts";
import { addArea, blankRoom, pickInRoom } from "../src/plan/edit-room.ts";
import { ECHO_AREAS, isSoundArea, RADIO_AREA, SOUND_AREAS } from "../src/room-sounds.ts";
import { VOICE_VARIABLE } from "../src/voice.ts";

/** "#" is wall, a letter a shut door, anything else floor. */
function read(...rows: string[]) {
  const cells = [...rows.join("")];
  const map: SoundMap = {
    width: rows[0]!.length,
    height: rows.length,
    walls: Uint8Array.from(cells, (cell) => (cell === "#" ? 1 : 0)),
    doors: Int16Array.from(cells, (cell) =>
      /[a-z]/u.test(cell) ? cell.charCodeAt(0) - 97 : NO_DOOR,
    ),
  };
  return (listener: [number, number], source: [number, number]) =>
    pathTo(map, spreadFrom(map, ...listener), ...source);
}

describe("the way a sound takes", () => {
  it("is a straight line in the open, whichever way it goes", () => {
    const hall = read("#######", "#.....#", "#.....#", "#.....#", "#######");
    expect(hall([1, 1], [5, 2])).toMatchObject({ direct: true, doors: [], from: [5, 2] });
    expect(hall([1, 1], [5, 2])!.distance).toBeCloseTo(Math.hypot(4, 1));
  });

  it("goes round a wall and comes from the corner", () => {
    const yard = read("#######", "#..#..#", "#..#..#", "#.....#", "#######");
    const way = yard([1, 1], [5, 1])!;
    expect(way.direct).toBe(false);
    expect(way.distance).toBeGreaterThan(4);
    expect(way.from[1]).toBe(3);
  });

  it("finds none where a wall shuts all round, nor between two walls that touch", () => {
    expect(read("#####", "#.#.#", "#####")([1, 1], [3, 1])).toBeUndefined();
    expect(read("####", "#.##", "##.#", "####")([1, 1], [2, 2])).toBeUndefined();
  });

  it("goes through a shut door, but sooner round by an open one", () => {
    const shut = read("#######", "#..a..#", "#######");
    expect(shut([1, 1], [5, 1])).toMatchObject({ direct: false, doors: [0] });
    const twoWays = read("#######", "#..a..#", "#..#..#", "#.....#", "#######");
    expect(twoWays([2, 1], [4, 1])!.doors).toEqual([]);
    const inARow = read("########", "#.a..b.#", "########");
    expect(new Set(inARow([1, 1], [6, 1])!.doors)).toEqual(new Set([0, 1]));
  });

  it("does not muffle a door's own creak, nor somebody standing in it", () => {
    const shut = read("#######", "#..a..#", "#######");
    expect(shut([3, 1], [5, 1])).toMatchObject({ direct: true, doors: [] });
    expect(shut([1, 1], [3, 1])).toMatchObject({ direct: true, doors: [] });
  });

  it("hears somebody who leans on a wall in the room beside it", () => {
    const hall = read("#####", "#...#", "#####");
    expect(hall([1, 0], [3, 1])).toMatchObject({ direct: true });
  });
});

describe("the sounds of a room", () => {
  const file = (name: string) =>
    existsSync(new URL(`../../../rpgjs/assets/sounds/${name}.mp3`, import.meta.url));

  it("has a recording for every door, and none for a silent one but its knock", () => {
    for (const { value } of DOOR_SOUNDS) {
      expect(client.isDoorSound(value)).toBe(true);
      for (const noise of ["open", "shut", "knock", "rattle"] as const) {
        const name = client.doorNoiseFile(value, noise);
        const isMute = value === "silent" && (noise === "open" || noise === "shut");
        expect(name === undefined, `${value} ${noise}`).toBe(isMute);
        if (name) expect(file(name), name).toBe(true);
      }
    }
  });

  it("goes by the same names in the maps and in the game", () => {
    for (const name of SOUND_AREAS) expect(file(client.areaHum(name)!.file)).toBe(true);
    for (const name of ECHO_AREAS) expect(client.areaEcho(name)).toBeDefined();
    expect(client.RADIO_AREA).toBe(RADIO_AREA);
    for (const name of [...SOUND_AREAS, ...ECHO_AREAS, RADIO_AREA]) {
      expect(client.isSoundArea(name) && isSoundArea(name)).toBe(true);
    }
    for (const name of ["sound-fire-2", "sound-radio-3", "echo-mine-12"]) {
      expect(client.isSoundArea(name) && isSoundArea(name), name).toBe(true);
    }
    for (const name of ["stage", "constructor", "sound-fire-pit"])
      expect(client.isSoundArea(name)).toBe(false);
    expect(core.VOICE_VARIABLE).toBe(VOICE_VARIABLE);
  });

  it("plays only the noises there are", () => {
    const noise = { area: "cell", sound: "metal", noise: "knock" };
    expect(client.parseNoise(JSON.stringify({ ...noise, extra: 1 }))).toEqual(noise);
    for (const bad of [
      undefined,
      "{",
      "null",
      JSON.stringify({ ...noise, noise: "../fire" }),
      JSON.stringify({ ...noise, sound: "gong" }),
      JSON.stringify({ ...noise, area: 3 }),
    ]) {
      expect(client.parseNoise(bad)).toBeUndefined();
    }
  });

  it("does not come between a map maker and what stands in the area", () => {
    const area = { name: "echo-hall", x: 3, y: 4, w: 4, h: 3 };
    const room = addArea(
      blankRoom({
        key: "hall",
        name: "Hall",
        width: 14,
        height: 12,
        walls: "wall.lpc.gray",
        floor: "Cobble_1_Slate",
        doorWidth: 2,
      }),
      area,
    )!;
    const withPiece = { ...room, pieces: [{ prefab: "WOOD_BENCH", x: 4, y: 5 }] };
    expect(pickInRoom(withPiece, { x: 4, y: 5 }).map(({ kind }) => kind)).toEqual([
      "piece",
      "area",
    ]);
  });
});
