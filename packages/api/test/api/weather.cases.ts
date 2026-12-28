import { eq, schema } from "@manytowns/db";
import { describe, expect, it, vi } from "vitest";
import { createTownWeather } from "../../src/town-weather.ts";
import { app, db, PLAY, TOKEN } from "../support/api-harness.ts";

const PLACES = {
  "maps/millbrook.wam": { name: "Boston, MA", stations: ["KBOS", "KBED", "KOWD", "KBVY"] },
  "maps/fernside.wam": { name: "Portland, ME", stations: ["KPWM", "KSFM", "KIWI"] },
};
const NOW = new Date("2026-12-26T17:00:00Z");
const rainAt = (timestamp: string) => ({
  properties: { timestamp, presentWeather: [{ weather: "rain", intensity: null }] },
});

export function registerWeatherCases() {
  describe("the weather in town", () => {
    const get = (playUri: string, authorization = TOKEN) =>
      app.inject({
        url: `/api/weather?playUri=${encodeURIComponent(playUri)}`,
        headers: { authorization },
      });

    it("is for the game server only, and none for a room in no town", async () => {
      expect((await get(`${PLAY}/~/maps/millbrook.wam`, "no")).statusCode).toBe(403);
      expect((await get("not an address")).statusCode).toBe(400);
      expect((await get(`${PLAY}/_/global/example.org/map.tmj`)).json()).toEqual({ weather: null });
      expect((await get(`${PLAY}/~/maps/nowhere.wam`)).json()).toEqual({ weather: null });
    });

    it("asks the next airport when one is stale, once for everybody, and never who asks", async () => {
      const fetchImpl = vi.fn(async (address: string | URL | Request, _init?: RequestInit) =>
        Response.json(
          rainAt(
            String(address).includes("KBOS") ? "2026-12-20T12:00:00Z" : "2026-12-26T16:50:00Z",
          ),
        ),
      );
      const weatherAt = createTownWeather(db, PLACES, { fetchImpl, now: () => NOW });
      const all = await Promise.all([1, 2, 3].map(() => weatherAt("maps/millbrook.wam")));
      for (const one of all) {
        expect(one).toEqual({
          town: "maps/millbrook.wam",
          place: "Boston, MA",
          isElsewhere: false,
          real: { kind: "rain", at: "2026-12-26T16:50:00.000Z" },
        });
      }
      expect(fetchImpl.mock.calls.map(([address]) => String(address))).toEqual([
        "https://api.weather.gov/stations/KBOS/observations/latest",
        "https://api.weather.gov/stations/KBED/observations/latest",
      ]);
      const [, init] = fetchImpl.mock.calls[0]!;
      expect(init!.headers).toEqual({
        "user-agent": "town-weather/1.0",
        accept: "application/geo+json",
      });
    });

    it("keeps the last sky through an outage, but not for the whole day", async () => {
      let now = NOW;
      let isUp = true;
      const fetchImpl = async () => {
        if (!isUp) throw new Error("down");
        return Response.json(rainAt("2026-12-26T16:50:00Z"));
      };
      const weatherAt = createTownWeather(db, PLACES, { fetchImpl, now: () => now });
      const real = async () => (await weatherAt("maps/millbrook.wam"))?.real?.kind;
      expect(await real()).toBe("rain");
      isUp = false;
      now = new Date("2026-12-26T17:30:00Z");
      expect(await real()).toBe("rain");
      now = new Date("2026-12-26T19:30:00Z");
      expect(await real()).toBeUndefined();
    });

    it("is the same behind a town's doors", async () => {
      const world = (await db.query.worlds.findFirst({
        where: eq(schema.worlds.isDefault, true),
      }))!;
      const [town] = await db
        .insert(schema.hubs)
        .values({ worldId: world.id, slug: "weather", name: "Weather" })
        .returning();
      const path = "maps/interiors/weather-shop.wam";
      await db.insert(schema.rooms).values(
        ["maps/fernside.wam", path].map((one) => ({
          worldId: world.id,
          hubId: town!.id,
          path: one,
          name: one,
        })),
      );
      const weatherAt = createTownWeather(db, PLACES, {
        fetchImpl: async () => Response.json(rainAt("2026-12-26T16:50:00Z")),
        now: () => NOW,
      });
      expect(await weatherAt(path)).toMatchObject({
        town: "maps/fernside.wam",
        place: "Portland, ME",
      });
    });

    it("is the main town's for a module, where nobody hears it", async () => {
      const weatherAt = createTownWeather(db, PLACES, {
        town: "maps/millbrook.wam",
        lounge: "maps/lobby/nowhere.wam",
        fetchImpl: async () => Response.json(rainAt("2026-12-26T16:50:00Z")),
        now: () => NOW,
      });
      expect(await weatherAt("maps/modules/door-3.wam")).toMatchObject({
        town: "maps/millbrook.wam",
        isElsewhere: true,
      });
      expect(await weatherAt("maps/millbrook.wam")).toMatchObject({ isElsewhere: false });
    });

    it("is the lounge's town's for a module, when the lounge is in one", async () => {
      const world = (await db.query.worlds.findFirst({
        where: eq(schema.worlds.isDefault, true),
      }))!;
      const [town] = await db
        .insert(schema.hubs)
        .values({ worldId: world.id, slug: "lounge-town", name: "Lounge town" })
        .returning();
      const [outside, lounge] = ["maps/lounge-town.wam", "maps/lobby/weather-lounge.wam"];
      await db.insert(schema.rooms).values(
        [outside, lounge].map((path) => ({
          worldId: world.id,
          hubId: town!.id,
          path,
          name: path,
        })),
      );
      const weatherAt = createTownWeather(
        db,
        { ...PLACES, [outside]: { name: "Salem, MA", stations: ["KBVY"] } },
        {
          town: "maps/millbrook.wam",
          lounge,
          fetchImpl: async () => Response.json(rainAt("2026-12-26T16:50:00Z")),
          now: () => NOW,
        },
      );
      expect(await weatherAt("maps/modules/door-3.wam")).toMatchObject({ town: outside });
    });

    it("still names a module's town where the game has no real weather", async () => {
      const fetchImpl = vi.fn(async () => Response.json({}));
      const weatherAt = createTownWeather(db, {}, { town: "maps/millbrook.wam", fetchImpl });
      expect(await weatherAt("maps/modules/door-3.wam")).toEqual({
        town: "maps/millbrook.wam",
        place: null,
        isElsewhere: true,
        real: null,
      });
      expect(await weatherAt("maps/millbrook.wam")).toBeNull();
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });
}
