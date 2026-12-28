/**
 * The way to the voice server (LiveKit). Each browser sends its voice there once, however many are
 * near, and nobody sees anybody's network address. Without one, browsers call each other directly.
 */
import { createHmac, randomBytes } from "node:crypto";

export interface VoiceServer {
  url: string;
  key: string;
  secret: string;
}
export interface VoicePass {
  url: string;
  token: string;
}

/**
 * As long as anybody plays in one go: whoever loses the line comes back with the same pass. By itself
 * it lets nobody listen in, since each player's browser says who near them may.
 */
const LASTS_S = 24 * 60 * 60;
/** People are counted anew after a restart, so nobody is let in where an older p1 may still be. */
const SINCE_START = randomBytes(6).toString("hex");

export function voicePass(
  server: VoiceServer | undefined,
  room: string,
  id: string,
  now = Date.now(),
): VoicePass | undefined {
  if (!server) return undefined;
  const second = Math.floor(now / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const note = [
    part({ alg: "HS256", typ: "JWT" }),
    part({
      iss: server.key,
      sub: id,
      nbf: second - 60,
      exp: second + LASTS_S,
      video: {
        room: `${room}.${SINCE_START}`,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
        canPublishSources: ["microphone", "camera"],
      },
    }),
  ].join(".");
  const signature = createHmac("sha256", server.secret).update(note).digest("base64url");
  return { url: server.url.replace(/^http/u, "ws"), token: `${note}.${signature}` };
}
