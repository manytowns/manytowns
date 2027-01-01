/** Room finishes supplied by the engine and the configured game art. */
import { importedColors, PACK_LPCT_BRICKS } from "../../packs/lpc-imported.ts";
import { LPC_WALL_MATERIALS, type LpcWallMaterial } from "../interiors/lpc-wall-materials.ts";

export const BOARDS = "Boards";

/** Opaque floors, without the paving's kerbs and trims. */
export const ROOM_FLOORS: readonly string[] = [
  BOARDS,
  ...Object.keys(importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)")).filter((name) =>
    /^(?:Cobble_[12]|Pavers|Square_Brick|Fanstones?|Brick)_/u.test(name),
  ),
];

/** Built-in walls that have a drawn face. */
export const ROOM_WALLS = LPC_WALL_MATERIALS.filter(({ facesDrawn }) => facesDrawn);

export interface RoomFloorDefinition {
  id: string;
  name: string;
  /** A plain picture or whole-tile joining ground from the configured art. */
  ground: string;
}

export interface RoomWallDefinition {
  id: string;
  name: string;
  /** Whole-tile joining grounds, paired explicitly rather than guessed from their names. */
  ceiling: string;
  face: string;
}

export interface RoomMaterialDefinitions {
  floors: readonly RoomFloorDefinition[];
  walls: readonly RoomWallDefinition[];
}

export type RoomFloorChoice =
  { kind: "builtin"; id: string; name: string } | ({ kind: "game" } & RoomFloorDefinition);

export type RoomWallChoice =
  | { kind: "builtin"; id: string; name: string; material: LpcWallMaterial }
  | ({ kind: "game" } & RoomWallDefinition);

/** The caller passes the validated active-game definitions, so this catalog stays plain data. */
export const roomFloorChoices = (
  materials: RoomMaterialDefinitions,
): readonly RoomFloorChoice[] => [
  ...ROOM_FLOORS.map((id) => ({ kind: "builtin" as const, id, name: id.replaceAll("_", " ") })),
  ...materials.floors.map((floor) => ({ kind: "game" as const, ...floor })),
];

export const roomWallChoices = (materials: RoomMaterialDefinitions): readonly RoomWallChoice[] => [
  ...ROOM_WALLS.map((material) => ({
    kind: "builtin" as const,
    id: material.id,
    name: material.displayName,
    material,
  })),
  ...materials.walls.map((wall) => ({ kind: "game" as const, ...wall })),
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Check the data shape here; readyProps checks references against all configured layers. */
export function readRoomMaterialDefinitions(
  value: unknown,
  where: string,
): RoomMaterialDefinitions {
  if (
    !isObject(value) ||
    Object.keys(value).some((key) => key !== "floors" && key !== "walls") ||
    !Array.isArray(value.floors) ||
    !Array.isArray(value.walls)
  ) {
    throw new Error(`${where}: roomMaterials needs floors and walls lists.`);
  }
  const read = (entry: unknown, fields: readonly string[]): Record<string, string> => {
    if (
      !isObject(entry) ||
      Object.keys(entry).some((key) => !fields.includes(key)) ||
      fields.some(
        (key) =>
          !Object.hasOwn(entry, key) ||
          typeof entry[key] !== "string" ||
          !(entry[key] as string).trim(),
      )
    ) {
      throw new Error(`${where}: each room finish needs ${fields.join(", ")}.`);
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u.test(entry.id as string)) {
      throw new Error(`${where}: a room finish needs a stable id without spaces or slashes.`);
    }
    if (fields.some((key) => /[\u0000-\u001f\u007f]/u.test(entry[key] as string))) {
      throw new Error(`${where}: room finish names and references must be plain text.`);
    }
    return Object.fromEntries(fields.map((key) => [key, entry[key] as string]));
  };
  return {
    floors: value.floors.map((entry) => {
      const { id, name, ground } = read(entry, ["id", "name", "ground"]);
      return { id: id!, name: name!, ground: ground! };
    }),
    walls: value.walls.map((entry) => {
      const { id, name, ceiling, face } = read(entry, ["id", "name", "ceiling", "face"]);
      return { id: id!, name: name!, ceiling: ceiling!, face: face! };
    }),
  };
}
