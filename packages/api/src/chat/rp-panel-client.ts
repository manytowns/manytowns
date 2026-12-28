/**
 * The chat panel — the browser client. Served (type-stripped) to the co-website
 * iframe, which holds the game scripting API (window.WA, from the play
 * origin's iframe_api.js). It imports the SAME tested engine modules the server
 * uses, so classification never diverges.
 *
 * The in-character half. The out-of-character one is rp-ooc.ts.
 *
 *  - outbound: composer -> parseInput -> WA.event.broadcast(RP_EVENT) for
 *    say/pose/yell; emit only after per-message server attestation;
 *    ((this)) and /ooc go to the out-of-character half;
 *    WA.players.get(id).sendEvent for whisper; WA.ui
 *    banner + a control event for hold/layon/cut; self-reach (think) is local.
 *  - inbound: WA.event.on(RP_EVENT) -> parseWire (untrusted) -> hears() distance
 *    gate against my position -> renderMessage -> textContent DOM (never innerHTML).
 *
 * The pure hooks (`applyInbound`, `classifyInput`) are exported so a stub harness
 * can drive the whole pipeline without a live WA.
 */

import { parseInput, quoted, VERB_META, type Verb } from "./rp-grammar.ts";
import { DEFAULT_BASE_SAY_RADIUS_PX, distance, hears } from "./rp-radius.ts";
import {
  ATTESTABLE_VERBS,
  parseAttestedIc,
  type RpAttestedIcMessage,
  canonicalEmitProofPayload,
  parseAttestedEmit,
  parseControl,
  parseEmitVerificationKey,
  parsePersona,
  parseWire,
  RP_EMIT_PROOF_CLOCK_SKEW_MS,
  RP_EMIT_PROOF_TTL_MS,
  RP_CONTROL_EVENT,
  RP_EVENT,
  toWire,
  type RpAttestedEmitMessage,
  type RpEmitVerificationKey,
  type RpPersona,
  type RpWireMessage,
} from "./rp-events.ts";
import { SHOW_ITEM_CHANNEL, showItemPose, type ShowItemReply } from "./rp-show-item.ts";
import { renderMessage, type RenderRecord } from "./rp-render.ts";
import { mutedNames, sendToAll, showConversation, startOoc } from "./rp-ooc.ts";
import { el } from "./rp-screen.ts";
import { askWhy, choice, closePopup, openPopup } from "./rp-popup.ts";
import { isOnStage, STAGE_CROWD_AREA, stageOf } from "./rp-stage.ts";

// window.WA is injected by the WA iframe API; absent in a stub/preview context.
type WaLike = any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare global {
  interface Window {
    WA?: WaLike;
    __rpStub?: WaLike;
  }
}

// A stable id for THIS panel instance, tagged onto every broadcast we send so we
// can drop the copy the WA back echoes back to our own session. WA.player.playerId
// is not reliably populated inside a co-website iframe, so a senderId check alone
// can miss the echo; this content tag is transport-independent. parseWire is
// constructive (ignores unknown keys), so `_cid` never reaches another client.
const CLIENT_ID = `rp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Where a rendered transcript line entered the panel. */
export type TranscriptPaintSource = "live" | "history" | "restore";

const IC_TRANSPORT_ID = /^[A-Za-z0-9_-]{1,256}$/u;
const MATRIX_EVENT_ID = /^\$[^\s\u0000-\u001f\u007f]{1,511}$/u;

function validIcMessageId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.startsWith("ic:")) return IC_TRANSPORT_ID.test(value.slice(3));
  if (value.startsWith("mx:")) return MATRIX_EVENT_ID.test(value.slice(3));
  if (value.startsWith("local:")) return IC_TRANSPORT_ID.test(value.slice(6));
  if (!value.startsWith("wire:")) return false;
  const wireId = value.slice(5);
  const senderSeparator = wireId.indexOf(":");
  if (senderSeparator === -1) return false;
  const senderId = wireId.slice(0, senderSeparator);
  return (
    /^(?:0|[1-9][0-9]*)$/u.test(senderId) &&
    Number.isSafeInteger(Number(senderId)) &&
    IC_TRANSPORT_ID.test(wireId.slice(senderSeparator + 1))
  );
}

function validWaSenderId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * One IC line can have two durable names: Matrix assigns an event id, while the
 * attested live wire's proof id is reused as Matrix's transaction id. Keep both
 * aliases so either delivery order converges on one painted message.
 */
export function icMessageIds(value: {
  eventId?: unknown;
  txn?: unknown;
  proofId?: unknown;
}): string[] {
  const ids: string[] = [];
  const addTransport = (candidate: unknown) => {
    if (typeof candidate !== "string" || !IC_TRANSPORT_ID.test(candidate)) return;
    const id = `ic:${candidate}`;
    if (!ids.includes(id)) ids.push(id);
  };
  const addEvent = (candidate: unknown) => {
    if (typeof candidate !== "string" || !MATRIX_EVENT_ID.test(candidate)) return;
    const id = `mx:${candidate}`;
    if (!ids.includes(id)) ids.push(id);
  };
  addTransport(value.proofId);
  addTransport(value.txn);
  addEvent(value.eventId);
  return ids;
}

/** Alias-aware, synchronous IC identity gate. Claims every alias even on a hit. */
export class IcMessageIdentitySet {
  private readonly seen = new Set<string>();

  claim(ids: readonly string[]): boolean {
    const normalized = Array.from(new Set(ids.filter(validIcMessageId)));
    if (normalized.length === 0) return false;
    const fresh = normalized.every((id) => !this.seen.has(id));
    for (const id of normalized) this.seen.add(id);
    return fresh;
  }
}

export interface ChatUnreadPaintEvent {
  kind: "paint";
  source: TranscriptPaintSource;
  chatHidden: boolean;
}

export interface ChatUnreadActivateEvent {
  kind: "activate";
}

/** How many lines somebody missed while they were not looking at this half. */
export function nextChatUnreadCount(
  current: number,
  event: ChatUnreadPaintEvent | ChatUnreadActivateEvent,
): number {
  if (event.kind === "activate") return 0;
  if (event.source !== "live" || !event.chatHidden) return current;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, current) + 1);
}

// Set once the auth session is detected expired (persona says authenticated:false,
// or a gated call 401s). Interacting past this point breaks silently, so we hard-
// stop the composer and drive a re-login instead.
let sessionExpired = false;
let oocSending = false;
let lastSayOrYellAt: number | null = null;

/** Courtesy-only compose pacing for peer-to-peer say/yell; the server does not relay these. */
export const SAY_YELL_COMPOSE_COOLDOWN_MS = 750;

let emitSigning = false;
let icSending = false;
let whisperSending = false;
let conductReportSending = false;

// WA.player.userRoomToken — the token WA hands co-websites to authenticate the
// player to third-party services. The panel is a cross-site iframe, so the app
// session cookie is never sent on its fetches; this token (minted by the api's
// /api/room/access, verified by /chat/*) is how the api learns who we are.
let roomToken: string | undefined;

/** Fetch headers carrying the room token (the panel's cookie-free auth). */
function chatHeaders(base: Record<string, string> = {}): Record<string, string> {
  return roomToken ? { ...base, "X-Room-Token": roomToken } : base;
}

/** Role flags authorize only this panel; ordinary game state/wires never disclose them. */
function presentationPersona(persona: RpPersona): RpPersona {
  return {
    name: persona.name,
  };
}

/** Clear only the line that was actually submitted; preserve edits made while awaiting auth. */
export function valueAfterSuccessfulSubmit(current: string, submitted: string): string {
  return current === submitted ? "" : current;
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) return null;
  try {
    const padded = `${value.replace(/-/g, "+").replace(/_/g, "/")}${"=".repeat(
      (4 - (value.length % 4)) % 4,
    )}`;
    const decoded = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
    for (let index = 0; index < decoded.length; index += 1) {
      bytes[index] = decoded.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodeRoomTokenPayload(token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const payload = decodeBase64Url(token.slice(0, dot));
  if (!payload) return null;
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload)) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function validRoomId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

/** Read only the caller's server-minted room claim; proof authenticity is separate ES256. */
export function decodeRoomTokenRoomId(token: unknown): string | null {
  const roomId = decodeRoomTokenPayload(token)?.roomId;
  return validRoomId(roomId) ? roomId : null;
}

export interface TranscriptRoomContext {
  roomId: string;
  actorKey: string;
}

/** Account + room namespace for browser-local transcript memory. */
export function transcriptRoomContext(token: unknown): TranscriptRoomContext | null {
  const payload = decodeRoomTokenPayload(token);
  if (!payload || !validRoomId(payload.roomId)) return null;
  if (
    typeof payload.uid !== "string" ||
    payload.uid.length < 1 ||
    payload.uid.length > 512 ||
    !Number.isSafeInteger(payload.sessionVersion) ||
    (payload.sessionVersion as number) < 0
  ) {
    return null;
  }
  return {
    roomId: payload.roomId,
    actorKey: JSON.stringify([payload.uid, payload.sessionVersion]),
  };
}

interface SeenEmitProof {
  canonicalPayload: string;
  expiresAt: number;
}

export interface EmitProofVerifierOptions {
  now?: () => number;
  subtle?: SubtleCrypto;
  maxSeenProofs?: number;
}

/** Browser-local ES256 verifier plus bounded, atomic proof-id replay suppression. */
export class EmitProofVerifier {
  private readonly key: Promise<CryptoKey>;
  private readonly now: () => number;
  private readonly subtle: SubtleCrypto;
  private readonly maxSeenProofs: number;
  private readonly seen = new Map<string, SeenEmitProof>();

  constructor(
    private readonly verification: RpEmitVerificationKey,
    private readonly roomId: string,
    options: EmitProofVerifierOptions = {},
  ) {
    const subtle = options.subtle ?? globalThis.crypto?.subtle;
    if (!subtle) throw new Error("WebCrypto is unavailable");
    this.subtle = subtle;
    this.now = options.now ?? Date.now;
    this.maxSeenProofs = Math.max(1, Math.min(1_024, options.maxSeenProofs ?? 256));
    this.key = subtle.importKey(
      "jwk",
      { ...verification.publicKeyJwk, ext: true, key_ops: ["verify"] },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
  }

  async verify(value: unknown): Promise<RpAttestedEmitMessage | RpAttestedIcMessage | null> {
    // Narration and relayed IC speech share the proof shape; the signed
    // tuple's verb keeps their domains separate.
    const message = parseAttestedEmit(value) ?? parseAttestedIc(value);
    if (!message) return null;
    const { proof } = message;
    const now = this.now();
    if (proof.keyId !== this.verification.keyId || proof.roomId !== this.roomId) return null;
    if (proof.expiresAt - proof.issuedAt !== RP_EMIT_PROOF_TTL_MS) return null;
    if (proof.issuedAt > now + RP_EMIT_PROOF_CLOCK_SKEW_MS || proof.expiresAt <= now) return null;

    const canonicalPayload = canonicalEmitProofPayload(message, proof);
    const signature = decodeBase64Url(proof.signature);
    if (!signature || signature.byteLength !== 64) return null;

    let valid: boolean;
    try {
      valid = await this.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        await this.key,
        signature,
        new TextEncoder().encode(canonicalPayload),
      );
    } catch {
      return null;
    }

    // Unverified IDs never consume replay capacity. After the await, this
    // prune/check/insert block is atomic under JavaScript run-to-completion, so
    // concurrent valid copies still release exactly one render.
    const acceptedAt = this.now();
    if (!valid || proof.expiresAt <= acceptedAt) return null;
    for (const [proofId, seen] of this.seen) {
      if (seen.expiresAt <= acceptedAt) this.seen.delete(proofId);
    }
    const prior = this.seen.get(proof.proofId);
    if (prior) {
      // Identical delivery is a replay; different signed content under the same
      // id is a collision. Both are suppressed and the original stays bound.
      if (prior.canonicalPayload !== canonicalPayload) return null;
      return null;
    }
    // Never evict a still-live proof: doing so would reopen its replay window.
    if (this.seen.size >= this.maxSeenProofs) return null;
    this.seen.set(proof.proofId, { canonicalPayload, expiresAt: proof.expiresAt });
    return message;
  }
}

/**
 * How far this message carries to a listener standing in the crowd of a stage: what
 * somebody says from the stage is heard all over the crowd, and nothing else is.
 */
export function carriedRadius(
  data: unknown,
  senderId: number | undefined,
  stage: { live: unknown; rules: unknown },
  baseRadius: number,
  now = Date.now(),
): number {
  const reach = (data as { reach?: unknown } | null)?.reach;
  const isSpoken = reach === "say" || reach === "yell";
  return isSpoken && isOnStage(stage, senderId, now) ? Infinity : baseRadius;
}

interface PanelState {
  persona: RpPersona;
  pos: { x: number; y: number };
  /** Position must be observed from the game before history may be radius-gated. */
  posKnown: boolean;
  baseRadius: number;
  /** persona names the local player has muted (client-side, persisted). */
  blocked: Set<string>;
  /** The names that people this player muted go by now, whoever they are dressed as. */
  mutedNow: ReadonlySet<string>;
  /** true while standing where a stage is heard. */
  inStageCrowd: boolean;
  /** true while standing in an OOC-designated area — IC speech is muted (Q1). */
  inOocZone: boolean;
  /** Local verifier; null means emit fails closed without affecting ordinary verbs. */
  emitVerifier: EmitProofVerifier | null;
  /** Server-provided authority for compose-time courtesy only. */
  canEmit: boolean;
}

const BLOCK_KEY = "mt_rp_blocked";

function loadBlocked(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(BLOCK_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

const state: PanelState = {
  persona: { name: "Somebody" },
  pos: { x: 0, y: 0 },
  posKnown: false,
  baseRadius: DEFAULT_BASE_SAY_RADIUS_PX,
  blocked: typeof localStorage !== "undefined" ? loadBlocked() : new Set(),
  mutedNow: new Set(),
  inStageCrowd: false,
  inOocZone: false,
  emitVerifier: null,
  canEmit: false,
};

export const TRANSCRIPT_MAX_ENTRIES = 300;
const TRANSCRIPT_STORAGE_PREFIX = "mt.rp.transcript.v1";

export interface TranscriptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StoredTranscriptEntry {
  ids: string[];
  record: RenderRecord;
}

interface StoredTranscriptEnvelope {
  v: 1;
  roomId: string;
  actorKey: string;
  entries: StoredTranscriptEntry[];
}

export function transcriptStorageKey(roomId: string): string {
  return `${TRANSCRIPT_STORAGE_PREFIX}:${encodeURIComponent(roomId)}`;
}

function validStoredId(value: unknown): value is string {
  return validIcMessageId(value);
}

function parseStoredRecord(value: unknown): RenderRecord | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (
    typeof input.cssClass !== "string" ||
    input.cssClass.length < 1 ||
    input.cssClass.length > 256 ||
    !/^[A-Za-z0-9 _-]+$/u.test(input.cssClass) ||
    !input.cssClass.split(/\s+/u).includes("rp-msg") ||
    !input.cssClass.split(/\s+/u).includes("rp-ic") ||
    typeof input.ariaLabel !== "string" ||
    input.ariaLabel.length > 1000 ||
    !Array.isArray(input.segments) ||
    input.segments.length > 16
  ) {
    return null;
  }
  const segments: RenderRecord["segments"] = [];
  for (const valueSegment of input.segments) {
    if (!valueSegment || typeof valueSegment !== "object") return null;
    const segment = valueSegment as Record<string, unknown>;
    if (typeof segment.text !== "string" || segment.text.length > 1000) return null;
    if (segment.t === "name") {
      segments.push({
        t: "name",
        text: segment.text,
      });
      continue;
    }
    if (segment.t === "meta") {
      segments.push({ t: "meta", text: segment.text });
      continue;
    }
    if (
      segment.t === "body" &&
      (segment.style === "quote" ||
        segment.style === "italic" ||
        segment.style === "plain" ||
        segment.style === "strong")
    ) {
      segments.push({ t: "body", text: segment.text, style: segment.style });
      continue;
    }
    return null;
  }
  return { cssClass: input.cssClass, ariaLabel: input.ariaLabel, segments };
}

/** Bounded, constructively parsed sessionStorage transcript for one account + game room. */
export class IcTranscriptStore {
  private entries: StoredTranscriptEntry[] = [];
  private loaded = false;
  private readonly cap: number;

  constructor(
    private readonly storage: TranscriptStorage,
    private readonly context: TranscriptRoomContext,
    cap = TRANSCRIPT_MAX_ENTRIES,
  ) {
    this.cap = Math.max(1, Math.min(1000, Math.floor(cap) || TRANSCRIPT_MAX_ENTRIES));
  }

  restore(): StoredTranscriptEntry[] {
    if (this.loaded) return this.entries;
    this.loaded = true;
    try {
      const raw = this.storage.getItem(transcriptStorageKey(this.context.roomId));
      if (!raw) return this.entries;
      const value = JSON.parse(raw) as unknown;
      if (!value || typeof value !== "object") return this.entries;
      const envelope = value as Record<string, unknown>;
      if (
        envelope.v !== 1 ||
        envelope.roomId !== this.context.roomId ||
        envelope.actorKey !== this.context.actorKey ||
        !Array.isArray(envelope.entries)
      ) {
        return this.entries;
      }
      const parsed: StoredTranscriptEntry[] = [];
      for (const candidate of envelope.entries.slice(-this.cap)) {
        if (!candidate || typeof candidate !== "object") continue;
        const entry = candidate as Record<string, unknown>;
        if (!Array.isArray(entry.ids)) continue;
        const ids = Array.from(new Set(entry.ids.filter(validStoredId)));
        const record = parseStoredRecord(entry.record);
        if (ids.length === 0 || !record) continue;
        parsed.push({ ids, record });
      }
      this.entries = parsed.slice(-this.cap);
    } catch {
      // Third-party iframe policy, malformed data, and storage access failures
      // all degrade to an empty transcript; chat itself remains available.
    }
    return this.entries;
  }

  append(entry: StoredTranscriptEntry): void {
    if (!this.loaded) this.restore();
    const ids = Array.from(new Set(entry.ids.filter(validStoredId)));
    if (
      ids.length === 0 ||
      !entry.record.cssClass.split(/\s+/u).includes("rp-ic") ||
      entry.record.cssClass.split(/\s+/u).includes("rp-ooc")
    ) {
      return;
    }
    this.entries.push({ ids, record: entry.record });
    this.entries = this.entries.slice(-this.cap);
    this.flush();
  }

  mergeAliases(ids: readonly string[]): void {
    if (!this.loaded) this.restore();
    const aliases = Array.from(new Set(ids.filter(validStoredId)));
    if (aliases.length === 0) return;
    const entry = this.entries.find((candidate) =>
      candidate.ids.some((id) => aliases.includes(id)),
    );
    if (!entry) return;
    const merged = Array.from(new Set([...entry.ids, ...aliases]));
    if (merged.length === entry.ids.length) return;
    entry.ids = merged;
    this.flush();
  }

  private flush(): void {
    const envelope: StoredTranscriptEnvelope = {
      v: 1,
      roomId: this.context.roomId,
      actorKey: this.context.actorKey,
      entries: this.entries,
    };
    try {
      this.storage.setItem(transcriptStorageKey(this.context.roomId), JSON.stringify(envelope));
    } catch {
      // Quota/private-mode failures never block painting or the composer.
    }
  }
}

const seenIc = new IcMessageIdentitySet();
let transcriptStore: IcTranscriptStore | null = null;
let icMessageSequence = 0;
let chatUnreadCount = 0;

function nextIcToken(): string {
  icMessageSequence += 1;
  return `${CLIENT_ID}-${icMessageSequence.toString(36)}`;
}

function browserSessionStorage(): TranscriptStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

// ── DOM helpers ──────────────────────────────────────────────────────────────
const $log = (): HTMLElement => document.getElementById("rp-log") as HTMLElement;
const $input = (): HTMLInputElement => document.getElementById("rp-input") as HTMLInputElement;

interface TranscriptPaintMeta {
  source: TranscriptPaintSource;
  ids: readonly string[];
}

type Lane = "ic" | "ooc";
let lane: Lane = "ic";
/** False while the game keeps the whole panel out of sight, as a phone does. */
let isPanelSeen = true;
let whispersMissed = 0;
let oocUnread = { all: 0, forMe: 0 };

const isLaneShown = (which: Lane): boolean =>
  isPanelSeen &&
  lane === which &&
  document.visibilityState === "visible" &&
  !document.getElementById("rp-chat-view")?.hidden;

/** Marks on the tab and on both halves, and a word to the page around the panel. */
function syncChatUnread(): void {
  const mark = (id: string, label: string, count: number) => {
    const button = document.getElementById(id);
    const dot = button?.querySelector<HTMLElement>(".rp-chat-unread-dot");
    if (!button || !dot) return;
    dot.hidden = count === 0;
    button.setAttribute(
      "aria-label",
      count === 0 ? label : `${label}, ${count} unread message${count === 1 ? "" : "s"}`,
    );
  };
  mark("rp-tab-chat", "Chat", chatUnreadCount + oocUnread.all);
  mark("rp-lane-ic", "In character", chatUnreadCount);
  mark("rp-lane-ooc", "Out of character", oocUnread.all);
  // Counted is what is meant for this player. Talk near them is a dot: a busy street would count on.
  const count = whispersMissed + oocUnread.forMe;
  tellGame({ type: "manytowns-chat-unread", count, isTalk: chatUnreadCount > 0 });
}

/** A word to the game around the panel. */
function tellGame(news: { type: string; [key: string]: unknown }): void {
  if (window.parent !== window) window.parent.postMessage(news, "*");
}

/** A scene is paused until somebody says to carry on. */
let isHeld = false;
function sawCall(verb: string): void {
  isHeld = verb !== "layon";
  tellGame({ type: "manytowns-held", isHeld });
}

/** Looking at the in-character half reads it. */
function readIfShown(): void {
  if (isLaneShown("ic")) {
    chatUnreadCount = nextChatUnreadCount(chatUnreadCount, { kind: "activate" });
    whispersMissed = 0;
  }
  if (isLaneShown("ooc")) showConversation();
  syncChatUnread();
}

function showLane(which: Lane): void {
  lane = which;
  for (const one of ["ic", "ooc"] as const) {
    document.getElementById(`rp-lane-${one}`)?.setAttribute("aria-pressed", String(one === which));
    document.getElementById(`rp-${one}-half`)?.toggleAttribute("hidden", one !== which);
  }
  const log = $log();
  if (which === "ic") log.scrollTop = log.scrollHeight;
  readIfShown();
}

function wireChatUnread(): void {
  for (const one of ["ic", "ooc"] as const) {
    document.getElementById(`rp-lane-${one}`)?.addEventListener("click", () => showLane(one));
  }
  const view = document.getElementById("rp-chat-view");
  if (view) {
    new IntersectionObserver((entries) => {
      isPanelSeen = entries[entries.length - 1]!.isIntersecting;
      readIfShown();
    }).observe(document.body);
    // The other tabs hide it, each in its own way.
    new MutationObserver(readIfShown).observe(view, { attributeFilter: ["hidden"] });
  }
  document.addEventListener("visibilitychange", readIfShown);
  syncChatUnread();
}

/** Add to the log, and follow it only for somebody who was reading the end. */
function appendToLog(node: HTMLElement): void {
  const log = $log();
  const isAtEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(node);
  if (isAtEnd) log.scrollTop = log.scrollHeight;
}

/** A whisper with words in it; the act alone, seen by others, has none. */
const isWhisperToMe = (rec: RenderRecord): boolean =>
  rec.cssClass.includes("rp-whisper") &&
  !rec.cssClass.includes("rp-self") &&
  rec.segments.some(({ t }) => t === "body");

/** The shared post-identity funnel for DOM paint, IC persistence, and unread. */
function paintRecord(rec: RenderRecord, meta: TranscriptPaintMeta): void {
  const line = document.createElement("div");
  line.className = rec.cssClass;
  line.setAttribute("role", "listitem");
  line.setAttribute("aria-label", rec.ariaLabel);
  for (const seg of rec.segments) {
    const isMenu = seg.t === "name" && !line.classList.contains("rp-self");
    const span = document.createElement(isMenu ? "button" : "span");
    span.textContent = seg.text; // never innerHTML — body cannot inject markup
    if (seg.t === "name") {
      span.className = "rp-name";
      if (isMenu) {
        (span as HTMLButtonElement).type = "button";
        span.setAttribute("aria-haspopup", "dialog");
        span.addEventListener("click", () => openNameMenu(seg.text));
      }
    } else if (seg.t === "meta") {
      span.className = "rp-meta";
    } else {
      span.className = `rp-body rp-${seg.style}`;
    }
    line.appendChild(span);
  }
  appendToLog(line);
  if (meta.source !== "restore") {
    transcriptStore?.append({ ids: [...meta.ids], record: rec });
  }
  const chatHidden = !isLaneShown("ic");
  chatUnreadCount = nextChatUnreadCount(chatUnreadCount, {
    kind: "paint",
    source: meta.source,
    chatHidden,
  });
  if (chatHidden && meta.source === "live" && isWhisperToMe(rec)) whispersMissed += 1;
  syncChatUnread();
}

/** F8's identity gate runs before the one paint funnel every IC line consumes. */
function paintIcIfNew(
  rec: RenderRecord,
  source: TranscriptPaintSource,
  ids: readonly string[],
): boolean {
  if (!seenIc.claim(ids)) {
    if (source !== "restore") transcriptStore?.mergeAliases(ids);
    return false;
  }
  paintRecord(rec, { source, ids });
  return true;
}

export function paintSystem(text: string, extra = ""): void {
  const d = document.createElement("div");
  d.className = `rp-system ${extra}`.trim();
  d.setAttribute("role", "listitem");
  d.textContent = text;
  appendToLog(d);
}

/** Signed out: nothing would be sent any more, so say so in place of the chat. */
function showSessionExpired(): void {
  if (sessionExpired) return;
  sessionExpired = true;
  const link = el("button", "", "Sign in");
  link.type = "button";
  link.addEventListener("click", () => {
    // The character page asks for a sign-in. The game picks it up when it loads again.
    const url = `${location.origin}/characters`;
    try {
      const nav = wa()?.nav;
      if (nav?.openTab) nav.openTab(url);
      else window.open(url, "_blank", "noopener");
    } catch {
      window.open(url, "_blank", "noopener");
    }
  });
  const notice = el(
    "div",
    "rp-signed-out",
    el("p", "", "You're signed out, so nothing you write would be sent."),
    link,
    el("p", "", "Then load the game again."),
  );
  notice.setAttribute("role", "alert");
  document.getElementById("rp-chat-view")?.replaceChildren(notice);
}

// ── inbound (testable): validate -> distance-gate -> render ───────────────────
export interface InboundEnvelope extends Partial<RpWireMessage> {
  notice?: boolean;
  target?: string;
}

function renderInboundWire(
  message: RpWireMessage,
  myPos: { x: number; y: number },
  baseRadius: number,
  blocked?: ReadonlySet<string>,
): RenderRecord | null {
  if (blocked?.has(message.persona.name)) return null;
  if (!hears(distance(myPos, { x: message.x, y: message.y }), message.reach, baseRadius)) {
    return null;
  }
  return renderMessage(
    { verb: message.verb, body: message.body, persona: message.persona },
    VERB_META[message.verb].ic,
  );
}

export function applyInbound(
  data: unknown,
  myPos: { x: number; y: number },
  baseRadius: number,
  blocked?: ReadonlySet<string>,
): RenderRecord | null {
  const env = data as InboundEnvelope | null;
  // A whisper "notice" to bystanders: render the act, never the body.
  if (env && env.notice && env.verb === "whisper" && env.persona) {
    if (blocked?.has((env.persona as RpPersona).name)) return null;
    return renderMessage(
      {
        verb: "whisper",
        body: "",
        persona: env.persona as RpPersona,
        target: env.target,
        asNotice: true,
      },
      true,
    );
  }
  const msg = parseWire(data);
  if (!msg) return null;
  // OOC comes only from the server (rp-ooc.ts).
  // Rejecting it in the pure inbound gate keeps a modified game client from
  // bypassing platform bans even if a caller forgets the subscription prefilter.
  if (msg.verb === "ooc") return null;
  // Attested verbs never enter through the ordinary wire gate; only
  // applyInboundEvent's local ES256 verifier can release narration, relayed IC
  // speech, or a relayed whisper — a bare wire for any of them is a forgery by
  // definition. (The bystander NOTICE above is a separate, bodyless shape and
  // is still unattested; tightening that is tracked separately.)
  if (ATTESTABLE_VERBS.has(msg.verb)) return null;
  return renderInboundWire(msg, myPos, baseRadius, blocked);
}

export interface InboundEvent {
  data: unknown;
  senderId?: number;
}

/** Verify privileged narration locally; senderId is neither required nor trusted. */
export async function applyInboundEvent(
  event: InboundEvent,
  myPos: { x: number; y: number },
  baseRadius: number,
  blocked: ReadonlySet<string> | undefined,
  emitVerifier?: EmitProofVerifier | null,
): Promise<RenderRecord | null> {
  // One predicate decides bare-gate vs verifier for BOTH the subscription
  // dispatch and this function — they cannot drift apart.
  if (!inboundRequiresBarrier(event.data)) {
    return applyInbound(event.data, myPos, baseRadius, blocked);
  }
  const verified = await emitVerifier?.verify(event.data);
  return verified ? renderInboundWire(verified, myPos, baseRadius, blocked) : null;
}

/**
 * Which inbound events must take the verifier barrier instead of the bare
 * inbound gate. EVERY attestable verb (emit + relayed say/yell) must reach
 * applyInboundEvent's ES256 check — applyInbound now rejects them as forgeries,
 * so gating on emit alone silently drops attested say/yell in production. This
 * is the one production-only seam the direct applyInboundEvent unit tests can't
 * see, so it is its own pinned contract.
 */
export function inboundRequiresBarrier(data: unknown): boolean {
  // The bystander whisper NOTICE is a bodyless, unattested shape that
  // applyInbound renders on its own branch. Adding whisper to
  // ATTESTABLE_VERBS routed notices to the verifier, which has no proof to
  // check and dropped them — silently removing the visible "X whispers to Y"
  // act from every scene. Notices stay on the bare gate.
  const env = data as { notice?: unknown; verb?: unknown } | null;
  if (env && env.notice === true && env.verb === "whisper") return false;
  const verb = parseWire(data)?.verb;
  return verb !== undefined && ATTESTABLE_VERBS.has(verb);
}

/** Preserve event arrival order once a privileged verification is in flight. */
export class InboundDeliveryOrder {
  private tail: Promise<void> | null = null;

  dispatch(task: () => void | Promise<void>, requiresBarrier: boolean): void {
    if (this.tail === null && !requiresBarrier) {
      try {
        const result = task();
        if (result && typeof result.then === "function") {
          this.track(Promise.resolve(result));
        }
      } catch {
        // A malformed inbound event must not tear down the game subscription.
      }
      return;
    }

    // Defer the first barrier task by one microtask so `tail` is installed before
    // user code can throw or reentrantly dispatch another event.
    const pending = this.tail ? this.tail.then(task) : Promise.resolve().then(task);
    this.track(pending);
  }

  private track(pending: Promise<void>): void {
    const settled = pending.then(
      () => undefined,
      () => undefined,
    );
    this.tail = settled;
    void settled.then(() => {
      if (this.tail === settled) this.tail = null;
    });
  }
}

// ── outbound (testable classification; game calls are injected) ─────────────────
export interface OutboundAction {
  kind: "broadcast" | "whisper" | "control" | "local" | "error" | "moderation";
  wire?: RpWireMessage;
  target?: string;
  verb?: Verb;
  record?: RenderRecord;
  message?: string;
  /**
   * Native over-avatar bubble to pop for this line (Track C). Present only when the
   * grammar marks the verb bubble-eligible (say/yell → speech, think → thinking);
   * absent for poses/emit/whisper/ooc. Independent of transport, so it rides on
   * whatever OutboundAction kind the line resolves to.
   */
  bubble?: { kind: "speech" | "thinking"; text: string; durationMs?: number };
}

/** Remaining local compose delay for say/yell. Every other verb bypasses it. */
export function sayYellCooldownRemainingMs(
  verb: Verb | undefined,
  lastSentAt: number | null,
  now: number,
): number {
  if (verb !== "say" && verb !== "yell") return 0;
  if (lastSentAt === null || !Number.isFinite(lastSentAt) || !Number.isFinite(now)) return 0;
  if (now < lastSentAt) return 0;
  return Math.max(0, SAY_YELL_COMPOSE_COOLDOWN_MS - Math.max(0, now - lastSentAt));
}

// The game's native say bubble caps around 100 chars; longer RP lines get an ellipsis so
// the bubble never overflows (the transcript still shows the full, un-clamped body).
const BUBBLE_MAX_CHARS = 100;
// Speech bubbles auto-clear; scale a little with length so long lines linger, clamped
// to a readable window. Thinking clouds pass NO duration — they clear on movement,
// matching the game's native ThinkingCloud behaviour.
const BUBBLE_MIN_MS = 4000;
const BUBBLE_MAX_MS = 12000;

function bubbleText(body: string): string {
  return body.length > BUBBLE_MAX_CHARS ? body.slice(0, BUBBLE_MAX_CHARS - 1) + "…" : body;
}

function speechBubbleMs(body: string): number {
  return Math.min(BUBBLE_MAX_MS, Math.max(BUBBLE_MIN_MS, 2500 + body.length * 60));
}

export function classifyInput(
  raw: string,
  persona: RpPersona,
  pos: { x: number; y: number },
  now: number,
  opts?: { inOocZone?: boolean; canEmit?: boolean },
): OutboundAction {
  const r = parseInput(raw);
  if (!r.ok) return { kind: "error", message: r.error };
  const m = r.msg;
  if (m.control) return { kind: "control", verb: m.verb };
  if (m.moderation) {
    return { kind: "moderation", verb: m.verb, target: m.target, message: m.body };
  }
  if (m.verb === "emit" && opts?.canEmit !== true) {
    return { kind: "error", message: "Only staff can narrate." };
  }
  // Hard IC/OOC (Q1): in an OOC-designated area, in-character speech is muted.
  if (opts?.inOocZone && m.ic) {
    return {
      kind: "error",
      message: "This is an out-of-character area. Use the Out of character side here.",
    };
  }

  const wire = toWire(m.verb, m.body, presentationPersona(persona), pos, now);
  const selfRecord = renderMessage(
    { verb: m.verb, body: m.body, persona, target: m.target, self: true },
    m.ic,
  );
  // Native over-avatar bubble (Track C): the grammar tags each verb's bubble kind
  // (say/yell → speech, think → thinking cloud; pose/emit/whisper/ooc carry `null`).
  // Duration keys off the clamped bubble text, not the full body, so a truncated
  // line doesn't linger longer than what's shown.
  let bubble: OutboundAction["bubble"];
  if (m.bubble) {
    const text = bubbleText(m.body);
    bubble =
      m.bubble === "think"
        ? { kind: "thinking", text }
        : { kind: "speech", text, durationMs: speechBubbleMs(text) };
  }
  const bub = bubble ? { bubble } : {};
  if (m.verb === "whisper") {
    return { kind: "whisper", wire, target: m.target, record: selfRecord, ...bub };
  }
  if (m.reach === "self") return { kind: "local", record: selfRecord, ...bub };
  return { kind: "broadcast", wire, record: selfRecord, ...bub };
}

// ── game wiring (guarded so a stub/preview never throws) ────────────────────────
function wa(): WaLike | undefined {
  return window.WA ?? window.__rpStub;
}

function findPlayerByName(name?: string): WaLike | undefined {
  if (!name) return undefined;
  const api = wa();
  try {
    const wanted = name.toLowerCase();
    for (const p of api?.players?.list?.() ?? []) {
      if (String(p.name).toLowerCase() === wanted) return p;
    }
  } catch {
    /* no players api in stub */
  }
  return undefined;
}

export type ConductReportResult =
  "recorded" | "unknown_target" | "ambiguous_target" | "system_actor" | "rate_limited" | "failed";

/** A 2xx alone is not proof: an Authentik redirect may finish on a 200 HTML login page. */
export async function conductReportResult(response: Response): Promise<ConductReportResult> {
  let payload: { ok?: unknown; id?: unknown; error?: unknown } | null = null;
  if (!response.redirected) {
    try {
      payload = (await response.json()) as { ok?: unknown; id?: unknown; error?: unknown };
    } catch {
      // The exact JSON acknowledgement below remains the only success state.
    }
  }
  if (
    !response.redirected &&
    response.ok &&
    payload?.ok === true &&
    typeof payload.id === "string" &&
    payload.id.length > 0
  ) {
    return "recorded";
  }
  if (response.status === 404 && payload?.error === "unknown_target") return "unknown_target";
  if (response.status === 404 && payload?.error === "ambiguous_target") return "ambiguous_target";
  if (response.status === 422 && payload?.error === "system_actor_not_reportable") {
    return "system_actor";
  }
  if (response.status === 429) return "rate_limited";
  return "failed";
}

// Track C: pop a native over-avatar bubble via WA.player.say (best-effort). The
// method exists only on the patched play image; on an older image or in a stub the
// optional-chain / catch make this a silent no-op, so the line still sends normally.
function doSayBubble(bubble: OutboundAction["bubble"]): void {
  if (!bubble) return;
  try {
    wa()?.player?.say?.(bubble.text, bubble.kind, bubble.durationMs);
  } catch {
    /* say() absent (older play image) or stub context — the bubble is optional */
  }
}

/** What everybody in the room reads at the top of their screen. */
const CALLED: Record<string, string> = {
  hold: '⏸ "Hold!" Everybody stops.',
  layon: '▶ "Lay on!" The scene goes on.',
  cut: '✕ "Cut!" This stops now.',
};
/** The banner is outside this page, so it is told the colors of the look. */
const bannerColors = (verb: string) => {
  const look = getComputedStyle(document.documentElement);
  return {
    bgColor: look.getPropertyValue("--do-bg"),
    textColor: look.getPropertyValue(verb === "cut" ? "--do-low" : "--do-amber"),
  };
};
const calledOut = (verb: string, by: string) => `${CALLED[verb] ?? verb} Called by ${by}.`;

function doControl(verb: Verb): void {
  const api = wa();
  try {
    api?.ui?.banner?.openBanner?.({
      id: `rp-${verb}`,
      text: calledOut(verb, state.persona.name),
      ...bannerColors(verb),
      closable: true,
    });
  } catch {
    /* banner optional */
  }
  try {
    void api?.event?.broadcast?.(RP_CONTROL_EVENT, {
      verb,
      by: state.persona.name,
      _cid: CLIENT_ID,
    });
  } catch {
    /* transport optional */
  }
  sawCall(verb);
  paintSystem(`— ${state.persona.name} calls ${VERB_META[verb].label} —`, "rp-safety");
}

/** A remote safety call (validated) shows the same banner + a system line. */
function showRemoteControl(ctrl: { verb: "hold" | "layon" | "cut"; by: string }): void {
  try {
    wa()?.ui?.banner?.openBanner?.({
      id: `rp-${ctrl.verb}`,
      text: calledOut(ctrl.verb, ctrl.by),
      ...bannerColors(ctrl.verb),
      closable: true,
    });
  } catch {
    /* banner optional */
  }
  sawCall(ctrl.verb);
  paintSystem(`— ${ctrl.by} calls ${VERB_META[ctrl.verb].label} —`, "rp-safety");
}

function persistBlocked(): void {
  try {
    localStorage.setItem(BLOCK_KEY, JSON.stringify(Array.from(state.blocked)));
  } catch {
    /* storage optional */
  }
}

/** Muted people under the names they go by now, from a game where they may change those. */
export function setMutedNow(names: readonly string[]): void {
  state.mutedNow = new Set(names);
}

/** Keep a mute on the server too, by who they are. */
function keepMute(name: string, on: boolean): void {
  void fetch("/chat/ooc/mute-name", {
    method: "POST",
    credentials: "include",
    headers: chatHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ name, on }),
  }).catch(() => undefined);
}

function muteByName(name: string, on: boolean): void {
  if (on) state.blocked.add(name);
  else {
    const same = [...state.blocked].filter((one) => one.toLowerCase() === name.toLowerCase());
    for (const one of same) state.blocked.delete(one);
  }
  persistBlocked();
  keepMute(name, on);
  paintSystem(
    on
      ? `You muted ${name}. They aren't told. Undo it under Help.`
      : `You unmuted ${name}. You see what they say from now on.`,
    "rp-dim",
  );
}

const REPORT_REFUSED: Partial<Record<ConductReportResult, string>> = {
  unknown_target: "Nobody in this room goes by that name now. Report them under Help instead.",
  ambiguous_target:
    "More than one person here goes by that name. Report them under Help and say which.",
  system_actor:
    "That is a character the game runs, not a player. Use Help, Report, to tell us what is wrong.",
  rate_limited: "You have sent several reports. Try again later, or talk to staff.",
};

/** Tell staff about somebody in this room. */
export async function fileReport(
  target: string,
  body: string,
): Promise<{ ok: boolean; message: string }> {
  let result: ConductReportResult = "failed";
  try {
    result = await conductReportResult(
      await fetch("/chat/conduct/report", {
        method: "POST",
        credentials: "include",
        headers: chatHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ target, body }),
      }),
    );
  } catch {
    // Offline reads the same as a server fault: nothing was sent.
  }
  return result === "recorded"
    ? { ok: true, message: `Staff have your report about ${target}.` }
    : { ok: false, message: REPORT_REFUSED[result] ?? "Your report didn't go through. Try again." };
}

/** The typed forms: /block, /unblock and /report. */
async function doModeration(verb: Verb, target = "", reason = ""): Promise<boolean> {
  if (verb !== "report") {
    muteByName(target, verb === "block");
    return true;
  }
  if (conductReportSending) return false;
  conductReportSending = true;
  const { ok, message } = await fileReport(target, reason);
  conductReportSending = false;
  paintSystem(message, ok ? "rp-dim" : "rp-error");
  return ok;
}

/** What can be done about somebody who spoke. */
function openNameMenu(name: string): void {
  openPopup(
    name,
    choice(
      "Whisper",
      () => {
        closePopup();
        setMode("whisper", name);
        $input().focus();
      },
      "In character. They have to be close by.",
    ),
    choice(
      "Mute",
      () => {
        closePopup();
        muteByName(name, true);
      },
      "You won't see what they write. They aren't told.",
    ),
    choice(
      "Report",
      () =>
        askWhy(`Report ${name}`, "What happened?", "Send to staff", (reason) =>
          fileReport(name, reason),
        ),
      "Tell staff what happened.",
    ),
  );
}

function openMuted(): void {
  const names = new Map(
    [...state.blocked, ...mutedNames()].map((name) => [name.toLowerCase(), name] as const),
  );
  const muted = [...names.values()].sort().map((name) => {
    const undo = el("button", "", "Unmute");
    undo.type = "button";
    undo.setAttribute("aria-label", `Unmute ${name}`);
    const row = el("div", "rp-muted", el("span", "", name), undo);
    undo.addEventListener("click", () => {
      muteByName(name, false);
      row.replaceChildren(el("span", "", `${name} is unmuted.`));
    });
    return row;
  });
  openPopup(
    "People you muted",
    ...(muted.length > 0
      ? muted
      : [el("p", "", "Nobody. Tap a name in the chat to mute somebody.")]),
  );
}

/** For when the game's own Help can't open: pausing a scene and stopping one must always work. */
function openSafety(): void {
  const call = (verb: "hold" | "layon" | "cut") => () => {
    closePopup();
    doControl(verb);
  };
  const stop = choice("Stop this now", call("cut"), '"Cut". You never have to say why.');
  stop.classList.add("rp-cut");
  openPopup(
    "Help",
    el("p", "", "Everybody here sees who pressed it."),
    isHeld
      ? choice("Carry on", call("layon"), '"Lay on". The scene goes on.')
      : choice("Pause the scene", call("hold"), '"Hold". Everybody stops.'),
    stop,
    choice("People you muted", openMuted),
  );
}

const CALLS = ["hold", "layon", "cut"] as const;

/** The game around the panel opens a tab, or passes on what was pressed on its Help page. */
function obeyGame({ source, data }: MessageEvent): void {
  if (source !== window.parent || window.parent === window || data?.type !== "manytowns-panel")
    return;
  if (typeof data.tab === "string") {
    const tabs = Array.from(document.querySelectorAll<HTMLElement>(".rp-tab"));
    tabs.find((tab) => tab.dataset.view === data.tab)?.click();
  }
  const verb = CALLS.find((one) => one === data.call);
  if (verb) doControl(verb);
  if (data.show === "safety") openSafety();
  if (data.show === "muted") openMuted();
  if (data.show === "conduct" || data.show === "feedback") {
    const intent = document.querySelector<HTMLElement>(
      `.rp-report-intent[data-intent="${data.show}"]`,
    );
    intent?.click();
    // They have picked already.
    intent?.closest("section")?.toggleAttribute("hidden", true);
  }
}

/** Parse the structured 429 first, with Retry-After as a defensive fallback. */
export function oocCooldownSeconds(payload: unknown, retryAfter: string | null): number {
  const bodySeconds =
    payload && typeof payload === "object"
      ? (payload as { retryAfterSeconds?: unknown }).retryAfterSeconds
      : undefined;
  const candidate =
    typeof bodySeconds === "number" && Number.isFinite(bodySeconds) && bodySeconds > 0
      ? bodySeconds
      : Number(retryAfter);
  return Number.isFinite(candidate) && candidate > 0 ? Math.min(3600, Math.ceil(candidate)) : 1;
}

/**
 * One-shot IC backfill on panel open (PR-IC-2): the room's recent say/yell,
 * read server-side. There is no poll: live delivery
 * is the attested game-event path; this only fills the blank panel a reload or a
 * late arrival would otherwise show.
 */
export const IC_HISTORY_TIMEOUT_MS = 5_000;
let icHistoryLoaded = false;
async function loadIcHistory(): Promise<void> {
  if (icHistoryLoaded || sessionExpired) return;
  icHistoryLoaded = true;
  const abort = new AbortController();
  const timeout = window.setTimeout(() => abort.abort(), IC_HISTORY_TIMEOUT_MS);
  try {
    const query = new URLSearchParams({ limit: "40" });
    if (state.posKnown) {
      query.set("x", String(state.pos.x));
      query.set("y", String(state.pos.y));
    }
    const res = await fetch(`/chat/ic/history?${query.toString()}`, {
      credentials: "include",
      headers: chatHeaders(),
      signal: abort.signal,
    });
    if (res.status === 401) {
      showSessionExpired();
      return;
    }
    if (!res.ok) return;
    const data = (await res.json()) as {
      enabled?: unknown;
      records?: Array<{
        persona?: RpPersona;
        body?: unknown;
        verb?: unknown;
        txn?: unknown;
      }>;
    };
    if (data.enabled !== true) return;
    const records = Array.isArray(data.records) ? data.records : [];
    let first: Element | null = null;
    for (const r of records) {
      if (!r || typeof r.body !== "string" || !r.persona || typeof r.persona.name !== "string") {
        continue;
      }
      if (r.verb !== "say" && r.verb !== "yell") continue;
      if (state.blocked.has(r.persona.name) || state.mutedNow.has(r.persona.name)) continue;
      const ids = icMessageIds({ txn: r.txn });
      const record = renderMessage({ verb: r.verb, body: r.body, persona: r.persona }, true);
      if (paintIcIfNew(record, "history", ids)) first ??= $log().lastElementChild;
    }
    first?.before(el("p", "rp-system", "Said here earlier:"));
  } catch {
    // Backfill is best-effort; live speech is unaffected.
  } finally {
    window.clearTimeout(timeout);
  }
}

/**
 * Re-authorize every narration at send time. The server replaces the courtesy
 * persona with current identity/role state and returns the only wire we may paint
 * or broadcast.
 */
/** Relay IC speech (PR-IC-1): the server stamps the REAL persona and signs
 * the wire; receivers only render attested say/yell, so this is the sole
 * path speech can take. */
async function attestIc(wire: RpWireMessage): Promise<RpAttestedIcMessage | null> {
  try {
    const res = await fetch("/chat/ic/send", {
      method: "POST",
      credentials: "include",
      headers: chatHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ verb: wire.verb, body: wire.body, x: wire.x, y: wire.y }),
    });
    if (res.status === 401) {
      showSessionExpired();
      return null;
    }
    if (res.status === 403) {
      paintSystem("You are banned from the game, so nothing was sent.", "rp-error");
      return null;
    }
    if (res.status === 409) {
      paintSystem(
        "Your character is dead and says nothing. You can still write out of character.",
        "rp-dim",
      );
      return null;
    }
    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as { retryAfterSeconds?: unknown };
      paintSystem(
        `Slow down a little. Try again in ${oocCooldownSeconds(
          data,
          res.headers.get("retry-after"),
        )}s.`,
        "rp-dim",
      );
      return null;
    }
    if (!res.ok) {
      paintSystem("That didn't go through. Try again.", "rp-error");
      return null;
    }
    const data = (await res.json()) as { wire?: unknown };
    const verified = await state.emitVerifier?.verify(data.wire);
    return verified && (verified.verb === "say" || verified.verb === "yell") ? verified : null;
  } catch {
    paintSystem("That didn't go through. Try again.", "rp-error");
    return null;
  }
}

/**
 * Relay one whisper (PR-IC-3). The server attributes it (so the recipient can
 * verify who spoke) and escrows the body encrypted under the consent policy
 * shown in the panel's disclosure line. A rejected relay sends nothing.
 */
async function relayWhisper(
  wire: RpWireMessage,
  target: string,
): Promise<RpAttestedIcMessage | null> {
  try {
    const res = await fetch("/chat/whisper/send", {
      method: "POST",
      credentials: "include",
      headers: chatHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ target, body: wire.body, x: wire.x, y: wire.y }),
    });
    if (res.status === 401) {
      showSessionExpired();
      return null;
    }
    if (res.status === 403) {
      paintSystem("You are banned from the game, so nothing was sent.", "rp-error");
      return null;
    }
    if (res.status === 409) {
      paintSystem(
        "Your character is dead and says nothing. You can still write out of character.",
        "rp-dim",
      );
      return null;
    }
    if (res.status === 404) {
      const data = (await res.json().catch(() => ({}))) as { error?: unknown };
      paintSystem(
        data.error === "ambiguous_target"
          ? `More than one character is called ${target}, so a whisper can't find the right one.`
          : `${target} can't be whispered to.`,
        "rp-error",
      );
      return null;
    }
    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as { retryAfterSeconds?: unknown };
      paintSystem(
        `Slow down a little. Try again in ${oocCooldownSeconds(
          data,
          res.headers.get("retry-after"),
        )}s.`,
        "rp-dim",
      );
      return null;
    }
    if (!res.ok) {
      paintSystem("That didn't go through. Try again.", "rp-error");
      return null;
    }
    const data = (await res.json()) as { wire?: unknown };
    const verified = await state.emitVerifier?.verify(data.wire);
    return verified && verified.verb === "whisper" ? verified : null;
  } catch {
    paintSystem("That didn't go through. Try again.", "rp-error");
    return null;
  }
}

async function attestEmit(wire: RpWireMessage): Promise<RpAttestedEmitMessage | null> {
  try {
    const res = await fetch("/chat/persona.json", {
      method: "POST",
      credentials: "include",
      headers: chatHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ body: wire.body, x: wire.x, y: wire.y }),
    });
    if (res.status === 401) {
      showSessionExpired();
      return null;
    }
    if (res.status === 403) {
      const data = (await res.json().catch(() => ({}))) as { error?: unknown };
      paintSystem(
        data.error === "banned"
          ? "You are banned from the game, so nothing was sent."
          : "Only staff can narrate.",
        "rp-error",
      );
      return null;
    }
    if (!res.ok) {
      paintSystem("That didn't go through. Try again.", "rp-error");
      return null;
    }
    const data = (await res.json()) as { wire?: unknown };
    const verified = await state.emitVerifier?.verify(data.wire);
    if (!verified || verified.verb !== "emit") {
      paintSystem("That didn't go through. Try again.", "rp-error");
      return null;
    }
    return verified;
  } catch {
    paintSystem("That didn't go through. Try again.", "rp-error");
    return null;
  }
}

/** Send a line that carries no server proof (poses and thoughts) and paint our own copy. */
function broadcastUnattested(action: OutboundAction): void {
  const messageToken = nextIcToken();
  try {
    void wa()?.event?.broadcast?.(RP_EVENT, {
      ...action.wire,
      _cid: CLIENT_ID,
      _mid: messageToken,
    });
  } catch {
    /* optional */
  }
  if (action.record) paintIcIfNew(action.record, "live", [`local:${messageToken}`]);
}

const SHOW_ITEM_COOLDOWN_MS = 3000;

/**
 * Let a page of the game's own (same origin, separate iframe) hold an item out to
 * people nearby. It performs an ordinary /me through the composer's own rules,
 * so an out-of-character area mutes it like any other pose.
 */
function listenForShownItems(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(SHOW_ITEM_CHANNEL);
  let lastShownAt = Number.NEGATIVE_INFINITY;
  channel.addEventListener("message", (event: MessageEvent<unknown>) => {
    const request = showItemPose(event.data);
    if (!request) return;
    const reply = (type: ShowItemReply["type"], message?: string) =>
      channel.postMessage({ type, id: request.id, ...(message ? { message } : {}) });
    const now = Date.now();
    if (sessionExpired) return reply("refused", "Reload the game to sign in again.");
    if (now - lastShownAt < SHOW_ITEM_COOLDOWN_MS) {
      return reply("refused", "Give it a moment before showing something else.");
    }
    const action = classifyInput(request.pose, state.persona, state.pos, now, {
      inOocZone: state.inOocZone,
    });
    if (action.kind !== "broadcast") return reply("refused", action.message);
    lastShownAt = now;
    broadcastUnattested(action);
    reply("shown");
  });
}

const MODES = ["say", "emote", "yell", "whisper", "narrate"] as const;
export type Mode = (typeof MODES)[number];
let mode: Mode = "say";

/**
 * The line a button and what was typed make together. A command typed out in full wins
 * over the button, so everything players already type keeps working.
 */
export function composeLine(typed: string, how: Mode, to = ""): string {
  const text = typed.trim();
  if (!text || /^[/@:;]/u.test(text) || /^\(\(.*\)\)$/su.test(text)) return text;
  switch (how) {
    case "say":
      return text;
    case "emote":
      return `/me ${text}`;
    case "whisper":
      return `/w ${quoted(to)} ${text}`;
    default:
      return `/${how === "yell" ? "yell" : "emit"} ${text}`;
  }
}

/** Others close enough to hear a whisper, nearest first. */
function peopleNearby(): string[] {
  const near: { name: string; away: number }[] = [];
  try {
    for (const player of wa()?.players?.list?.() ?? []) {
      const at = player.position as { x: number; y: number } | undefined;
      const away = at && state.posKnown ? distance(state.pos, at) : 0;
      if (hears(away, "whisper", state.baseRadius)) near.push({ name: String(player.name), away });
    }
  } catch {
    // No players to list in a preview.
  }
  return [...new Set(near.sort((a, b) => a.away - b.away).map(({ name }) => name))];
}

/** Who can be whispered to, keeping whoever was picked even when they step away. */
function drawWhisperTo(pick?: string): void {
  const select = document.getElementById("rp-whisper-to") as HTMLSelectElement;
  const chosen = pick ?? select.value;
  const names = peopleNearby();
  const isGone = chosen !== "" && !names.includes(chosen);
  const options = [
    new Option(names.length > 0 ? "Pick somebody" : "Nobody is close enough", ""),
    ...(isGone ? [new Option(`${chosen} (too far away)`, chosen)] : []),
    ...names.map((name) => new Option(name, name)),
  ];
  const key = options.map(({ text }) => text).join("\n");
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...options);
  }
  select.value = chosen;
}

function setMode(how: Mode, to?: string): void {
  mode = how;
  for (const one of MODES) {
    document.getElementById(`rp-mode-${one}`)?.setAttribute("aria-pressed", String(one === how));
  }
  document.getElementById("rp-whisper-row")?.toggleAttribute("hidden", how !== "whisper");
  document.getElementById("rp-whisper-notice")?.toggleAttribute("hidden", how !== "whisper");
  if (how === "whisper") drawWhisperTo(to);
  const { name } = state.persona;
  const input = $input();
  input.placeholder = {
    say: `Speak as ${name}`,
    emote: `What ${name} does`,
    yell: `Yell as ${name}`,
    whisper: `Whisper as ${name}`,
    narrate: "Say what happens, without a name",
  }[how];
  input.setAttribute("aria-label", input.placeholder);
}

function wireComposer(): void {
  for (const one of MODES) {
    document.getElementById(`rp-mode-${one}`)?.addEventListener("click", () => {
      setMode(one);
      $input().focus();
    });
  }
  document.getElementById("rp-help")?.addEventListener("click", () => {
    if (window.parent === window) openSafety();
    else tellGame({ type: "manytowns-help" });
  });
  window.addEventListener("message", obeyGame);
  document.addEventListener(
    "click",
    ({ target }) => {
      const tab = (target as Element | null)?.closest<HTMLElement>(".rp-tab")?.dataset.view;
      if (tab) tellGame({ type: "manytowns-tab", tab });
    },
    true,
  );
  // People come and go while somebody makes up their mind.
  window.setInterval(() => {
    if (mode === "whisper" && isLaneShown("ic")) drawWhisperTo();
  }, 2_000);
}

async function submit(): Promise<void> {
  if (sessionExpired) return; // composer is disabled, but guard the path too
  showLane("ic");
  const raw = $input().value;
  const composedAt = Date.now();
  const whisperTo = (document.getElementById("rp-whisper-to") as HTMLSelectElement).value;
  const line = composeLine(raw, mode, whisperTo);
  if (!line) return;
  if (mode === "whisper" && !whisperTo && line.startsWith('/w ""')) {
    paintSystem("Pick who to whisper to first.", "rp-error");
    return;
  }
  const action = classifyInput(line, state.persona, state.pos, composedAt, {
    inOocZone: state.inOocZone,
    canEmit: state.canEmit,
  });
  if (sayYellCooldownRemainingMs(action.wire?.verb, lastSayOrYellAt, composedAt) > 0) {
    paintSystem("Slow down a little.", "rp-dim");
    return;
  }
  // Pop the over-avatar bubble here for bubble-eligible lines that DON'T take
  // the moderated relay (only /think — public by policy). say/yell defer their
  // bubble until attestIc succeeds, so a banned/rate-limited stock-panel user
  // emits no neighbor-visible bubble (the native WA.player.say channel bypasses
  // the transcript). A modified client can still call WA.player.say directly —
  // the true boundary is server-side, tracked for the game.
  if (action.wire?.verb !== "say" && action.wire?.verb !== "yell") {
    doSayBubble(action.bubble);
  }
  switch (action.kind) {
    case "error":
      paintSystem(action.message ?? "?", "rp-error");
      return;
    case "control":
      $input().value = "";
      if (action.verb) doControl(action.verb);
      return;
    case "moderation":
      if (action.verb) {
        const completed = await doModeration(action.verb, action.target, action.message);
        if (completed) $input().value = valueAfterSuccessfulSubmit($input().value, raw);
      }
      return;
    case "local":
      $input().value = "";
      if (action.record) paintIcIfNew(action.record, "live", [`local:${nextIcToken()}`]);
      return;
    case "whisper": {
      const target = findPlayerByName(action.target);
      if (!target) {
        paintSystem(`${action.target} isn't in this room.`, "rp-error");
        return;
      }
      const at = target.position as { x: number; y: number } | undefined;
      if (at && !hears(distance(state.pos, at), "whisper", state.baseRadius)) {
        paintSystem(`${action.target} is too far away to hear a whisper. Step closer.`, "rp-error");
        return;
      }
      if (whisperSending) return;
      whisperSending = true;
      const whisperButton = document.querySelector("#rp-form button") as HTMLButtonElement | null;
      if (whisperButton) whisperButton.disabled = true;
      let whisperWire: RpAttestedIcMessage | null = null;
      try {
        whisperWire = await relayWhisper(action.wire!, action.target ?? "");
      } finally {
        whisperSending = false;
        if (whisperButton && !sessionExpired) whisperButton.disabled = false;
      }
      // No wire = rejected (moderation, rate limit, unknown/ambiguous target,
      // or escrow unavailable). Nothing is sent and the line is kept for edit.
      if (!whisperWire) return;
      $input().value = "";
      try {
        void target.sendEvent?.(RP_EVENT, whisperWire);
      } catch {
        /* transport optional */
      }
      // tell bystanders the ACT (never the content)
      const noticeToken = nextIcToken();
      try {
        void wa()?.event?.broadcast?.(RP_EVENT, {
          ...action.wire,
          body: "",
          notice: true,
          target: action.target,
          _cid: CLIENT_ID,
          _mid: noticeToken,
        });
      } catch {
        /* optional */
      }
      if (action.record) {
        paintIcIfNew(action.record, "live", icMessageIds({ proofId: whisperWire.proof.proofId }));
      }
      return;
    }
    case "broadcast": {
      if (action.wire?.verb === "emit") {
        if (emitSigning) return;
        emitSigning = true;
        const button = document.querySelector("#rp-form button") as HTMLButtonElement | null;
        if (button) button.disabled = true;
        try {
          const wire = await attestEmit(action.wire);
          if (!wire) return;
          $input().value = valueAfterSuccessfulSubmit($input().value, raw);
          try {
            void wa()?.event?.broadcast?.(RP_EVENT, { ...wire, _cid: CLIENT_ID });
          } catch {
            /* optional */
          }
          paintIcIfNew(
            renderMessage(
              { verb: wire.verb, body: wire.body, persona: wire.persona, self: true },
              true,
            ),
            "live",
            icMessageIds({ proofId: wire.proof.proofId }),
          );
        } finally {
          emitSigning = false;
          if (button && !sessionExpired) button.disabled = false;
        }
        return;
      }
      if (action.wire?.verb === "ooc") {
        if (oocSending) return;
        oocSending = true;
        const problem = await sendToAll(action.wire.body, "town");
        oocSending = false;
        if (!problem) $input().value = valueAfterSuccessfulSubmit($input().value, raw);
        paintSystem(
          problem ?? `Sent to the town, out of character: ${action.wire.body}`,
          problem ? "rp-error" : "rp-dim",
        );
        return;
      }
      if (action.wire?.verb === "say" || action.wire?.verb === "yell") {
        if (icSending) return;
        icSending = true;
        const button = document.querySelector("#rp-form button") as HTMLButtonElement | null;
        if (button) button.disabled = true;
        try {
          const wire = await attestIc(action.wire);
          if (!wire) return;
          lastSayOrYellAt = composedAt;
          $input().value = valueAfterSuccessfulSubmit($input().value, raw);
          try {
            void wa()?.event?.broadcast?.(RP_EVENT, { ...wire, _cid: CLIENT_ID });
          } catch {
            /* optional */
          }
          // Self-paint from the ATTESTED wire (server persona), and pop the
          // over-avatar bubble only now that moderation has passed.
          paintIcIfNew(
            renderMessage(
              { verb: wire.verb, body: wire.body, persona: wire.persona, self: true },
              true,
            ),
            "live",
            icMessageIds({ proofId: wire.proof.proofId }),
          );
          doSayBubble(action.bubble);
        } finally {
          icSending = false;
          if (button && !sessionExpired) button.disabled = false;
        }
        return;
      }
      $input().value = "";
      broadcastUnattested(action);
      return;
    }
  }
}

/**
 * Load the panel's persona AND probe auth in one call: persona.json returns the
 * character when authenticated, or authenticated:false when signed out (→ stop).
 * Sends the room token so identity resolves in the cookie-free iframe context.
 */
async function loadPersona(): Promise<void> {
  try {
    const res = await fetch("/chat/persona.json", {
      credentials: "include",
      headers: chatHeaders(),
    });
    if (res.ok) {
      const data = (await res.json()) as RpPersona & {
        authenticated?: boolean;
        canEmit?: unknown;
        isVisitor?: unknown;
        emitVerification?: unknown;
      };
      if (data.authenticated === false) showSessionExpired();
      else {
        const persona = parsePersona(data);
        if (persona) state.persona = persona;
        state.canEmit = data.canEmit === true;
        const kept = document.getElementById("rp-ic-kept");
        if (kept && data.isVisitor === true) {
          kept.textContent =
            "People near you hear this. What you say aloud is deleted a day after you were last here.";
        }
        const verification = parseEmitVerificationKey(data.emitVerification);
        const roomId = decodeRoomTokenRoomId(roomToken);
        try {
          state.emitVerifier =
            verification && roomId ? new EmitProofVerifier(verification, roomId) : null;
        } catch {
          state.emitVerifier = null;
        }
      }
    } else if (res.status === 401 || res.status === 403) {
      showSessionExpired();
    }
  } catch {
    // A gated route that rejects (CORS on the login redirect) = signed out.
    showSessionExpired();
  }
  document.getElementById("rp-mode-narrate")?.toggleAttribute("hidden", !state.canEmit);
  setMode(mode);
}

export type BufferedLiveDelivery = () => void;

/**
 * Holds live deliveries until history has painted, then drains them in arrival
 * order. `live` is enabled only after the queue is empty, so a delivery that
 * arrives reentrantly during the drain is buffered behind all earlier arrivals.
 */
export class HistoryBufferedLiveCoordinator {
  private readonly queued: BufferedLiveDelivery[] = [];
  private live = false;
  private draining = false;

  deliver(delivery: BufferedLiveDelivery): void {
    if (!this.live) {
      this.queued.push(delivery);
      return;
    }
    this.run(delivery);
  }

  activate(): void {
    if (this.live || this.draining) return;
    this.draining = true;
    while (this.queued.length > 0) {
      const batch = this.queued.splice(0);
      for (const delivery of batch) this.run(delivery);
    }
    this.draining = false;
    this.live = true;
  }

  private run(delivery: BufferedLiveDelivery): void {
    try {
      delivery();
    } catch {
      // One malformed/reentrant event must not strand later live deliveries.
    }
  }
}

/**
 * Start history first, then install a buffering subscription immediately. Live
 * activation and painting happen only after the history promise settles.
 */
export async function startLiveIcAfterHistory(
  loadHistory: () => Promise<void>,
  subscribe: (deliver: (delivery: BufferedLiveDelivery) => void) => void,
): Promise<void> {
  const coordinator = new HistoryBufferedLiveCoordinator();
  let history: Promise<void>;
  try {
    history = Promise.resolve(loadHistory());
  } catch (error) {
    history = Promise.reject(error);
  }
  subscribe((delivery) => coordinator.deliver(delivery));
  try {
    await history;
  } finally {
    coordinator.activate();
  }
}

/** Resolve one inbound identity without trusting an ordinary sender's `_mid` globally. */
export function inboundIcIds(event: InboundEvent): string[] {
  const attested = parseAttestedEmit(event.data) ?? parseAttestedIc(event.data);
  if (attested) return icMessageIds({ proofId: attested.proof.proofId });
  const messageId =
    event.data && typeof event.data === "object"
      ? (event.data as { _mid?: unknown })._mid
      : undefined;
  if (
    typeof messageId === "string" &&
    IC_TRANSPORT_ID.test(messageId) &&
    validWaSenderId(event.senderId)
  ) {
    return [`wire:${event.senderId}:${messageId}`];
  }
  // Legacy/non-stock ordinary IC has no durable transport id. Give it a local
  // identity rather than ever conflating two legitimate equal-text messages.
  return [`local:${nextIcToken()}`];
}

function restoreIcTranscript(): void {
  transcriptStore = null;
  if (sessionExpired) return;
  const context = transcriptRoomContext(roomToken);
  const storage = browserSessionStorage();
  if (!context || !storage) return;
  transcriptStore = new IcTranscriptStore(storage, context);
  for (const entry of transcriptStore.restore()) {
    paintIcIfNew(entry.record, "restore", entry.ids);
  }
}

async function bootstrap(): Promise<void> {
  wireChatUnread();
  wireComposer();
  const form = document.getElementById("rp-form");
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    void submit();
  });

  const api = wa();
  if (!api?.onInit) {
    // No game (stub/preview) — keep the default persona, no auth probe.
    paintSystem("A preview: nothing is sent.", "rp-dim");
    return;
  }
  try {
    await api.onInit();
    // The room token is the panel's identity to the api (cross-site, cookie-free);
    // WA.player.userRoomToken is populated post-init, so read it before persona.
    try {
      roomToken = api.player?.userRoomToken;
    } catch {
      roomToken = undefined;
    }
    await loadPersona();
    if (sessionExpired) return;
    startOoc({
      isShown: () => isLaneShown("ooc"),
      onUnread: (count) => {
        oocUnread = count;
        syncChatUnread();
      },
      onSignedOut: showSessionExpired,
      show: () => showLane("ooc"),
    });
    await api.players?.configureTracking?.({ players: true, movement: true });
    const p = await api.player?.getPosition?.();
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      state.pos = { x: p.x, y: p.y };
      state.posKnown = true;
    }
    // publish persona for nearby nameplates (data lane)
    api.player?.state?.setVariable?.("mt_persona", presentationPersona(state.persona), {
      public: true,
    });
    // The game back echoes a broadcast back to its sender; we already render our
    // own messages locally on send, so drop the echo (matched by the sender's game
    // player id) — otherwise every line we type posts twice. senderId is keyed on
    // the game player id, so this is reliable even while personas share a name.
    let myPlayerId: number | undefined;
    try {
      myPlayerId = api.player?.playerId;
    } catch {
      myPlayerId = undefined;
    }
    const isOwnEcho = (ev: { senderId?: number; data?: unknown }) =>
      (myPlayerId !== undefined && ev.senderId === myPlayerId) ||
      (typeof ev.data === "object" &&
        ev.data !== null &&
        (ev.data as { _cid?: unknown })._cid === CLIENT_ID);
    // remote safety calls (Hold / Lay On / Cut) banner for everyone in the scene
    api.event?.on?.(RP_CONTROL_EVENT)?.subscribe?.((ev: { data: unknown; senderId?: number }) => {
      if (isOwnEcho(ev)) return;
      const ctrl = parseControl(ev.data);
      if (ctrl) showRemoteControl(ctrl);
    });
    // keep my position fresh for the distance gate
    api.player?.onPlayerMove?.((mv: { x: number; y: number }) => {
      if (Number.isFinite(mv.x) && Number.isFinite(mv.y)) {
        state.pos = { x: mv.x, y: mv.y };
        state.posKnown = true;
      }
    });
    // OOC zones (Q1): an area tagged with the `manytownsOoc` property mutes IC.
    try {
      api.room?.area?.onEnter?.("manytownsOoc")?.subscribe?.(() => {
        state.inOocZone = true;
        paintSystem(
          "This is an out-of-character area. Nobody hears you speak in character here.",
          "rp-dim",
        );
      });
      api.room?.area?.onLeave?.("manytownsOoc")?.subscribe?.(() => {
        state.inOocZone = false;
        paintSystem("You left the out-of-character area.", "rp-dim");
      });
    } catch {
      /* areas optional */
    }
    for (const areas of [api.room?.area, api.mapEditor?.area]) {
      areas?.onEnter?.(STAGE_CROWD_AREA)?.subscribe?.(() => (state.inStageCrowd = true));
      areas?.onLeave?.(STAGE_CROWD_AREA)?.subscribe?.((leave: { reason?: string }) => {
        // The kind of area this one isn't says "outside" once at the start.
        if (leave?.reason !== "initial") state.inStageCrowd = false;
      });
    }
    restoreIcTranscript();
    listenForShownItems();
    const inboundOrder = new InboundDeliveryOrder();
    await startLiveIcAfterHistory(loadIcHistory, (deliverLive) => {
      api.event?.on?.(RP_EVENT)?.subscribe?.((ev: { data: unknown; senderId?: number }) => {
        if (isOwnEcho(ev)) return;
        const event = {
          data: ev.data,
          ...(ev.senderId !== undefined ? { senderId: ev.senderId } : {}),
        };
        const requiresBarrier = inboundRequiresBarrier(event.data);
        // Capture the live gate at arrival. A move/block/key change during the
        // history fetch must not retroactively change whether this event paints.
        const inboundPos = { ...state.pos };
        const inboundRadius = state.inStageCrowd
          ? carriedRadius(event.data, event.senderId, stageOf(api), state.baseRadius)
          : state.baseRadius;
        const inboundBlocked = new Set([...state.blocked, ...state.mutedNow]);
        const emitVerifier = state.emitVerifier;
        const ids = inboundIcIds(event);
        deliverLive(() => {
          inboundOrder.dispatch(() => {
            if (!requiresBarrier) {
              // Whoever is whispered to gets the words, so not the bystanders' line too.
              const notice = event.data as InboundEnvelope | null;
              if (notice?.notice && notice.target === state.persona.name) return;
              const record = applyInbound(event.data, inboundPos, inboundRadius, inboundBlocked);
              if (record) paintIcIfNew(record, "live", ids);
              return;
            }
            return applyInboundEvent(
              event,
              inboundPos,
              inboundRadius,
              inboundBlocked,
              emitVerifier,
            ).then((record) => {
              if (record) paintIcIfNew(record, "live", ids);
            });
          }, requiresBarrier);
        });
      });
    });
  } catch (err) {
    console.error("the chat panel did not start", err);
    paintSystem("The chat didn't start. Load the game again.", "rp-error");
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => void bootstrap());
  } else {
    void bootstrap();
  }
}
