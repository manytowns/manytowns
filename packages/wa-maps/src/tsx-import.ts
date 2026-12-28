import type { WangSetDef, WangTileAnnotation } from "./pack.ts";

/**
 * Tiled .tsx wangset importer: annotated LPC
 * tilesets carry professional wang data — importing it retires hand
 * annotation. Pure string -> data (no fs), so the parser is testable
 * without assets and the CLI (tools/import-tsx.ts) owns all I/O.
 *
 * Scope: tileset geometry + <wangsets> + LEGACY <terraintypes> (the
 * bluecarrot16 series annotates in the pre-1.5 format: <terrain name=.../>
 * list + per-tile terrain="tl,tr,bl,br" corner indices — converted here to
 * a corner wangset named "Terrains (legacy)", 0-based indices to 1-based
 * colors, empty corner = none). Collision objectgroups are deliberately
 * ignored (collision is builder-owned); <animation>
 * frames are counted but not imported (no animated-tile support in the
 * shipped pipeline yet).
 */

export interface ParsedWangSet {
  name: string;
  /** Tiled's own typing; "mixed" sets carry both corner and edge data. */
  type: "corner" | "edge" | "mixed";
  /** 1-based color names (index 1 = colors[0]), Tiled declaration order. */
  colors: string[];
  tiles: WangTileAnnotation[];
}

export interface ParsedTsx {
  name: string;
  tileWidth: number;
  tileHeight: number;
  tileCount: number;
  columns: number;
  image: { source: string; width: number; height: number };
  wangSets: ParsedWangSet[];
  /** Tiles carrying <animation> — informational (not imported). */
  animatedTiles: number;
}

const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];

const intAttr = (tag: string, name: string): number => {
  const v = attr(tag, name);
  if (v === undefined)
    throw new Error(
      `tsx-import: missing attribute "${name}" in ${tag.slice(0, 80)}`,
    );
  return Number(v);
};

export function parseTsx(xml: string): ParsedTsx {
  const tilesetTag = /<tileset [^>]*>/.exec(xml)?.[0];
  if (!tilesetTag) throw new Error("tsx-import: no <tileset> element");
  const imageTag = /<image [^>]*\/>/.exec(xml)?.[0];
  if (!imageTag) throw new Error("tsx-import: no <image> element");

  const wangSets: ParsedWangSet[] = [];
  for (const m of xml.matchAll(/<wangset ([^>]*)>([\s\S]*?)<\/wangset>/g)) {
    const head = m[1]!;
    const body = m[2]!;
    const type = attr(head, "type");
    if (type === undefined) continue; // pre-1.5 typeless wangset (Tiled 1.4
    // packed-wangid format) — skip; the terraintypes path usually covers it
    if (type !== "corner" && type !== "edge" && type !== "mixed") {
      throw new Error(`tsx-import: unsupported wangset type "${type}"`);
    }
    const colors = [...body.matchAll(/<wangcolor [^>]*\/>/g)].map((c) => {
      const n = attr(c[0], "name");
      if (n === undefined)
        throw new Error("tsx-import: wangcolor without name");
      return n;
    });
    const tiles: WangTileAnnotation[] = [
      ...body.matchAll(/<wangtile [^>]*\/>/g),
    ].map((t) => {
      const wangId = (attr(t[0], "wangid") ?? "").split(",").map(Number);
      if (wangId.length !== 8 || wangId.some(Number.isNaN)) {
        throw new Error(`tsx-import: malformed wangid in ${t[0]}`);
      }
      return { tileId: intAttr(t[0], "tileid"), wangId };
    });
    wangSets.push({
      name: attr(head, "name") ?? "unnamed",
      type,
      colors,
      tiles,
    });
  }

  // legacy <terraintypes>: convert to a corner wangset
  const terrainNames = [
    ...xml.matchAll(/<terrain name="([^"]*)"[^>]*\/>/g),
  ].map((m) => m[1]!);
  if (terrainNames.length > 0) {
    const tiles: WangTileAnnotation[] = [];
    for (const m of xml.matchAll(/<tile id="(\d+)" terrain="([^"]*)"/g)) {
      const parts = m[2]!.split(",");
      const idx = (i: number): number => {
        const v = parts[i] ?? "";
        return v === "" || v === "-1" ? 0 : Number(v) + 1;
      };
      // terrain attr order: tl,tr,bl,br -> wangId [top,TR,right,BR,bottom,BL,left,TL]
      tiles.push({
        tileId: Number(m[1]),
        wangId: [0, idx(1), 0, idx(3), 0, idx(2), 0, idx(0)],
      });
    }
    wangSets.push({
      name: "Terrains (legacy)",
      type: "corner",
      colors: terrainNames,
      tiles,
    });
  }

  // pre-1.0 Tiled tsx (e.g. Tiled_LPC_Terrain) omits tilecount/columns —
  // derive them from the image geometry
  const tileWidth = intAttr(tilesetTag, "tilewidth");
  const tileHeight = intAttr(tilesetTag, "tileheight");
  const imageWidth = intAttr(imageTag, "width");
  const imageHeight = intAttr(imageTag, "height");
  const columns =
    attr(tilesetTag, "columns") !== undefined
      ? intAttr(tilesetTag, "columns")
      : Math.floor(imageWidth / tileWidth);
  const tileCount =
    attr(tilesetTag, "tilecount") !== undefined
      ? intAttr(tilesetTag, "tilecount")
      : columns * Math.floor(imageHeight / tileHeight);

  return {
    name: attr(tilesetTag, "name") ?? "unnamed",
    tileWidth,
    tileHeight,
    tileCount,
    columns,
    image: {
      source: attr(imageTag, "source") ?? "",
      width: imageWidth,
      height: imageHeight,
    },
    wangSets,
    animatedTiles: [...xml.matchAll(/<animation>/g)].length,
  };
}

/**
 * Normalize parsed wangsets for our resolvers (autotile.ts exact-key match):
 * corner and edge sets pass through verbatim; a MIXED set is PROJECTED into
 * a corner view (even slots zeroed) and an edge view (odd slots zeroed),
 * named "<name> (corners)" / "<name> (edges)". Tiles whose projection is
 * all-zero drop from that view; tiles whose projections collide become
 * variants — WangLookup hash-picks among identical keys, which is exactly
 * what a mixed roof set's edge-variety should become under corner painting.
 */
export function toWangSetDefs(sets: ParsedWangSet[]): WangSetDef[] {
  const out: WangSetDef[] = [];
  for (const s of sets) {
    if (s.type === "corner" || s.type === "edge") {
      out.push({
        name: s.name,
        type: s.type,
        colors: s.colors,
        tiles: s.tiles,
      });
      continue;
    }
    const project = (keep: (i: number) => boolean): WangTileAnnotation[] =>
      s.tiles
        .map((t) => ({
          tileId: t.tileId,
          wangId: t.wangId.map((v, i) => (keep(i) ? v : 0)),
        }))
        .filter((t) => t.wangId.some((v) => v !== 0));
    const corners = project((i) => i % 2 === 1);
    const edges = project((i) => i % 2 === 0);
    if (corners.length > 0) {
      out.push({
        name: `${s.name} (corners)`,
        type: "corner",
        colors: s.colors,
        tiles: corners,
      });
    }
    if (edges.length > 0) {
      out.push({
        name: `${s.name} (edges)`,
        type: "edge",
        colors: s.colors,
        tiles: edges,
      });
    }
  }
  return out;
}
