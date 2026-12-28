import { describe, expect, it, vi } from "vitest";
import { buildIdFromServedWam, resolveServedRoom } from "../src/reports/served-room-context.ts";

describe("served player-report room context", () => {
  it("extracts only a filename-safe build from the served WAM map link", () => {
    expect(buildIdFromServedWam({ mapUrl: "./mainstreet.tmj?v=build-2026_07_18" })).toBe(
      "build-2026_07_18",
    );
    expect(buildIdFromServedWam({ mapUrl: "./mainstreet.tmj?v=../forged" })).toBeNull();
    expect(buildIdFromServedWam({ mapUrl: "./mainstreet.tmj" })).toBeNull();
  });

  it("canonicalizes the authorized room and reads the build from map-storage", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ mapUrl: "./mainstreet.tmj?v=served-build-7" }), {
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(
      resolveServedRoom(
        new URL("https://play.example/~/maps/demo/mainstreet.wam?v=client-forged"),
        { internalMapStorageUrl: "http://map-storage:3000" },
        { fetch: request, timeoutMs: 50 },
      ),
    ).resolves.toEqual({
      context: { roomId: "maps/demo/mainstreet.wam", buildId: "served-build-7" },
      isHome: false,
    });
    expect(request).toHaveBeenCalledWith(
      new URL("http://map-storage:3000/maps/demo/mainstreet.wam"),
      expect.objectContaining({ redirect: "error" }),
    );
  });

  it("keeps room entry durable when build capture fails", async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("map-storage unavailable"));
    await expect(
      resolveServedRoom(
        new URL("https://play.example/~/maps/demo/mainstreet.wam"),
        { internalMapStorageUrl: "http://map-storage:3000" },
        { fetch: request, timeoutMs: 50 },
      ),
    ).resolves.toEqual({
      context: { roomId: "maps/demo/mainstreet.wam", buildId: null },
      isHome: false,
    });
  });

  it("knows a room of homes from a shop", async () => {
    const isHome = async (plotType: string) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ vendor: { manytowns: { plotType } } })));
      const room = await resolveServedRoom(
        new URL("https://play.example/~/maps/interiors/millbrook/tenement-22.wam"),
        { internalMapStorageUrl: "http://map-storage:3000" },
        { fetch: request, timeoutMs: 50 },
      );
      return room.isHome;
    };
    expect(await isHome("home")).toBe(true);
    expect(await isHome("shop")).toBe(false);
    expect(await isHome("nonsense")).toBe(false);
  });
});
