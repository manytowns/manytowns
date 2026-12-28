/**
 * Turning a picture into a sprite: cut away the background, shrink it, and draw it
 * the way the game's own art is drawn. Plain arrays in and out, no DOM, so the page
 * (rp-art.ts) can run it as the player drags a slider and the tests can run it in Node.
 */

/** RGBA pixels, four bytes each, row by row. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** One byte per pixel: 1 is kept, 0 is background. */
export type Mask = Uint8Array;

export const TILE = 32;
/** The largest side of a finished sprite, in pixels; the server refuses more. */
export const MAX_SPRITE = 160;
/** How much background to remove: the slider's ends and where it starts. */
export const TOLERANCE = { min: 8, max: 120, start: 38 };

export type CutNote = "clear" | "removed" | "fills_frame" | "busy" | "nearly_empty" | "whole";

/** The most a sprite of each size may measure. A character is about 50 pixels tall. */
export const ART_SIZES = [
  { label: "Knee high", height: 18, width: 30 },
  { label: "As tall as a person", height: 48, width: 60 },
  { label: "As tall as a door", height: 64, width: 90 },
  { label: "Really big", height: 112, width: 124 },
] as const;

/** The largest difference between two colours in any one channel. */
const difference = (data: Uint8ClampedArray, at: number, r: number, g: number, b: number): number =>
  Math.max(Math.abs(data[at]! - r), Math.abs(data[at + 1]! - g), Math.abs(data[at + 2]! - b));

/**
 * Clear everything reachable from the seeds. A neighbour joins when it is close both to
 * the seed, which keeps the fill off the subject, and to the pixel it came from, which
 * stops it at an edge while letting it follow a soft shadow.
 */
function flood(mask: Mask, seeds: number[], tolerance: number, picture: Pixels): void {
  const { width, height, data } = picture;
  const step = Math.max(6, tolerance * 0.5);
  const stack: number[] = [];
  for (const seed of seeds) {
    if (!mask[seed]) continue;
    mask[seed] = 0;
    stack.push(seed, seed);
  }
  while (stack.length) {
    const origin = stack.pop()!;
    const from = stack.pop()!;
    const x = from % width;
    const y = (from - x) / width;
    const near = from * 4;
    const far = origin * 4;
    for (const next of [
      x > 0 ? from - 1 : -1,
      x < width - 1 ? from + 1 : -1,
      y > 0 ? from - width : -1,
      y < height - 1 ? from + width : -1,
    ]) {
      if (next < 0 || !mask[next]) continue;
      const at = next * 4;
      if (difference(data, at, data[far]!, data[far + 1]!, data[far + 2]!) >= tolerance) continue;
      if (difference(data, at, data[near]!, data[near + 1]!, data[near + 2]!) >= step) continue;
      mask[next] = 0;
      stack.push(next, origin);
    }
  }
}

/** Drop loose specks: any island smaller than a hundredth of the largest one. */
function dropSpecks(mask: Mask, width: number): void {
  const island = new Int32Array(mask.length);
  const sizes = [0];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || island[start]) continue;
    const id = sizes.length;
    const stack = [start];
    island[start] = id;
    let size = 0;
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % width;
      size += 1;
      for (const next of [
        x > 0 ? at - 1 : -1,
        x < width - 1 ? at + 1 : -1,
        at - width,
        at + width,
      ]) {
        if (next < 0 || next >= mask.length || !mask[next] || island[next]) continue;
        island[next] = id;
        stack.push(next);
      }
    }
    sizes.push(size);
  }
  const largest = sizes.reduce((most, size) => Math.max(most, size), 0);
  for (let at = 0; at < mask.length; at += 1) {
    if (mask[at] && sizes[island[at]!]! < largest * 0.01) mask[at] = 0;
  }
}

/**
 * Find the subject. A picture that already has a clear background keeps it; otherwise
 * the plain colour around the edge is removed, then whatever the player tapped.
 */
export function cutOut(
  picture: Pixels,
  options: { tolerance: number; taps: readonly number[]; whole: boolean },
): { mask: Mask; note: CutNote } {
  const { width, height, data } = picture;
  const mask: Mask = new Uint8Array(width * height);
  let clear = 0;
  for (let at = 0; at < mask.length; at += 1) {
    mask[at] = data[at * 4 + 3]! > 127 ? 1 : 0;
    if (!mask[at]) clear += 1;
  }
  let note: CutNote = "removed";
  if (options.whole) note = "whole";
  else if (clear > mask.length * 0.02) note = "clear";
  else {
    const edge: number[] = [];
    for (let x = 0; x < width; x += 1) edge.push(x, (height - 1) * width + x);
    for (let y = 0; y < height; y += 1) edge.push(y * width, y * width + width - 1);
    const middle = (channel: number) => {
      const values = edge.map((at) => data[at * 4 + channel]!).sort((a, b) => a - b);
      return values[values.length >> 1]!;
    };
    const [r, g, b] = [middle(0), middle(1), middle(2)];
    const plain = edge.filter((at) => difference(data, at * 4, r, g, b) < 45);
    if (plain.length / edge.length < 0.7) note = "busy";
    else flood(mask, plain, options.tolerance, picture);
  }
  for (const tap of options.taps) flood(mask, [tap], options.tolerance, picture);
  dropSpecks(mask, width);
  if (note === "whole" || note === "busy") return { mask, note };
  const kept = mask.reduce((total, value) => total + value, 0) / mask.length;
  if (kept < 0.03) return { mask, note: "nearly_empty" };
  if (kept > 0.985) return { mask, note: "fills_frame" };
  return { mask, note };
}

/** Settle on a few colours, by halving the group of pixels that varies most. */
function limitColours(data: Uint8ClampedArray, colours: number): void {
  const all: number[] = [];
  for (let at = 0; at < data.length; at += 4) if (data[at + 3]) all.push(at);
  if (!all.length) return;
  const groups = [all];
  while (groups.length < colours) {
    let widest = -1;
    let channel = 0;
    let spread = 0;
    groups.forEach((group, index) => {
      for (let c = 0; c < 3; c += 1) {
        let low = 255;
        let high = 0;
        for (const at of group) {
          const value = data[at + c]!;
          if (value < low) low = value;
          if (value > high) high = value;
        }
        const score = (high - low) * Math.sqrt(group.length);
        if (high > low && score > spread) [widest, channel, spread] = [index, c, score];
      }
    });
    if (widest < 0) break;
    const group = groups[widest]!.sort((a, b) => data[a + channel]! - data[b + channel]!);
    const half = group.length >> 1;
    groups.splice(widest, 1, group.slice(0, half), group.slice(half));
  }
  for (const group of groups) {
    for (let c = 0; c < 3; c += 1) {
      const mean = group.reduce((total, at) => total + data[at + c]!, 0) / group.length;
      for (const at of group) data[at + c] = mean;
    }
  }
}

/** Darken the outermost pixels, as the game's own props are outlined. */
function darkenEdge(sprite: Pixels): void {
  const { width, height, data } = sprite;
  const solid = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && data[(y * width + x) * 4 + 3]! > 0;
  const edge: number[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!solid(x, y)) continue;
      if (solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1)) continue;
      edge.push((y * width + x) * 4);
    }
  }
  for (const at of edge) {
    data[at] = data[at]! * 0.3 + 18;
    data[at + 1] = data[at + 1]! * 0.3 + 16;
    data[at + 2] = data[at + 2]! * 0.3 + 28;
  }
}

/** Shrink the kept part of a picture to its size in the game, or null if nothing is kept. */
export function shrink(
  picture: Pixels,
  mask: Mask,
  options: { size: number; extra: number; edge: boolean },
): Pixels | null {
  const { width, data } = picture;
  let [left, top, right, bottom] = [width, picture.height, -1, -1];
  for (let at = 0; at < mask.length; at += 1) {
    if (!mask[at]) continue;
    const x = at % width;
    const y = (at - x) / width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (right < 0) return null;
  const [across, down] = [right - left + 1, bottom - top + 1];
  const most = ART_SIZES[options.size]!;
  const scale = Math.min(
    Math.min(most.height / down, most.width / across) * (1 + options.extra * 0.12),
    MAX_SPRITE / Math.max(across, down),
  );
  const side = (length: number) => Math.max(1, Math.round(length * scale));
  const sprite: Pixels = {
    width: side(across),
    height: side(down),
    data: new Uint8ClampedArray(side(across) * side(down) * 4),
  };
  // Each sprite pixel is the average of the kept picture under it.
  for (let y = 0; y < sprite.height; y += 1) {
    const y0 = top + Math.floor((y * down) / sprite.height);
    const y1 = Math.max(y0 + 1, top + Math.floor(((y + 1) * down) / sprite.height));
    for (let x = 0; x < sprite.width; x += 1) {
      const x0 = left + Math.floor((x * across) / sprite.width);
      const x1 = Math.max(x0 + 1, left + Math.floor(((x + 1) * across) / sprite.width));
      let [r, g, b, kept, total] = [0, 0, 0, 0, 0];
      for (let v = y0; v < y1; v += 1) {
        for (let u = x0; u < x1; u += 1) {
          const at = v * width + u;
          total += 1;
          if (!mask[at]) continue;
          kept += 1;
          r += data[at * 4]!;
          g += data[at * 4 + 1]!;
          b += data[at * 4 + 2]!;
        }
      }
      if (kept * 2 < total) continue;
      sprite.data.set([r / kept, g / kept, b / kept, 255], (y * sprite.width + x) * 4);
    }
  }
  limitColours(sprite.data, 24);
  if (options.edge) darkenEdge(sprite);
  return sprite;
}

/** Seat a sprite on whole tiles, centred, with its feet on the bottom row. */
export function seatOnTiles(sprite: Pixels): Pixels {
  const width = Math.ceil(sprite.width / TILE) * TILE;
  const height = Math.ceil(sprite.height / TILE) * TILE;
  const seated: Pixels = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const left = (width - sprite.width) >> 1;
  const top = height - sprite.height;
  for (let y = 0; y < sprite.height; y += 1) {
    const row = sprite.data.subarray(y * sprite.width * 4, (y + 1) * sprite.width * 4);
    seated.data.set(row, ((top + y) * width + left) * 4);
  }
  return seated;
}
