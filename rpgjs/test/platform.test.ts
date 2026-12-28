import assert from "node:assert/strict";
import { test } from "node:test";
import { askPlatform } from "../src/server/platform.ts";
import type { Settings } from "../src/server/settings.ts";

test("the id for the room is apart from the account, which can be an email address", async (t) => {
  const access = {
    status: "ok",
    username: "Ada",
    userUuid: "ada@example.com",
    uuidForOthers: "8c0f",
    characterTextures: [{ url: "https://play.example.org/ada.png" }],
    tags: [],
    userRoomToken: "token",
  };
  t.mock.method(globalThis, "fetch", async (url: URL) =>
    Response.json(
      url.pathname === "/api/room/access" ? access : { wamUrl: "https://maps.example.org/a.wam" },
    ),
  );
  const site = { apiUrl: "http://api", apiToken: "t", playUrl: "https://play.example.org" };
  const answer = await askPlatform(site as Settings).enter("ada@example.com", site.playUrl);
  assert.ok("wamUrl" in answer);
  const { account, ...forBrowser } = answer;
  assert.equal(account, "ada@example.com");
  assert.equal(forBrowser.uuid, "8c0f");
  assert.ok(!JSON.stringify(forBrowser).includes("@"));
});
