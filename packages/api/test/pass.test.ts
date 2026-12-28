import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { worldAddress } from "../src/crossing/other-worlds.ts";
import {
  idAt,
  LONGEST_PASS,
  publicHalf,
  readPass,
  writePass,
  type Pass,
  type WorldKey,
} from "../src/crossing/pass.ts";

const newKey = (): WorldKey => ({
  privateKey: generateKeyPairSync("ed25519")
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64url"),
  idSecret: "a secret",
});
const key = newKey();
const [from, to] = ["https://play.town.example", "https://play.farm.example"];
const pass: Pass = {
  ...{ from, to, state: "the-state", id: idAt(key, to, "player-1"), name: "Tess" },
  look: { bodyType: "female", skinTint: "light", layers: {} },
};
const expected = { from, to, state: "the-state" };
const MINUTE = 60_000;

describe("a pass", () => {
  it("is read by the world it is for, with the giver's public key", () => {
    expect(readPass(writePass(key, pass), publicHalf(key), expected)).toEqual(pass);
  });

  it("is good for that world, that visit and that giver only", () => {
    const text = writePass(key, pass);
    for (const other of [
      { ...expected, from: "https://other.example" },
      { ...expected, to: "https://other.example" },
      { ...expected, state: "another-state" },
    ]) {
      expect(readPass(text, publicHalf(key), other)).toBeNull();
    }
    expect(readPass(text, publicHalf(newKey()), expected)).toBeNull();
  });

  it("can't be changed, made up or stretched", () => {
    const [body, signature] = writePass(key, pass).split(".") as [string, string];
    const said = JSON.parse(Buffer.from(body, "base64url").toString());
    const changed = Buffer.from(JSON.stringify({ ...said, name: "Staff" })).toString("base64url");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaKey = rsa.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    const bare = sign(null, Buffer.from(body), {
      key: Buffer.from(key.privateKey, "base64url"),
      format: "der",
      type: "pkcs8",
    }).toString("base64url");
    for (const text of ["", ".", `${body}.`, `${changed}.${signature}`, `${body}.${bare}`]) {
      expect(readPass(text, publicHalf(key), expected), text).toBeNull();
    }
    expect(readPass(`${body}.${signature}.x`, publicHalf(key), expected)).toBeNull();
    expect(readPass(`${body}.${signature}`, rsaKey, expected)).toBeNull();
    expect(readPass(`${body}.${signature}`, "not a key", expected)).toBeNull();
    const long = writePass(key, { ...pass, name: "x".repeat(LONGEST_PASS) });
    expect(readPass(long, publicHalf(key), expected)).toBeNull();
  });

  it("runs out, but forgives a clock that is some minutes wrong", () => {
    const text = writePass(key, pass, 0);
    expect(readPass(text, publicHalf(key), expected, 14 * MINUTE)).not.toBeNull();
    expect(readPass(text, publicHalf(key), expected, -9 * MINUTE)).not.toBeNull();
    expect(readPass(text, publicHalf(key), expected, 21 * MINUTE)).toBeNull();
    expect(readPass(text, publicHalf(key), expected, -60 * MINUTE)).toBeNull();
  });

  it("gives no two worlds the same id for a player", () => {
    expect(idAt(key, to, "player-1")).toBe(idAt(key, to, "player-1"));
    expect(idAt(key, to, "player-1")).not.toBe(idAt(key, "https://b.example", "player-1"));
    expect(idAt(key, to, "player-1")).not.toBe(idAt(key, to, "player-2"));
  });
});

describe("a world's address", () => {
  it("is https, not our own, and without anything after it", () => {
    expect(worldAddress(" https://Play.Farm.example/~/maps/barn.wam?x#y ", from)).toBe(to);
    for (const typed of [
      ...["", "farm", "http://play.farm.example", "ftp://play.farm.example", "javascript:alert(1)"],
      ...["https://me:secret@play.farm.example", `${from}/anything`, 7, undefined],
    ]) {
      expect(worldAddress(typed, from), String(typed)).toBeNull();
    }
  });

  it("may be plain http between two worlds on one computer", () => {
    const farm = "http://play.farm.localhost:8080";
    expect(worldAddress(farm, "http://play.town.localhost")).toBe(farm);
    expect(worldAddress(farm, from)).toBeNull();
    expect(worldAddress("http://localhost.evil.example", "http://localhost")).toBeNull();
  });
});
