import { describe, expect, it } from "vitest";
import { artStatus, creditLine } from "../src/chat/rp-art.ts";
import {
  ART_SIZES,
  cutOut,
  MAX_SPRITE,
  seatOnTiles,
  shrink,
  TOLERANCE,
  type Pixels,
} from "../src/chat/rp-art-cut.ts";

type Colour = readonly [number, number, number, number?];
const WHITE = [255, 255, 255] as const;
const RED = [180, 30, 30] as const;

function picture(width: number, height: number, colour: (x: number, y: number) => Colour): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = colour(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

const box = (x: number, y: number) => x >= 30 && x < 70 && y >= 20 && y < 90;
const plain = { tolerance: TOLERANCE.start, taps: [], whole: false };
const kept = (mask: Uint8Array) => mask.reduce((total, value) => total + value, 0);

describe("cutting a picture out", () => {
  it("removes a plain background and keeps the subject", () => {
    const { mask, note } = cutOut(
      picture(100, 100, (x, y) => (box(x, y) ? RED : WHITE)),
      plain,
    );
    expect(note).toBe("removed");
    expect(kept(mask)).toBe(40 * 70);
    expect(mask[50 * 100 + 50]).toBe(1);
  });

  it("leaves the background alone inside the subject until it is tapped", () => {
    const ring = picture(100, 100, (x, y) =>
      box(x, y) && !(x >= 45 && x < 55 && y >= 45 && y < 55) ? RED : WHITE,
    );
    expect(kept(cutOut(ring, plain).mask)).toBe(40 * 70);
    const tapped = cutOut(ring, { ...plain, taps: [50 * 100 + 50] });
    expect(kept(tapped.mask)).toBe(40 * 70 - 100);
  });

  it("keeps a picture's own clear background", () => {
    const { mask, note } = cutOut(
      picture(100, 100, (x, y) => (box(x, y) ? WHITE : [0, 0, 0, 0])),
      plain,
    );
    expect(note).toBe("clear");
    expect(kept(mask)).toBe(40 * 70);
  });

  it("says so when the background is too busy, fills the frame, or nothing is left", () => {
    const noise = picture(60, 60, (x, y) => {
      const value = ((x * 97 + y * 57) % 7) * 40;
      return [value, 255 - value, (value * 3) % 255];
    });
    expect(cutOut(noise, plain).note).toBe("busy");
    expect(cutOut(noise, { ...plain, whole: true })).toMatchObject({ note: "whole" });
    expect(
      cutOut(
        picture(60, 60, () => WHITE),
        plain,
      ).note,
    ).toBe("nearly_empty");
    const framed = picture(100, 100, () => RED);
    expect(kept(cutOut(framed, { ...plain, whole: true }).mask)).toBe(100 * 100);
  });

  it("drops loose specks", () => {
    const { mask } = cutOut(
      picture(100, 100, (x, y) => (box(x, y) || (x === 5 && y === 5) ? RED : WHITE)),
      plain,
    );
    expect(mask[5 * 100 + 5]).toBe(0);
  });
});

describe("making the sprite", () => {
  const subject = picture(100, 100, (x, y) => (box(x, y) ? RED : WHITE));
  const { mask } = cutOut(subject, plain);

  it("fits the subject, not the picture, into the size asked for", () => {
    const sprite = shrink(subject, mask, { size: 1, extra: 0, edge: false })!;
    expect(sprite.height).toBe(ART_SIZES[1].height);
    expect(sprite.width).toBe(Math.round((40 * ART_SIZES[1].height) / 70));
    expect([...sprite.data.slice(0, 4)]).toEqual([...RED, 255]);
  });

  it("never outgrows what the server takes, and keeps its shape", () => {
    const wide = picture(640, 64, () => RED);
    const all = cutOut(wide, { ...plain, whole: true }).mask;
    for (const extra of [-5, 0, 5]) {
      const sprite = shrink(wide, all, { size: 3, extra, edge: true })!;
      expect(sprite.width).toBeLessThanOrEqual(MAX_SPRITE);
      expect(sprite.width / sprite.height).toBeCloseTo(10, 0);
    }
  });

  it("draws the dark edge only when asked", () => {
    const edged = shrink(subject, mask, { size: 1, extra: 0, edge: true })!;
    const middle = ((edged.height >> 1) * edged.width + (edged.width >> 1)) * 4;
    expect(edged.data[0]).toBeLessThan(100);
    expect(edged.data[middle]).toBe(RED[0]);
  });

  it("has nothing to draw when nothing was kept", () => {
    const none = new Uint8Array(100 * 100);
    expect(shrink(subject, none, { size: 1, extra: 0, edge: true })).toBeNull();
  });

  it("stands on the bottom row of whole tiles", () => {
    const seated = seatOnTiles(shrink(subject, mask, { size: 1, extra: 0, edge: false })!);
    expect([seated.width, seated.height]).toEqual([32, 64]);
    const alpha = (x: number, y: number) => seated.data[(y * 32 + x) * 4 + 3];
    expect(alpha(16, 63)).toBe(255);
    expect(alpha(16, 0)).toBe(0);
  });
});

describe("what the lists say", () => {
  it("credits the sender, and the artist when it was somebody else", () => {
    expect(creditLine({ by: "Rook", artist: null })).toBe("By Rook");
    expect(creditLine({ by: "Rook", artist: "Ada" })).toBe("Added by Rook. Made by Ada.");
  });

  it("marks other people's waiting pictures as pending", () => {
    const waiting = { state: "waiting", hidden: false } as const;
    expect(artStatus({ ...waiting, mine: false })).toBe("Pending review");
    expect(artStatus({ ...waiting, mine: true })).toBe("Waiting for staff to review");
  });
});
