function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function readSettings() {
  return {
    /** Folders with a look: Manytowns' own, and the one of this game over it (packages/theme). */
    theme: {
      base: process.env.THEME_BASE ?? "../packages/theme/manytowns",
      game: process.env.THEME_DIR || undefined,
    },
    /** What the site is called, in the browser's tab. */
    siteName: process.env.SITE_NAME || "Manytowns",
    port: Number(process.env.PORT ?? 3100),
    playUrl: need("PLAY_URL").replace(/\/$/u, ""),
    /** Where a browser finds our own screens. */
    pagesUrl: need("APP_EXTERNAL_URL").replace(/\/$/u, ""),
    /** Ends the sign-in itself. Found the way our own screens find it (_layout.ts). */
    logOutUrl: `${need("APP_EXTERNAL_URL")
      .replace("//app.", "//auth.")
      .replace(/\/$/u, "")}/flows/-/default/invalidation/`,
    apiUrl: need("API_URL").replace(/\/$/u, ""),
    apiToken: need("ADMIN_API_TOKEN"),
    socketsToken: need("ADMIN_SOCKETS_TOKEN"),
    sessionSecret: need("SESSION_SECRET"),
    /** Where the NPCs' program finds us, and what it proves itself with. */
    npcAddress: process.env.NPC_ADDRESS ?? "127.0.0.1:50051",
    npcToken: need("NPC_SUPERVISOR_TOKEN"),
    startRoom: need("START_ROOM_URL"),
    login: {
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
