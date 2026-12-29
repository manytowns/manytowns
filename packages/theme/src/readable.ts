/** Colors as `#rrggbb`: how well one reads on another, and what to do when it doesn't. */

/** What text needs, by WCAG 2.2 (1.4.3). */
const ENOUGH = 4.5;

const parts = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

function light(hex: string): number {
  const [r, g, b] = parts(hex).map((part) => {
    const share = part / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** From 1, the same, to 21, black on white. */
export function contrast(one: string, other: string): number {
  const [low, high] = [light(one), light(other)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

/** The color with another lightness, from 0 to 100, and the hue and saturation it has. */
function withLightness(hex: string, lightness: number): string {
  const [r, g, b] = parts(hex).map((part) => part / 255) as [number, number, number];
  const [high, low] = [Math.max(r, g, b), Math.min(r, g, b)];
  const spread = high - low;
  const hue =
    spread === 0
      ? 0
      : high === r
        ? ((g - b) / spread + 6) % 6
        : high === g
          ? (b - r) / spread + 2
          : (r - g) / spread + 4;
  const saturation = spread === 0 ? 0 : spread / (1 - Math.abs(high + low - 1));
  const whole = lightness / 100;
  const reach = saturation * Math.min(whole, 1 - whole);
  const channel = (at: number) => {
    const turn = (at + hue * 2) % 12;
    return whole - reach * Math.max(-1, Math.min(turn - 3, 9 - turn, 1));
  };
  return `#${[0, 8, 4]
    .map((at) =>
      Math.round(channel(at) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const lightnessOf = (hex: string) => {
  const all = parts(hex);
  return ((Math.max(...all) + Math.min(...all)) / 510) * 100;
};

/**
 * This ground if all the text reads on it, or else the same color as much lighter or darker as
 * it takes. The first text decides which.
 */
export function groundFor(ground: string, texts: readonly [string, ...string[]]): string {
  const reads = (color: string) => texts.every((text) => contrast(text, color) >= ENOUGH);
  if (reads(ground)) return ground;
  const step = contrast(texts[0], "#ffffff") > contrast(texts[0], "#000000") ? 1 : -1;
  for (let to = Math.round(lightnessOf(ground)) + step; to > 0 && to < 100; to += step) {
    const color = withLightness(ground, to);
    if (reads(color)) return color;
  }
  return step > 0 ? "#ffffff" : "#000000";
}
