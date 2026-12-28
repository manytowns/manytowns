import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerWorldRoute, worldPage } from "../src/routes/world.ts";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const config = { brandName: "The Old Mill", playUrl: "https://play.mill.example/" };

describe("/world.json", () => {
  it("tells anybody the world's name, setting, address, engine and key, and no more", async () => {
    const app = Fastify();
    registerWorldRoute(app, { ...config, setting: "mill-valley" }, async () => ({
      ...{ key: "a-key", isListed: false, lock: "open", welcomesOfficial: false, people: 3 },
    }));
    const answer = await app.inject({ method: "GET", url: "/world.json" });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({
      format: 1,
      name: "The Old Mill",
      setting: "mill-valley",
      address: "https://play.mill.example",
      engine: expect.stringMatching(/^\d+\.\d+\.\d+$/u),
      key: "a-key",
      runBy: null,
      isListed: false,
      lock: "open",
      welcomesOfficial: false,
      people: 3,
    });
    await app.close();
  });

  it("is in no setting when the game names none", () => {
    expect(worldPage(config).setting).toBeNull();
  });

  it("doesn't start with a setting that others couldn't write the same way", () => {
    for (const setting of ["", "Old Mill", "old--mill", "-mill", "mill/", "a".repeat(41)]) {
      expect(() => worldPage({ ...config, setting }), setting).toThrow("setting");
    }
  });

  it("gives the version the changelog gives", () => {
    const newest = /^## \[(\d+\.\d+\.\d+)\]/mu.exec(read("CHANGELOG.md"))?.[1];
    expect(worldPage(config).engine).toBe(newest);
  });

  it("is let past the sign-in on the game's address, for reading only", () => {
    const rule = read("docker-compose.yml")
      .split("\n")
      .find((line) => line.includes("routers.world-page.rule"));
    expect(rule).toContain("Host(`${PLAY_DOMAIN}`) && Path(`/world.json`) && Method(`GET`)");
  });

  it("says who runs it in one plain line", () => {
    const worldLists = { runBy: " Ada\n& Bo " };
    expect(worldPage({ ...config, worldLists }).runBy).toBe("Ada & Bo");
  });
});
