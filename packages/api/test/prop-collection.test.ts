import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it } from "vitest";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { extrudeAtlas } from "@manytowns/wa-maps/src/process-assets.ts";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import {
  compareServedWorldPropCatalog,
  parseServedWorldPropCatalog,
} from "../src/asset-registry/served-prop-catalog.ts";
import { installPropCollection, propCollection } from "../src/map-builder/prop-collection.ts";
import { MapFiles } from "../src/map-store/files.ts";
import type { Platform } from "../src/map-store/platform.ts";
import { buildMapStore } from "../src/map-store/server.ts";

const TOKEN = "t".repeat(40);
const site = {
  internalMapStorageUrl: "http://map-storage",
  mapStorageAuthenticationToken: TOKEN,
  publicMapStorageUrl: "http://maps.test",
  playUrl: "http://play.test",
  appExternalUrl: "http://app.test",
};
const LIST = "maps/collections/props/PropCollection.json";
const engineSheets = join(REPO_ROOT, "assets/map-sheets");
// The tests' own list is empty, and this is about the real one.
delete process.env.MANYTOWNS_TEST_PROP_MANIFEST_PATH;
delete process.env.MANYTOWNS_TEST_PROP_TAXONOMY_PATH;
const engine = loadWorldPropManifest();

let folder: string;
let store: FastifyInstance;
let uploads = 0;

const ask: typeof fetch = async (input, init) => {
  const request = new Request(input as string, init);
  if (request.method === "POST") uploads++;
  const answer = await store.inject({
    method: request.method as "GET" | "POST",
    url: new URL(request.url).pathname,
    headers: Object.fromEntries(request.headers),
    ...(request.body ? { payload: Buffer.from(await request.arrayBuffer()) } : {}),
  });
  return new Response(new Uint8Array(answer.rawPayload), { status: answer.statusCode });
};
const read = (path: string) => store.inject({ method: "GET", url: `/${path}` });

beforeEach(async () => {
  uploads = 0;
  folder = await mkdtemp(join(tmpdir(), "prop-collection-"));
  const files = new MapFiles(join(folder, "maps"));
  await files.open();
  store = buildMapStore({
    files,
    platform: { whileOpen: (work: () => unknown) => work() } as unknown as Platform,
    playUrl: site.playUrl,
    token: TOKEN,
    registryToken: "r".repeat(40),
  });
});
afterEach(async () => {
  await store.close();
  await rm(folder, { recursive: true, force: true });
});

it("is every one of the engine's props with its picture, put in place once", async () => {
  expect((await read(LIST)).statusCode).toBe(404);
  expect(await installPropCollection(site, engineSheets, undefined, ask)).toBe(true);
  expect(engine.itemCount).toBeGreaterThan(1000);
  const parsed = parseServedWorldPropCatalog((await read(LIST)).json());
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  expect(compareServedWorldPropCatalog(engine, parsed.catalog)).toMatchObject({
    state: "current",
    itemCount: engine.itemCount,
  });
  for (const { imagePath, geometry } of engine.items.filter((_, index) => index % 60 === 0)) {
    const picture = await read(`maps/collections/props/${imagePath}`);
    expect(picture.headers["content-type"]).toBe("image/png");
    const { width, height } = await sharp(picture.rawPayload).metadata();
    expect([width, height]).toEqual([geometry.width * 32, geometry.height * 32]);
  }
  expect(await installPropCollection(site, engineSheets, undefined, ask)).toBe(false);
  expect(uploads).toBe(1);
}, 60_000);

it("gives way to what a release brought", async () => {
  await installPropCollection(site, engineSheets, undefined, ask);
  const released = join(folder, "maps", LIST);
  await mkdir(dirname(released), { recursive: true });
  await writeFile(released, "{}");
  expect((await read(LIST)).body).toBe("{}");
}, 60_000);

it("cuts a prop out of a finished sheet exactly, and leaves out one whose sheet isn't there", async () => {
  // Every pixel of the sheet says where it was.
  const [columns, rows] = [4, 3];
  type Picture = Parameters<typeof extrudeAtlas>[0];
  const [width, height] = [columns * 32, rows * 32];
  const plain = { width, height, data: Buffer.alloc(width * height * 4) } as unknown as Picture;
  for (let at = 0; at < plain.width * plain.height; at++) {
    plain.data.set([at % plain.width, Math.floor(at / plain.width), 7, 255], at * 4);
  }
  const finished = extrudeAtlas(plain, 32, 32, columns, rows);
  const raw = { width: finished.width, height: finished.height, channels: 4 as const };
  const version = "1".repeat(16);
  const sheets = join(folder, "sheets");
  await mkdir(join(sheets, "tilesets"), { recursive: true });
  await writeFile(join(sheets, "sheets.json"), JSON.stringify({ version, sheets: ["props-mill"] }));
  await writeFile(
    join(sheets, "tilesets", `props-mill.${version}.png`),
    await sharp(finished.data, { raw }).png().toBuffer(),
  );
  const [one, two] = engine.items as [(typeof engine.items)[0], (typeof engine.items)[0]];
  const sourceAtlas = { ...one.sourceAtlas, packName: "props-mill", columns, rows };
  const geometry = { ...one.geometry, x: 1, y: 1, width: 2, height: 2 };
  const manifest = { ...engine, items: [{ ...one, sourceAtlas, geometry }, two] };

  const files = new Map(await (await propCollection(manifest, sheets)).make());
  expect([...files.keys()]).toEqual(["version.json", "PropCollection.json", one.imagePath]);
  const { data, info } = await sharp(files.get(one.imagePath)!)
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect([info.width, info.height]).toEqual([64, 64]);
  for (let at = 0; at < 64 * 64; at++) {
    const expected = [32 + (at % 64), 32 + Math.floor(at / 64), 7, 255];
    if (!expected.every((value, index) => data[at * 4 + index] === value)) {
      throw new Error(`pixel ${at} is ${data.subarray(at * 4, at * 4 + 4).join()}`);
    }
  }

  // The same prop drawn anew is another collection.
  const drawnAnew = {
    ...manifest,
    items: [{ ...manifest.items[0]!, sourceDigest: "f".repeat(64) }],
  };
  const changed = await propCollection(drawnAnew, sheets);
  expect(changed.version.equals(files.get("version.json")!)).toBe(false);
});
