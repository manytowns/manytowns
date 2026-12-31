import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../src/game/game.ts";
import { registerSoundscapeRoutes } from "../src/routes/soundscape.ts";
import type { SoundscapeRules } from "../src/game/soundscape.ts";
import type { PublishedSoundRoom } from "../src/map-sounds.ts";

const session: Session = {
  player: { id: "one", authentikSub: "visitor", isStaff: false, isGm: false },
  roomId: "maps/visits/one/built/town/town.wam",
  roomUrl: "https://play.example.com/~/maps/visits/one/built/town/town.wam",
};
const profile = { id: "town", loops: [], cues: [], fire: { minimumRadius: 110 } };
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
function setup(
  options: {
    session?: Session | null;
    missing?: boolean;
    fail?: boolean;
    malformed?: boolean;
    rules?: SoundscapeRules["soundscape"];
    publishedSounds?(session: Session): Promise<PublishedSoundRoom | null>;
  } = {},
) {
  const app = Fastify();
  apps.push(app);
  const forRoom = vi.fn(async () => {
    if (options.fail) throw new Error("unavailable");
    return options.malformed ? ({ ...profile, loops: "invalid" } as never) : profile;
  });
  const sessionOf = vi.fn(async () => (options.session === undefined ? session : options.session));
  registerSoundscapeRoutes(app, {
    sessionOf,
    playUrl: "https://play.example.com/",
    ...(options.missing ? {} : { soundscape: options.rules ?? { forRoom } }),
    publishedSounds: options.publishedSounds,
  });
  return { app, forRoom, sessionOf };
}

describe("room-bound soundscape routes", () => {
  it("refuses unauthenticated GET and HEAD before asking the game", async () => {
    const { app, forRoom } = setup({ session: null });
    for (const method of ["GET", "HEAD"] as const) {
      const response = await app.inject({ method, url: "/chat/soundscape.json" });
      expect(response.statusCode).toBe(401);
      expect(response.headers["cache-control"]).toBe("private, no-store");
    }
    expect(forRoom).not.toHaveBeenCalled();
  });

  it("uses only the token's copied room, ignoring all client room and staff overrides", async () => {
    const { app, forRoom } = setup();
    const response = await app.inject(
      "/chat/soundscape.json?roomUrl=/~/maps/other.wam&staffView=true",
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ soundscape: profile });
    expect(response.headers.vary).toBe("Origin, x-room-token");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(forRoom).toHaveBeenCalledExactlyOnceWith(session);
  });

  it("keeps the old sound behavior when a game has no hook or supplies malformed data", async () => {
    for (const options of [{ missing: true }, { malformed: true }]) {
      const { app } = setup(options);
      expect((await app.inject("/chat/soundscape.json")).json()).toEqual({ soundscape: null });
    }
  });

  it("keeps legacy hooks independent of the published map store without a catalogue", async () => {
    const publishedSounds = vi.fn(async () => {
      throw new Error("unavailable");
    });
    const { app } = setup({ publishedSounds });
    expect((await app.inject("/chat/soundscape.json")).json()).toEqual({ soundscape: profile });
    expect(publishedSounds).not.toHaveBeenCalled();
  });

  it("serves published catalogue assignments without a game room hook using only the token session", async () => {
    const publishedSounds = vi.fn(async () => ({
      width: 30,
      height: 20,
      sounds: [
        {
          id: "room-air",
          recordingId: "air",
          mode: "loop" as const,
          enabled: true,
          trim: 0.5,
          placement: "room" as const,
        },
      ],
    }));
    const { app } = setup({
      rules: {
        recordings: [
          {
            id: "air",
            label: "Air",
            description: "Room tone",
            credits: "CC0",
            url: "/chat/audio/air.123.mp3",
            channel: "ambience",
            volume: 0.06,
            modes: ["loop"],
          },
        ],
      },
      publishedSounds,
    });
    const response = await app.inject("/chat/soundscape.json?roomUrl=maps/other.wam&draft=true");
    expect(response.json().soundscape.loops).toEqual([
      { id: "editor:room-air", url: "/chat/audio/air.123.mp3", channel: "ambience", volume: 0.03 },
    ]);
    expect(publishedSounds).toHaveBeenCalledExactlyOnceWith(session);
    expect(response.json().refreshAfterMs).toBe(5000);
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });

  it("reports an unavailable hook without exposing its exception or changing another route", async () => {
    const { app } = setup({ fail: true });
    const response = await app.inject("/chat/soundscape.json");
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "soundscape_unavailable" });
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect((await app.inject({ method: "POST", url: "/chat/soundscape.json" })).statusCode).toBe(
      404,
    );
  });

  it("does not ask for audio from an invalid room", async () => {
    const { app, forRoom } = setup({ session: { ...session, roomId: "maps/../secret.wam" } });
    expect((await app.inject("/chat/soundscape.json")).statusCode).toBe(401);
    expect(forRoom).not.toHaveBeenCalled();
  });

  it("allows the trusted play origin and sandboxed scripts, with no credential-bearing CORS", async () => {
    const { app, sessionOf } = setup();
    for (const origin of ["https://play.example.com", "null"]) {
      const response = await app.inject({
        method: "OPTIONS",
        url: "/chat/soundscape.json",
        headers: { origin },
      });
      expect(response.statusCode).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe(origin);
      expect(response.headers["access-control-allow-headers"]).toContain("x-room-token");
      expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
    }
    expect(sessionOf).not.toHaveBeenCalled();
    const rejected = await app.inject({
      method: "OPTIONS",
      url: "/chat/soundscape.json",
      headers: { origin: "https://other.example.com" },
    });
    expect(rejected.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
