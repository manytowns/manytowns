/**
 * The wire schema for roleplay messages carried over the game's scripting
 * event bus. `WA.event.broadcast(RP_EVENT, …)` fans a message to the whole map;
 * each listener's panel re-validates with `parseWire` (payloads from other clients
 * are untrusted — same discipline as npc-driver-script's parseSpeech) and then
 * distance-gates with rp-radius before rendering.
 *
 * Whisper does NOT broadcast: the panel sends it to one player via
 * `WA.players.get(id).sendEvent(RP_EVENT, …)` (targeted), and separately posts a
 * "whispers to" notice with reach "whisper" so bystanders see the act, not the
 * content. The wire shape is shared for both paths.
 */

import { MAX_BODY, VERB_META, type Reach, type Verb } from "./rp-grammar.ts";

export const RP_EVENT = "dystopia:rp:msg:v1";
/** Safety/control calls (Hold/Lay On/Cut) travel on a separate scene-wide event. */
export const RP_CONTROL_EVENT = "dystopia:rp:control:v1";

export interface RpControl {
  verb: "hold" | "layon" | "cut";
  by: string;
}

/** Validate an untrusted control-event payload (remote safety call). */
export function parseControl(value: unknown): RpControl | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Record<string, unknown>;
  if (c.verb !== "hold" && c.verb !== "layon" && c.verb !== "cut") return null;
  if (typeof c.by !== "string" || c.by.length < 1 || c.by.length > 80) return null;
  return { verb: c.verb, by: c.by };
}

/** The character identity a message is spoken as (one per session, Q5). */
export interface RpPersona {
  name: string;
}

/** A line for the player's own game to say in the room, as somebody. */
export interface SayLine {
  verb: Verb;
  body: string;
  persona: RpPersona;
}

export interface RpWireMessage {
  v: 1;
  verb: Verb;
  reach: Reach;
  body: string;
  persona: RpPersona;
  /** speaker world position, for the listener-side distance gate. */
  x: number;
  y: number;
  /** author-side send time (ms epoch); used only for ordering/timestamps. */
  ts: number;
}

/** Domain separation for the server-signed GM narration capability. */
export const RP_EMIT_PROOF_DOMAIN = "dystopia-online:rp-emit-proof:v1";
/** Proofs only bridge the short game event-delivery window. */
export const RP_EMIT_PROOF_TTL_MS = 20_000;
export const RP_EMIT_PROOF_CLOCK_SKEW_MS = 5_000;

export interface RpEmitPublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

/** Public verification material returned only as part of the caller's own persona. */
export interface RpEmitVerificationKey {
  v: 1;
  algorithm: "ES256";
  keyId: string;
  publicKeyJwk: RpEmitPublicJwk;
}

export interface RpEmitProof {
  v: 1;
  algorithm: "ES256";
  keyId: string;
  roomId: string;
  issuedAt: number;
  expiresAt: number;
  proofId: string;
  /** IEEE-P1363 r||s signature, base64url encoded. */
  signature: string;
}

export type RpEmitProofClaims = Omit<RpEmitProof, "signature">;

export interface RpAttestedEmitMessage extends RpWireMessage {
  verb: "emit";
  reach: "scene";
  proof: RpEmitProof;
}

const MAX_NAME = 80;

function isStr(v: unknown, max: number, min = 0): v is string {
  return typeof v === "string" && v.length >= min && v.length <= max;
}
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const BASE64URL_256 = /^[A-Za-z0-9_-]{43}$/u;
const BASE64URL_ES256_SIGNATURE = /^[A-Za-z0-9_-]{86}$/u;
const PROOF_ID = /^[A-Za-z0-9_-]{16,128}$/u;
const ROOM_ID_CONTROLS = /[\u0000-\u001f\u007f]/u;

function validRoomId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value === value.trim() &&
    !ROOM_ID_CONTROLS.test(value)
  );
}

export function parsePersona(value: unknown): RpPersona | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  if (!isStr(p.name, MAX_NAME, 1)) return null;
  return { name: p.name };
}

export function parseEmitVerificationKey(value: unknown): RpEmitVerificationKey | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (input.v !== 1 || input.algorithm !== "ES256") return null;
  if (typeof input.keyId !== "string" || !BASE64URL_256.test(input.keyId)) return null;
  if (!input.publicKeyJwk || typeof input.publicKeyJwk !== "object") return null;
  const jwk = input.publicKeyJwk as Record<string, unknown>;
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") return null;
  if (typeof jwk.x !== "string" || !BASE64URL_256.test(jwk.x)) return null;
  if (typeof jwk.y !== "string" || !BASE64URL_256.test(jwk.y)) return null;
  return {
    v: 1,
    algorithm: "ES256",
    keyId: input.keyId,
    publicKeyJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
  };
}

export function parseEmitProofClaims(value: unknown): RpEmitProofClaims | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (input.v !== 1 || input.algorithm !== "ES256") return null;
  if (typeof input.keyId !== "string" || !BASE64URL_256.test(input.keyId)) return null;
  if (!validRoomId(input.roomId)) return null;
  if (!Number.isSafeInteger(input.issuedAt) || !Number.isSafeInteger(input.expiresAt)) return null;
  if (typeof input.proofId !== "string" || !PROOF_ID.test(input.proofId)) return null;
  return {
    v: 1,
    algorithm: "ES256",
    keyId: input.keyId,
    roomId: input.roomId,
    issuedAt: input.issuedAt as number,
    expiresAt: input.expiresAt as number,
    proofId: input.proofId,
  };
}

export function parseEmitProof(value: unknown): RpEmitProof | null {
  const claims = parseEmitProofClaims(value);
  if (!claims) return null;
  const input = value as Record<string, unknown>;
  if (typeof input.signature !== "string" || !BASE64URL_ES256_SIGNATURE.test(input.signature)) {
    return null;
  }
  return {
    ...claims,
    signature: input.signature,
  };
}

/**
 * Fixed-order canonical tuple signed by the API and reproduced by browser WebCrypto.
 * Unknown transport metadata such as `_cid` is deliberately outside this semantic wire.
 */
/** Verbs the api signs: GM narration, the relayed IC speech pair (PR-IC-1),
 * and relayed whispers (PR-IC-3). The verb is INSIDE the signed tuple, so a
 * proof for one verb can never be replayed as another. */
export const ATTESTABLE_VERBS: ReadonlySet<string> = new Set(["emit", "say", "yell", "whisper"]);

export function canonicalEmitProofPayload(wire: RpWireMessage, proof: RpEmitProofClaims): string {
  if (!ATTESTABLE_VERBS.has(wire.verb)) {
    throw new Error("only attestable wires (emit/say/yell) can carry a proof");
  }
  return JSON.stringify([
    RP_EMIT_PROOF_DOMAIN,
    proof.v,
    proof.algorithm,
    proof.keyId,
    proof.roomId,
    proof.issuedAt,
    proof.expiresAt,
    proof.proofId,
    wire.v,
    wire.verb,
    wire.reach,
    wire.body,
    wire.persona.name,
    // Two things a page opened before 0.16 still counts on.
    null,
    null,
    wire.x,
    wire.y,
    wire.ts,
  ]);
}

/**
 * Validate an untrusted inbound event payload into an RpWireMessage, or null.
 * Rejects unknown verbs, control verbs (those travel as UI events, not messages),
 * over-length bodies, and any malformed field.
 */
export function parseWire(value: unknown): RpWireMessage | null {
  if (!value || typeof value !== "object") return null;
  const m = value as Record<string, unknown>;
  if (m.v !== 1) return null;
  if (typeof m.verb !== "string" || !(m.verb in VERB_META)) return null;
  const meta = VERB_META[m.verb as Verb];
  if (meta.control) return null; // control/safety verbs are not chat messages
  // body may be empty only if the verb allows it (none currently, but keep robust)
  if (!isStr(m.body, MAX_BODY)) return null;
  if (typeof m.reach !== "string" || m.reach !== meta.reach) return null;
  if (!isNum(m.x) || !isNum(m.y) || !isNum(m.ts)) return null;
  const persona = parsePersona(m.persona);
  if (!persona) return null;
  return {
    v: 1,
    verb: m.verb as Verb,
    reach: meta.reach,
    body: m.body,
    persona,
    x: m.x,
    y: m.y,
    ts: m.ts,
  };
}

/** Constructively parse a signed GM narration from an untrusted game event. */
export function parseAttestedEmit(value: unknown): RpAttestedEmitMessage | null {
  const wire = parseWire(value);
  if (!wire || wire.verb !== "emit" || wire.reach !== "scene") return null;
  const proof = parseEmitProof((value as { proof?: unknown }).proof);
  if (!proof) return null;
  return { ...wire, verb: "emit", reach: "scene", proof };
}

export interface RpAttestedIcMessage extends RpWireMessage {
  verb: "say" | "yell" | "whisper";
  proof: RpEmitProof;
}

/** Constructively parse a server-attested say/yell from an untrusted game event
 * (PR-IC-1: relayed IC speech carries the same proof shape as narration; the
 * signed tuple's verb keeps the two domains from cross-replaying). */
export function parseAttestedIc(value: unknown): RpAttestedIcMessage | null {
  const wire = parseWire(value);
  if (wire?.verb !== "say" && wire?.verb !== "yell" && wire?.verb !== "whisper") return null;
  const proof = parseEmitProof((value as { proof?: unknown }).proof);
  if (!proof) return null;
  return { ...wire, verb: wire.verb, proof };
}

/** Build a validated wire message from a parsed line + persona + position. */
export function toWire(
  verb: Verb,
  body: string,
  persona: RpPersona,
  pos: { x: number; y: number },
  ts: number,
): RpWireMessage {
  return {
    v: 1,
    verb,
    reach: VERB_META[verb].reach,
    body,
    persona,
    x: pos.x,
    y: pos.y,
    ts,
  };
}
