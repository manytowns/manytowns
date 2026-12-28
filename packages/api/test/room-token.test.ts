/**
 * Unit tests for the room-token auth (packages/api/src/room-token.ts) — the
 * signed token the game hands the chat panel so it can identify the player to the api
 * without a cross-site cookie. Security-critical: only a token this api minted
 * (correct secret, untampered, unexpired) may resolve to an identity.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ROOM_TOKEN_TTL_MS,
  roomTokenMatchesPlayer,
  signRoomToken,
  verifyRoomToken,
} from "../src/room-token.ts";

const SECRET = "s3cr3t-signing-key";
const NOW = 1_000_000;

describe("room-token — mint + verify", () => {
  it("round-trips a valid token to its uid + expiry", () => {
    const tok = signRoomToken("player@example.test", SECRET, NOW);
    const payload = verifyRoomToken(tok, SECRET, NOW);
    expect(payload).toEqual({
      uid: "player@example.test",
      exp: NOW + ROOM_TOKEN_TTL_MS,
      sessionVersion: 0,
    });
  });

  it("honors a custom TTL and rejects once expired", () => {
    const tok = signRoomToken("u@x", SECRET, NOW, 1000);
    expect(verifyRoomToken(tok, SECRET, NOW + 999)?.uid).toBe("u@x");
    expect(verifyRoomToken(tok, SECRET, NOW + 1000)).toBeNull(); // exp is exclusive
    expect(verifyRoomToken(tok, SECRET, NOW + 5000)).toBeNull();
  });

  it("rejects a token signed with a different secret (no forgery)", () => {
    const tok = signRoomToken("u@x", SECRET, NOW);
    expect(verifyRoomToken(tok, "other-secret", NOW)).toBeNull();
  });

  it("rejects a tampered payload or signature", () => {
    const tok = signRoomToken("u@x", SECRET, NOW);
    const [payload = "", sig = ""] = tok.split(".");
    // swap the payload for one claiming a different uid, keep the old signature
    const forgedPayload = Buffer.from(JSON.stringify({ uid: "admin@x", exp: NOW + 1e9 }))
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(verifyRoomToken(`${forgedPayload}.${sig}`, SECRET, NOW)).toBeNull();
    // flip a character in the signature
    const badSig = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
    expect(verifyRoomToken(`${payload}.${badSig}`, SECRET, NOW)).toBeNull();
  });

  it("rejects malformed / non-string tokens", () => {
    for (const bad of ["", "nodot", ".", "a.", ".b", "a.b.c extra".replace(" ", "")]) {
      expect(verifyRoomToken(bad, SECRET, NOW)).toBeNull();
    }
    expect(verifyRoomToken(undefined, SECRET, NOW)).toBeNull();
    expect(verifyRoomToken(null, SECRET, NOW)).toBeNull();
    expect(verifyRoomToken(123, SECRET, NOW)).toBeNull();
  });

  it("rejects a validly-signed token whose payload is missing uid", () => {
    // sign an empty-uid payload the same way, then confirm verify still refuses it
    const tok = signRoomToken("", SECRET, NOW);
    expect(verifyRoomToken(tok, SECRET, NOW)).toBeNull();
  });

  it("rejects legacy payloads without session authority even when correctly signed", () => {
    const payloadPart = Buffer.from(
      JSON.stringify({ uid: "u@x", exp: NOW + 1_000 }),
      "utf8",
    ).toString("base64url");
    const signature = createHmac("sha256", SECRET).update(payloadPart).digest("base64url");
    expect(verifyRoomToken(`${payloadPart}.${signature}`, SECRET, NOW)).toBeNull();
  });

  it("binds a valid token to the current active player session version", () => {
    const token = signRoomToken("u@x", SECRET, NOW, undefined, { sessionVersion: 7 });
    const payload = verifyRoomToken(token, SECRET, NOW);
    expect(payload).not.toBeNull();
    expect(
      roomTokenMatchesPlayer(payload!, {
        identityActive: true,
        roomTokenVersion: 7,
        roomTokenReauthRequired: false,
      }),
    ).toBe(true);
    expect(
      roomTokenMatchesPlayer(payload!, {
        identityActive: true,
        roomTokenVersion: 8,
        roomTokenReauthRequired: false,
      }),
    ).toBe(false);
    expect(
      roomTokenMatchesPlayer(payload!, {
        identityActive: false,
        roomTokenVersion: 7,
        roomTokenReauthRequired: false,
      }),
    ).toBe(false);
    expect(
      roomTokenMatchesPlayer(payload!, {
        identityActive: true,
        roomTokenVersion: 7,
        roomTokenReauthRequired: true,
      }),
    ).toBe(false);
  });
});
