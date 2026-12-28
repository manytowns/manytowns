import assert from "node:assert/strict";
import { test } from "node:test";
import { logOutAt } from "../src/server/settings.ts";

const PAGES = "https://app.example.com";

test("logging out leads to the server people signed in at, whatever its address is", () => {
  assert.equal(
    logOutAt("https://auth.example.com/application/o/manytowns-hub/", PAGES),
    "https://auth.example.com/flows/-/default/invalidation/",
  );
  assert.equal(
    logOutAt("https://town-auth.example.com/application/o/manytowns-hub", PAGES),
    "https://town-auth.example.com/flows/-/default/invalidation/",
  );
  assert.equal(
    logOutAt("http://auth.town.localhost:8080/application/o/manytowns-hub/", PAGES),
    "http://auth.town.localhost:8080/flows/-/default/invalidation/",
  );
});

test("a game that is the log-in itself keeps its log-out address", () => {
  assert.equal(
    logOutAt("https://play.example.com/visitors", PAGES),
    "https://auth.example.com/flows/-/default/invalidation/",
  );
});
