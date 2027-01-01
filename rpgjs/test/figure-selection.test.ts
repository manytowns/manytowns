import assert from "node:assert/strict";
import { test } from "node:test";
import { FIGURE_DIRECTOR_TAG } from "../src/shared/placed-figures.ts";
import {
  boxFigures,
  finishFigureGesture,
  moveFigureGesture,
  pickFigure,
  trustedFigurePage,
  type FigureGesture,
} from "../src/client/figure-selection.ts";

const gesture = (pointer = "mouse", pan = false): FigureGesture => ({
  id: 1,
  pointer,
  button: 0,
  from: { x: 10, y: 10 },
  last: { x: 10, y: 10 },
  pan,
  far: false,
  add: false,
});

test("a box selects available own figures in either direction", () => {
  const own = { isMine: true, steppedInBy: null };
  const figures = [
    { ...own, id: "one", x: 20, y: 20 },
    { ...own, id: "two", x: 40, y: 40 },
    { ...own, id: "outside", x: 70, y: 70 },
    { ...own, id: "other", x: 30, y: 30, isMine: false },
    { ...own, id: "played", x: 30, y: 30, steppedInBy: "staff" },
  ];
  assert.deepEqual(boxFigures(figures, { x: 50, y: 50 }, { x: 10, y: 10 }), ["one", "two"]);
});

test("a drag returned to its start remains selection", () => {
  const one = gesture();
  moveFigureGesture(one, { x: 100, y: 100 });
  moveFigureGesture(one, one.from);
  assert.equal(finishFigureGesture(one), "box");
});

test("touch and camera drags never become destination taps", () => {
  for (const one of [gesture("touch"), gesture("pen"), gesture("mouse", true)]) {
    moveFigureGesture(one, { x: 25, y: 10 });
    assert.equal(finishFigureGesture(one), "pan");
  }
  assert.equal(finishFigureGesture(gesture("touch")), "tap");
});

test("Shift picking toggles one figure and keeps the rest", () => {
  assert.deepEqual(pickFigure(["one", "two"], "one", true), ["two"]);
  assert.deepEqual(pickFigure(["one"], "two", true), ["one", "two"]);
  assert.deepEqual(pickFigure(["one", "two"], "three", false), ["three"]);
});

test("editing rights and lookalike addresses cannot open staff directing", () => {
  const url = "https://app.example.com";
  assert.equal(trustedFigurePage(url, `${url}/chat/npc`, ["admin"]), true);
  assert.equal(trustedFigurePage(url, `${url}/chat/npc`, [FIGURE_DIRECTOR_TAG]), true);
  assert.equal(trustedFigurePage(url, `${url}/chat/npc`, ["editor"]), false);
  assert.equal(trustedFigurePage(url, `${url}/chat/npc`, []), false);
  assert.equal(trustedFigurePage(url, "https://elsewhere.example.com/chat/npc", ["admin"]), false);
  assert.equal(trustedFigurePage(url, `${url}/chat/npc/report`, ["admin"]), false);
});
