import { describe, expect, it } from "vitest";
import {
  banApplies,
  canonicalRoomUrl,
  lockModerationPlayerRows,
  normalizeModerationReason,
  type ModerationDbTransaction,
  type PlayerBan,
} from "./moderation.ts";

const NOW = new Date("2026-07-22T20:00:00.000Z");

function ban(overrides: Partial<PlayerBan> = {}): PlayerBan {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    playerId: "00000000-0000-4000-8000-000000000002",
    scope: "world",
    roomUrl: null,
    reason: "Moderation reason",
    issuedByPlayerId: "00000000-0000-4000-8000-000000000003",
    issuedAt: new Date("2026-07-22T19:00:00.000Z"),
    expiresAt: null,
    liftedAt: null,
    liftedByPlayerId: null,
    liftedReason: null,
    ...overrides,
  };
}

describe("player moderation primitives", () => {
  it("normalizes bounded printable reasons", () => {
    expect(normalizeModerationReason("  repeated disruption  ")).toBe("repeated disruption");
    expect(normalizeModerationReason("\u0000hidden")).toBeNull();
    expect(normalizeModerationReason(" ")).toBeNull();
  });

  it("canonicalizes http room URLs without client-only search or fragments", () => {
    expect(canonicalRoomUrl("https://play.example.test/~/room.wam?token=ignored#spawn")).toBe(
      "https://play.example.test/~/room.wam",
    );
    expect(canonicalRoomUrl("javascript:alert(1)")).toBeNull();
  });

  it("applies world and exact-room bans only while active", () => {
    const room = "https://play.example.test/~/room.wam";
    expect(banApplies(ban(), room, NOW)).toBe(true);
    expect(banApplies(ban({ scope: "room", roomUrl: room }), room, NOW)).toBe(true);
    expect(banApplies(ban({ scope: "room", roomUrl: room }), `${room}?cache=bust#spawn`, NOW)).toBe(
      true,
    );
    expect(
      banApplies(
        ban({ scope: "room", roomUrl: "https://play.example.test/~/elsewhere.wam" }),
        room,
        NOW,
      ),
    ).toBe(false);
    expect(banApplies(ban({ expiresAt: NOW }), room, NOW)).toBe(false);
    expect(banApplies(ban({ liftedAt: NOW }), room, NOW)).toBe(false);
  });

  it("normalizes, deduplicates, and sorts moderation player-row locks", async () => {
    const lockedPlayerIds: unknown[] = [];
    const fakeDb = {
      execute: async (statement: unknown) => {
        lockedPlayerIds.push((statement as { queryChunks: unknown[] }).queryChunks[1]);
      },
    } as unknown as ModerationDbTransaction;

    await lockModerationPlayerRows(fakeDb, [
      "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "11111111-1111-4111-8111-111111111111",
      "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ]);

    expect(lockedPlayerIds).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ]);
  });
});
