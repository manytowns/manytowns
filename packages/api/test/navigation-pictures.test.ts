import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { createNavigationPictures } from "../src/navigation-pictures.ts";

const config = {
  internalMapStorageUrl: "https://maps.example.com",
  publicMapStorageUrl: "https://maps.example.com",
  playUrl: "https://play.example.com",
  mapStorageAuthenticationToken: "test-storage-token",
};
const paths = ["maps/town.wam", "maps/town.tmj", "maps/tiles.png", "props.json", "prop.png"];

function setup() {
  let time = 0;
  const files = new Map(paths.map((path) => [path, { body: path, etag: path }]));
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname.slice(1);
    const file = files.get(path);
    if (!file) return new Response(null, { status: 404 });
    if (file.etag && new Headers(init?.headers).get("if-none-match") === file.etag) {
      return new Response(null, { status: 304 });
    }
    return new Response(file.body, { headers: file.etag ? { etag: file.etag } : {} });
  });
  const render = vi.fn(async (_target, _room, read: typeof fetch) => {
    const pieces: string[] = [];
    let missing = 0;
    for (const path of paths) {
      const response = await read(new URL(path, config.internalMapStorageUrl), {
        headers: { authorization: "Bearer test-storage-token" },
      });
      pieces.push(await response.text());
      if (!response.ok) missing++;
    }
    return {
      png: Buffer.from(pieces.join("|")),
      width: 100,
      height: 60,
      bounds: { x: -32, y: 64, width: 3200, height: 1920 },
      missing,
    };
  });
  const pictures = createNavigationPictures(config, { fetchImpl, now: () => time, render });
  return {
    files,
    fetchImpl,
    render,
    pictures,
    advance: () => {
      time += 5001;
    },
  };
}

describe("published navigation picture cache", () => {
  it("coalesces simultaneous requests and reuses unchanged pixels after conditional revalidation", async () => {
    const { pictures, render, fetchImpl, advance } = setup();
    const [first, second] = await Promise.all([
      pictures.get("maps/town.wam"),
      pictures.get("maps/town.wam"),
    ]);
    expect(second).toBe(first);
    expect(render).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(paths.length);
    expect(first.bounds).toEqual({ x: -32, y: 64, width: 3200, height: 1920 });
    advance();
    expect(await pictures.get("maps/town.wam")).toBe(first);
    expect(render).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(paths.length * 2);
    expect(
      fetchImpl.mock.calls
        .slice(paths.length)
        .every(([, init]) => new Headers(init?.headers).has("if-none-match")),
    ).toBe(true);
  });

  it.each(paths)(
    "refreshes after the published source %s changes, even without a new map URL",
    async (path) => {
      const { pictures, files, render, advance } = setup();
      const first = await pictures.get("maps/town.wam");
      files.set("draft.json", { body: "Unpublished work", etag: "draft" });
      advance();
      expect(await pictures.get("maps/town.wam")).toBe(first);
      files.set(path, { body: "Published change", etag: "updated" });
      advance();
      const published = await pictures.get("maps/town.wam");
      expect(published.version).not.toBe(first.version);
      expect(published.png.toString()).toContain("Published change");
      expect(published.png.toString()).not.toContain("Unpublished work");
      expect(render).toHaveBeenCalledTimes(2);
    },
  );

  it("compares bytes when a source supplies no ETag", async () => {
    const { pictures, files, render, advance } = setup();
    files.set("maps/tiles.png", { body: "first art", etag: "" });
    const first = await pictures.get("maps/town.wam");
    advance();
    await pictures.get("maps/town.wam");
    expect(render).toHaveBeenCalledTimes(1);
    files.set("maps/tiles.png", { body: "second art", etag: "" });
    advance();
    expect((await pictures.get("maps/town.wam")).version).not.toBe(first.version);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("remembers missing art and retries it on the next source check", async () => {
    const { pictures, files, advance } = setup();
    files.delete("prop.png");
    const missing = await pictures.get("maps/town.wam");
    expect(missing.missing).toBe(1);
    files.set("prop.png", { body: "restored", etag: "restored" });
    advance();
    const repaired = await pictures.get("maps/town.wam");
    expect(repaired.missing).toBe(0);
    expect(repaired.version).not.toBe(missing.version);
  });

  it("retries a transient prop fetch failure even when all known published sources stay unchanged", async () => {
    let time = 0;
    let failProp = true;
    const tile = await sharp({ create: { width: 32, height: 32, channels: 4, background: "red" } })
      .png()
      .toBuffer();
    const prop = await sharp({ create: { width: 16, height: 16, channels: 4, background: "blue" } })
      .png()
      .toBuffer();
    const files = new Map<string, string | Buffer>([
      [
        "maps/town.wam",
        JSON.stringify({
          areas: [],
          mapUrl: "town.tmj",
          entities: { one: { x: 0, y: 0, prefabRef: { id: "one" } } },
          entityCollections: [{ url: "https://maps.example.com/props.json" }],
        }),
      ],
      [
        "maps/town.tmj",
        JSON.stringify({
          width: 1,
          height: 1,
          tilewidth: 32,
          tileheight: 32,
          layers: [{ type: "tilelayer", data: [1] }],
          tilesets: [{ firstgid: 1, columns: 1, tilewidth: 32, tileheight: 32, image: "tile.png" }],
        }),
      ],
      ["maps/tile.png", tile],
      [
        "props.json",
        JSON.stringify({
          collectionName: "plain",
          collection: [{ id: "one", imagePath: "prop.png" }],
        }),
      ],
      ["prop.png", prop],
    ]);
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname.slice(1);
      if (path === "prop.png" && failProp) throw new Error("temporary art outage");
      if (new Headers(init?.headers).get("if-none-match") === path)
        return new Response(null, { status: 304 });
      const body = files.get(path);
      return body === undefined
        ? new Response(null, { status: 404 })
        : new Response(typeof body === "string" ? body : new Uint8Array(body), {
            headers: { etag: path },
          });
    });
    const pictures = createNavigationPictures(config, { fetchImpl, now: () => time });
    const missing = await pictures.get("maps/town.wam");
    expect(missing.missing).toBe(1);
    failProp = false;
    time += 5001;
    const repaired = await pictures.get("maps/town.wam");
    expect(repaired.missing).toBe(0);
    expect(repaired.version).not.toBe(missing.version);
    expect(
      fetchImpl.mock.calls.filter(([input]) => String(input).endsWith("/prop.png")),
    ).toHaveLength(2);
  });

  it("budgets a new 24 MiB published art version separately from the old version", async () => {
    let time = 0;
    let version = "one";
    const art = new Uint8Array(12 * 1024 * 1024).fill(1);
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname.slice(1);
      const etag = path === "maps/town.wam" ? version : path;
      if (new Headers(init?.headers).get("if-none-match") === etag)
        return new Response(null, { status: 304 });
      const body =
        path === "maps/town.wam"
          ? JSON.stringify({ version, art: [`art-${version}-a.png`, `art-${version}-b.png`] })
          : art;
      return new Response(body, { headers: { etag } });
    });
    const render = vi.fn(async (_target, _room, read: typeof fetch) => {
      const map = (await (await read("https://maps.example.com/maps/town.wam")).json()) as {
        version: string;
        art: string[];
      };
      for (const path of map.art)
        await (await read(`https://maps.example.com/${path}`)).arrayBuffer();
      return {
        png: Buffer.from(map.version),
        width: 1,
        height: 1,
        bounds: { x: 0, y: 0, width: 32, height: 32 },
        missing: 0,
      };
    });
    const pictures = createNavigationPictures(config, { fetchImpl, now: () => time, render });
    const first = await pictures.get("maps/town.wam");
    expect(first.png.toString()).toBe("one");
    version = "two";
    time += 5001;
    const second = await pictures.get("maps/town.wam");
    expect(second.png.toString()).toBe("two");
    expect(second.version).not.toBe(first.version);
    expect(render).toHaveBeenCalledTimes(2);
    time += 5001;
    expect(await pictures.get("maps/town.wam")).toBe(second);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("falls back on a failed revalidation instead of returning stale pixels, and retries later", async () => {
    const { pictures, fetchImpl, advance } = setup();
    const first = await pictures.get("maps/town.wam");
    advance();
    fetchImpl.mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(pictures.get("maps/town.wam")).rejects.toThrow("storage unavailable");
    await expect(pictures.get("maps/town.wam")).rejects.toThrow("storage unavailable");
    advance();
    expect((await pictures.get("maps/town.wam")).version).toBe(first.version);
  });

  it("bounds source reads and rejects invalid room paths before reading anything", async () => {
    const { pictures, fetchImpl, render, advance } = setup();
    await expect(pictures.get("maps/../private.wam")).rejects.toThrow("invalid navigation room");
    expect(fetchImpl).not.toHaveBeenCalled();
    fetchImpl.mockResolvedValueOnce(
      new Response("small", { headers: { "content-length": String(17 * 1024 * 1024) } }),
    );
    await expect(pictures.get("maps/town.wam")).rejects.toThrow("byte limit");
    expect(render).toHaveBeenCalledTimes(1);
    advance();
    expect((await pictures.get("maps/town.wam")).missing).toBe(0);
  });

  it("evicts old room snapshots once the room limit is reached", async () => {
    const { pictures, render } = setup();
    await pictures.get("maps/old.wam");
    for (let room = 0; room < 8; room++) await pictures.get(`maps/town-${room}.wam`);
    expect(render).toHaveBeenCalledTimes(9);
    await pictures.get("maps/old.wam");
    expect(render).toHaveBeenCalledTimes(10);
  });
});
