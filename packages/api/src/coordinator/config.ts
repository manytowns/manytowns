import type { DirectoryConfig } from "../routes/public-page.ts";
import { parseEmailList } from "../platform-permissions.ts";
import { IS_HERE } from "../crossing/other-worlds.ts";

export interface CoordinatorConfig extends DirectoryConfig {
  coordinationOnly: true;
  port: number;
  host: string;
  databaseUrl: string;
  proxyAssertionToken: string;
  platformAdminEmails: string[];
}

/** No game configuration, service authority or implicit playable world. */
export function loadCoordinatorConfig(env: NodeJS.ProcessEnv = process.env): CoordinatorConfig {
  const publicUrl = env.COORDINATOR_PUBLIC_URL?.trim();
  if (!publicUrl || !URL.canParse(publicUrl)) {
    throw new Error("COORDINATOR_PUBLIC_URL must be an HTTPS origin (HTTP on localhost only).");
  }
  const url = new URL(publicUrl);
  if (
    url.username ||
    url.password ||
    publicUrl !== url.origin ||
    (url.protocol !== "https:" && !IS_HERE.test(url.origin))
  ) {
    throw new Error("COORDINATOR_PUBLIC_URL must be an HTTPS origin (HTTP on localhost only).");
  }
  const proxyAssertionToken = env.PROXY_ASSERTION_TOKEN?.trim();
  if (
    !proxyAssertionToken ||
    proxyAssertionToken.length < 32 ||
    proxyAssertionToken === "CHANGEME"
  ) {
    throw new Error("PROXY_ASSERTION_TOKEN must have at least 32 characters.");
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");
  const port = Number(env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT is invalid.");
  return {
    coordinationOnly: true,
    port,
    host: env.HOST?.trim() || "0.0.0.0",
    databaseUrl,
    // Existing directory helpers call their public origin playUrl. This is the
    // directory's address; the coordinator has no play server.
    playUrl: url.origin,
    appExternalUrl: url.origin,
    brandName: env.BRAND_NAME?.trim() || "Manytowns",
    proxyAssertionToken,
    platformAdminEmails: parseEmailList(env.PLATFORM_ADMIN_EMAILS),
    worldLists: { keepsList: true },
  };
}
