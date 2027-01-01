import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import {
  drawMapOverview,
  drawMapPicture,
  MAX_OVERVIEW_SIDE,
} from "../src/map-builder/map-picture.ts";

const config = {
  internalMapStorageUrl: "http://maps:3000",
  publicMapStorageUrl: "https://maps.example.com",
  playUrl: "https://play.example.com",
  mapStorageAuthenticationToken: "test-token",
} as ApiConfig;
const room = "maps/town.wam";
let files: Map<string, Buffer | string>;
let asked: { url: string; auth: string | null }[];
const read: typeof fetch = async (input, init) => {
  const url = String(input);
  asked.push({ url, auth: new Headers(init?.headers).get("authorization") });
  const bytes = files.get(url);
  return bytes === undefined
    ? new Response(null, { status: 404 })
    : new Response(typeof bytes === "string" ? bytes : new Uint8Array(bytes));
};
const tileLayer = (data: number[], extra: object = {}) => ({
  name: "ground",
  type: "tilelayer",
  data,
  ...extra,
});
const fill = async (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();
const serve = (width: number, height: number, layers: object[], extra: object = {}) => {
  files.set(
    "http://maps:3000/maps/town.wam",
    JSON.stringify({ areas: [], mapUrl: "town.tmj?v=one", entities: {}, ...extra }),
  );
  files.set(
    "http://maps:3000/maps/town.tmj?v=one",
    JSON.stringify({
      width,
      height,
      tilewidth: 32,
      tileheight: 32,
      layers,
      tilesets: [{ firstgid: 1, columns: 1, tilewidth: 32, tileheight: 32, image: "tile.png" }],
    }),
  );
};
const pixels = async (png: Buffer) => {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return (x: number, y: number) => [
    ...data.subarray(
      (y * info.width + x) * info.channels,
      (y * info.width + x) * info.channels + 3,
    ),
  ];
};

beforeEach(async () => {
  asked = [];
  files = new Map([["http://maps:3000/maps/tile.png", await fill(32, 32, "red")]]);
});

describe("published navigation picture rendering", () => {
  it("shares the staff picture's tile flips, prop depth and roof ordering in room pixels", async () => {
    const source = Buffer.alloc(32 * 32 * 4);
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 32; x++) {
        source.set([x < 16 ? 255 : 0, y < 16 ? 255 : 0, 0, 255], (y * 32 + x) * 4);
      }
    files.set(
      "http://maps:3000/maps/tile.png",
      await sharp(source, { raw: { width: 32, height: 32, channels: 4 } })
        .png()
        .toBuffer(),
    );
    files.set(
      "https://play.example.com/props/one.json",
      JSON.stringify({
        collectionName: "plain",
        collection: [{ id: "one", imagePath: "one.png" }],
      }),
    );
    files.set("https://play.example.com/props/one.png", await fill(16, 40, "blue"));
    serve(
      2,
      2,
      [
        tileLayer([0xa0000001, 1, 1, 1]),
        { name: "floorLayer", type: "objectgroup" },
        tileLayer([0, 0, 0, 1], { name: "roof" }),
      ],
      {
        entities: { one: { x: 32, y: 16, prefabRef: { id: "one" } } },
        entityCollections: [{ url: "https://play.example.com/props/one.json" }],
      },
    );
    const picture = await drawMapOverview(config, room, read);
    const staff = await drawMapPicture(config, room, 32, undefined, read);
    expect(picture).toMatchObject({
      width: 64,
      height: 64,
      missing: 0,
      bounds: { x: 0, y: 0, width: 64, height: 64 },
    });
    expect(picture.png).toEqual(staff.png);
    const at = await pixels(picture.png);
    expect(at(32, 16)).toEqual([0, 0, 255]);
    expect(at(32, 32)).toEqual([255, 255, 0]);
    expect(
      asked.filter(({ url }) => url.startsWith("https://play.")).every(({ auth }) => auth === null),
    ).toBe(true);
  });

  it("draws 126 tile layers without charging hidden layers or metadata to the art limit", async () => {
    files.set(
      "http://maps:3000/maps/tile.png",
      await sharp({ create: { width: 32, height: 32, channels: 4, background: "red" } })
        .composite([{ input: await fill(16, 32, "blue"), left: 16, top: 0 }])
        .png()
        .toBuffer(),
    );
    serve(2, 2, [
      tileLayer([1, 1, 1, 1]),
      ...Array.from({ length: 124 }, () => tileLayer([0, 0, 0, 0])),
      { name: "floorLayer", type: "objectgroup" },
      tileLayer([0, 0x80000001, 0, 0]),
      tileLayer([0x80000001, 0, 0, 0], { visible: false }),
      tileLayer([0x80000001, 0, 0, 0], { opacity: 0 }),
      { name: "areas", type: "objectgroup", objects: [] },
    ]);

    const picture = await drawMapOverview(config, room, read);
    const staff = await drawMapPicture(config, room, 32, undefined, read);
    expect(picture).toMatchObject({ width: 64, height: 64, missing: 0 });
    expect(picture.png).toEqual(staff.png);
    const at = await pixels(picture.png);
    expect(at(0, 0)).toEqual([255, 0, 0]);
    expect(at(16, 0)).toEqual([0, 0, 255]);
    expect(at(32, 0)).toEqual([0, 0, 255]);
    expect(at(48, 0)).toEqual([255, 0, 0]);
  });

  it("allows exactly 128 visible tile layers among 512 visited layers", async () => {
    serve(1, 1, [
      ...Array.from({ length: 128 }, () => tileLayer([1])),
      ...Array.from({ length: 192 }, () => tileLayer([1], { visible: false })),
      ...Array.from({ length: 192 }, () => ({ type: "objectgroup", objects: [] })),
    ]);
    const picture = await drawMapOverview(config, room, read);
    expect(picture).toMatchObject({ width: 32, height: 32, missing: 0 });
    expect((await pixels(picture.png))(0, 0)).toEqual([255, 0, 0]);
  });

  it.each([
    ["hidden", () => tileLayer([1], { visible: false })],
    ["metadata", () => ({ type: "objectgroup", objects: [] })],
  ])("bounds traversal even when all 513 layers are %s", async (_name, layer) => {
    serve(
      1,
      1,
      Array.from({ length: 513 }, () => layer()),
    );
    await expect(drawMapOverview(config, room, read)).rejects.toThrow("too many layers");
  });

  it("rejects 129 visible tile layers even within the traversal and cell-work budgets", async () => {
    serve(
      1,
      1,
      Array.from({ length: 129 }, () => tileLayer([1])),
    );
    await expect(drawMapOverview(config, room, read)).rejects.toThrow("too many layers");
  });

  it.each([16, 17])("keeps the nesting limit at depth 16 (depth %i)", async (depth) => {
    let layers: object[] = [tileLayer([1])];
    for (let i = 0; i < depth; i++) layers = [{ type: "group", layers }];
    serve(1, 1, layers);
    const picture = drawMapOverview(config, room, read);
    if (depth === 16) expect(await picture).toMatchObject({ width: 32, height: 32, missing: 0 });
    else await expect(picture).rejects.toThrow("layers could not be drawn");
  });

  it("keeps the four-million-cell work limit across otherwise bounded tile layers", async () => {
    // Short tile data still reserves the full map's cells for each visible layer.
    serve(
      1000,
      1000,
      Array.from({ length: 4 }, () => tileLayer([])),
    );
    expect(await drawMapOverview(config, room, read)).toMatchObject({
      width: MAX_OVERVIEW_SIDE,
      height: MAX_OVERVIEW_SIDE,
      missing: 0,
    });
    serve(
      1000,
      1000,
      Array.from({ length: 5 }, () => tileLayer([])),
    );
    await expect(drawMapOverview(config, room, read)).rejects.toThrow("tiles could not be drawn");
  });

  it("renders a town larger than a native texture directly at a bounded size", async () => {
    // At 32 pixels per tile this would require a 1.6 GB RGB native canvas.
    const width = 1024;
    const height = 512;
    const data = Array.from(
      { length: width * height },
      (_, i) =>
        1 + (i % width >= width / 2 ? 1 : 0) + (Math.floor(i / width) >= height / 2 ? 2 : 0),
    );
    serve(width, height, [tileLayer(data)]);
    files.set(
      "http://maps:3000/maps/tile.png",
      await sharp({ create: { width: 64, height: 64, channels: 4, background: "red" } })
        .composite([
          { input: await fill(32, 32, "green"), left: 32, top: 0 },
          { input: await fill(32, 32, "blue"), left: 0, top: 32 },
          { input: await fill(32, 32, "white"), left: 32, top: 32 },
        ])
        .png()
        .toBuffer(),
    );
    const map = JSON.parse(String(files.get("http://maps:3000/maps/town.tmj?v=one")));
    map.tilesets[0].columns = 2;
    files.set("http://maps:3000/maps/town.tmj?v=one", JSON.stringify(map));
    const picture = await drawMapOverview(config, room, read);
    expect(picture).toMatchObject({
      width: MAX_OVERVIEW_SIDE,
      height: MAX_OVERVIEW_SIDE / 2,
      missing: 0,
      bounds: { x: 0, y: 0, width: width * 32, height: height * 32 },
    });
    const at = await pixels(picture.png);
    expect(at(0, 0)).toEqual([255, 0, 0]);
    expect(at(1535, 0)).toEqual([0, 128, 0]);
    expect(at(768, 384)).toEqual([255, 255, 255]);
    expect(at(0, 767)).toEqual([0, 0, 255]);
    expect(at(1535, 767)).toEqual([255, 255, 255]);
  });

  it("reports missing tile art and missing static props instead of claiming a complete picture", async () => {
    files.delete("http://maps:3000/maps/tile.png");
    serve(2, 2, [tileLayer([1, 1, 1, 1])], {
      entities: { absent: { x: 0, y: 0, prefabRef: { id: "absent" } } },
    });
    expect((await drawMapOverview(config, room, read)).missing).toBeGreaterThan(0);
  });

  it("reports GIDs beyond a readable atlas", async () => {
    serve(2, 2, [tileLayer([1, 2, 1, 1])]);
    expect((await drawMapOverview(config, room, read)).missing).toBeGreaterThan(0);
  });

  it("reports unsupported external tile art without fetching a foreign host", async () => {
    serve(1, 1, [tileLayer([1])]);
    const map = JSON.parse(String(files.get("http://maps:3000/maps/town.tmj?v=one")));
    map.tilesets[0].image = "https://elsewhere.example.com/art.png";
    files.set("http://maps:3000/maps/town.tmj?v=one", JSON.stringify(map));
    expect((await drawMapOverview(config, room, read)).missing).toBeGreaterThan(0);
    expect(asked.some(({ url }) => url.includes("elsewhere"))).toBe(false);
  });

  it.each([
    ["image layers", 1, 1, [{ type: "imagelayer", image: "scene.png" }]],
    ["infinite tile chunks", 1, 1, [{ type: "tilelayer", chunks: [] }]],
    ["unbounded cells", 2000, 2000, []],
    ["offset tile layers", 1, 1, [tileLayer([1], { offsetx: 32 })]],
  ])("falls back for %s", async (_name, width, height, layers) => {
    serve(width as number, height as number, layers as object[]);
    await expect(drawMapOverview(config, room, read)).rejects.toThrow();
  });
});
