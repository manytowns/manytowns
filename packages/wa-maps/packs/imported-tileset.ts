/**
 * HAND-OWNED types for the tsx-imported tilesets (decoupled from the generated
 * files, restructure step 15). Both packs/lpc-revised.generated.ts and
 * packs/lpc-imported.generated.ts import these from here, so regenerating one
 * can no longer drift the other's type. tools/import-tsx.ts emits `import type
 * { ImportedTileset } from "./imported-tileset.ts"` into each generated file.
 */

export interface ImportedWangSet {
  name: string;
  type: "corner" | "edge";
  colors: string[];
  /** [tileId, w0..w7] tuples (Tiled wangid order). */
  tiles: number[][];
}

export interface ImportedTileset {
  file: string;
  image: string;
  tileSize: number;
  columns: number;
  tileCount: number;
  imageWidth: number;
  imageHeight: number;
  animatedTiles: number;
  wangSets: ImportedWangSet[];
}
