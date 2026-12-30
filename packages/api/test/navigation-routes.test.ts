import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../src/game/game.ts";
import type { NavigationMapData } from "../src/navigation.ts";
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
