import { timingSafeEqual } from "node:crypto";

/** Constant-time comparison for credential-equivalent request headers. */
export function matchesSecret(value: string | string[] | undefined, secret: string): boolean {
  if (typeof value !== "string" || !secret) return false;
  const actual = Buffer.from(value);
  const expected = Buffer.from(secret);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
