/** Dominoes as two digits, such as "35". In the line they lie the way they are read. */
export const pipsOf = (tile: string): number => Number(tile[0]) + Number(tile[1]);
export const pipsOfAll = (tiles: readonly string[]): number =>
  tiles.reduce((sum, tile) => sum + pipsOf(tile), 0);
export const isDouble = (tile: string): boolean => tile[0] === tile[1];
export const turned = (tile: string): string => `${tile[1]}${tile[0]}`;
export const tileName = (tile: string): string => `${tile[0]}-${tile[1]}`;

export type End = "left" | "right";

/** The number that lies open at an end of the line. */
export const openAt = (line: readonly string[], end: End): string =>
  end === "left" ? line[0]![0]! : line.at(-1)![1]!;

/** The ends this tile fits at. Both when nothing lies there yet would be the same. */
export function endsFor(line: readonly string[], tile: string): End[] {
  if (line.length === 0) return ["right"];
  return (["left", "right"] as const).filter((end) => tile.includes(openAt(line, end)));
}

export const everyTile = (): string[] =>
  [0, 1, 2, 3, 4, 5, 6].flatMap((high) =>
    Array.from({ length: high + 1 }, (_, low) => `${low}${high}`),
  );
