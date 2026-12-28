import type { IncomingHttpHeaders } from "node:http";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

type BrowserSourceHeaders = Pick<IncomingHttpHeaders, "origin" | "referer">;

/**
 * Reduce a configured public browser URL to the HTTP(S) origin browsers send in
 * the Origin header. Invalid public URLs fail during route registration rather
 * than silently rejecting every later mutation.
 */
export function canonicalBrowserOrigin(publicUrl: string): string {
  const origin = httpOrigin(publicUrl, false);
  if (!origin) throw new TypeError("public browser URL must be an absolute HTTP(S) URL");
  return origin;
}

/**
 * Verify the browser-controlled source of an unsafe request. Origin is
 * authoritative when present; Referer is only a fallback when Origin is absent.
 */
export function isTrustedBrowserRequest(
  method: string,
  headers: BrowserSourceHeaders,
  expectedOrigin: string,
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true;

  if (headers.origin !== undefined) {
    return singleHeaderOrigin(headers.origin, true) === expectedOrigin;
  }

  return singleHeaderOrigin(headers.referer, false) === expectedOrigin;
}

function singleHeaderOrigin(value: string | string[] | undefined, originOnly: boolean) {
  if (typeof value !== "string" || value.length === 0 || value === "null") return null;
  return httpOrigin(value, originOnly);
}

function httpOrigin(value: string, originOnly: boolean): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (originOnly && value !== parsed.origin) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}
