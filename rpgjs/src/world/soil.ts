/** What the ground is made of, told from its colour, so that no map has to say it. */
export type Colour = readonly [red: number, green: number, blue: number];
export type Soil = "earth" | "grass" | "water" | "stone";

/** The brown of cobbles and tar is darker than any earth we have. */
const DARKEST_EARTH = 96;

export function soilOf([red, green, blue]: Colour): Soil {
  if (blue > red) return "water";
  if (green > red) return "grass";
  return red < DARKEST_EARTH ? "stone" : "earth";
}
