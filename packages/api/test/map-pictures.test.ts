import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import { drawMapPicture, MapPictureError } from "../src/map-builder/map-picture.ts";
import { registerMapPicturesRoutes, type PictureRoom } from "../src/routes/manager/map-pictures.ts";

let frozen = false;
vi.mock("../src/release-freeze.ts", async (original) => {
  const real = await original<typeof import("../src/release-freeze.ts")>();
  return {
    ...real,
    withReleaseStaffMutation: (_config: unknown, run: () => Promise<unknown>) => {
      if (frozen) throw new real.ReleaseFreezeActiveError();
      return run();
    },
  };
});

const config = {
  brandName: "Manytowns",
  appExternalUrl: "https://app.example.test",
  internalMapStorageUrl: "http://map-storage:3000",
  publicMapStorageUrl: "https://maps.example.test",
  playUrl: "https://play.example.test",
  mapStorageAuthenticationToken: "secret-token",
} as ApiConfig;

type Rgba = [number, number, number, number];
const RED: Rgba = [255, 0, 0, 255];
const GREEN: Rgba = [0, 255, 0, 255];
const BLUE: Rgba = [0, 0, 255, 255];
const WHITE: Rgba = [255, 255, 255, 255];

const png = (width: number, pixels: Rgba[]) =>
  sharp(Buffer.from(pixels.flat()), {
    raw: { width, height: pixels.length / width, channels: 4 },
  })
    .png()
    .toBuffer();

/** Tiles are two pixels wide. Tile 1 has four colours, 2 is white, 3 is blue. */
const sheet = () =>
  png(6, [...[RED, GREEN, WHITE, WHITE, BLUE, BLUE], ...[BLUE, WHITE, WHITE, WHITE, BLUE, BLUE]]);

const layer = (name: string, data: number[], extra: object = {}) => ({
  name,
  type: "tilelayer",
  visible: true,
  opacity: 1,
  data,
  ...extra,
});
const FLOOR = { name: "floorLayer", type: "objectgroup", visible: true, opacity: 1 };

let layers: object[];
let entities: Record<string, object>;
let mapUrl: string;
let files: Map<string, Buffer | string>;
let asked: { url: string; auth: string | null }[];
let uploads: { directory: string; zip: Buffer }[];
let uploadStatus: number;

const storage: typeof fetch = async (input, init) => {
  const url = String(input);
  asked.push({ url, auth: new Headers(init?.headers).get("authorization") });
  if (init?.method === "POST") {
    const form = init.body as FormData;
    uploads.push({
      directory: String(form.get("directory")),
      zip: Buffer.from(await (form.get("file") as Blob).arrayBuffer()),
    });
    return new Response("", { status: uploadStatus });
  }
  const file = files.get(url);
  return file === undefined
    ? new Response("", { status: 404 })
    : new Response(typeof file === "string" ? file : new Uint8Array(file));
};

function serve(width = 2, height = 2) {
  files.set(
    "http://map-storage:3000/maps/a.wam",
    JSON.stringify({
      mapUrl,
      areas: [],
      entities,
      entityCollections: [
        { url: "https://maps.example.test/maps/c/ours.json", type: "file" },
        { url: "https://play.example.test/c/Office.json", type: "file" },
        { url: "https://elsewhere.example/c/x.json", type: "file" },
      ],
    }),
  );
  files.set(
    "http://map-storage:3000/maps/a.tmj?v=1",
    JSON.stringify({
      width,
      height,
      tilewidth: 2,
      tileheight: 2,
      layers,
      tilesets: [{ firstgid: 1, columns: 3, tilewidth: 2, tileheight: 2, image: "t/sheet.png" }],
    }),
  );
}

/** The colour of each tile corner of the picture, by pixel of the room. */
async function look(tileSize = 32, area?: { x: number; y: number; width: number; height: number }) {
  const picture = await drawMapPicture(config, "maps/a.wam", tileSize, area, storage);
  const { data, info } = await sharp(picture.png).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => {
    const from = ((y * tileSize) / 2) * info.width + (x * tileSize) / 2;
    return [...data.subarray(from * info.channels, from * info.channels + 3)];
  };
  return { picture, at };
}
const rgb = ([r, g, b]: Rgba) => [r, g, b];

beforeEach(async () => {
  frozen = false;
  uploadStatus = 200;
  asked = [];
  uploads = [];
  entities = {};
  mapUrl = "./a.tmj?v=1";
  layers = [layer("ground", [1, 2, 3, 0])];
  files = new Map<string, Buffer | string>([
    ["http://map-storage:3000/maps/t/sheet.png", await sheet()],
    ["http://map-storage:3000/maps/c/red.png", await png(1, [RED, RED])],
    ["https://play.example.test/c/green.png", await png(1, [GREEN])],
    [
      "http://map-storage:3000/maps/c/ours.json",
      JSON.stringify({
        collectionName: "Ours",
        collection: [{ id: "red", name: "r", color: "c", direction: "Down", imagePath: "red.png" }],
      }),
    ],
    [
      "https://play.example.test/c/Office.json",
      JSON.stringify({
        collectionName: "Office",
        collection: [{ name: "Plant", color: "any", direction: "Down", imagePath: "green.png" }],
      }),
    ],
  ]);
});

describe("drawing a room", () => {
  it("draws every tile at the size asked for", async () => {
    serve();
    const { picture, at } = await look(64);
    expect([picture.width, picture.height, picture.missing]).toEqual([128, 128, 0]);
    expect(at(0, 0)).toEqual(rgb(RED));
    expect(at(1, 0)).toEqual(rgb(GREEN));
    expect(at(0, 1)).toEqual(rgb(BLUE));
    expect(at(2, 0)).toEqual(rgb(WHITE));
    expect(at(2, 2)).toEqual([0, 0, 0]);
  });

  it("draws only the part that was marked", async () => {
    serve();
    const { picture, at } = await look(32, { x: 0, y: 1, width: 1, height: 1 });
    expect([picture.width, picture.height]).toEqual([32, 32]);
    expect(at(0, 0)).toEqual(rgb(BLUE));
  });

  it.each([
    ["across", 0x80000000, [GREEN, RED, WHITE, BLUE]],
    ["down", 0x40000000, [BLUE, WHITE, RED, GREEN]],
    ["corner to corner", 0x20000000, [RED, BLUE, GREEN, WHITE]],
    ["a quarter turn right", 0xa0000000, [BLUE, RED, WHITE, GREEN]],
  ])("turns a tile %s", async (_name, flag, want) => {
    layers = [layer("ground", [flag + 1, 0, 0, 0])];
    serve();
    const { at } = await look();
    expect([at(0, 0), at(1, 0), at(0, 1), at(1, 1)]).toEqual((want as Rgba[]).map(rgb));
  });

  it("leaves hidden layers out and draws thin ones thin", async () => {
    layers = [
      layer("ground", [2, 2, 2, 2]),
      layer("evening", [3, 3, 3, 3], { visible: false }),
      { name: "g", type: "group", visible: true, opacity: 0.5, layers: [layer("x", [3, 0, 0, 0])] },
    ];
    serve();
    const { at } = await look();
    expect(at(0, 0)).toEqual([128, 128, 255]);
    expect(at(2, 0)).toEqual(rgb(WHITE));
  });

  it("stacks placed things by their feet, over the ground and under the roofs", async () => {
    layers = [layer("ground", [2, 2, 2, 2]), FLOOR, layer("above", [0, 0, 3, 0])];
    entities = {
      front: { x: 0, y: 0, prefabRef: { collectionName: "Ours", id: "red" } },
      behind: { x: 0, y: 0, prefabRef: { collectionName: "Office", id: "Office:Plant:any:Down" } },
      roofed: { x: 1, y: 2, prefabRef: { collectionName: "Ours", id: "red" } },
      edge: { x: 3, y: -1, prefabRef: { collectionName: "Ours", id: "red" } },
    };
    serve();
    const { picture, at } = await look();
    expect(picture.missing).toBe(0);
    expect(at(0, 0)).toEqual(rgb(RED));
    expect(at(0, 1)).toEqual(rgb(RED));
    expect(at(1, 2)).toEqual(rgb(BLUE));
    expect(at(3, 0)).toEqual(rgb(RED));
  });

  it("counts things it could not draw, and never asks other sites for them", async () => {
    entities = {
      gone: { x: 0, y: 0, prefabRef: { collectionName: "Ours", id: "nothing" } },
      foreign: { x: 0, y: 0, prefabRef: { collectionName: "X", id: "x" } },
    };
    serve();
    const { picture } = await look();
    expect(picture.missing).toBe(2);
    expect((await look(32, { x: 1, y: 1, width: 1, height: 1 })).picture.missing).toBe(0);
    expect(asked.some(({ url }) => url.includes("elsewhere"))).toBe(false);
  });

  it("gives the storage token to our map storage only", async () => {
    entities = {
      a: { x: 0, y: 0, prefabRef: { collectionName: "Office", id: "Office:Plant:any:Down" } },
    };
    serve();
    await look();
    const play = asked.filter(({ url }) => url.startsWith("https://play."));
    expect(play).toHaveLength(2);
    expect(play.every(({ auth }) => auth === null)).toBe(true);
  });

  it("won't follow a room to a map kept elsewhere", async () => {
    mapUrl = "https://elsewhere.example/a.tmj";
    serve();
    await expect(look()).rejects.toThrow(MapPictureError);
    expect(asked.some(({ url }) => url.includes("elsewhere"))).toBe(false);
  });

  it("refuses a picture too big, or an area past the edge", async () => {
    layers = [layer("ground", Array<number>(130).fill(2))];
    serve(130, 1);
    await expect(look(32)).rejects.toThrow("128 tiles each way");
    await expect(look(32, { x: 129, y: 0, width: 2, height: 1 })).rejects.toThrow("past the edge");
  });
});

describe("the Map pictures page", () => {
  let app: FastifyInstance;
  const room = (id: string, extra: Partial<PictureRoom> = {}): PictureRoom => ({
    id,
    name: `Room ${id}`,
    path: `maps/${id}.wam`,
    visibility: "public",
    retiredAt: null,
    behindDoor: false,
    ...extra,
  });
  const make = (body: object) =>
    app.inject({ method: "POST", url: "/map-pictures", payload: body });

  beforeEach(async () => {
    vi.stubGlobal("fetch", storage);
    app = Fastify();
    registerMapPicturesRoutes(app, config, async () => [
      room("a"),
      room("staff", { visibility: "staff" }),
      room("secret", { behindDoor: true, name: "<b>Cellar</b>" }),
      room("old", { retiredAt: new Date() }),
    ]);
    await app.ready();
    serve();
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await app.close();
  });

  it("offers the rooms in use, and marks the ones not everybody can see", async () => {
    const page = (await app.inject("/map-pictures?room=staff")).body;
    expect(page).toContain('<option value="a" data-path="maps/a.wam">');
    expect(page).toContain('data-path="maps/staff.wam" data-guarded="1" selected');
    expect(page).toContain('data-path="maps/secret.wam" data-guarded="1"');
    expect(page).toContain("&lt;b&gt;Cellar");
    expect(page).not.toContain("maps/old.wam");
  });

  it("stores each picture in a folder of its own and hands back its public link", async () => {
    const [first, second] = [
      await make({ room: "a", tileSize: 32, area: { x: 0, y: 0, width: 1, height: 1 } }),
      await make({ room: "a", tileSize: 32, area: null }),
    ];
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ width: 32, height: 32, missing: 0 });
    expect(second.json()).toMatchObject({ width: 64, height: 64 });
    expect(uploads[0]!.directory).toMatch(/^pictures\/[0-9a-f]{32}$/u);
    expect(uploads[1]!.directory).not.toBe(uploads[0]!.directory);
    expect(first.json().url).toBe(`https://maps.example.test/${uploads[0]!.directory}/map.png`);
    expect(uploads[0]!.zip.includes("map.png")).toBe(true);
  });

  it.each([
    [{ room: "old", tileSize: 32 }, 404],
    [{ room: "a", tileSize: 5000 }, 400],
    [{ room: "a", tileSize: 32, area: { x: -1, y: 0, width: 1, height: 1 } }, 400],
    [{ room: "a", tileSize: 32, area: { x: 0, y: 0, width: 0, height: 1 } }, 400],
    [{ room: "a", tileSize: 32, area: "all" }, 400],
    [{ room: "a", tileSize: 32, area: { x: 0, y: 0, width: 9, height: 1 } }, 422],
  ])("refuses %j", async (body, status) => {
    const answer = await make(body);
    expect(answer.statusCode).toBe(status);
    expect(answer.json().error).toBeTruthy();
    expect(uploads).toHaveLength(0);
  });

  it("makes one picture at a time", async () => {
    const both = await Promise.all([
      make({ room: "a", tileSize: 32 }),
      make({ room: "a", tileSize: 32 }),
    ]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect((await make({ room: "a", tileSize: 32 })).statusCode).toBe(200);
  });

  it("says so when the picture can't be stored, and stores nothing during a release", async () => {
    uploadStatus = 500;
    expect((await make({ room: "a", tileSize: 32 })).statusCode).toBe(502);
    uploads = [];
    frozen = true;
    expect((await make({ room: "a", tileSize: 32 })).statusCode).toBe(423);
    expect(uploads).toHaveLength(0);
  });
});
