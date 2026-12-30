import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bottomBesideStick,
  controlGeometry,
  interactionPreferenceOf,
  offerPress,
  resolvedInteractionLayout,
  touchLayoutOf,
} from "../src/client/interaction-layout.ts";

test("only the two supported layouts can replace a world's default", () => {
  for (const value of [undefined, null, "", "side", {}, ["thumb"], 1]) {
    assert.equal(touchLayoutOf(value), undefined);
    assert.equal(interactionPreferenceOf(value), "world");
    assert.equal(resolvedInteractionLayout("thumb", value), "thumb");
  }
  assert.equal(resolvedInteractionLayout(undefined, undefined), "bottom");
  assert.equal(resolvedInteractionLayout("thumb", "bottom"), "bottom");
  assert.equal(resolvedInteractionLayout("bottom", "thumb"), "thumb");
  assert.equal(resolvedInteractionLayout("other", "world"), "bottom");
});

test("the full bottom action band stays clear of the stick and safe areas", () => {
  for (const height of [375, 568, 844]) {
    for (const width of [320, 390]) {
      const controls = controlGeometry({
        stage: { x: 0, y: 0, width, height },
        safe: { top: 0, right: 20, bottom: 34, left: 0 },
        touch: true,
        layout: "bottom",
      });
      const rowTop = height - 34 - 12 - 60;
      assert.ok(controls.center.y + controls.radius < rowTop);
      assert.equal(controls.margin[1], 74);
      assert.ok(controls.center.y - controls.radius > 0);
    }
  }
});

test("the bottom controls leave a centered figure clear on a small phone with a safe area", () => {
  const measurements = {
    stage: { x: 0, y: 0, width: 320, height: 568 },
    safe: { top: 0, right: 0, bottom: 34, left: 0 },
    touch: true,
    layout: "bottom" as const,
  };
  const controls = controlGeometry(measurements);
  assert.ok(controls.center.y - controls.radius > measurements.stage.height / 2 + 20);
});

test("short, wide stages share the lower band with the stick, using the stage's size", () => {
  for (const [width, height] of [
    [568, 320],
    [640, 320],
    [844, 390],
  ]) {
    const stage = { x: 0, y: 0, width: width!, height: height! };
    assert.equal(bottomBesideStick(stage, true, "bottom"), true);
    const controls = controlGeometry({
      stage,
      safe: { top: 0, right: 0, bottom: 0, left: 0 },
      touch: true,
      layout: "bottom",
    });
    assert.deepEqual(controls.margin, [30, 54, 30, 30]);
    assert.ok(controls.center.x - controls.radius > width! - 200);
  }
  assert.equal(bottomBesideStick({ width: 390, height: 844 }, true, "bottom"), false);
  assert.equal(bottomBesideStick({ width: 490, height: 320 }, true, "bottom"), false);
  assert.equal(bottomBesideStick({ width: 640, height: 320 }, false, "bottom"), false);
});

test("thumb and desktop layouts keep the usual stick placement, in client coordinates", () => {
  const measurements = {
    stage: { x: 16, y: 8, width: 844, height: 390 },
    safe: { top: 0, right: 34, bottom: 21, left: 0 },
    touch: true,
    layout: "thumb" as const,
  };
  const thumb = controlGeometry(measurements);
  assert.deepEqual(thumb.center, { x: 700, y: 274 });
  assert.deepEqual(thumb.margin, [30, 88, 51, 30]);
  assert.deepEqual(controlGeometry({ ...measurements, touch: false }), {
    center: { x: 734, y: 295 },
    margin: [30, 54, 30, 30],
    radius: 62,
    touch: false,
  });
});

test("a changing nearest action cannot receive a press that began on another action", () => {
  const press = offerPress<object>();
  const door = {};
  const paper = {};
  press.start(door);
  assert.equal(press.take(paper, true), undefined);
  press.start(door);
  assert.equal(press.take(undefined, true), undefined);
  assert.equal(press.take(paper, true), undefined);
  press.start(paper);
  assert.equal(press.take(paper, true), paper);
  assert.equal(press.take(paper, true), undefined);
});

test("a cancelled touch does nothing, and a keyboard click uses the current action", () => {
  const press = offerPress<object>();
  const door = {};
  press.start(door);
  press.cancel();
  assert.equal(press.take(door, true), undefined);
  assert.equal(press.take(door, false), door);
});
