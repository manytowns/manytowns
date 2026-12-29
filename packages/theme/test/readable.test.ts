import assert from "node:assert/strict";
import { test } from "node:test";
import { contrast, groundFor } from "../src/readable.ts";

test("a ground that the text reads on stays as it is", () => {
  assert.equal(groundFor("#243e58", ["#fff2d8", "#d4c4bd"]), "#243e58");
});

test("a ground that hides the text gets lighter or darker, and keeps its hue", () => {
  const texts = ["#23303a", "#55626b"] as const;
  const blue = groundFor("#243e58", texts);
  const red = groundFor("#682a25", texts);
  for (const text of texts) {
    for (const ground of [blue, red]) assert.ok(contrast(text, ground) >= 4.5, `${text} ${ground}`);
  }
  const [r, , b] = [1, 3, 5].map((at) => Number.parseInt(blue.slice(at, at + 2), 16));
  assert.ok(b! > r! + 15, blue);
  assert.ok(contrast("#fff2d8", groundFor("#c3d4e6", ["#fff2d8"])) >= 4.5);
});

test("text that nothing suits still gets a ground", () => {
  assert.equal(groundFor("#808080", ["#000000", "#ffffff"]), "#ffffff");
});
