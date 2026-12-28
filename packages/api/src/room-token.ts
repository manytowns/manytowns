/**
 * A signed "room token" that lets the RP chat panel authenticate to the api
 * WITHOUT a cross-site cookie.
 *
 * The panel is a third-party iframe (served from app.<domain> inside the play.
 * <domain> game), so its fetch to a forward-auth-gated route never carries the
 * Authentik session cookie (SameSite) — the request is blocked at the outpost
 * before it reaches the api. `userRoomToken` solves this: a
 * token this api mints in the /api/room/access
 * response, which WA passes through to `WA.player.userRoomToken` in co-websites
 * expressly so they can prove the player's identity to third-party services.
 *
 * We mint an HMAC-signed token here (no JWT dependency): `<payload>.<sig>` where
 * payload is base64url(JSON{uid, exp, sessionVersion, roomId?, buildId?}) and sig is
 * base64url(HMAC-SHA256(payload)). The optional room/build claims are captured
 * at the authoritative room-access seam, so report intake never has to trust a
 * room or release identifier supplied by browser JSON.
 * `uid` is the game's userIdentifier (the player's email for OIDC users) — the same key
 * /api/room/access already resolves players by. `sessionVersion` binds the token
 * to current local account authority so session revocation and deactivation take
 * effect immediately. verifyRoomToken re-derives and constant-time-compares the
 * signature, so only this api can mint a valid token.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** 12h — matches the game and app session validity (blueprint access_token_validity). */
export const ROOM_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

export interface RoomTokenPayload {
  uid: string;
  exp: number;
  sessionVersion: number;
  roomId?: string;
  buildId?: string;
}

export interface RoomTokenContext {
  roomId?: string | null;
  buildId?: string | null;
  sessionVersion?: number;
}

export interface RoomTokenPlayerState {
  identityActive: boolean;
  roomTokenVersion: number;
  roomTokenReauthRequired: boolean;
}

const ROOM_ID_CONTROLS = /[\u0000-\u001f\u007f]/u;
const BUILD_ID = /^[A-Za-z0-9_-]{1,128}$/;

function validRoomId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value === value.trim() &&
    !ROOM_ID_CONTROLS.test(value)
  );
}

function validBuildId(value: unknown): value is string {
  return typeof value === "string" && BUILD_ID.test(value);
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sign(payloadPart: string, secret: string): string {
  return b64url(createHmac("sha256", secret).update(payloadPart).digest());
}

/** Mint a signed room token for `uid`, valid for `ttlMs` from `now`. */
export function signRoomToken(
  uid: string,
  secret: string,
  now: number,
  ttlMs: number = ROOM_TOKEN_TTL_MS,
  context: RoomTokenContext = {},
): string {
  if (context.roomId != null && !validRoomId(context.roomId)) {
    throw new Error("room token roomId is invalid");
  }
  if (context.buildId != null && !validBuildId(context.buildId)) {
    throw new Error("room token buildId is invalid");
  }
  const sessionVersion = context.sessionVersion ?? 0;
  if (!Number.isSafeInteger(sessionVersion) || sessionVersion < 0) {
    throw new Error("room token sessionVersion is invalid");
  }
  const payload: RoomTokenPayload = {
    uid,
    exp: now + ttlMs,
    sessionVersion,
    ...(context.roomId ? { roomId: context.roomId } : {}),
    ...(context.buildId ? { buildId: context.buildId } : {}),
  };
  const payloadPart = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  return `${payloadPart}.${sign(payloadPart, secret)}`;
}

/** Verify a room token; returns the payload if the signature + expiry hold, else null. */
export function verifyRoomToken(
  token: unknown,
  secret: string,
  now: number,
): RoomTokenPayload | null {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadPart = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = sign(payloadPart, secret);
  // constant-time compare; timingSafeEqual throws on length mismatch, so guard.
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(
      Buffer.from(payloadPart.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
    );
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.uid !== "string" || p.uid.length === 0) return null;
  if (typeof p.exp !== "number" || p.exp <= now) return null;
  if (!Number.isSafeInteger(p.sessionVersion) || (p.sessionVersion as number) < 0) return null;
  if (p.roomId !== undefined && !validRoomId(p.roomId)) return null;
  if (p.buildId !== undefined && !validBuildId(p.buildId)) return null;
  return {
    uid: p.uid,
    exp: p.exp,
    sessionVersion: p.sessionVersion as number,
    ...(p.roomId ? { roomId: p.roomId } : {}),
    ...(p.buildId ? { buildId: p.buildId } : {}),
  };
}

/** Bind a valid signature to the current local account/session authority. */
export function roomTokenMatchesPlayer(
  payload: RoomTokenPayload,
  player: RoomTokenPlayerState,
): boolean {
  return (
    player.identityActive &&
    !player.roomTokenReauthRequired &&
    payload.sessionVersion === player.roomTokenVersion
  );
}
