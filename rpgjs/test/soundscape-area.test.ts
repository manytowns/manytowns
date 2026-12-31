import assert from "node:assert/strict";
import { test } from "node:test";
import { soundscapeAreaPoint } from "../src/shared/soundscape-area.ts";
import { parseSoundscape, type SoundscapeArea } from "../src/shared/soundscape.ts";
import { hear } from "../src/shared/spatial-audio.ts";

const area: SoundscapeArea = { x: 32, y: 64, w: 128, h: 96, nearRadius: 0, farRadius: 320 };
const clear = () => false;

test("area beds fill their floor and fade from the nearest edge", () => {
  for (const listener of [
    { x: 40, y: 70 },
    { x: 150, y: 150 },
  ]) {
    const from = soundscapeAreaPoint(area, listener, clear, 32)!;
    assert.deepEqual(from, listener);
    assert.equal(
      hear(
        listener,
        from,
        { direct: true, distance: 0, from, doors: [] },
        {
          baseVolume: 0.06,
          nearRadius: 0,
          farRadius: 320,
        },
      ).gain,
      0.06,
    );
  }
  const listener = { x: 0, y: 100 };
  const from = soundscapeAreaPoint(area, listener, clear, 32)!;
  assert.deepEqual(from, { x: 32, y: 100 });
  const mixed = hear(
    listener,
    from,
    { direct: true, distance: 32, from, doors: [] },
    {
      baseVolume: 0.06,
      nearRadius: 0,
      farRadius: 320,
    },
  );
  assert.ok(mixed.gain > 0 && mixed.gain < 0.06);
});

test("covered walls stay silent and area sound uses wall and door hearing", () => {
  const listener = { x: 0, y: 100 };
  const from = soundscapeAreaPoint(area, listener, (point) => point.x < 80, 32)!;
  assert.ok(from.x >= 80);
  const mix = { baseVolume: 0.06, nearRadius: 0, farRadius: 320 };
  const open = hear(listener, from, { direct: true, distance: 96, from, doors: [] }, mix);
  const wall = hear(listener, from, undefined, mix);
  const door = hear(
    listener,
    from,
    {
      direct: false,
      distance: 192,
      from,
      doors: [{ gain: 0.1, cutoff: 500 }],
    },
    mix,
  );
  assert.ok(wall.gain < open.gain);
  assert.ok(door.gain < open.gain);
  assert.equal(
    soundscapeAreaPoint(area, listener, () => true, 32),
    null,
  );
});

test("native profiles validate and reconstruct area geometry", () => {
  const profile = (geometry: object) => ({
    id: "room",
    loops: [
      { id: "air", url: "/chat/audio/air.mp3", channel: "ambience", volume: 0.06, ...geometry },
    ],
    cues: [],
  });
  assert.deepEqual(
    parseSoundscape(profile({ area: { ...area, private: true } }))?.loops[0]?.area,
    area,
  );
  for (const invalid of [
    { ...area, w: 0 },
    { ...area, h: -1 },
    { ...area, x: Infinity },
    { ...area, farRadius: 0 },
    { ...area, nearRadius: -1 },
  ])
    assert.equal(parseSoundscape(profile({ area: invalid })), null);
  assert.equal(
    parseSoundscape(profile({ area, at: { x: 0, y: 0, nearRadius: 0, farRadius: 32 } })),
    null,
  );
});
