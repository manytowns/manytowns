import type { gameGrounds, gameJoining } from "../src/game-props.ts";

/** One native tile from a configured material's own atlas. */
export interface RoomMaterialSwatch {
  sheet: string;
  x: number;
  y: number;
}

/** Room finishes use the same prepared pictures and joining sets as the compiler. */
export function gameMaterialSwatch(
  id: string,
  sources: {
    grounds: ReturnType<typeof gameGrounds>;
    joining: ReturnType<typeof gameJoining>;
  },
): RoomMaterialSwatch {
  const picture = sources.grounds[id];
  if (picture) {
    return {
      sheet: picture.pack,
      x: picture.x + Math.floor(picture.w / 2),
      y: picture.y + Math.floor(picture.h / 2),
    };
  }
  const pack = sources.joining[id];
  const set = pack?.wangSets.find(
    (candidate) => candidate.name === id && candidate.type === "mixed",
  );
  const tile = set?.tiles.find(
    ({ wangId }) => wangId.length === 8 && wangId.every((color) => color === 1),
  );
  if (!pack || !tile) throw new Error(`No room-material preview for ${JSON.stringify(id)}.`);
  return {
    sheet: pack.name,
    x: tile.tileId % pack.columns,
    y: Math.floor(tile.tileId / pack.columns),
  };
}
