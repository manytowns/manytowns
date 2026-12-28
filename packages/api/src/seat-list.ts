/** What can be sat on, as this server tells the town's (rpgjs/src/world/seats.ts). */

/** The way somebody on it looks. On a stool they keep looking the way they came. */
export type Faces = "up" | "right" | "down" | "left" | "any";

export interface SeatList {
  /** By the prop's name. Its places are squares, from the top left of its picture. */
  props: Record<string, { faces: Faces; places: [number, number][] }>;
  /** What is painted into maps: by the tileset, then by the tile's number on it. */
  tiles: Record<string, Record<number, Faces>>;
}
