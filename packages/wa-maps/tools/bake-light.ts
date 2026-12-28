/**
 * Bake a built room's shadows and lights in place.
 *
 *   tsx tools/bake-light.ts <room.tmj> [--wam <room.wam>] [--collections <dir>]
 *                           [--mode sun|indoor]
 *
 * Reads the room's TMJ and the tileset pictures it names (beside the TMJ),
 * writes `tilesets/<room>-light[.<buildId>].png` and rewrites the TMJ with the
 * shadow layers and the list of lights. With --wam and --collections, the
 * hand-placed props in that WAM cast shadows too.
 * Safe to run again on its own output.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PNG } from "pngjs";
import {
  bakeLight,
  isLightMode,
  type Pixels,
  type PlacedSprite,
  type TmjLike,
} from "../src/light/bake.ts";
import { ROOM_LIGHT_PROPERTY, roomLightFor } from "../src/light/room-light.ts";
import { lightTilesByTileset } from "../src/light/sources.ts";

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

function readPng(path: string): Pixels {
  const png = PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, data: png.data };
}

function collectionImages(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder)) {
      const path = join(folder, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith(".json")) {
        try {
          const data = JSON.parse(readFileSync(path, "utf8")) as {
            collection?: { id?: string; imagePath?: string }[];
          };
          for (const item of data.collection ?? []) {
            if (item.id && item.imagePath) out.set(item.id, join(folder, item.imagePath));
          }
        } catch {
          // Not a collection file.
        }
      }
    }
  };
  walk(dir);
  return out;
}

function main(): void {
  const args = process.argv.slice(2);
  const tmjPath = args[0];
  if (!tmjPath || tmjPath.startsWith("--")) {
    throw new Error(
      "usage: bake-light.ts <room.tmj> [--wam f] [--collections dir] [--mode sun|indoor]",
    );
  }
  const asked = option(args, "--mode");
  const mode = isLightMode(asked) ? asked : "sun";
  const wamPath = option(args, "--wam");
  const collectionsDir = option(args, "--collections");
  const tmj = JSON.parse(readFileSync(tmjPath, "utf8")) as TmjLike & {
    properties?: { name: string; type: string; value: unknown }[];
  };
  const room = basename(tmjPath).replace(/\.tmj$/, "");
  const buildId = tmj.properties?.find((p) => p.name === "buildId")?.value;
  const tilesetName = `${room}-light`;
  const imageName =
    typeof buildId === "string"
      ? `tilesets/${tilesetName}.${buildId}.png`
      : `tilesets/${tilesetName}.png`;

  const sprites: PlacedSprite[] = [];
  if (wamPath) {
    const wam = JSON.parse(readFileSync(wamPath, "utf8")) as {
      entities?: Record<string, { x: number; y: number; prefabRef?: { id?: string } }>;
    };
    const images = collectionsDir ? collectionImages(collectionsDir) : new Map<string, string>();
    for (const entity of Object.values(wam.entities ?? {})) {
      const id = entity.prefabRef?.id ?? "";
      const imagePath = images.get(id);
      let pixels: Pixels | undefined;
      try {
        pixels = imagePath ? readPng(imagePath) : undefined;
      } catch {
        pixels = undefined;
      }
      sprites.push({ name: id.split(":").pop() ?? id, x: entity.x, y: entity.y, pixels });
    }
  }

  const columns = new Map(tmj.tilesets.map((ts) => [ts.name, ts.columns]));
  const result = bakeLight(
    tmj,
    (ts) => readPng(join(dirname(tmjPath), ts.image.split("?")[0]!.split("#")[0]!)),
    lightTilesByTileset((name) => columns.get(name)),
    sprites,
    { name: tilesetName, image: imageName },
    mode,
  );
  const png = new PNG({ width: result.atlas.width, height: result.atlas.height });
  png.data = Buffer.from(result.atlas.data);
  writeFileSync(join(dirname(tmjPath), imageName), PNG.sync.write(png));
  tmj.properties = [
    ...(tmj.properties ?? []).filter(({ name }) => name !== ROOM_LIGHT_PROPERTY),
    {
      name: ROOM_LIGHT_PROPERTY,
      type: "string",
      value: JSON.stringify(roomLightFor(tmj.tilesets, result, mode)),
    },
  ];
  writeFileSync(tmjPath, JSON.stringify(tmj));
  console.log(
    `${room}: ${mode}, ${result.lights.length} lights, ${result.tiles} light tiles, ` +
      `${result.atlas.width}x${result.atlas.height}`,
  );
}

main();
