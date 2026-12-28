import { isStageFloor, STAGE_AREA } from "../shared/stage.ts";
import { areaCalled, type Point, type Prop, TILE, type TiledMap, type Wam } from "./room.ts";

/** The prop under a whole stage is its floor: people walk over it and stand in front of it. */
export function stageFloor(map: TiledMap, wam: Wam) {
  const stage = areaCalled(STAGE_AREA, map, wam);
  return ({ x, y }: Point, prop: Prop | undefined): boolean => {
    const grid = prop?.collisionGrid;
    if (!stage || !grid) return false;
    const size = { width: (grid[0]?.length ?? 0) * TILE, height: grid.length * TILE };
    return isStageFloor({ x, y, ...size }, stage);
  };
}
