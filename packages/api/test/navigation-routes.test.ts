import Fastify from "fastify";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../src/game/game.ts";
import type { NavigationMapData } from "../src/navigation.ts";
import { createNavigationRoomApproval, navigationRoomIsPublic } from "../src/navigation-room.ts";
import type { Db } from "@manytowns/db";
import { registerNavigationRoutes, type NavigationRouteDeps } from "../src/routes/navigation.ts";

const player: Session["player"] = {
  id: "player",
  authentikSub: "subject",
  isStaff: false,
  isGm: false,
};
const session: Session = {
  player,
  roomId: "maps/town.wam",
  roomUrl: "https://play.example.com/~/maps/town.wam",
};
const place = {
  id: "mill",
  name: "The mill",
  called: "the mill",
  about: "",
  room: "maps/interiors/mill.wam",
  spots: [{ room: "maps/town.wam", box: { x: 100, y: 200, width: 32, height: 32 } }],
};
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const version = "a".repeat(64);
const rendered = {
  png: Buffer.from("picture"),
  version,
  width: 512,
  height: 384,
  bounds: { x: 0, y: 0, width: 2048, height: 1536 },
  missing: 0,
};
const pictureMap = (): NavigationMapData => ({
  title: "Town",
  regions: [
    {
      id: "town",
      name: "Town",
      room: session.roomId,
      bounds: rendered.bounds,
      background: "published",
    },
  ],
  places: [place],
  objective: { label: "Meet the cook", placeId: place.id },
});
const pictureUrl = `/chat/map-picture/${createHash("sha256").update("town").digest("hex")}/${version}.png`;

function withPicture(overrides: Partial<NavigationRouteDeps> = {}) {
  return setup({
    navigation: { map: vi.fn(async () => pictureMap()) },
    pictures: { get: vi.fn(async () => rendered) },
    mayRender: vi.fn(async () => true),
    ...overrides,
  });
}

describe("navigation pictures", () => {
  it("keeps punctuation in region ids out of image URL paths", async () => {
    const map = pictureMap();
    map.regions[0]!.id = "town / square?";
    const { app } = withPicture({ navigation: { map: async () => map } });
    const data = await app.inject("/chat/map.json");
    const url = data.json().regions[0].picture.url;
    expect(url).toBe(
      `/chat/map-picture/${createHash("sha256").update(map.regions[0]!.id).digest("hex")}/${version}.png`,
    );
    expect((await app.inject(url)).statusCode).toBe(200);
  });

  it("serves approved published art privately without source URLs or credentials", async () => {
    const { app, deps } = withPicture();
    const data = await app.inject("/chat/map.json");
    expect(data.json().regions[0].picture).toEqual({
      url: pictureUrl,
      version,
      width: 512,
      height: 384,
      bounds: rendered.bounds,
    });
    expect(data.json().objective).toEqual({ label: "Meet the cook", placeId: place.id });
    expect(data.body).not.toMatch(/map-storage|Bearer|AuthenticationToken/u);
    const image = await app.inject(`${pictureUrl}?room=maps/private.wam&staffView=true`);
    expect(image.statusCode).toBe(200);
    expect(image.body).toBe("picture");
    expect(image.headers["content-type"]).toBe("image/png");
    expect(image.headers["cache-control"]).toBe("private, no-store");
    expect(image.headers.vary).toBe("x-room-token");
    expect(deps.pictures!.get).toHaveBeenLastCalledWith(session.roomId);
  });

  it.each(["GET", "HEAD"] as const)(
    "authenticates %s pictures before any hook or art read",
    async (method) => {
      const { app, deps } = withPicture({ resolvePlayer: async () => null });
      const response = await app.inject({ method, url: pictureUrl });
      expect(response.statusCode).toBe(401);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.headers.vary).toBe("x-room-token");
      expect(deps.sessionOf).not.toHaveBeenCalled();
      expect(deps.navigation!.map).not.toHaveBeenCalled();
      expect(deps.pictures!.get).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    { ...session, player: { ...player, id: "other" } },
    { ...session, roomId: "maps/../town.wam" },
  ])("denies pictures for missing, mismatched or invalid signed rooms", async (context) => {
    const { app, deps } = withPicture({ sessionOf: async () => context });
    expect((await app.inject(pictureUrl)).statusCode).toBe(404);
    expect(deps.pictures!.get).not.toHaveBeenCalled();
    expect(deps.mayRender).not.toHaveBeenCalled();
  });

  it("requires game approval and rejects private rooms before reading art", async () => {
    const ordinary = withPicture({ navigation: { map: async () => null } });
    expect((await ordinary.app.inject(pictureUrl)).statusCode).toBe(404);
    await ordinary.app.inject("/chat/map.json");
    expect(ordinary.deps.pictures!.get).not.toHaveBeenCalled();
    const privateRoom = withPicture({ mayRender: vi.fn(async () => false) });
    const data = await privateRoom.app.inject("/chat/map.json");
    expect(data.json().regions[0]).not.toHaveProperty("picture");
    expect(data.json().regions[0].pictureProblem).toContain("not available");
    expect(data.json().places).toEqual([place]);
    expect((await privateRoom.app.inject(pictureUrl)).statusCode).toBe(404);
    expect(privateRoom.deps.pictures!.get).not.toHaveBeenCalled();
  });

  it("checks current visibility even for a previously served picture URL", async () => {
    let gameAllowed = true;
    let registryAllowed = true;
    const { app, deps } = withPicture({
      navigation: { map: async () => (gameAllowed ? pictureMap() : null) },
      mayRender: async () => registryAllowed,
    });
    expect((await app.inject(pictureUrl)).statusCode).toBe(200);
    registryAllowed = false;
    expect((await app.inject(pictureUrl)).statusCode).toBe(404);
    registryAllowed = true;
    gameAllowed = false;
    expect((await app.inject(pictureUrl)).statusCode).toBe(404);
    expect(deps.pictures!.get).toHaveBeenCalledTimes(1);
  });

  it("renders canonical visitor geography without fetching a private copy", async () => {
    const visitor = { ...session, roomId: "built/visit/maps/town.wam" };
    const mapOf = vi.fn(() => session.roomId);
    const { app, deps } = withPicture({ sessionOf: async () => visitor, mapOf });
    expect((await app.inject(pictureUrl)).statusCode).toBe(200);
    expect(mapOf).toHaveBeenCalledExactlyOnceWith(visitor.roomId);
    expect(deps.navigation!.map).toHaveBeenCalledWith(visitor, {
      room: session.roomId,
      places: { town: "Town", places: [place] },
    });
    expect(deps.mayRender).toHaveBeenCalledWith(session.roomId);
    expect(deps.pictures!.get).toHaveBeenCalledExactlyOnceWith(session.roomId);
  });

  it("canonicalizes standard per-visitor copies without a game mapOf", async () => {
    const visitor = {
      ...session,
      roomId: "maps/visits/00000000-0000-4000-8000-000000000001/maps/town.wam",
    };
    const { app, deps } = withPicture({ sessionOf: async () => visitor });
    expect((await app.inject(pictureUrl)).statusCode).toBe(200);
    expect(deps.pictures!.get).toHaveBeenCalledExactlyOnceWith(session.roomId);
  });

  it("rejects stale versions instead of drawing new art under old bounds", async () => {
    const { app } = withPicture({
      pictures: { get: async () => ({ ...rendered, version: "b".repeat(64) }) },
    });
    const response = await app.inject(pictureUrl);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain("changed");
    expect((await app.inject("/chat/map.json")).json().regions[0].picture.url).toContain(
      "b".repeat(64),
    );
  });

  it("uses a visible schematic fallback when art is missing or unavailable", async () => {
    for (const pictures of [
      { get: async () => ({ ...rendered, missing: 2 }) },
      {
        get: async () => {
          throw new Error("internal map-storage credentials must stay private");
        },
      },
    ]) {
      const { app } = withPicture({ pictures });
      const data = await app.inject("/chat/map.json");
      expect(data.statusCode).toBe(200);
      expect(data.json().regions[0]).not.toHaveProperty("picture");
      expect(data.json().regions[0].pictureProblem).toContain("simple map still work");
      expect(data.json().places).toEqual([place]);
      expect(data.body).not.toContain("credentials");
      expect((await app.inject(pictureUrl)).statusCode).toBe(404);
    }
  });
});

const publicRoom = {
  visibility: "public",
  source: "compiler",
  retiredAt: null,
  moduleId: null,
  hubVisibility: "public",
  hubRetiredAt: null,
  worldRetiredAt: null,
  behindDoor: false,
};

describe("public navigation room approval", () => {
  it("fails closed for private, retired, gated, module or hubless rooms", () => {
    expect(navigationRoomIsPublic(publicRoom)).toBe(true);
    for (const changed of [
      { visibility: "staff" },
      { source: "module" },
      { moduleId: "module" },
      { retiredAt: new Date() },
      { hubVisibility: "staff" },
      { hubVisibility: null },
      { hubRetiredAt: new Date() },
      { worldRetiredAt: new Date() },
      { behindDoor: true },
    ])
      expect(navigationRoomIsPublic({ ...publicRoom, ...changed })).toBe(false);
    expect(navigationRoomIsPublic(undefined)).toBe(false);
  });

  it("rejects private-copy and interior paths before querying the registry", async () => {
    const db = { select: vi.fn() };
    const approve = createNavigationRoomApproval(db as unknown as Db);
    for (const room of [
      "maps/interiors/town/mill.wam",
      "built/town/interiors/mill.wam",
      "maps/homes/a.wam",
      "maps/visits/00000000-0000-4000-8000-000000000001/maps/town.wam",
      "maps/../town.wam",
      "https://example.com/town.wam",
    ])
      expect(await approve(room)).toBe(false);
    expect(db.select).not.toHaveBeenCalled();
  });
});

function setup(overrides: Partial<NavigationRouteDeps> = {}) {
  const deps: NavigationRouteDeps = {
    resolvePlayer: vi.fn(async () => player),
    sessionOf: vi.fn(async () => session),
    placesFor: vi.fn(async () => ({ town: "Town", places: [place] })),
    ...overrides,
  };
  const app = Fastify();
  registerNavigationRoutes(app, deps);
  apps.push(app);
  return { app, deps };
}

describe("navigation routes", () => {
  it("requires authentication before reading places or a game map, including for HEAD", async () => {
    const map = vi.fn(async () => null);
    const { app, deps } = setup({ resolvePlayer: async () => null, navigation: { map } });
    for (const method of ["GET", "HEAD"] as const) {
      const response = await app.inject({ method, url: "/chat/map.json" });
      expect(response.statusCode).toBe(401);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.headers.vary).toBe("x-room-token");
    }
    expect(deps.sessionOf).not.toHaveBeenCalled();
    expect(deps.placesFor).not.toHaveBeenCalled();
    expect(map).not.toHaveBeenCalled();
  });

  it("uses only the authenticated room, ignoring a client-selected room and staff flag", async () => {
    const { app, deps } = setup();
    const response = await app.inject({
      url: "/chat/map.json?roomUrl=https://play.example.com/~/maps/other.wam&staffView=true",
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers.vary).toBe("x-room-token");
    expect(deps.placesFor).toHaveBeenCalledExactlyOnceWith(
      { id: "player", staffView: false },
      session.roomUrl,
    );
    expect(response.json().places).toEqual([place]);
    expect(response.json().here).toEqual({ room: session.roomId, region: session.roomId });
  });

  it.each([
    null,
    { ...session, player: { ...player, id: "other-player" } },
    { ...session, roomId: "https://example.com/unknown.wam" },
    { ...session, roomId: "maps/../unknown.wam" },
  ])("returns an empty map for a missing, mismatched or unknown room session", async (context) => {
    const map = vi.fn(async () => null);
    const { app, deps } = setup({ sessionOf: async () => context, navigation: { map } });
    const response = await app.inject({ url: "/chat/map.json?roomUrl=/~/maps/other.wam" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      title: "Map",
      regions: [],
      places: [],
      here: { room: null, region: null },
    });
    expect(deps.placesFor).not.toHaveBeenCalled();
    expect(map).not.toHaveBeenCalled();
  });

  it("resolves built visitor copies using the game's mapOf and preserves the signed source URL", async () => {
    const visitor = {
      ...session,
      roomId: "built/visit/maps/town.wam",
      roomUrl: "https://play.example.com/~/built/visit/maps/town.wam",
    };
    const map = vi.fn(async () => null);
    const mapOf = vi.fn(() => "maps/town.wam");
    const { app, deps } = setup({ sessionOf: async () => visitor, mapOf, navigation: { map } });
    const response = await app.inject({ url: "/chat/map.json" });
    expect(response.json().here).toEqual({ room: "maps/town.wam", region: "maps/town.wam" });
    expect(mapOf).toHaveBeenCalledExactlyOnceWith(visitor.roomId);
    expect(deps.placesFor).toHaveBeenCalledExactlyOnceWith(
      { id: player.id, staffView: false },
      visitor.roomUrl,
    );
    expect(map).toHaveBeenCalledExactlyOnceWith(visitor, {
      room: "maps/town.wam",
      places: { town: "Town", places: [place] },
    });
  });

  it("passes only the server-derived staff view and rejects an invalid canonicalization", async () => {
    const staff = { ...player, isGm: true };
    const { app, deps } = setup({ resolvePlayer: async () => staff });
    await app.inject({ url: "/chat/map.json" });
    expect(deps.placesFor).toHaveBeenCalledExactlyOnceWith(
      { id: player.id, staffView: true },
      session.roomUrl,
    );
    const invalid = setup({ mapOf: () => "maps/../unknown.wam" });
    expect((await invalid.app.inject({ url: "/chat/map.json" })).json().here.room).toBeNull();
    expect(invalid.deps.placesFor).not.toHaveBeenCalled();
  });

  it("keeps a player's provider response private and drops unknown objectives", async () => {
    const supplied: NavigationMapData = {
      title: "Your map",
      regions: [],
      places: [place],
      objective: { label: "Not yet known", placeId: "unseen" },
    };
    const { app } = setup({ navigation: { map: async () => supplied } });
    const response = await app.inject({ url: "/chat/map.json" });
    expect(response.json().title).toBe("Your map");
    expect(response.json()).not.toHaveProperty("objective");
    expect(response.body).not.toContain("Not yet known");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers.vary).toBe("x-room-token");
  });

  it("falls back to filtered Travel places when an optional game answer fails", async () => {
    const { app } = setup({
      navigation: {
        map: async () => {
          throw new Error("unavailable");
        },
      },
    });
    const response = await app.inject({ url: "/chat/map.json" });
    expect(response.statusCode).toBe(200);
    expect(response.json().places).toEqual([place]);
    expect(response.json()).not.toHaveProperty("objective");
    expect((await app.inject({ method: "POST", url: "/chat/map.json" })).statusCode).toBe(404);
  });
});
