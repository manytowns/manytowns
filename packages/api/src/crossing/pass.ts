/**
 * What somebody takes along to another world: their character's name and look, and nothing else. The
 * world they come from signs it, and the other one checks that against the key at its /world.json.
 *
 * A pass is good at one world, for one visit: `state` is what that world's own server gave to the
 * browser it is for, so a pass that somebody copied opens nothing.
 */
import { createHmac, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

/** Said in front of what is signed, so that nothing else this key signs can pass for one. */
const KIND = "manytowns-pass-1.";
const GOOD_FOR_MS = 5 * 60_000;
/** A computer at home can have its clock wrong by some minutes. */
const CLOCKS_DIFFER_MS = 10 * 60_000;
/** It travels in an address. A look with everything on is about 1,500 letters. */
export const LONGEST_PASS = 6000;
const ID = /^[\w-]{43}$/u;

export interface Look {
  bodyType: string;
  skinTint: string;
  layers: unknown;
}

export interface Pass {
  /** The world it is from, and the one it is for: addresses without a path. */
  from: string;
  to: string;
  state: string;
  /** Who they are to that world, for good. No other world is told the same. */
  id: string;
  name: string;
  look: Look;
}

export interface WorldKey {
  privateKey: string;
  idSecret: string;
}

const privateKeyOf = (key: WorldKey) =>
  createPrivateKey({
    key: Buffer.from(key.privateKey, "base64url"),
    format: "der",
    type: "pkcs8",
  });

/** The half that anybody may know, as it stands in /world.json. */
export const publicHalf = (key: WorldKey): string =>
  createPublicKey(privateKeyOf(key)).export({ format: "der", type: "spki" }).toString("base64url");

export const idAt = (key: WorldKey, world: string, playerId: string): string =>
  createHmac("sha256", key.idSecret).update(`${world}\n${playerId}`).digest("base64url");

export function writePass(key: WorldKey, pass: Pass, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...pass, until: now + GOOD_FOR_MS })).toString(
    "base64url",
  );
  return `${body}.${sign(null, Buffer.from(KIND + body), privateKeyOf(key)).toString("base64url")}`;
}

/** The pass, or null when it isn't one from that world, for this one and this visit. */
export function readPass(
  text: string,
  publicKey: string,
  expected: Pick<Pass, "from" | "to" | "state">,
  now = Date.now(),
): Pass | null {
  if (text.length > LONGEST_PASS) return null;
  const [body = "", signature = "", ...more] = text.split(".");
  if (!body || !signature || more.length) return null;
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    // Any other kind of key would be checked in another way.
    if (key.asymmetricKeyType !== "ed25519") return null;
    if (!verify(null, Buffer.from(KIND + body), key, Buffer.from(signature, "base64url"))) {
      return null;
    }
    const said = JSON.parse(Buffer.from(body, "base64url").toString()) as Partial<
      Pass & { until: number }
    >;
    const { from, to, state, id, name, look, until } = said;
    if (from !== expected.from || to !== expected.to || state !== expected.state) return null;
    if (typeof until !== "number" || Math.abs(until - now) > GOOD_FOR_MS + CLOCKS_DIFFER_MS) {
      return null;
    }
    if (typeof id !== "string" || !ID.test(id) || typeof name !== "string") return null;
    if (typeof look?.bodyType !== "string" || typeof look.skinTint !== "string") return null;
    return { from, to, state, id, name, look };
  } catch {
    return null;
  }
}
