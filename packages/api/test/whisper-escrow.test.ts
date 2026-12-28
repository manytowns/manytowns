/**
 * Whisper escrow (PR-IC-3, owner decision: option C with break-glass). Pure
 * crypto + thread identity here; the DB-backed unseal/retention paths are
 * covered in the routes suite where a real Postgres is available.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_WHISPER_BODY,
  openWhisper,
  sealWhisper,
  whisperThreadKey,
  WHISPER_RETENTION_DAYS,
} from "../src/chat/whisper-escrow.ts";

const SECRET = "whisper-escrow-test-secret";

describe("whisper sealing", () => {
  it("round-trips under the right secret and fails closed under any other", () => {
    const sealed = sealWhisper(SECRET, "meet me behind the chandlery");
    expect(sealed.ciphertext).not.toContain("chandlery");
    expect(openWhisper(SECRET, sealed)).toBe("meet me behind the chandlery");
    // A different host secret cannot read it — the DB alone is never enough.
    expect(openWhisper("some-other-secret", sealed)).toBeNull();
  });

  it("uses a fresh salt and nonce per row, so identical bodies differ at rest", () => {
    const a = sealWhisper(SECRET, "same words");
    const b = sealWhisper(SECRET, "same words");
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.keySalt).not.toBe(b.keySalt);
    expect(a.nonce).not.toBe(b.nonce);
    expect(openWhisper(SECRET, a)).toBe("same words");
    expect(openWhisper(SECRET, b)).toBe("same words");
  });

  it("rejects tampered ciphertext, nonce, or salt (GCM authentication)", () => {
    const sealed = sealWhisper(SECRET, "original");
    const flip = (s: string) => {
      const raw = Buffer.from(s, "base64");
      raw[0] = raw[0]! ^ 0xff;
      return raw.toString("base64");
    };
    expect(openWhisper(SECRET, { ...sealed, ciphertext: flip(sealed.ciphertext) })).toBeNull();
    expect(openWhisper(SECRET, { ...sealed, nonce: flip(sealed.nonce) })).toBeNull();
    expect(openWhisper(SECRET, { ...sealed, keySalt: flip(sealed.keySalt) })).toBeNull();
    expect(openWhisper(SECRET, { ...sealed, ciphertext: "not-base64!!" })).toBeNull();
  });

  it("clips an over-long body at the documented bound", () => {
    const sealed = sealWhisper(SECRET, "x".repeat(MAX_WHISPER_BODY + 50));
    expect(openWhisper(SECRET, sealed)).toHaveLength(MAX_WHISPER_BODY);
  });
});

describe("whisper thread identity", () => {
  it("is direction-independent and day-scoped", () => {
    const at = new Date("2026-08-12T09:30:00.000Z");
    expect(whisperThreadKey("player-a", "player-b", at)).toBe(
      whisperThreadKey("player-b", "player-a", at),
    );
    // A later day is a different thread, so an unseal stays scoped to the
    // reported conversation rather than a pair's whole history.
    expect(whisperThreadKey("player-a", "player-b", new Date("2026-08-13T00:00:00.000Z"))).not.toBe(
      whisperThreadKey("player-a", "player-b", at),
    );
  });

  it("keeps the retention window at the disclosed 30 days", () => {
    // The panel tells players "kept encrypted for 30 days" — the constant and
    // the copy must not drift apart.
    expect(WHISPER_RETENTION_DAYS).toBe(30);
  });
});
