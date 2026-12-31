import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NO_GAME_ROOMS, useGameRooms } from "@manytowns/wa-maps/src/game-rooms.ts";
import { wayOutTo } from "@manytowns/wa-maps/src/plan/bundle.ts";
import { blankPlan } from "@manytowns/wa-maps/src/plan/edit.ts";
import { blankRoom } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { deterministicUuid } from "@manytowns/wa-maps/src/wam.ts";
import { blankArt } from "@manytowns/wa-maps/test/fixtures/blank-art.ts";
import {
  TEST_ROOM_FLOOR,
  TEST_ROOM_PROPS,
  TEST_ROOM_WALL,
} from "@manytowns/wa-maps/test/fixtures/room-materials.ts";
import { BOARDS } from "@manytowns/wa-maps/src/plan/compile-room.ts";
import { buildMap, BuildMapError, type BuildMapJob } from "../src/map-builder/build-map.ts";
import { buildMapInWorker } from "../src/map-builder/run-build.ts";
import type { OverlayWam } from "@manytowns/wa-maps/tools/merge-overlays.ts";
import { zipFiles } from "../src/map-builder/zip.ts";

const TOKEN = "map-storage-token";
const GAME = { ...NO_GAME_ROOMS, town: "millbrook" };
useGameRooms(GAME);
let server: Server;
let job: BuildMapJob;
/** Files in the pretend map storage. */
let files: Map<string, Buffer>;
let uploads: { directory: string; files: Map<string, Buffer> }[];
let refuse: number | undefined;
/** Rooms changed where they are, in the order they were. */
let changes: { method: string; path: string; wam: OverlayWam }[];

/** Reads the uncompressed zips this module writes, by their directory. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const end = zip.length - 22;
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const from = local + 30 + zip.readUInt16LE(local + 26);
    out.set(name, zip.subarray(from, from + size));
    at += 46 + nameLength;
  }
  return out;
}

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url!, "http://x.test");
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401).end("no");
      return;
    }
    if (request.method === "POST" && pathname === "/upload") {
      const form = await new Response(new Uint8Array(await body(request)), {
        headers: { "content-type": request.headers["content-type"]! },
      }).formData();
      if (refuse) {
        response.writeHead(refuse).end("Invalid WAM");
        return;
      }
      const zip = Buffer.from(await (form.get("file") as File).arrayBuffer());
      uploads.push({ directory: String(form.get("directory")), files: unzip(zip) });
      response.end("ok");
      return;
    }
    if (request.method === "PATCH" || request.method === "PUT") {
      const path = pathname.slice(1);
      const sent = await body(request);
      let wam: Record<string, unknown>;
      if (request.method === "PUT") {
        const form = await new Response(new Uint8Array(sent), {
          headers: { "content-type": request.headers["content-type"]! },
        }).formData();
        wam = JSON.parse(await (form.get("file") as File).text());
      } else {
        wam = JSON.parse(files.get(path)!.toString("utf8"));
        for (const { op, path: at, value } of JSON.parse(sent.toString("utf8"))) {
          const key = String(at).slice(1);
          if (op === "add") wam[key] = value;
          else if (!isDeepStrictEqual(wam[key], value)) {
            response.writeHead(400).end("test failed");
            return;
          }
        }
      }
      files.set(path, Buffer.from(JSON.stringify(wam)));
      changes.push({ method: request.method, path, wam });
      response.end("ok");
      return;
    }
    if (pathname === "/maps") {
      const maps = [...files.keys()].filter((path) => path.endsWith(".wam"));
      response.end(JSON.stringify({ maps: Object.fromEntries(maps.map((path) => [path, {}])) }));
      return;
    }
    const art = /^\/maps\/lobby\/tilesets\/(.+)\.r7\.png$/u.exec(pathname)?.[1];
    const found = art ? Buffer.from(blankArt(art)) : files.get(pathname.slice(1));
    if (found) response.end(found);
    else response.writeHead(404).end("no");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
});

afterAll(() => server.close());

/** The town as the last release left it. */
const town = (): OverlayWam => ({
  mapUrl: "./millbrook.tmj?v=r7",
  entities: { lamp: { x: 32, y: 32, prefabRef: { id: "x", collectionName: "c" } } },
  areas: [
    {
      id: deterministicUuid("area/millbrook-ooc"),
      name: "millbrook-ooc",
      x: 0,
      y: 0,
      width: 1280,
      height: 960,
      properties: [
        { id: "p", type: "matrixRoomPropertyData", serverData: { matrixRoomId: "!town:x.test" } },
      ],
    },
  ],
});

const field = (): MapPlan => ({
  ...blankPlan("Field", 40, 30),
  areas: [
    { name: "road", x: 10, y: 10, w: 2, h: 1, exit: { url: wayOutTo("maps/millbrook.wam") } },
  ],
});

beforeEach(() => {
  uploads = [];
  changes = [];
  refuse = undefined;
  files = new Map([
    ["maps/millbrook.wam", Buffer.from(JSON.stringify(town()))],
    [
      "maps/lobby/module-lobby.wam",
      Buffer.from(JSON.stringify({ mapUrl: "./module-lobby.tmj?v=r7", areas: [] })),
    ],
    [
      "maps/lobby/module-lobby.tmj",
      Buffer.from(JSON.stringify({ properties: [{ name: "buildId", value: "r7" }] })),
    ],
  ]);
  job = {
    slug: "field",
    plan: field(),
    game: GAME,
    internalMapStorageUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    mapStorageAuthenticationToken: TOKEN,
    publicMapStorageUrl: "https://maps.example.test",
    playUrl: "https://play.example.test",
    appExternalUrl: "https://app.example.test",
  };
});

const wamOf = (path: string) => JSON.parse(uploads.at(-1)!.files.get(path)!.toString("utf8"));

// Every one of these compiles and draws a real map, and the first also starts a
// thread that loads the compiler: over five seconds on GitHub's machines.
describe("putting a map in map storage", { timeout: 30_000 }, () => {
  it("carries configured room materials through the build worker", async () => {
    const game = { ...GAME, props: TEST_ROOM_PROPS };
    useGameRooms(game);
    try {
      const room = blankRoom({
        key: "workroom",
        name: "Workroom",
        width: 12,
        height: 12,
        walls: TEST_ROOM_WALL,
        floor: TEST_ROOM_FLOOR,
        doorWidth: 2,
      });
      const built = await buildMapInWorker({
        ...job,
        game,
        plan: { ...job.plan, rooms: [room] },
      });
      expect(built.rooms.some(({ name }) => name === "Workroom")).toBe(true);
      const bytes = uploads[0]!.files.get("interiors/field/workroom.tmj")!;
      const tmj = JSON.parse(bytes.toString("utf8"));
      expect(tmj.tilesets.some(({ name }: { name: string }) => name === "props-town-room")).toBe(
        true,
      );
    } finally {
      useGameRooms(GAME);
    }
  });

  it("uploads the map to its own folder, on a thread of its own", async () => {
    const built = await buildMapInWorker(job);
    expect(built.rooms.map(({ path, name }) => [path, name])).toEqual([
      ["built/field/field.wam", "Field"],
    ]);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.directory).toBe("built/field");
    const names = [...uploads[0]!.files.keys()];
    expect(names).toContain("field.tmj");
    expect(names).toContain(`tilesets/lpcr-terrain.${built.buildId}.png`);
    expect(wamOf("field.wam").mapUrl).toBe(`./field.tmj?v=${built.buildId}`);
    expect(wamOf("field.wam").entityCollections.at(-1).url).toMatch(
      /^https:\/\/maps\.example\.test\//u,
    );
  });

  it("can lean on the release's art, and send only what was drawn for this map", async () => {
    const built = await buildMap({ ...job, sharesArt: true });
    const sent = uploads[0]!.files;
    const own = [...sent.keys()].filter((name) => name.endsWith(".png"));
    expect(own).not.toContain(`tilesets/lpcr-terrain.${built.buildId}.png`);
    expect([...sent.keys()]).not.toContain("field.tmj");
    expect(wamOf("field.wam").mapUrl).toBe(`./field.map?v=${built.buildId}`);
    const images = (JSON.parse(sent.get("field.map")!.toString()).tilesets as { image: string }[])
      .map(({ image }) => image)
      .sort();
    expect(images).toContain("../../maps/lobby/tilesets/lpcr-terrain.r7.png");
    // Every picture is either there already or in the upload.
    expect(images.filter((image) => !image.startsWith("../../maps/lobby/"))).toEqual(own.sort());
  });

  it("carries a refusal back from that thread", async () => {
    const plan = {
      ...job.plan,
      areas: [{ ...job.plan.areas[0]!, exit: { url: "../../maps/x.wam" } }],
    };
    await expect(buildMapInWorker({ ...job, plan })).rejects.toThrow(
      new BuildMapError('The way out "road" leads to a map the game does not have.'),
    );
    expect(uploads).toHaveLength(0);
  });

  it("keeps what staff placed in the map from the game", async () => {
    await buildMap(job);
    const served = wamOf("field.wam");
    served.entities = { lamp: { x: 32, y: 32, prefabRef: { id: "x", collectionName: "c" } } };
    served.areas.push({
      id: "0b5d3c5e-6c3e-4d0a-9b39-0f3d8a3c1f00",
      name: "drawn in the game",
      x: 0,
      y: 0,
      width: 32,
      height: 32,
      properties: [],
    });
    files.set("built/field/field.wam", Buffer.from(JSON.stringify(served)));

    // The road is gone from the plan, so it goes from the map too.
    await buildMap({ ...job, plan: { ...job.plan, areas: [] } });
    const after = wamOf("field.wam");
    expect(after.entities).toEqual(served.entities);
    const names = after.areas.map((area: { name: string }) => area.name);
    expect(names).toContain("drawn in the game");
    expect(names).not.toContain("road");
  });

  it("keeps a player's home theirs, and never builds one away under them", async () => {
    const unit = { name: "unit-1", x: 3, y: 5, w: 4, h: 3, claim: true };
    const homes = (area: typeof unit): MapPlan => ({
      ...job.plan,
      rooms: [
        {
          ...blankRoom({
            key: "homes",
            name: "Homes",
            width: 14,
            height: 12,
            walls: "wall.lpc.cabin",
            floor: BOARDS,
            doorWidth: 2,
          }),
          plot: "home",
          areas: [area],
        },
      ],
    });
    const path = "interiors/field/homes.wam";
    await buildMap({ ...job, plan: homes(unit) });
    const served = wamOf(path);
    expect(served.vendor.manytowns.plotType).toBe("home");
    const claim = served.areas
      .find((area: { name: string }) => area.name === "unit-1")
      .properties.find(({ type }: { type: string }) => type === "personalAreaPropertyData");
    claim.ownerId = "a-player";
    files.set(`built/field/${path}`, Buffer.from(JSON.stringify(served)));

    await buildMap({ ...job, plan: homes(unit) });
    expect(JSON.stringify(wamOf(path))).toContain('"ownerId":"a-player"');
    const before = uploads.length;
    await expect(buildMap({ ...job, plan: homes({ ...unit, x: 5 }) })).rejects.toThrow(
      '"unit-1" in "Homes" belongs to a player.',
    );
    await expect(buildMap(job)).rejects.toThrow('"unit-1" in "Homes" belongs to a player.');
    expect(uploads).toHaveLength(before);
  });

  describe("the town", () => {
    const shop = blankRoom({
      key: "shop",
      name: "Shop",
      width: 14,
      height: 12,
      walls: "wall.lpc.cabin",
      floor: BOARDS,
      doorWidth: 2,
    });
    const millbrook = (rooms: MapPlan["rooms"] = []): BuildMapJob => ({
      ...job,
      slug: "millbrook",
      plan: { ...blankPlan("Millbrook", 40, 30), rooms },
    });

    it("keeps its addresses and what staff placed there", async () => {
      const built = await buildMap(millbrook([shop]));
      expect(built.rooms.map(({ path }) => path)).toEqual([
        "maps/millbrook.wam",
        "maps/interiors/millbrook/shop.wam",
      ]);
      expect(uploads.map(({ directory }) => directory)).toEqual(["built/millbrook"]);
      const names = [...uploads[0]!.files.keys()];
      expect(names).toContain("millbrook.tmj");
      expect(names.filter((name) => name.endsWith(".wam"))).toEqual([]);

      // The room first, so the town's door never leads nowhere.
      expect(changes.map(({ method, path }) => [method, path])).toEqual([
        ["PUT", "maps/interiors/millbrook/shop.wam"],
        ["PATCH", "maps/millbrook.wam"],
      ]);
      const [inside, outside] = changes.map(({ wam }) => wam);
      expect(inside!["mapUrl"]).toBe(
        `../../../built/millbrook/interiors/millbrook/shop.tmj?v=${built.buildId}`,
      );
      expect(outside!["mapUrl"]).toBe(`../built/millbrook/millbrook.tmj?v=${built.buildId}`);
      expect(outside!.entities).toEqual(town().entities);
      // The old chat went with its server (R253).
      expect(JSON.stringify(outside)).not.toContain("matrixRoom");
    });

    it("is left alone when a room would be a new place for homes", async () => {
      await expect(buildMap(millbrook([{ ...shop, plot: "home" }]))).rejects.toThrow(
        '"Shop" would be a new place for homes in the town',
      );
      expect([uploads, changes]).toEqual([[], []]);
    });

    it("does not write over a change made while it was being built", async () => {
      const meddling: typeof fetch = async (input, init) => {
        if (init?.method === "PATCH") {
          files.set("maps/millbrook.wam", Buffer.from(JSON.stringify({ ...town(), entities: {} })));
        }
        return fetch(input, init);
      };
      await expect(buildMap(millbrook(), meddling)).rejects.toThrow(
        /Somebody may have changed something there just now.*Put the map in the game again/u,
      );
      expect(changes).toEqual([]);
      await buildMap(millbrook());
      expect(changes[0]!.wam.entities).toEqual({});
    });
  });

  it("changes nothing when what is there now cannot be read", async () => {
    files.set("built/field/field.wam", Buffer.from("not json"));
    await expect(buildMap(job)).rejects.toThrow(/could not be read, so nothing was changed/u);
    files.delete("maps/lobby/module-lobby.tmj");
    await expect(buildMap(job)).rejects.toThrow(/map storage did not answer/u);
    expect(uploads).toHaveLength(0);
  });

  it("says when the upload is refused", async () => {
    refuse = 400;
    const failed = buildMap(job);
    await expect(failed).rejects.toThrow("The game's map storage did not accept the map.");
    await expect(failed).rejects.toMatchObject({
      cause: new Error("map-storage upload returned HTTP 400: Invalid WAM"),
    });
  });
});

describe("the zip", () => {
  it("gives every file back, and the same bytes for the same files", () => {
    const some = new Map([
      ["a.txt", Buffer.from("one")],
      ["deep/b\u00e9.txt", Buffer.from("two")],
      ["empty", Buffer.alloc(0)],
    ]);
    const zip = zipFiles(some);
    expect(unzip(zip)).toEqual(some);
    expect(zipFiles(some).equals(zip)).toBe(true);
  });
});
