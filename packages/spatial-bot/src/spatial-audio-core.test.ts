import assert from "node:assert/strict";
import test from "node:test";
import {
  CLEAR_CUTOFF_HZ,
  computeFalloff,
  computePan,
  hear,
  hearingRange,
  listenedAt,
  METAL_DOOR,
  muffle,
  readSpatialArea,
  readVoiceLevel,
  shareArea,
  voiceRange,
  WOODEN_DOOR,
} from "../../../rpgjs/src/shared/spatial-audio.js";

const config = { baseVolume: 1, nearRadius: 48, farRadius: 512 };
const HERE = { x: 0, y: 0 };
const open = (x: number, y = 0) =>
  hear(
    HERE,
    { x, y },
    { direct: true, distance: Math.hypot(x, y), from: { x, y }, doors: [] },
    config,
  );

test("a voice is whole up close, fades with every step and ends", () => {
  const gains = [0, 48, 96, 192, 384, 512, 768].map((distance) =>
    computeFalloff(distance, config.nearRadius, config.farRadius),
  );
  assert.deepEqual([gains[0], gains[1]], [1, 1]);
  assert.deepEqual(gains.slice(-2), [0, 0]);
  for (let index = 2; index < gains.length - 1; index += 1) {
    assert.ok(gains[index]! < gains[index - 1]!);
  }
});

test("it moves to one side gradually and is never all in one ear", () => {
  const pans = [0, 16, 64, 200, 5000].map((x) => computePan(HERE, { x, y: 0 }));
  assert.equal(pans[0], 0);
  for (let index = 1; index < pans.length; index += 1) assert.ok(pans[index]! > pans[index - 1]!);
  assert.ok(pans[1]! < 0.15 && pans[4]! < 0.76);
  assert.equal(computePan(HERE, { x: -64, y: 0 }), -pans[2]!);
  assert.equal(computePan(HERE, { x: 0, y: 300 }), 0);
});

test("far voices are duller as well as quieter", () => {
  assert.equal(open(40).cutoff, CLEAR_CUTOFF_HZ);
  assert.ok(open(400).cutoff < open(200).cutoff);
});

test("an action scene's area is read, and only the people inside it share it", () => {
  const area = readSpatialArea('{"x":320,"y":0,"width":640,"height":320}');
  assert.deepEqual(area, { x: 320, y: 0, width: 640, height: 320 });
  assert.equal(shareArea(area!, { x: 320, y: 10 }, { x: 900, y: 300 }), true);
  assert.equal(shareArea(area!, { x: 330, y: 10 }, { x: 960, y: 300 }), false);
  for (const wrong of ["", "nonsense", "null", '{"x":1}', 7, undefined]) {
    assert.equal(readSpatialArea(wrong), undefined);
  }
});

test("a shut door makes a voice quieter and duller, and a second one more so", () => {
  const mix = { gain: 0.8, pan: -0.5, cutoff: CLEAR_CUTOFF_HZ };
  assert.deepEqual(muffle(mix, []), mix);
  const one = muffle(mix, [WOODEN_DOOR]);
  const two = muffle(mix, [WOODEN_DOOR, WOODEN_DOOR]);
  assert.deepEqual(one, { gain: 0.2, pan: -0.5, cutoff: 500 });
  assert.ok(two.gain < one.gain && two.cutoff < one.cutoff);
  const metal = muffle(mix, [METAL_DOOR]);
  assert.ok(metal.gain < one.gain && metal.cutoff < one.cutoff);
  const ear = muffle(mix, [listenedAt(WOODEN_DOOR)]);
  assert.ok(ear.gain > one.gain && ear.gain < mix.gain && ear.cutoff > one.cutoff);
});

test("round a corner a voice comes from the corner, and further", () => {
  const source = { x: 100, y: 100 };
  const way = { direct: false, distance: 200, from: { x: -100, y: 0 }, doors: [] };
  const round = hear(HERE, source, way, config);
  assert.ok(round.pan < 0);
  assert.ok(round.gain < open(100, 100).gain && round.gain > 0);
  assert.ok(round.cutoff <= 4000);
});

test("without a way there is only the wall, and the louder of the two is heard", () => {
  const source = { x: 60, y: 0 };
  const wall = hear(HERE, source, undefined, config);
  assert.ok(wall.gain > 0 && wall.gain < 0.07 && wall.cutoff < 500);
  const longWay = { direct: false, distance: 511, from: { x: -60, y: 0 }, doors: [] };
  assert.deepEqual(hear(HERE, source, longWay, config), wall);
});

test("a whisper stays close and a shout carries", () => {
  const normal = { nearRadius: 96, farRadius: 384 };
  assert.deepEqual(voiceRange("normal", normal), normal);
  assert.deepEqual(voiceRange("whisper", normal), { nearRadius: 24, farRadius: 96 });
  assert.equal(voiceRange("shout", normal).farRadius, hearingRange(normal.farRadius));
  assert.equal(readVoiceLevel("shout"), "shout");
  for (const other of [undefined, "", "scream", 3]) assert.equal(readVoiceLevel(other), "normal");
});
