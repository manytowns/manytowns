/** Buildings to start from in the map maker: how their parts stand, in walls and under a roof that
 * somebody chose already. */
import type { BuildingAddition, BuildingRecord } from "../../packs/building-bands.ts";

/** What a building looks like, whatever its shape. */
export type BuildingLook = Pick<BuildingRecord, "roofFamily" | "windows"> & {
  wall: string;
  /** Below that one, where a shape has two. */
  base: string;
  /** The name of its door. */
  door?: string;
};

type Block = Pick<BuildingRecord, "width" | "depth" | "wallRows" | "corners"> & {
  /** Rows of another wall at its foot. */
  baseRows?: number;
};

interface ReadyShape {
  name: string;
  main: Block;
  /** Which column of its front the door is in. */
  door: number;
  /** `dy`: how far their front is before that of the main part. */
  parts?: readonly (Block & { dx: number; dy: number })[];
}

const round = (size: number) => ({ shape: "round" as const, size });
const cut = (size: number) => ({ shape: "cut" as const, size });
const turret = { width: 4, depth: 4, wallRows: 8, corners: round(2) };

export const READY_SHAPES: readonly ReadyShape[] = [
  {
    name: "Round tower",
    main: { width: 7, depth: 6, wallRows: 10, corners: round(3), baseRows: 3 },
    door: 3,
  },
  {
    name: "L with a wing",
    main: { width: 11, depth: 4, wallRows: 4 },
    door: 7,
    parts: [{ dx: 0, dy: 4, width: 4, depth: 4, wallRows: 4 }],
  },
  {
    name: "Round a yard",
    main: { width: 15, depth: 4, wallRows: 4 },
    door: 7,
    parts: [
      { dx: 0, dy: 4, width: 4, depth: 5, wallRows: 4 },
      { dx: 11, dy: 4, width: 4, depth: 5, wallRows: 4 },
    ],
  },
  {
    name: "Stepped floors",
    main: { width: 13, depth: 7, wallRows: 4 },
    door: 6,
    parts: [
      { dx: 2, dy: -2, width: 9, depth: 5, wallRows: 7 },
      { dx: 4, dy: -4, width: 5, depth: 3, wallRows: 10 },
    ],
  },
  {
    name: "Bunker with a turret",
    main: { width: 11, depth: 6, wallRows: 3, corners: cut(1) },
    door: 5,
    parts: [{ dx: 3, dy: -1, width: 5, depth: 4, wallRows: 5, corners: round(2) }],
  },
  {
    name: "Keep with four towers",
    main: { width: 13, depth: 8, wallRows: 5 },
    door: 6,
    parts: [
      { ...turret, dx: -2, dy: -6 },
      { ...turret, dx: 11, dy: -6 },
      { ...turret, dx: -2, dy: 2 },
      { ...turret, dx: 11, dy: 2 },
    ],
  },
  {
    name: "Eight-sided hall",
    main: { width: 11, depth: 8, wallRows: 4, corners: cut(3) },
    door: 5,
    parts: [{ dx: 3, dy: -2, width: 5, depth: 4, wallRows: 6, corners: cut(1) }],
  },
  {
    name: "House with an annex",
    main: { width: 8, depth: 5, wallRows: 6, baseRows: 3 },
    door: 3,
    parts: [{ dx: 8, dy: 0, width: 5, depth: 4, wallRows: 3 }],
  },
];

/** The building of that shape in this look. */
export function readyBuilding(
  { main, door, parts }: ReadyShape,
  look: BuildingLook,
): BuildingRecord {
  const block = ({ baseRows, ...size }: Block): Omit<BuildingRecord, "x" | "y" | "parts"> => ({
    kind: "block",
    ...size,
    roofFamily: look.roofFamily,
    floors: baseRows
      ? [{ family: look.base, rows: baseRows }, { family: look.wall }]
      : [{ family: look.wall }],
    ...(baseRows ? { ledges: true as const } : {}),
    ...(look.windows ? { windows: look.windows } : {}),
  });
  return {
    x: 0,
    y: 0,
    ...block(main),
    ...(look.door ? { door: { prefab: look.door, col: door } } : {}),
    ...(parts
      ? {
          parts: parts.map(({ dx, dy, ...size }): BuildingAddition => ({ dx, dy, ...block(size) })),
        }
      : {}),
  };
}
