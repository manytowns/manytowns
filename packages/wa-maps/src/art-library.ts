/**
 * The engine's own art as a library of plain sheets: a picture, and beside it a file that says what
 * is on it, in the form of docs/art.md, "Your own sheets". Nothing is drawn again. Each sheet keeps
 * its layout and its colors, so a map made from the library is the map there was before.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { catalogEntry, folderForSourcePath } from "../packs/catalog.ts";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import { ENGINE_PROPS } from "../packs/prop-prefabs.ts";
import { SHIPPED_PACKS } from "../packs/shipped.ts";
import type { Prefab } from "./builder.ts";
import { REPO_ROOT } from "./env.ts";
import { propPrefab, THEMES } from "./game-props.ts";
import { EXTRUSION, extrudeAtlas } from "./process-assets.ts";
import { readGameProps } from "./read-game-props.ts";
import { WORLD_TILE_PX } from "./tile-size.ts";

const TILE = WORLD_TILE_PX;
const CELL = TILE + 2 * EXTRUSION;
const SHEET_SCHEMA = "art-sheet@1";
const LIBRARY_SCHEMA = "art-library@1";
/** The file with every sheet, in the order that gives a map its tile numbers. */
export const LIBRARY_LIST = "library.json";

type Stands = "floor" | "flat" | "wall";

/** One thing on a sheet. `id` is what maps know it by, and never changes. */
interface Thing {
  id: string;
  name: string;
  /** Left, top, width and height, in pixels. */
  at: [number, number, number, number];
  stands: Stands;
  /** The rows it stands on, from the bottom up. */
  rows: number;
  /** Which columns of those are solid: the first, and how many. All of them when left out. */
  foot?: [number, number];
  solid?: readonly string[];
  stretch?: Prefab["stretch"];
  class?: Prefab["class"];
  shelf: string;
  tags: readonly string[];
}

interface LibrarySheet {
  schemaVersion: typeof SHEET_SCHEMA;
  id: string;
  /** The hash of the picture's file. */
  picture: string;
  tile: number;
  colors: "keep";
  /** What maps call the sheet. */
  sheet: string;
  /** Ground, walls and roofs: what is where on these is said by the engine's code. */
  skip?: true;
  credit: string;
  things: Thing[];
}

interface Listed {
  item: { prefabName: string; displayName: string; sourceAtlas: { packName: string } };
  shelf: string;
  tags: readonly string[];
}

const json = <T>(path: string): T => JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as T;
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A finished sheet without the rim round each of its tiles. */
export function withoutRims(finished: PNG): PNG {
  const [columns, rows] = [finished.width / CELL, finished.height / CELL];
  if (!Number.isInteger(columns) || !Number.isInteger(rows)) {
    throw new Error(`A finished sheet is whole tiles of ${CELL} pixels.`);
  }
  const plain = new PNG({ width: columns * TILE, height: rows * TILE });
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const from = [x * CELL + EXTRUSION, y * CELL + EXTRUSION] as const;
      PNG.bitblt(finished, plain, ...from, TILE, TILE, x * TILE, y * TILE);
    }
  }
  return plain;
}

const withRims = (plain: PNG): PNG =>
  extrudeAtlas(plain, TILE, TILE, plain.width / TILE, plain.height / TILE);

function standsOf({ class: kind }: Prefab): Stands {
  if (kind === "wall-mount") return "wall";
  return kind === "ground-decal" ? "flat" : "floor";
}

function thingOf(name: string, prop: Prefab, listed: Listed | undefined): Thing {
  if (!listed) throw new Error(`No list of props has ${name}.`);
  const { x, y, w, h, footprintRows, footprint, solid, stretch } = prop;
  return {
    id: name,
    name: listed.item.displayName,
    at: [x * TILE, y * TILE, w * TILE, h * TILE],
    stands: standsOf(prop),
    rows: footprintRows,
    ...(footprint ? { foot: [footprint.x, footprint.w] as [number, number] } : {}),
    ...(solid ? { solid } : {}),
    ...(stretch ? { stretch } : {}),
    class: prop.class,
    shelf: listed.shelf,
    tags: listed.tags,
  };
}

function propOf(sheet: string, thing: Thing): Prefab {
  const [x, y, w, h] = thing.at.map((size) => size / TILE) as Thing["at"];
  return {
    pack: sheet,
    x,
    y,
    w,
    h,
    footprintRows: thing.rows,
    ...(thing.foot ? { footprint: { x: thing.foot[0], w: thing.foot[1] } } : {}),
    ...(thing.solid ? { solid: thing.solid } : {}),
    ...(thing.stretch ? { stretch: thing.stretch } : {}),
    ...(thing.class ? { class: thing.class } : {}),
  };
}

/** What the map maker calls each prop and where it lists it. */
function listedIn(manifestPath: string, taxonomyPath: string): Map<string, Listed> {
  const { items } = json<{ items: (Listed["item"] & { manifestKey: string })[] }>(manifestPath);
  const taxonomy = json<{
    items: { manifestKey: string; presentationCategory: string; tags: string[] }[];
  }>(taxonomyPath);
  const shelves = new Map(taxonomy.items.map((one) => [one.manifestKey, one]));
  return new Map(
    items.map((item) => {
      const { presentationCategory: shelf, tags } = shelves.get(item.manifestKey)!;
      return [item.prefabName, { item, shelf, tags }];
    }),
  );
}

/** One set of sheets: the engine's own, or one of its packs. */
interface ArtSet {
  /** Where its finished sheets are, from the top of the repository. */
  from: string;
  folderOf(sheet: string): string;
  packs: readonly { name: string; credit: string; source?: PackCatalogEntry | undefined }[];
  props: Readonly<Record<string, Prefab>>;
  listed: Map<string, Listed>;
}

function engineSet(): ArtSet {
  const hasProps = new Set(Object.values(ENGINE_PROPS).map(({ pack }) => pack));
  const { sheets } = json<{ sheets: string[] }>("assets/map-sheets/sheets.json");
  const there = new Set(sheets);
  return {
    from: "assets/map-sheets",
    folderOf: (sheet) => (hasProps.has(sheet) ? "everyday" : "building"),
    packs: SHIPPED_PACKS.filter(({ pack }) => there.has(pack.name)).map(({ pack, source }) => ({
      name: pack.name,
      credit: pack.copyright ?? "",
      source: catalogEntry(folderForSourcePath(source.image) ?? ""),
    })),
    props: ENGINE_PROPS,
    listed: listedIn(
      "packages/wa-maps/generated/prop-asset-manifest.json",
      "packages/wa-maps/generated/prop-presentation-taxonomy.json",
    ),
  };
}

function themeSet(theme: string): ArtSet {
  const { sheets, catalog } = readGameProps(`themes/${theme}`);
  return {
    from: `themes/${theme}/map-sheets`,
    folderOf: () => `packs/${theme}`,
    packs: sheets.map(({ packName, copyright, image }) => ({
      name: packName,
      credit: copyright,
      source: catalog.find(({ folder }) => image.startsWith(`${folder}/`)),
    })),
    props: Object.fromEntries(
      sheets.flatMap((sheet) =>
        Object.entries(sheet.prefabs).map(([name, prop]) => [name, propPrefab(sheet, prop)]),
      ),
    ),
    listed: listedIn(`themes/${theme}/props/manifest.json`, `themes/${theme}/props/taxonomy.json`),
  };
}

const artSets = (): ArtSet[] => [engineSet(), ...THEMES.map(themeSet)];

const madeBy = ({ authors = [] }: PackCatalogEntry): string =>
  authors.map((one) => (one === "project-owned" ? "Manytowns" : one)).join(", ") || "Manytowns";

/** One line for each thing, as tools/dropped_art.py writes them. */
function sheetFile({ things, ...head }: LibrarySheet): Buffer {
  const lines = Object.entries(head).map(
    ([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)}`,
  );
  const rows = things.map((thing) => `    ${JSON.stringify(thing)}`).join(",\n");
  lines.push(`  "things": ${rows ? `[\n${rows}\n  ]` : "[]"}`);
  return Buffer.from(`{\n${lines.join(",\n")}\n}\n`);
}

const jsonFile = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

function filesIn(folder: string): [string, Buffer][] {
  const all = readdirSync(folder, { recursive: true, withFileTypes: true });
  return all
    .filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name))
    .sort()
    .map((path) => [path.slice(folder.length + 1), readFileSync(path)]);
}

/** The whole library, by path. */
export function artLibrary(): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const order: string[] = [];
  for (const { from, folderOf, packs, props, listed } of artSets()) {
    const { version } = json<{ version: string }>(`${from}/sheets.json`);
    const left = new Set(Object.keys(props));
    for (const { name, credit, source } of packs) {
      if (!source?.committable) throw new Error(`${name} may not be passed on.`);
      const finished = PNG.sync.read(
        readFileSync(join(REPO_ROOT, from, "tilesets", `${name}.${version}.png`)),
      );
      const picture = PNG.sync.write(withoutRims(finished));
      const things = Object.entries(props)
        .filter(([, { pack }]) => pack === name)
        .map(([id, prop]) => thingOf(id, prop, listed.get(id)));
      for (const { id } of things) left.delete(id);
      const short = name.replace(/^props-(?:authored-|reviewed-)?/u, "");
      const folder = `${folderOf(name)}/${short}`;
      const path = `${folder}/${short}`;
      if (files.has(`${path}.png`)) throw new Error(`Two sheets would be ${path}.png.`);
      order.push(path);
      files.set(`${path}.png`, picture);
      files.set(
        `${path}.sheet.json`,
        sheetFile({
          schemaVersion: SHEET_SCHEMA,
          id: name.toUpperCase().replaceAll("-", "_"),
          picture: sha256(picture),
          tile: TILE,
          colors: "keep",
          sheet: name,
          ...(things.length > 0 ? {} : { skip: true as const }),
          credit,
          things,
        }),
      );
      files.set(
        `${folder}/about.json`,
        jsonFile({
          by: madeBy(source),
          ...(source.originUrls[0] ? { from: source.originUrls[0] } : {}),
          license: source.electedLicense,
          mayPassOn: true,
        }),
      );
    }
    if (left.size > 0) throw new Error(`No finished sheet has ${[...left].join(", ")}.`);
    const to = from.startsWith("themes/") ? `credits/${from.split("/")[1]}` : "credits/engine";
    files.set(`${to}/ATTRIBUTION.md`, readFileSync(join(REPO_ROOT, from, "ATTRIBUTION.md")));
    const credits = join(REPO_ROOT, from, "credits");
    if (existsSync(credits)) {
      for (const [path, content] of filesIn(credits)) files.set(`${to}/${path}`, content);
    }
  }
  files.set(LIBRARY_LIST, jsonFile({ schemaVersion: LIBRARY_SCHEMA, sheets: order }));
  return files;
}

/** What a library has: its finished sheets, by the names maps have for them, and its props. */
export interface ReadLibrary {
  sheets: Map<string, PNG>;
  props: Record<string, Prefab>;
  things: Map<string, Thing>;
}

/** Reads a library, or the folders of it whose names start with one of `only`. */
export function readArtLibrary(
  read: (path: string) => Uint8Array,
  only: readonly string[] = [""],
): ReadLibrary {
  const parsed = <T extends { schemaVersion: string }>(path: string, schema: string): T => {
    const value = JSON.parse(Buffer.from(read(path)).toString("utf8")) as T;
    if (value.schemaVersion !== schema) throw new Error(`${path} is not a ${schema} file.`);
    return value;
  };
  const all: ReadLibrary = { sheets: new Map(), props: {}, things: new Map() };
  const list = parsed<{ schemaVersion: string; sheets: string[] }>(LIBRARY_LIST, LIBRARY_SCHEMA);
  for (const path of list.sheets) {
    if (!only.some((start) => path.startsWith(start))) continue;
    const said = parsed<LibrarySheet>(`${path}.sheet.json`, SHEET_SCHEMA);
    const picture = Buffer.from(read(`${path}.png`));
    if (sha256(picture) !== said.picture) {
      throw new Error(`${path}.png is not the picture that ${path}.sheet.json is about.`);
    }
    if (all.sheets.has(said.sheet)) throw new Error(`Two sheets are called ${said.sheet}.`);
    all.sheets.set(said.sheet, withRims(PNG.sync.read(picture)));
    for (const thing of said.things) {
      if (all.things.has(thing.id)) throw new Error(`Two things are called ${thing.id}.`);
      all.things.set(thing.id, thing);
      all.props[thing.id] = propOf(said.sheet, thing);
    }
  }
  return all;
}
