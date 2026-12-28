import { describe, expect, it } from "vitest";
import { ROOM_TOKEN_TTL_MS, signRoomToken, verifyRoomToken } from "../src/room-token.ts";

const SECRET = "player-report-context-signing-key";
const NOW = 1_000_000;

describe("player-report room token context", () => {
  it("round-trips only validated server-captured room and build claims", () => {
    const token = signRoomToken("u@x", SECRET, NOW, undefined, {
      roomId: "maps/demo/mainstreet.wam",
      buildId: "2026-07-18T12-00-00Z-ab12",
    });
    expect(verifyRoomToken(token, SECRET, NOW)).toEqual({
      uid: "u@x",
      exp: NOW + ROOM_TOKEN_TTL_MS,
      sessionVersion: 0,
      roomId: "maps/demo/mainstreet.wam",
      buildId: "2026-07-18T12-00-00Z-ab12",
    });
    expect(() => signRoomToken("u@x", SECRET, NOW, undefined, { roomId: " forged-room " })).toThrow(
      "roomId is invalid",
    );
    expect(() =>
      signRoomToken("u@x", SECRET, NOW, undefined, { buildId: "../forged-build" }),
    ).toThrow("buildId is invalid");
  });
});
