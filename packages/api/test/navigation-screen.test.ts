import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchNavigationPicture,
  mapProjection,
  markerLabels,
  markersInRegion,
  NavigationPictureCache,
  navigationPictureUrl,
  picturePlacement,
  playerPoint,
  regionForPlace,
} from "../src/chat/rp-map.ts";
import type { NavigationMapView, NavigationPicture, NavigationRegion } from "../src/navigation.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const town: NavigationRegion = {
  id: "town",
  name: "Town",
  room: "maps/town/main.wam",
  bounds: { x: 0, y: 0, width: 1000, height: 600 },
};
const mill: NavigationRegion = {
  id: "mill",
  name: "Mill",
  room: "maps/town/mill.wam",
  bounds: { x: 0, y: 0, width: 200, height: 200 },
};
const view: NavigationMapView = {
  title: "Town",
  regions: [town, mill],
  places: [
    {
      id: "mill",
      name: "Mill",
      called: "the mill",
      about: "A place to grind grain.",
      room: mill.room,
      spots: [
        { room: town.room, box: { x: 600, y: 300, width: 40, height: 20 } },
        { room: town.room, box: { x: 600, y: 300, width: 40, height: 20 } },
        { room: mill.room, box: { x: 80, y: 100, width: 20, height: 40 } },
      ],
    },
    {
      id: "well",
      name: "Well",
      called: "the well",
      about: "",
      room: town.room,
      spots: [{ room: town.room }],
    },
    {
      id: "gate",
      name: "Gate",
      called: "the gate",
      about: "",
      room: town.room,
      spots: [{ room: town.room, box: { x: 20, y: 0, width: 20, height: 20 } }],
    },
  ],
  here: { room: town.room, region: town.id },
};

describe("map locations", () => {
  it("marks box centers only in the chosen room, keeping the list's place numbers", () => {
    expect(markersInRegion(view.places, town)).toEqual([
      { placeId: "mill", number: 1, point: { x: 620, y: 310 } },
      { placeId: "gate", number: 3, point: { x: 30, y: 10 } },
    ]);
    expect(markersInRegion(view.places, mill)).toEqual([
      { placeId: "mill", number: 1, point: { x: 90, y: 120 } },
    ]);
  });

  it("keeps unmarked places selectable without inventing a coordinate", () => {
    expect(regionForPlace(view, "well")).toBeUndefined();
    expect(regionForPlace(view, "mill")).toEqual(town);
    expect(regionForPlace(view, "mill", mill.id)).toEqual(mill);
    expect(regionForPlace(view, "gate", mill.id)).toEqual(town);
    expect(regionForPlace(view, "missing")).toBeUndefined();
  });

  it("shows a live position only on its canonical room", () => {
    const at = { x: 310, y: 240 };
    expect(playerPoint(view, town, at)).toEqual(at);
    expect(playerPoint(view, mill, at)).toBeNull();
    expect(playerPoint(view, town, null)).toBeNull();
    expect(playerPoint(view, town, { x: NaN, y: 4 })).toBeNull();
    expect(playerPoint({ ...view, here: { room: null, region: null } }, town, at)).toBeNull();
  });
});

describe("map projection", () => {
  it("keeps distances proportional and both axes pointed in the room's direction", () => {
    const project = mapProjection(town.bounds, []);
    const a = project({ x: 0, y: 0 });
    const b = project({ x: 100, y: 100 });
    expect(b.x).toBeGreaterThan(a.x);
    expect(b.y).toBeGreaterThan(a.y);
    expect(b.x - a.x).toBeCloseTo(b.y - a.y);
  });

  it("expands to include a known position outside public entrance bounds", () => {
    const far = { x: -400, y: 900 };
    const project = mapProjection(town.bounds, [far]);
    for (const point of [far, { x: 0, y: 0 }, { x: 1000, y: 600 }]) {
      const at = project(point);
      expect(at.x).toBeGreaterThanOrEqual(40);
      expect(at.x).toBeLessThanOrEqual(600);
      expect(at.y).toBeGreaterThanOrEqual(40);
      expect(at.y).toBeLessThanOrEqual(360);
    }
  });

  it("keeps clustered labels apart and in view without changing entrance coordinates", () => {
    const points = Array.from({ length: 12 }, () => ({ x: 40, y: 40 }));
    const labels = markerLabels(points);
    expect(points.every(({ x, y }) => x === 40 && y === 40)).toBe(true);
    for (const [index, label] of labels.entries()) {
      expect(label.x).toBeGreaterThanOrEqual(24);
      expect(label.x).toBeLessThanOrEqual(616);
      expect(label.y).toBeGreaterThanOrEqual(24);
      expect(label.y).toBeLessThanOrEqual(376);
      for (const other of labels.slice(0, index)) {
        expect(Math.hypot(label.x - other.x, label.y - other.y)).toBeGreaterThanOrEqual(48);
      }
    }
  });

  it.each([
    { width: 320, height: 190 },
    { width: 640, height: 400 },
    { width: 1100, height: 688 },
  ])("aligns image corners and center in a $width by $height viewport", (viewport) => {
    const bounds = { x: -128, y: -96, width: 1920, height: 1024 };
    const project = mapProjection(bounds, [{ x: 2200, y: 1100 }]);
    const image = picturePlacement(bounds, project);
    const scale = Math.min(viewport.width / 640, viewport.height / 400);
    const offset = {
      x: (viewport.width - 640 * scale) / 2,
      y: (viewport.height - 400 * scale) / 2,
    };
    // A downsampled PNG and its overlay use the same room-pixel extent, including overscan.
    const png = { width: 960, height: 512 };
    for (const fraction of [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 1 },
      { x: 0.5, y: 0.5 },
    ]) {
      const pixel = { x: fraction.x * png.width, y: fraction.y * png.height };
      const roomPoint = {
        x: bounds.x + fraction.x * bounds.width,
        y: bounds.y + fraction.y * bounds.height,
      };
      const marker = project(roomPoint);
      const imagePoint = {
        x: image.x + (pixel.x / png.width) * image.width,
        y: image.y + (pixel.y / png.height) * image.height,
      };
      expect(offset.x + marker.x * scale).toBeCloseTo(offset.x + imagePoint.x * scale);
      expect(offset.y + marker.y * scale).toBeCloseTo(offset.y + imagePoint.y * scale);
    }
  });
});

describe("navigation pictures", () => {
  const origin = "https://play.example.com";
  const picture: NavigationPicture = {
    url: "/chat/map-picture/town/version.png",
    version: "version",
    width: 960,
    height: 512,
    bounds: { x: -128, y: -96, width: 1920, height: 1024 },
  };

  it("accepts only the navigation picture path on this origin", () => {
    expect(navigationPictureUrl(picture.url, origin)).toBe(`${origin}${picture.url}`);
    expect(navigationPictureUrl("/chat/map-picture/maps%2Ftown.wam/version.png", origin)).toContain(
      "maps%2Ftown.wam",
    );
    for (const url of [
      "https://example.com/chat/map-picture/town/version.png",
      "/staff/map-picture/town/version.png",
      `${picture.url}?room=maps/private.wam`,
      `${picture.url}#fragment`,
    ])
      expect(() => navigationPictureUrl(url, origin)).toThrow();
  });

  it("fetches the PNG with room authentication and refuses redirects", async () => {
    vi.stubGlobal("window", { WA: { player: { userRoomToken: "test-room-session" } } });
    const fetch = vi.fn(
      async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { "content-type": "image/png" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const blob = await fetchNavigationPicture(picture, origin);
    expect(blob.size).toBe(4);
    expect(blob.type).toBe("image/png");
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${origin}${picture.url}`,
      expect.objectContaining({
        credentials: "include",
        mode: "same-origin",
        redirect: "error",
        headers: { "X-Room-Token": "test-room-session" },
      }),
    );
  });

  it.each([
    () => new Response("unavailable", { status: 404 }),
    () => new Response("not a picture", { headers: { "content-type": "text/html" } }),
    () => new Response(new Uint8Array(), { headers: { "content-type": "image/png" } }),
    () =>
      new Response(new Uint8Array(8 * 1024 * 1024 + 1), {
        headers: { "content-type": "image/png" },
      }),
    () =>
      new Response(new Uint8Array([1]), {
        headers: {
          "content-type": "image/png",
          "content-length": String(8 * 1024 * 1024 + 1),
        },
      }),
  ])("rejects unavailable, non-image, empty or oversized responses", async (response) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response()),
    );
    await expect(fetchNavigationPicture(picture, origin)).rejects.toThrow();
  });

  it("reuses a pending or loaded picture across redraws and releases it on close", async () => {
    let finish!: (blob: Blob) => void;
    const read = vi.fn(
      (_picture: NavigationPicture, _signal: AbortSignal) =>
        new Promise<Blob>((resolve) => {
          finish = resolve;
        }),
    );
    const changed = vi.fn();
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:town");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const cache = new NavigationPictureCache(read, changed);
    const load = cache.get(picture);
    expect(cache.get(picture)).toBe(load);
    expect(read).toHaveBeenCalledTimes(1);
    finish(new Blob(["pixels"]));
    await vi.waitFor(() => expect(load.url).toBe("blob:town"));
    expect(cache.get(picture)).toBe(load);
    expect(create).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledExactlyOnceWith(picture);
    cache.clear();
    expect(read.mock.calls[0]![1].aborted).toBe(true);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:town");
  });

  it("discards a stale load and bounds the number of retained pictures", async () => {
    const finish: Array<(blob: Blob) => void> = [];
    const read = vi.fn(
      (_picture: NavigationPicture, _signal: AbortSignal) =>
        new Promise<Blob>((resolve) => {
          finish.push(resolve);
        }),
    );
    const changed = vi.fn();
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:town");
    const cache = new NavigationPictureCache(read, changed);
    const first = cache.get(picture);
    for (const version of ["two", "three", "four"]) cache.get({ ...picture, version });
    expect(first.controller.signal.aborted).toBe(true);
    cache.clear();
    for (const resolve of finish) resolve(new Blob(["stale pixels"]));
    await Promise.resolve();
    expect(create).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(read.mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
  });
});
