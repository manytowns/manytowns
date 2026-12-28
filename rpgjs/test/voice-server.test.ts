import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { readDirectCalls } from "../src/server/settings.ts";
import { voicePass } from "../src/server/voice-server.ts";

const SERVER = { url: "https://voice.example", key: "key", secret: "secret" };

test("a pass opens one room, for one person, for a day", () => {
  const now = Date.now();
  const { url, token } = voicePass(SERVER, "town", "p7", now)!;
  assert.equal(url, "wss://voice.example");
  const [head, body, signature] = token.split(".");
  assert.equal(
    signature,
    createHmac("sha256", "secret").update(`${head}.${body}`).digest("base64url"),
  );
  const said = JSON.parse(Buffer.from(body!, "base64url").toString());
  assert.equal(said.iss, "key");
  assert.equal(said.sub, "p7");
  assert.match(said.video.room, /^town\./u);
  assert.equal(said.video.canPublishData, false);
  assert.ok(said.exp * 1000 > now && said.exp * 1000 <= now + 24 * 3_600_000);
  // Everybody in a room has to meet in the same place.
  const other = voicePass(SERVER, "town", "p8", now)!.token.split(".")[1]!;
  assert.equal(JSON.parse(Buffer.from(other, "base64url").toString()).video.room, said.video.room);
});

test("without a voice server there is no pass", () => {
  assert.equal(voicePass(undefined, "town", "p7"), undefined);
});

test("direct calls are on unless a host turns them off, and a slip of the pen stops the start", () => {
  for (const said of [undefined, "", "on"]) assert.equal(readDirectCalls(said), true);
  assert.equal(readDirectCalls("off"), false);
  for (const said of ["false", "OFF", "no"])
    assert.throws(() => readDirectCalls(said), /DIRECT_CALLS/u);
});
