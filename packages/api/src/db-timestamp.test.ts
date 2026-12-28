import { describe, expect, it } from "vitest";
import { coerceDbTimestamp } from "./db-timestamp.ts";

describe("coerceDbTimestamp", () => {
  it("should pass a Date through unchanged when the driver mapped the column", () => {
    const now = new Date("2026-08-24T04:00:00.000Z");
    expect(coerceDbTimestamp(now)).toBe(now);
  });

  it("should parse the postgres text shape when a raw fragment bypassed mapping", () => {
    // The exact prod shape that refused every summon as "clock-unavailable".
    const parsed = coerceDbTimestamp("2026-08-24 04:23:25.589121+00");
    expect(parsed).toBeInstanceOf(Date);
    expect(parsed!.toISOString()).toBe("2026-08-24T04:23:25.589Z");
  });

  it("should return null when the value is neither shape", () => {
    expect(coerceDbTimestamp(null)).toBeNull();
    expect(coerceDbTimestamp(undefined)).toBeNull();
    expect(coerceDbTimestamp(1_787_544_000_000)).toBeNull();
  });

  it("should return null when the string does not parse as a timestamp", () => {
    expect(coerceDbTimestamp("not a clock reading")).toBeNull();
  });

  it("should return null for an invalid Date instance", () => {
    expect(coerceDbTimestamp(new Date("invalid"))).toBeNull();
  });
});
