import { readFileSync } from "node:fs";
import { readOpenPages } from "./open-pages.ts";

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Whoever runs this world, where no sign-in server does it (host-login.ts). */
function readHost() {
  const password = process.env.HOST_PASSWORD;
  if (!password) return undefined;
  if (password.length < SHORTEST_PASSWORD) {
    throw new Error(`HOST_PASSWORD needs ${SHORTEST_PASSWORD} characters or more`);
  }
  return {
    email: need("HOST_EMAIL").split(",")[0]!.trim().toLowerCase(),
    password,
    openPages: readOpenPages(readFileSync(need("OPEN_PAGES_FILE"), "utf8")),
  };
}
/**
 * Where a browser goes to end the sign-in itself. A game that answers as the log-in in place of the
 * sign-in server has no such page there, so that one keeps the address found from our own screens'.
 */
export const logOutAt = (issuer: string, pagesUrl: string): string =>
  new URL(
    "/flows/-/default/invalidation/",
    issuer.includes("/application/o/") ? issuer : pagesUrl.replace("//app.", "//auth."),
  ).href;
/** Whether browsers may call each other directly, which shows each of them the other's internet address. */
export function readDirectCalls(value = process.env.DIRECT_CALLS): boolean {
  if (!value || value === "on") return true;
  if (value === "off") return false;
  throw new Error('DIRECT_CALLS is "on" or "off"');
}
/** Anybody on the internet can try to guess it. */
const SHORTEST_PASSWORD = 16;

export function readSettings() {
  const host = readHost();
  return {
    host,
    /** Folders with a look: Manytowns' own, and the one of this game over it (packages/theme). */
    theme: {
      base: process.env.THEME_BASE ?? "../packages/theme/manytowns",
      game: process.env.THEME_DIR || undefined,
    },
    /** What the site is called, in the browser's tab. */
    siteName: process.env.SITE_NAME || "Manytowns",
    port: Number(process.env.PORT ?? 3100),
    /** As Traefik has them: whose word on where somebody is asking from counts. */
    trustedProxies: process.env.TRUSTED_PROXIES ?? "",
    playUrl: need("PLAY_URL").replace(/\/$/u, ""),
    /** Where a browser finds our own screens. */
    pagesUrl: need("APP_EXTERNAL_URL").replace(/\/$/u, ""),
    /** Ends the sign-in itself, on the server people signed in at. */
    logOutUrl: host
      ? `${need("APP_EXTERNAL_URL").replace(/\/$/u, "")}/host-out`
      : logOutAt(need("OPENID_CLIENT_ISSUER"), need("APP_EXTERNAL_URL")),
    apiUrl: need("API_URL").replace(/\/$/u, ""),
    apiToken: need("ADMIN_API_TOKEN"),
    socketsToken: need("ADMIN_SOCKETS_TOKEN"),
    sessionSecret: need("SESSION_SECRET"),
    /** Where the NPCs' program finds us, and what it proves itself with. */
    npcAddress: process.env.NPC_ADDRESS ?? "127.0.0.1:50051",
    npcToken: need("NPC_SUPERVISOR_TOKEN"),
    startRoom: need("START_ROOM_URL"),
    /** The sign-in server. None where there is only a host. */
    login: host
      ? undefined
      : {
          issuer: need("OPENID_CLIENT_ISSUER").replace(/\/$/u, ""),
          /** Where our server finds it, when that isn't the address browsers have. */
          internal: process.env.INTERNAL_OPENID_URL || undefined,
          id: need("OPENID_CLIENT_ID"),
          secret: need("OPENID_CLIENT_SECRET"),
          /**
           * With the engine's own email accounts people go by their account, not their address: an
           * address in the cookie would bring a deleted account back.
           */
          byAccount: process.env.EMAIL_ACCOUNTS === "true",
        },
    directCalls: readDirectCalls(),
    /** For crowds. All three or none. */
    voiceServer:
      process.env.LIVEKIT_HOST && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET
        ? {
            url: process.env.LIVEKIT_HOST.replace(/\/$/u, ""),
            key: process.env.LIVEKIT_API_KEY,
            secret: process.env.LIVEKIT_API_SECRET,
          }
        : undefined,
    /** Maps are read straight from the store, not by way of the address browsers have. */
    maps: {
      public: need("PUBLIC_MAP_STORAGE_URL").replace(/\/$/u, ""),
      internal: need("INTERNAL_MAP_STORAGE_URL").replace(/\/$/u, ""),
    },
    /** Only where nothing else sits in front of this server to pass these on. */
    avatarUrl: process.env.AVATAR_URL,
  };
}
export type Settings = ReturnType<typeof readSettings>;
