import { describe, expect, it } from "vitest";
import { isPlatformAdminEmail, platformAdminFlagsForEmail } from "../src/platform-permissions.ts";

describe("platform permission allowlist", () => {
  const options = { platformAdminEmails: ["owner@example.test"] } as const;

  it.each([
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["different mailbox", "other@example.test"],
    ["plus-address lookalike", "owner+admin@example.test"],
    ["domain-suffix lookalike", "owner@example.test.attacker.invalid"],
    ["local-part prefix lookalike", "prefix-owner@example.test"],
  ] as const)("does not grant platform authority to a %s email", (_label, email) => {
    expect(isPlatformAdminEmail(email, options)).toBe(false);
    expect(platformAdminFlagsForEmail(email, options)).toEqual({});
  });

  it("fails closed when no platform-admin allowlist is configured", () => {
    expect(isPlatformAdminEmail("owner@example.test", {})).toBe(false);
    expect(platformAdminFlagsForEmail("owner@example.test", {})).toEqual({});
  });

  it("grants both flags only for the normalized exact allowlist entry", () => {
    expect(isPlatformAdminEmail(" Owner@Example.Test ", options)).toBe(true);
    expect(platformAdminFlagsForEmail(" Owner@Example.Test ", options)).toEqual({
      isStaff: true,
      isGm: true,
    });
  });
});
