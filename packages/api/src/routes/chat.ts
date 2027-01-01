/**
 * The roleplay chat panel — served as a game co-website (opened with
 * allowApi so the iframe holds window.WA). Four route operations:
 *   GET /chat/panel        the styled panel shell (design-system tokens)
 *   GET /chat/mod/:name.js  the tested engine modules, type-stripped to browser
 *                           ESM on the fly (single source of truth, no bundler)
 *   GET /chat/persona.json  the caller's persona + emit public verification key
 *   POST /chat/persona.json a room-bound signed GM narration for the caller
 *
 * Only the persona route needs identity; the shell + modules are static and
 * public so the co-website loads without a per-asset auth round-trip.
 */
import {
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  randomUUID,
  sign as signBytes,
  type KeyObject,
} from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import ts from "typescript";
import { and, eq, or, schema, sql, type Db } from "@manytowns/db";
import { builtMapPath } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import { townSlug } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { evaluateNpcLifecycle } from "../../../spatial-bot/src/npc-schedule.ts";
import type { ApiConfig } from "../config.ts";
import type { GameParts } from "../game/game.ts";
import { loadShownCharacter } from "../character-selection.ts";
import { hasPlayed, lastSeenAs } from "../npc-plays.ts";
import { placedForSession } from "../figures.ts";
import { plain } from "../chat/rp-names.ts";
import { createPlayerReport } from "../reports/player-service.ts";
import {
  findOrCreatePlayer,
  findOrCreatePlayerByIdentifier,
  identityFromHeaders,
  IdentityReconciliationError,
  isVisitor,
  nameForOthers,
} from "../identity.ts";
import { activeBanForPlayer, canonicalRoomUrl } from "../player-management/moderation.ts";
import { isCanonicalRoomStoragePath } from "../registry/room-path.ts";
import { findCharacterInRoom } from "../room-characters.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import { sharedRoom } from "../visitors/copies.ts";
import { mapStorageRoomUrl } from "../world-registry.ts";
import { createInbox } from "../inbox.ts";
import { createStaffMessages } from "../staff-messages.ts";
import { createServedMaps } from "../served-wam.ts";
import { createPlaces, type PlacesFor } from "../registry/places.ts";
import { createCrossing } from "../crossing/crossing.ts";
import { worldTreeForPlayer } from "../registry/travel-tree.ts";
import type { LiveReleaseVersionResolver } from "../live-release-version.ts";
import { createMeetingLists, loadHostedGame } from "../game-host.ts";
import { createGuideCalls } from "../guide-calls.ts";
import { createGameFeedback } from "../game-feedback.ts";
import { noteAttendance } from "../attendance.ts";
import { createDoorService } from "../doors.ts";
import { createWhosHere, type WhosHere } from "../whos-here.ts";
import { createGameReport } from "../game-report.ts";
import { createReach } from "../paper-reach.ts";
import { createPapers } from "../papers.ts";
import { createPlotCards } from "../plot-cards.ts";
import { boardWord } from "../town-word.ts";
import { listPublishedReleaseNotes } from "../release-notes.ts";
import type { ActivePlotClaimView, PlotClaimLifecycleService } from "../plot-claim-lifecycle.ts";
import type { PlotOccupancyService } from "../plot-occupancy.ts";
import {
  ATTESTABLE_VERBS,
  type RpEmitProof,
  canonicalEmitProofPayload,
  parseEmitProofClaims,
  parseWire,
  RP_EMIT_PROOF_TTL_MS,
  type RpAttestedEmitMessage,
  type RpEmitVerificationKey,
  type RpPersona,
  type RpWireMessage,
} from "../chat/rp-events.ts";
import { DEFAULT_BASE_SAY_RADIUS_PX, distance, hears } from "../chat/rp-radius.ts";
import {
  createReportRateLimitService,
  type ReportRateLimitService,
} from "../reports/report-rate-limit.ts";
import {
  ConductReportError,
  SYSTEM_ACTOR_CONDUCT_REPORT_ERROR,
  createConductReportService,
  parseConductCategory,
} from "../reports/conduct-service.ts";
import {
  createWhisperEscrowService,
  whisperThreadKey,
  type WhisperEscrowService,
} from "../chat/whisper-escrow.ts";
import { createIcLog } from "../chat/ic-log.ts";
import { mute, unmute } from "../chat/mutes.ts";
import { CHAT_KEPT_DAYS, createOocChat, MAX_OOC_BODY } from "../chat/ooc-chat.ts";
import { stack } from "../../../theme/src/index.ts";
import { theme, THEME_URL } from "../theme.ts";
import { registerHostedGameRoutes } from "./hosted-game.ts";
import { registerWhosHereRoutes } from "./whos-here.ts";
import { registerDoorRoutes } from "./doors.ts";
import { registerBagRoutes } from "./bag.ts";
import { registerHomeRoutes } from "./homes.ts";
import { registerNavigationRoutes } from "./navigation.ts";
import { navigationPage } from "./navigation-page.ts";
import { createNavigationPictures } from "../navigation-pictures.ts";
import { createNavigationRoomApproval } from "../navigation-room.ts";
import { floorNow, registerGameFloorRoutes } from "./game-floor.ts";
import { registerPaperRoutes } from "./papers.ts";
import { registerGameFeedbackRoutes } from "./game-feedback.ts";
import { registerGameReportRoutes } from "./game-report.ts";
import { registerGameTableRoutes } from "./game-table.ts";
import { registerInboxRoutes } from "./inbox.ts";
import { townOf } from "../registry/town.ts";
import { registerOocChatRoutes } from "./ooc-chat.ts";
import { registerLightRoutes } from "./light.ts";
import { registerStageRoutes } from "./stage.ts";
import { registerVoiceRoutes } from "./voice.ts";
import { registerSoundscapeRoutes } from "./soundscape.ts";
import { publishedMapSounds } from "../map-sounds.ts";
import { registerReportRoutes } from "./reports.ts";
import { registerPlayerArtRoutes } from "./player-art.ts";
import { registerNpcRoutes } from "./npc.ts";

/** Header the chat panel sends WA.player.userRoomToken in (cross-site, cookie-free). */
const ROOM_TOKEN_HEADER = "x-room-token";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const EMIT_KEY_DERIVATION_DOMAIN = "dystopia-online:chat-emit:p256-key:v1";
const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

export interface EmitSigningAuthority {
  verificationKey: RpEmitVerificationKey;
  attest(
    wire: RpWireMessage,
    roomId: string,
    now?: number,
    proofId?: string,
  ): RpWireMessage & { proof: RpEmitProof };
}

function p256PrivateScalar(secret: string): Buffer {
  for (let counter = 0; counter <= 0xffffffff; counter += 1) {
    const counterBytes = Buffer.allocUnsafe(4);
    counterBytes.writeUInt32BE(counter);
    const candidate = createHmac("sha256", Buffer.from(secret, "utf8"))
      .update(EMIT_KEY_DERIVATION_DOMAIN, "utf8")
      .update(Buffer.from([0]))
      .update(counterBytes)
      .digest();
    const scalar = BigInt(`0x${candidate.toString("hex")}`);
    if (scalar > 0n && scalar < P256_ORDER) return candidate;
  }
  throw new Error("could not derive an emit signing scalar");
}

function emitKeyPair(secret: string): { privateKey: KeyObject; publicKey: RpEmitVerificationKey } {
  const scalar = p256PrivateScalar(secret);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(scalar);
  const point = ecdh.getPublicKey(undefined, "uncompressed");
  if (point.byteLength !== 65 || point[0] !== 4) {
    throw new Error("emit signing public key is malformed");
  }
  const x = point.subarray(1, 33).toString("base64url");
  const y = point.subarray(33, 65).toString("base64url");
  const publicKeyJwk = { kty: "EC" as const, crv: "P-256" as const, x, y };
  const fingerprint = JSON.stringify({ crv: publicKeyJwk.crv, kty: publicKeyJwk.kty, x, y });
  const keyId = createHash("sha256").update(fingerprint, "utf8").digest("base64url");
  const privateKey = createPrivateKey({
    format: "jwk",
    key: { ...publicKeyJwk, d: scalar.toString("base64url") },
  });
  return {
    privateKey,
    publicKey: { v: 1, algorithm: "ES256", keyId, publicKeyJwk },
  };
}

/** Deterministic across API replicas, but cryptographically separated from room-token HMAC use. */
export function createEmitSigningAuthority(secret: string): EmitSigningAuthority {
  const { privateKey, publicKey } = emitKeyPair(secret);
  return {
    verificationKey: publicKey,
    attest(wire, roomId, now = Date.now(), proofId = randomUUID()) {
      const parsed = parseWire(wire);
      if (!parsed || !ATTESTABLE_VERBS.has(parsed.verb)) {
        throw new Error("attestation requires an authoritative emit/say/yell wire");
      }
      const claims = parseEmitProofClaims({
        v: 1,
        algorithm: "ES256",
        keyId: publicKey.keyId,
        roomId,
        issuedAt: now,
        expiresAt: now + RP_EMIT_PROOF_TTL_MS,
        proofId,
      });
      if (!claims) throw new Error("emit attestation claims are invalid");
      const payload = canonicalEmitProofPayload(parsed, claims);
      const signature = signBytes("sha256", Buffer.from(payload, "utf8"), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      return {
        ...parsed,
        proof: { ...claims, signature },
      };
    },
  };
}

/**
 * Resolve the acting player for a chat request via EITHER forward-auth headers
 * (first-party / hub context) OR the game room token (the third-party panel iframe,
 * where the app cookie is never sent). Returns null when neither yields identity —
 * callers then fail loud (persona authenticated:false, OOC 401), never a silent
 * "Somebody". Both paths land on the same player row (email/sub match).
 */
export async function chatPlayer(request: FastifyRequest, db: Db, config: ApiConfig) {
  try {
    const identity = identityFromHeaders(request, config.proxyAssertionToken);
    if (identity) return findOrCreatePlayer(db, identity, config);
    const payload = verifyRoomToken(
      request.headers[ROOM_TOKEN_HEADER],
      config.roomTokenSecret,
      Date.now(),
    );
    if (payload) {
      const player = await findOrCreatePlayerByIdentifier(db, payload.uid, config);
      return roomTokenMatchesPlayer(payload, player) ? player : null;
    }
    return null;
  } catch (error) {
    if (error instanceof IdentityReconciliationError) return null;
    throw error;
  }
}

/**
 * Emit signing requires the room-token lane specifically: forward-auth proves a
 * person but carries no server-observed game room to bind into the proof.
 */
export async function chatRoomTokenSession(request: FastifyRequest, db: Db, config: ApiConfig) {
  try {
    const payload = verifyRoomToken(
      request.headers[ROOM_TOKEN_HEADER],
      config.roomTokenSecret,
      Date.now(),
    );
    if (!payload?.roomId) return null;
    const roomUrl = moderationRoomUrl(payload.roomId, config);
    if (!roomUrl) return null;
    const player = await findOrCreatePlayerByIdentifier(db, payload.uid, config);
    if (!roomTokenMatchesPlayer(payload, player)) return null;
    return { player, roomId: payload.roomId, roomUrl };
  } catch (error) {
    if (error instanceof IdentityReconciliationError) return null;
    throw error;
  }
}

function setNpcCorsHeaders(request: FastifyRequest, reply: FastifyReply): void {
  // The game's pinned auto-wrapped map-script iframe is sandboxed without
  // allow-same-origin, so its browser Origin is the literal opaque value
  // "null". Do not reflect arbitrary origins or widen this to `*`: the custom
  // room-token header is credential-equivalent.
  if (request.headers.origin !== "null") return;
  reply
    .header("access-control-allow-origin", "null")
    .header("access-control-allow-methods", "GET")
    .header("access-control-allow-headers", ROOM_TOKEN_HEADER)
    .header("access-control-max-age", "600");
}

/** Reconstruct the exact canonical room URL captured at the room-access seam. */
export function moderationRoomUrl(
  roomId: string,
  config: Pick<ApiConfig, "playUrl">,
): string | null {
  if (isCanonicalRoomStoragePath(roomId)) {
    return canonicalRoomUrl(new URL(mapStorageRoomUrl(roomId), config.playUrl).toString());
  }
  try {
    const parsed = new URL(roomId);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password ||
      roomId !== `${parsed.origin}${parsed.pathname}`
    ) {
      return null;
    }
    return canonicalRoomUrl(roomId);
  } catch {
    return null;
  }
}

async function playerHasActiveWorldBan(
  db: Db,
  playerId: string,
  now = new Date(),
): Promise<boolean> {
  const bans = await db.query.playerBans.findMany({
    where: and(eq(schema.playerBans.playerId, playerId), eq(schema.playerBans.scope, "world")),
  });
  return bans.some((ban) => !ban.liftedAt && (!ban.expiresAt || ban.expiresAt > now));
}

/**
 * The engine's browser modules, served from /chat/mod, and the folder each is in (an allow-list:
 * never read an arbitrary path). A game's own are served beside them.
 */
export const CHAT_MODULES: ReadonlyMap<string, URL> = new Map(
  [
    "rp-grammar",
    "rp-radius",
    "rp-events",
    "rp-render",
    "rp-ooc-view",
    "rp-ooc",
    "rp-popup",
    "rp-panel-client",
    "rp-travel",
    "rp-map",
    "rp-housing",
    "rp-news",
    "rp-conduct",
    "rp-report",
    "rp-inbox",
    "rp-messages",
    "rp-cards",
    "rp-guide",
    "rp-help",
    "rp-bag",
    "rp-papers",
    "rp-papers-desk",
    "rp-paper-look",
    "rp-paper-pictures",
    "rp-paper-form",
    "rp-paper-drafts",
    "rp-paper-types",
    "rp-figure-report",
    "rp-placed-figures",
    "rp-npc",
    "rp-npcs",
    "rp-names",
    "rp-npc-strip",
    "rp-icons",
    "rp-schedule",
    "rp-table",
    "rp-board-game",
    "rp-playing-cards",
    "rp-table-look",
    "rp-dice",
    "rp-farkle",
    "rp-farkle-rules",
    "rp-twenty-one",
    "rp-twenty-one-rules",
    "rp-liars-dice",
    "rp-liars-dice-rules",
    "rp-bank-game",
    "rp-crown-and-anchor",
    "rp-werewolf",
    "rp-werewolf-words",
    "rp-roulette",
    "rp-slots",
    "rp-raffle",
    "rp-mancala",
    "rp-one-winner",
    "rp-darts",
    "rp-darts-rules",
    "rp-arm-wrestling",
    "rp-arm-wrestling-rules",
    "rp-backgammon",
    "rp-points-game",
    "rp-hearts",
    "rp-hearts-rules",
    "rp-dominoes",
    "rp-dominoes-rules",
    "rp-tarot",
    "rp-table-games",
    "rp-table-start",
    "rp-table-house",
    "rp-tournament",
    "rp-game-table",
    "rp-run-game",
    "rp-screen",
    "rp-form",
    "rp-show-item",
    "rp-game-report",
    "rp-who",
    "rp-game-feedback",
    "rp-frame",
    "rp-light",
    "rp-stage",
    "rp-lurk-view",
    "rp-money",
    "rp-moves",
    "rp-door",
    "rp-home",
    "rp-art",
    "rp-art-cut",
  ].map((name) => [name, new URL(`../chat/${name}.ts`, import.meta.url)] as const),
);

const moduleCache = new Map<string, string>();

export class ChatModuleError extends Error {}

/** One chat module as another names it: beside it, or in the other package's src/chat folder. */
const CHAT_MODULE =
  /^(?:\.\/|@manytowns\/api\/src\/chat\/|(?:\.\.\/)+games\/[\w-]+\/api\/src\/chat\/)([\w-]+)\.ts$/u;

/**
 * Type-strip one chat module to browser ESM, rewriting ./x.ts specifiers to .js.
 *
 * Only chat modules are rewritable, whether they are the engine's or the game's
 * (`./name.ts` or `.../src/chat/name.ts`), because `/chat/mod/:name.js` serves a
 * flat, allow-listed namespace: both become `./name.js`. A module that reaches outside it (`../routes/_layout.ts`) would otherwise be served with
 * that specifier intact: the browser 404s it, the module never evaluates, and the
 * tab silently disappears with nothing in the server log. Fail here instead, so
 * the break shows up as a 500 with a named cause.
 */
export function toBrowserEsm(source: string, name: string): string {
  const { outputText } = ts.transpileModule(source, {
    fileName: `${name}.ts`,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
  });
  // Rewrite by SCANNER POSITION, not by pattern. preProcessFile reports the exact
  // span of each specifier, so `./x.ts` inside a string literal or comment is left
  // alone and every import form — side-effect, dynamic, re-export — is covered.
  const info = ts.preProcessFile(outputText, true, true);
  let js = outputText;
  for (const reference of [...info.importedFiles].sort((a, b) => b.pos - a.pos)) {
    const specifier = reference.fileName;
    const sibling = CHAT_MODULE.exec(specifier)?.[1];
    if (sibling === undefined) {
      throw new ChatModuleError(
        `chat module ${name} imports ${specifier}, which the browser cannot resolve; ` +
          "served modules may only import chat modules from the allow-list",
      );
    }
    // `pos` points at the OPENING QUOTE and `end` is `pos + fileName.length`
    // (it does not account for that quote), so the specifier text itself spans
    // [pos + 1, pos + 1 + fileName.length). Verified against the scanner rather
    // than assumed — the naive [pos, end) splice ate the quotes.
    const start = reference.pos + 1;
    js = `${js.slice(0, start)}./${sibling}.js${js.slice(start + specifier.length)}`;
  }
  return js;
}

function browserModule(modules: ReadonlyMap<string, URL>, name: string): string | null {
  const source = modules.get(name);
  if (!source) return null;
  const path = fileURLToPath(source);
  // Key the transpile cache by source mtime so a code-only deploy (CD "syncs
  // code only" onto the long-lived tsx process) can never keep serving a stale
  // bundle: the next request after a sync re-transpiles automatically. statSync
  // per request is negligible; the transpile runs only when the file changes.
  const key = `${path}:${statSync(path).mtimeMs}`;
  const cached = moduleCache.get(key);
  if (cached !== undefined) return cached;
  const js = toBrowserEsm(readFileSync(path, "utf8"), name);
  moduleCache.set(key, js);
  return js;
}

/** Every module these need, themselves and theirs included. */
function withImports(modules: ReadonlyMap<string, URL>, names: Iterable<string>): Set<string> {
  const all = new Set(names);
  // A set is walked on into what is added along the way.
  for (const name of all) {
    const js = browserModule(modules, name) ?? "";
    for (const { fileName } of ts.preProcessFile(js, true, true).importedFiles) {
      all.add(fileName.slice("./".length, -".js".length));
    }
  }
  return all;
}

const { colors, fonts } = theme.values("chat");

const preloads = new Map<string, string>();
/**
 * Has the browser fetch all of a page's modules at once. Left alone it finds them layer by layer,
 * and while a room is still being drawn each layer waits its turn: seconds, for the bars.
 */
export function preloadModules(html: string, modules: ReadonlyMap<string, URL>): string {
  const names = [...html.matchAll(/src="\/chat\/mod\/([\w-]+)\.js"/gu)].map((match) => match[1]!);
  if (names.length === 0) return html;
  const key = names.join();
  let links = preloads.get(key);
  if (links === undefined) {
    links = [...withImports(modules, names)]
      .map((name) => `<link rel="modulepreload" href="/chat/mod/${name}.js">`)
      .join("");
    preloads.set(key, links);
  }
  return html.replace("</head>", `${links}</head>`);
}

/** What both kinds of private message promise, by the box they are written in. */
const SEALED = `Kept locked for ${CHAT_KEPT_DAYS} days. Staff can open it only if one of you reports it, or in a logged emergency.`;

function panelHtml(
  playUrl: string,
  hasHousing: boolean,
  addition: NonNullable<GameParts["chatPanel"]> = { strip: "", modules: [] },
): string {
  const api = `${playUrl.replace(/\/$/, "")}/iframe_api.js`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Chat</title>
${theme.formerNames}
<style>
  ${theme.faces("chat", THEME_URL)}
  :root{--do-bg:${colors.ground};--do-panel:${colors.panel};--do-panel-2:${colors.raised};
    --do-line:${colors.line};--do-line-2:${colors.edge};--do-ink:${colors.ink};--do-dim:${colors.quiet};
    --do-amber:${colors.accent};--do-amber-hover:${colors.accentHover};--do-on-amber:${colors.onAccent};
    --do-action:${colors.action};--do-action-hover:${colors.actionHover};--do-on-action:${colors.onAction};
    --do-picked:${colors.picked};--do-on-picked:${colors.onPicked};
    --do-leading:${colors.leading};--do-on-leading:${colors.onLeading};
    --do-ok:${colors.good};--do-error:${colors.bad};--do-low:${colors.alarm};
    --font-body:${stack(fonts.body!)};}
  *{box-sizing:border-box;margin:0}
  html,body{height:100%}
  body{background:var(--do-bg);color:var(--do-ink);font:14px/1.45 var(--font-body);
    display:flex;flex-direction:column}
  .hdr{border-bottom:1px solid var(--do-line);background:var(--do-panel)}
  .rp-log{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:.5rem .6rem;
    display:flex;flex-direction:column;gap:.3rem}
  .rp-log>*{flex:none}
  .rp-msg{overflow-wrap:anywhere}
  .rp-name{color:var(--do-amber)}
  button.rp-name,button.rp-name:hover{background:none;padding:0;font-weight:inherit;font-style:inherit;
    text-align:left;color:var(--do-amber);text-decoration:underline dotted;text-underline-offset:3px}
  button.rp-name:hover{color:var(--do-amber-hover)}
  .rp-meta{color:var(--do-dim)}
  .rp-body.rp-quote::before{content:"\\201C"}.rp-body.rp-quote::after{content:"\\201D"}
  .rp-body.rp-italic{font-style:italic;color:var(--do-ink)}
  .rp-body.rp-strong{font-weight:700}
  .rp-pose .rp-body,.rp-semipose .rp-body,.rp-emit .rp-body{font-style:italic;color:var(--do-ink)}
  .rp-emit{color:var(--do-ok);font-style:italic}
  .rp-whisper{font-style:italic;border-left:2px solid var(--do-line-2);padding-left:.4rem}
  .rp-think{color:var(--do-dim);font-style:italic}
  .rp-self .rp-name{color:var(--do-amber-hover)}
  .rp-system{color:var(--do-dim);font-size:13px;font-style:italic;overflow-wrap:anywhere}
  .rp-system.rp-error{color:var(--do-error)}
  .rp-system.rp-safety{color:var(--do-amber);font-weight:700;font-style:normal;
    border-left:2px solid var(--do-amber);padding-left:.4rem}
  .rp-write{display:flex;gap:.35rem;padding:.4rem .5rem;background:var(--do-panel)}
  .rp-write input{flex:1;min-width:0;min-height:36px;background:var(--do-bg);border:1px solid var(--do-line-2);color:var(--do-ink);
    border-radius:4px;padding:.35rem .5rem;font:inherit}
  .rp-write input:focus{outline:none;border-color:var(--do-amber)}
  button{background:var(--do-action);color:var(--do-on-action);border:0;border-radius:4px;
    font:inherit;font-weight:700;padding:.35rem .7rem;cursor:pointer}
  button:hover{background:var(--do-action-hover)}
  button:disabled{opacity:.5}
  button:focus-visible,a:focus-visible{outline:2px solid var(--do-ink);outline-offset:-2px}
  a{color:var(--do-amber)}
  ::placeholder{color:var(--do-dim);opacity:1}
  .rp-signed-out{margin:auto;padding:1rem;display:grid;gap:.8rem;justify-items:center;text-align:center}
  .rp-lanes{display:flex;gap:.6rem;padding:.4rem .5rem}
  .rp-lanes button{min-height:36px;padding:.2rem .4rem;font-size:13px}
  .rp-lanes .rp-pick,.rp-lane,.rp-mode{flex:1}
  /* Choices share one box and the picked one is filled. A button in a box of its own does something. */
  .rp-pick{display:flex;min-width:0;overflow-x:auto;scrollbar-width:none;border:1px solid var(--do-line-2);
    border-radius:4px;background:var(--do-bg)}
  .rp-pick>button{border-radius:0;background:transparent;color:var(--do-ink);font-weight:400}
  .rp-pick>button:not([hidden])~button{border-left:1px solid var(--do-line-2)}
  .rp-pick>button[aria-pressed="true"]{background:var(--do-picked);color:var(--do-on-picked);font-weight:700}
  .rp-pick>button[aria-pressed="true"] .rp-chat-unread-dot{background:currentColor}
  .rp-quiet,#rp-help{background:transparent;color:var(--do-ink);border:1px solid var(--do-line-2)}
  :is(.rp-pick>button:not([aria-pressed="true"]),.rp-quiet,#rp-help):hover{background:var(--do-panel-2)}
  #rp-ic-half,#rp-ooc-half{flex:1;min-height:0;display:flex;flex-direction:column}
  .rp-modes{padding:.4rem .5rem 0;border-top:1px solid var(--do-line);background:var(--do-panel)}
  .rp-mode{min-height:32px;padding:.2rem 0;font-size:13px}
  #rp-whisper-row,#rp-announce-row,#rp-all-row{display:flex;align-items:center;gap:.4rem;padding:.4rem .5rem 0;
    background:var(--do-panel);font-size:13px}
  select,textarea{font:inherit;color:var(--do-ink);background:var(--do-bg);min-height:36px;
    border:1px solid var(--do-line-2);border-radius:4px;padding:.3rem .4rem}
  #rp-whisper-to{flex:1;min-width:0}
  .rp-talks{display:flex;align-items:flex-start;gap:.5rem;padding:0 .5rem .4rem;font-size:13px}
  .rp-talks>span,.rp-talks>button{flex:none;line-height:32px;padding-block:0}
  /* Private talks go on the next lines, so a new message is never out of sight at the side.
     Past three lines it scrolls, with part of the next one showing. */
  #rp-talks{flex-wrap:wrap;gap:1px;max-height:7.3rem;background:var(--do-line-2);overflow-y:auto}
  #rp-talks>button{flex:1 0 auto;max-width:100%;border:0;background:var(--do-bg)}
  #rp-talks>button[aria-pressed="true"]{background:var(--do-picked)}
  #rp-talks>button:not([aria-pressed="true"]):hover{background:var(--do-panel-2)}
  #rp-ic-half>.rp-log,#rp-ooc-half>.rp-log{border-top:1px solid var(--do-line)}
  .rp-chip-button{flex:none;max-width:14rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    min-height:32px;font-size:13px;padding:.2rem .55rem}
  .rp-count{color:var(--do-amber)}
  .rp-ooc-line p{white-space:pre-wrap}
  .rp-ooc-line time,.rp-flag{color:var(--do-dim);font-size:12px}
  .rp-ooc-line.rp-mine .rp-name{color:var(--do-dim)}
  .rp-taken{color:var(--do-dim);text-decoration:line-through}
  .rp-stopped{padding:.6rem;border-top:1px solid var(--do-line);background:var(--do-panel)}
  .rp-problem{color:var(--do-error);font-size:13px;padding:0 .6rem;background:var(--do-panel)}
  .rp-problem:empty{display:none}
  #rp-announcement{display:flex;gap:.4rem;align-items:center;padding:.4rem .5rem;
    background:var(--do-panel-2);border-bottom:1px solid var(--do-amber)}
  #rp-announcement p{flex:1;min-width:0;max-height:7rem;overflow-y:auto;overflow-wrap:anywhere;
    white-space:pre-wrap}
  .rp-quiet{min-width:32px;min-height:32px;padding:.2rem .45rem;font-size:13px}
  #rp-popup{margin:auto auto .5rem;width:min(26rem,calc(100% - 1rem));max-height:85%;padding:0;
    background:var(--do-panel);color:var(--do-ink);border:1px solid var(--do-line-2);border-radius:6px}
  #rp-popup::backdrop{background:#000a}
  .rp-popup-in{padding:.7rem;display:grid;gap:.5rem}
  .rp-popup-in header{display:flex;align-items:center;gap:.5rem}
  .rp-popup-in h2{flex:1;font-size:15px;overflow-wrap:anywhere}
  .rp-popup-in h3{font-size:13px;margin-top:.4rem}
  #rp-popup-body{display:grid;gap:.4rem}
  .rp-choice{display:block;width:100%;min-height:44px;text-align:left;font-weight:400;
    background:var(--do-panel-2);color:var(--do-ink);border:1px solid var(--do-line-2)}
  .rp-choice:hover{background:var(--do-line)}
  .rp-choice b{display:block;color:var(--do-amber);overflow-wrap:anywhere}
  .rp-choice span{font-size:13px}
  .rp-choice.rp-cut{background:var(--do-error);border-color:var(--do-error)}
  .rp-choice.rp-cut:hover{border-color:var(--do-ink)}
  .rp-choice.rp-cut :is(b,span){color:var(--do-bg)}
  .rp-why{display:grid;gap:.5rem}
  .rp-why label{display:grid;gap:.2rem}
  .rp-why button{min-height:40px}
  .rp-popup-state{color:var(--do-error)}
  .rp-muted{display:flex;align-items:center;gap:.5rem}
  .rp-muted span{flex:1;overflow-wrap:anywhere}
  .rp-muted button{min-height:36px}
  @media (pointer:coarse){
    /* Smaller than this, a phone zooms in on the box being typed in. */
    .rp-write input,select,textarea{font-size:16px}
    .rp-lanes button,.rp-mode,.rp-chip-button,.rp-write button,.rp-write input,.rp-quiet,.rp-tab,
    #rp-whisper-to{min-height:44px}
    .rp-talks>span{line-height:44px}
  }
  .rp-strip{display:flex}
  .rp-strip button{border-radius:0;padding:.45rem .6rem;min-height:36px;text-align:left;overflow-wrap:anywhere}
  .rp-strip button:first-child{flex:1}
  .rp-strip button+button{border-left:1px solid var(--do-on-action)}
  #rp-npc-told{margin:0;padding:.45rem .6rem;color:var(--do-dim);font-style:italic;border-bottom:1px solid var(--do-line)}
  .hint{padding:.4rem .6rem 0;color:var(--do-dim);font-size:13px;background:var(--do-panel)}
  .hdr .tabs{display:flex}
  .rp-tab{flex:1 1 auto;min-height:38px;background:transparent;color:var(--do-dim);border:0;
    border-bottom:3px solid transparent;border-radius:0;font-size:14px;padding:.2rem}
  .rp-tab:hover{background:var(--do-panel-2);color:var(--do-ink)}
  .rp-tab[aria-selected="true"]{color:var(--do-amber);border-color:var(--do-amber)}
  .rp-chat-unread-dot{display:inline-block;width:8px;height:8px;margin-left:.3rem;border-radius:50%;
    background:var(--do-amber);vertical-align:middle}
  [hidden]{display:none!important}
  #rp-chat-view{flex:1;display:flex;flex-direction:column;min-height:0}
  #rp-travel-view{flex:1;overflow-y:auto;min-height:0;padding:.5rem .6rem;display:flex;flex-direction:column;gap:.1rem}
  .rp-travel-filter{width:100%;box-sizing:border-box;background:var(--do-bg);color:var(--do-ink);
    border:1px solid var(--do-line-2);border-radius:4px;padding:.4rem .5rem;font:inherit;font-size:16px;margin-bottom:.35rem}
  .rp-travel-filter:focus{outline:none;border-color:var(--do-amber)}
  #rp-travel-view,#rp-housing-view{font-size:14px;line-height:1.4}
  .rp-tv-msg{color:var(--do-dim);padding:.3rem 0}
  .rp-place{display:flex;align-items:center;gap:.6rem;padding:.6rem .5rem;border-bottom:1px solid var(--do-line)}
  .rp-place>div{flex:1;min-width:0;overflow-wrap:anywhere}
  .rp-place b{font-size:15px}
  .rp-place p{color:var(--do-dim)}
  .rp-place.rp-within{padding-left:1rem}
  .rp-place .rp-chip{margin-left:.4rem;color:var(--do-dim);border:1px solid var(--do-line-2);border-radius:3px;padding:0 .3rem;font-size:13px}
  .rp-place button{min-width:64px;min-height:44px;font-size:14px}
  .rp-here{color:var(--do-amber)}
  #rp-travel-view h2{font-size:15px;margin:.5rem 0 0}
  #rp-travel-view .rp-town>:is(h2,p),#rp-travel-view .rp-beyond>:is(h2,p),#rp-travel-view>h2{padding-left:.5rem}
  .rp-beyond{margin-top:1rem}
  .rp-town{margin-bottom:.8rem}
  .rp-dimmed{color:var(--do-dim)}
  .rp-lead{display:flex;align-items:center;gap:.6rem;width:100%;min-height:48px;padding:.35rem .5rem;
    background:transparent;color:var(--do-ink);border:0;border-bottom:1px solid var(--do-line);
    border-radius:0;font:inherit;text-align:left}
  .rp-lead:hover{background:var(--do-panel-2)}
  .rp-lead>span:first-child{flex:1;min-width:0;overflow-wrap:anywhere}
  .rp-lead b{display:block;font-size:15px}
  .rp-lead small{display:block;color:var(--do-dim);font-size:14px}
  .rp-lead[aria-pressed="true"]{background:var(--do-leading)}
  .rp-lead-stop{flex:none;color:var(--do-on-leading)}
  .rp-mh{color:var(--do-dim);margin-top:.8rem}
  #rp-inbox-view{flex:1;overflow-y:auto;min-height:0;padding:.6rem;font-size:14px;line-height:1.4}
  #rp-inbox-view h2{font-size:17px}
  #rp-inbox-view ul{list-style:none;padding:0;margin-top:.4rem}
  #rp-inbox-view .rp-quiet{margin-bottom:.4rem}
  .rp-line{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 .6rem;width:100%;min-height:48px;
    padding:.5rem .4rem .5rem 1.2rem;background:transparent;color:var(--do-dim);border:0;
    border-bottom:1px solid var(--do-line);border-radius:0;font:inherit;text-align:left}
  button.rp-line:hover{background:var(--do-panel-2)}
  .rp-line b{font-size:15px;font-weight:400;color:var(--do-ink);overflow-wrap:anywhere}
  .rp-line time{font-size:13px;padding-top:.1rem}
  .rp-new b{font-weight:700}
  .rp-new::before{content:"";position:absolute;left:.3rem;top:.95rem;width:8px;height:8px;border-radius:50%;background:var(--do-amber)}
  .rp-about{grid-column:1/-1;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere}
  .rp-unseen{position:absolute;clip-path:inset(50%)}
  .rp-message{margin:.6rem 0;font-size:15px;white-space:pre-wrap;overflow-wrap:anywhere}
  .rp-message a{color:var(--do-amber)}
  .rp-recents{display:flex;gap:.4rem;overflow-x:auto;padding:.3rem 0}
  .rp-recent{flex:none;background:transparent;color:var(--do-ink);border:1px solid var(--do-line-2);
    min-height:44px;padding:.2rem .6rem;font-size:14px;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style></head>
<body>
  <div class="hdr">
    <span class="tabs" role="tablist">
      <button class="rp-tab" data-view="chat" id="rp-tab-chat" aria-selected="true"
        type="button">Chat<span class="rp-chat-unread-dot" aria-hidden="true" hidden></span></button>
      <button class="rp-tab" data-view="travel" aria-selected="false" type="button">Travel</button>
    </span>
  </div>
  <div class="rp-strip" id="rp-npc-strip" hidden><button id="rp-npc-open" type="button"></button><button
    id="rp-npc-out" type="button">Step out</button></div>
  ${addition.strip}
  <p id="rp-npc-told" role="status" hidden></p>
  <div id="rp-chat-view">
    <!-- Both kinds of talk live here, one at a time, so a line can't go out as the wrong one. -->
    <div class="rp-lanes">
      <span class="rp-pick" role="group" aria-label="Which chat"><button class="rp-lane" id="rp-lane-ic" type="button" aria-pressed="true">In character<span
        class="rp-chat-unread-dot" aria-hidden="true" hidden></span></button>
      <button class="rp-lane" id="rp-lane-ooc" type="button" aria-pressed="false">Out of character<span
        class="rp-chat-unread-dot" aria-hidden="true" hidden></span></button></span>
      <button id="rp-help" type="button" aria-haspopup="dialog">Help</button>
    </div>
    <div id="rp-announcement" role="status" hidden></div>
    <div id="rp-ic-half">
      <div class="rp-log" id="rp-log" role="log" aria-live="polite" aria-label="In character">
        <p class="rp-system" id="rp-ic-kept">People near you hear this. What is said aloud is kept for ${CHAT_KEPT_DAYS} days.</p>
      </div>
      <div class="rp-modes"><div class="rp-pick" role="group" aria-label="How to say it">
        <button class="rp-mode" id="rp-mode-say" type="button" aria-pressed="true">Say</button>
        <button class="rp-mode" id="rp-mode-emote" type="button" aria-pressed="false">Emote</button>
        <button class="rp-mode" id="rp-mode-yell" type="button" aria-pressed="false">Yell</button>
        <button class="rp-mode" id="rp-mode-whisper" type="button" aria-pressed="false">Whisper</button>
        <button class="rp-mode" id="rp-mode-narrate" type="button" aria-pressed="false" hidden>Narrate</button>
      </div></div>
      <label id="rp-whisper-row" hidden>To <select id="rp-whisper-to"></select></label>
      <!-- Players are told how whispers are kept before they send one. -->
      <p class="hint" id="rp-whisper-notice" hidden>${SEALED}</p>
      <form class="rp-write" id="rp-form" autocomplete="off">
        <input id="rp-input" name="rp" placeholder="Speak" aria-label="Speak" maxlength="400">
        <button type="submit">Send</button>
      </form>
    </div>
    <div id="rp-ooc-half" hidden>
      <div class="rp-talks">
        <span aria-hidden="true">To</span>
        <div class="rp-pick" id="rp-talks" role="group" aria-label="Who you are writing to"></div>
        <button class="rp-quiet" id="rp-write-to" type="button" aria-haspopup="dialog"
          aria-label="Write to one person">+ Person</button>
      </div>
      <div class="rp-log" id="rp-ooc-log" role="log" aria-live="polite" aria-label="Out of character"></div>
      <p class="rp-problem" id="rp-ooc-state" role="status"></p>
      <p class="rp-stopped" id="rp-ooc-silence" role="status" hidden></p>
      <p class="hint" id="rp-ooc-private" hidden>${SEALED}</p>
      <label id="rp-announce-row" hidden>Send as <select id="rp-announce">
        <option value="">a message</option>
        <option value="town">an announcement to this town, for a day</option>
        <option value="all">an announcement to all towns, for a day</option></select></label>
      <div id="rp-all-row" hidden><button class="rp-quiet" id="rp-all-switch" type="button"></button></div>
      <form class="rp-write" id="rp-ooc-form" autocomplete="off">
        <input id="rp-ooc-input" placeholder="Write to the town" aria-label="Write to the town" maxlength="${MAX_OOC_BODY}">
        <button id="rp-ooc-send" type="submit">Send</button>
      </form>
      <p class="rp-problem" id="rp-ooc-problem" role="alert"></p>
    </div>
    <dialog id="rp-popup" aria-labelledby="rp-popup-title">
      <div class="rp-popup-in">
        <header><h2 id="rp-popup-title"></h2><button class="rp-quiet" id="rp-popup-close" type="button">Close</button></header>
        <div id="rp-popup-body"></div>
      </div>
    </dialog>
  </div>
  <div id="rp-travel-view" role="tabpanel" aria-label="Travel" hidden></div>
  <!-- The game around the panel has the button for it, over the tabs. -->
  <button class="rp-tab" data-view="inbox" type="button" hidden>Inbox</button>
  <div id="rp-inbox-view" role="tabpanel" aria-label="Inbox" hidden></div>
  <script src="${api}"></script>
  <script type="module" src="/chat/mod/rp-panel-client.js"></script>
  <script type="module" src="/chat/mod/rp-travel.js"></script>
  <script type="module" src="/chat/mod/rp-inbox.js"></script>
  <script type="module" src="/chat/mod/rp-npc-strip.js"></script>
  ${addition.modules.map((name) => `<script type="module" src="/chat/mod/${name}.js"></script>`).join("\n  ")}
  <!-- Dynamic tabs MUST load before rp-report: rp-report's
       configureTabSemantics() snapshots the tab list once, and the tabs it does
       not see get no role, aria-controls, or arrow-key navigation. -->
  ${hasHousing ? `<script type="module" src="/chat/mod/rp-housing.js"></script>` : ""}
  <script type="module" src="/chat/mod/rp-news.js"></script>
  <script type="module" src="/chat/mod/rp-report.js"></script>
</body></html>`;
}

/**
 * The persona a player speaks as — their SELECTED character (Q5), falling back to
 * any character, then "Somebody". Shared by the nameplate (persona.json) and OOC
 * attribution so the two never diverge. Server-authoritative: OOC persona is
 * derived here, never trusted from the (public) panel.
 */
async function resolvePersona(db: Db, playerId: string): Promise<RpPersona> {
  // "Shown", matching the avatar: whoever plays an NPC or wears a disguise speaks
  // under that name, or it would be half on, with their own name in the panel.
  const selected = await loadShownCharacter(db, playerId);
  const c = selected
    ? await db.query.characters.findFirst({
        // An NPC's or a disguise's character isn't this player's own, so
        // ownership cannot be part of the lookup here.
        where: eq(schema.characters.id, selected.id),
      })
    : (await db.query.characters.findMany({ where: eq(schema.characters.playerId, playerId) }))[0];
  return c ? { name: c.name } : { name: "Somebody" };
}

async function personaPayload(
  db: Db,
  player: { id: string; isStaff: boolean; isGm: boolean },
): Promise<RpPersona & { authenticated: true; canEmit: boolean }> {
  let persona: RpPersona = { name: "Somebody" };
  try {
    persona = await resolvePersona(db, player.id);
  } catch {
    // Authenticated authority remains known even if the optional character lookup fails.
  }
  return {
    ...persona,
    authenticated: true,
    canEmit: player.isStaff || player.isGm,
  };
}

export function registerChatRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  // REQUIRED — see registerReleasesRoutes: one resolver per app, never per caller.
  liveReleaseVersion: LiveReleaseVersionResolver,
  deps: {
    oocRateLimits?: ReportRateLimitService;
    whisperEscrow?: WhisperEscrowService;
    plotClaims?: Pick<
      PlotClaimLifecycleService,
      "listActiveClaims" | "releaseOwnClaim" | "revokeClaim"
    >;
    plotOccupancy?: Pick<PlotOccupancyService, "listHousingAvailability">;
    npcNow?: () => Date;
    game?: GameParts;
    placesFor?: PlacesFor;
  } = {},
): { whisperEscrow: WhisperEscrowService; whosHere: WhosHere } {
  const { game = {} } = deps;
  const modules = new Map([...CHAT_MODULES, ...(game.browserModules ?? [])]);
  const isOpenSite = game.openSite !== undefined;
  const icLog = createIcLog(db);
  const oocRateLimits =
    deps.oocRateLimits ??
    createReportRateLimitService(db, {
      actorKeySecret: createHmac("sha256", config.roomTokenSecret)
        .update("chat-ooc-rate-limit/v1")
        .digest("hex"),
    });
  const emitSigner = createEmitSigningAuthority(config.roomTokenSecret);
  // Escrow key material is derived from the same host secret (HKDF, distinct
  // domain) — no new secret to provision, and the DB alone can never read a
  // whisper.
  const whisperEscrow = deps.whisperEscrow ?? createWhisperEscrowService(db, config.whisperKeyring);
  const conductReports = createConductReportService(db, (scoped) =>
    createWhisperEscrowService(scoped, config.whisperKeyring),
  );
  registerReportRoutes(app, config, db, {
    resolvePlayer: (request) => chatPlayer(request, db, config),
    resolvePersona: (playerId) => resolvePersona(db, playerId),
  });
  const sessionOf = (request: FastifyRequest) => chatRoomTokenSession(request, db, config);
  registerSoundscapeRoutes(app, {
    sessionOf,
    soundscape: game.soundscape,
    playUrl: config.playUrl,
    publishedSounds: publishedMapSounds(db),
  });
  /** Who is asking for a screen staff run a game from. */
  const staffSession = async (request: FastifyRequest) => {
    const session = await sessionOf(request);
    return session && game.openSite
      ? { ...session, player: game.openSite.asStaff(session.player) }
      : session;
  };
  const mapAt = createServedMaps(config);
  const feedback = createGameFeedback(db, config, isOpenSite);
  registerDoorRoutes(app, config, db, { resolveSession: sessionOf, game });
  const papers = createPapers(db, config, {
    mapAt,
    game,
    reach: createReach(config),
    reports: conductReports,
  });
  registerPaperRoutes(app, config, {
    resolveSession: staffSession,
    papers,
    mayReport: async ({ player }) =>
      (await oocRateLimits.consume("conduct", player.authentikSub)).allowed,
  });
  const plotCards = createPlotCards(db, config, game);
  const guideCalls = createGuideCalls(db, config, game);
  registerGameFloorRoutes(app, config, db, {
    resolveSession: staffSession,
    cards: plotCards,
    guide: guideCalls,
    game,
  });
  registerNpcRoutes(app, config, db, { resolveSession: sessionOf, game });
  const whosHere = createWhosHere(db, config, game.whosHere);
  const joinMeetings = createMeetingLists(db, createDoorService(db, game).sheetHas);
  registerHostedGameRoutes(app, config, db, {
    resolveSession: staffSession,
    town: game.places?.town ?? builtMapPath(townSlug()),
    events: game.events,
    eventPage: game.eventPage?.opens,
    joinMeetings,
    floor: floorNow({ cards: plotCards, papers, guide: guideCalls, feedback, game }),
    here: whosHere,
    // The news is worth more than the count, so a failure only leaves a gap in it.
    attend: (session, event, now) =>
      noteAttendance(db, session, event, now).catch((err: unknown) =>
        app.log.warn({ err }, "attendance not kept"),
      ),
  });
  registerWhosHereRoutes(app, config, db, {
    ...{ resolveSession: staffSession, here: whosHere, page: game.whosHere?.page },
  });
  registerGameReportRoutes(app, config, {
    resolveSession: staffSession,
    reports: createGameReport(db, config, feedback, game.events, game.reportsOn),
  });
  registerInboxRoutes(app, config, {
    resolveSession: staffSession,
    inbox: createInbox(db, game),
    messages: createStaffMessages(db, whosHere, isOpenSite),
    game: (now) => loadHostedGame(db, now),
  });
  game.routes?.(app, { papers, plotCards, guideCalls, feedback, joinMeetings });
  registerBagRoutes(app, config);
  registerPlayerArtRoutes(app, config, db, { resolveSession: sessionOf });
  registerGameFeedbackRoutes(app, config, {
    resolvePlayer: async (request) => (await staffSession(request))?.player ?? null,
    feedback,
  });
  registerGameTableRoutes(app, config, db, {
    resolveSession: sessionOf,
    game,
    whispers: whisperEscrow,
    // The same as for a whisper in chat.
    async mayNotWhisper({ player, roomUrl }) {
      if ((await activeBanForPlayer(db, player.id, roomUrl)).banned) return "You are banned.";
      const silenced = await game.talk?.mayNotSpeak?.(player.id);
      if (silenced) return "Your character can't speak now.";
      const { allowed } = await oocRateLimits.consume("ic", player.authentikSub);
      return allowed ? null : "Slow down a little, and try again.";
    },
  });
  registerLightRoutes(app, config);
  registerStageRoutes(app, config);
  registerVoiceRoutes(app);
  if (deps.plotClaims) {
    registerHomeRoutes(app, config, db, {
      resolveSession: staffSession,
      plotClaims: deps.plotClaims,
    });
  }
  app.addHook("onSend", async (_request, reply, payload) =>
    typeof payload === "string" && String(reply.getHeader("content-type")).startsWith("text/html")
      ? preloadModules(payload, modules)
      : payload,
  );
  app.get("/chat/panel", async (_request, reply) =>
    reply
      .type("text/html")
      .header("cache-control", "no-store")
      .send(
        // On an open site nobody keeps a home, so there is no list for everybody.
        panelHtml(config.playUrl, !isOpenSite, game.chatPanel),
      ),
  );

  app.get<{ Params: { name: string } }>("/chat/mod/:name.js", async (request, reply) => {
    const js = browserModule(modules, request.params.name);
    if (js === null) return reply.code(404).send("// not found");
    return (
      reply
        .type("application/javascript")
        // no-store keeps the module in lockstep with the (no-store) panel shell, so
        // a shipped fix reaches the browser on the next panel open instead of being
        // masked by a stale 60s copy.
        .header("cache-control", "no-store")
        .send(js)
    );
  });

  app.get("/chat/persona.json", async (request, reply) => {
    // `authenticated` lets the panel distinguish "signed out" from "signed in with
    // no character" — so a signed-out panel forces a re-login prompt instead of
    // silently masquerading as a character named "Somebody". This route describes
    // only its authenticated caller; it is deliberately not a player lookup oracle.
    const player = await chatPlayer(request, db, config);
    if (!player) {
      return reply
        .header("cache-control", "no-store")
        .send({ name: "Somebody", authenticated: false });
    }
    return reply.header("cache-control", "no-store").send({
      ...(await personaPayload(db, player)),
      isVisitor: isVisitor(player),
      emitVerification: emitSigner.verificationKey,
    });
  });

  // Layer-1 NPC dialogue is public at the proxy but private to the verified game
  // room. The query parameter is deliberately ignored: a caller cannot use one
  // room's valid token to enumerate another room's registry rows.
  app.options("/chat/npcs.json", async (request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", "Origin");
    setNpcCorsHeaders(request, reply);
    return reply.code(204).send();
  });

  app.get<{ Querystring: { room?: string } }>("/chat/npcs.json", async (request, reply) => {
    reply
      .header("cache-control", "private, no-store")
      .header("vary", `Origin, ${ROOM_TOKEN_HEADER}`);
    setNpcCorsHeaders(request, reply);
    const session = await chatRoomTokenSession(request, db, config);
    if (!session) return reply.code(401).send({ error: "unauthenticated" });

    const rows = await db
      .select({
        key: schema.npcs.key,
        displayName: schema.npcs.displayName,
        areaName: schema.npcs.areaName,
        lines: schema.npcs.lines,
        lifecycle: schema.npcs.lifecycle,
        scheduleWindow: schema.npcs.scheduleWindow,
      })
      .from(schema.npcs)
      .where(
        and(eq(schema.npcs.roomPath, sharedRoom(session.roomId)), eq(schema.npcs.enabled, true)),
      );
    const now = deps.npcNow?.() ?? new Date();
    return reply.send({
      npcs: rows
        .filter((npc) => evaluateNpcLifecycle(npc.lifecycle, npc.scheduleWindow, now) === "active")
        .map(({ key, displayName, areaName, lines }) => ({
          key,
          displayName,
          areaName,
          lines,
        })),
    });
  });

  // Relayed IC speech (PR-IC-1): the api stamps the SERVER-resolved persona
  // and signs the wire, so receivers render an attribution no modified client
  // can forge. Same room-token lane and proof shape as GM narration; the
  // signed tuple's verb keeps say/yell and emit from cross-replaying.
  app.post<{ Body: { verb?: unknown; body?: unknown; x?: unknown; y?: unknown; txn?: unknown } }>(
    "/chat/ic/send",
    { bodyLimit: 16 * 1024 },
    async (request, reply) => {
      const noStore = (code: number, payload: unknown) =>
        reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(code)
          .send(payload);
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) return noStore(401, { error: "unauthenticated" });
      try {
        if ((await activeBanForPlayer(db, session.player.id, session.roomUrl)).banned) {
          return noStore(403, { error: "banned" });
        }
      } catch (err) {
        request.log.error({ err }, "ic platform-ban check failed");
        return noStore(503, { error: "ic_unavailable" });
      }
      const silenced = await game.talk?.mayNotSpeak?.(session.player.id);
      if (silenced) return noStore(409, { error: silenced });
      try {
        const allowance = await oocRateLimits.consume("ic", session.player.authentikSub);
        if (!allowance.allowed) {
          return reply
            .header("cache-control", "private, no-store")
            .header("vary", ROOM_TOKEN_HEADER)
            .header("retry-after", String(allowance.retryAfterSeconds))
            .code(429)
            .send({
              error: "ic rate limit reached",
              code: "ic_rate_limited",
              retryAfterSeconds: allowance.retryAfterSeconds,
            });
        }
      } catch (err) {
        request.log.error({ err }, "ic rate-limit check failed");
        return noStore(503, { error: "ic_unavailable" });
      }
      const verb = request.body?.verb;
      if (verb !== "say" && verb !== "yell") return noStore(400, { error: "invalid_ic_verb" });
      const now = Date.now();
      let persona: RpPersona;
      try {
        persona = await resolvePersona(db, session.player.id);
      } catch (err) {
        request.log.error({ err }, "ic persona resolution failed");
        return noStore(503, { error: "ic_unavailable" });
      }
      const candidate = parseWire({
        v: 1,
        verb,
        reach: verb,
        body: request.body?.body,
        persona,
        x: request.body?.x,
        y: request.body?.y,
        ts: now,
      });
      if (!candidate || candidate.body.trim().length === 0) {
        return noStore(400, { error: "invalid_ic" });
      }
      let attested;
      try {
        attested = emitSigner.attest(candidate, session.roomId, now);
      } catch (err) {
        request.log.error({ err }, "ic attestation failed");
        return noStore(503, { error: "ic_unavailable" });
      }
      // Losing the transcript must not lose the line: it still goes out live.
      let persisted = true;
      try {
        await icLog.keep(session.player.id, session.roomId, {
          persona: attested.persona,
          verb,
          body: attested.body,
          x: attested.x,
          y: attested.y,
          txn: attested.proof.proofId,
        });
      } catch (err) {
        persisted = false;
        request.log.warn({ err }, "line not kept for the room's transcript (still said aloud)");
      }
      game.talk?.heard?.(session.roomId, session.player.id, verb);
      return noStore(200, { wire: attested, persisted });
    },
  );

  /**
   * Whisper relay + escrow (PR-IC-3, owner decision: option C with
   * break-glass). The api attributes the line server-side (same proof shape as
   * say/yell, so the recipient can verify who spoke) and escrows the body
   * ENCRYPTED. Nothing here is readable by staff: an escrowed whisper unseals
   * only when a participant reports the conversation, or through the
   * owner-only break-glass — both audited.
   *
   * The recipient is resolved from the addressed CHARACTER name and must be
   * unambiguous; an ambiguous or unknown name fails the send rather than
   * escrowing a whisper against a guessed player.
   */
  app.post<{ Body: { target?: unknown; body?: unknown; x?: unknown; y?: unknown } }>(
    "/chat/whisper/send",
    { bodyLimit: 16 * 1024 },
    async (request, reply) => {
      const noStore = (code: number, payload: unknown) =>
        reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(code)
          .send(payload);
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) return noStore(401, { error: "unauthenticated" });
      try {
        if ((await activeBanForPlayer(db, session.player.id, session.roomUrl)).banned) {
          return noStore(403, { error: "banned" });
        }
      } catch (err) {
        request.log.error({ err }, "whisper platform-ban check failed");
        return noStore(503, { error: "whisper_unavailable" });
      }
      const silenced = await game.talk?.mayNotSpeak?.(session.player.id);
      if (silenced) return noStore(409, { error: silenced });
      try {
        const allowance = await oocRateLimits.consume("ic", session.player.authentikSub);
        if (!allowance.allowed) {
          return reply
            .header("cache-control", "private, no-store")
            .header("vary", ROOM_TOKEN_HEADER)
            .header("retry-after", String(allowance.retryAfterSeconds))
            .code(429)
            .send({
              error: "whisper rate limit reached",
              code: "ic_rate_limited",
              retryAfterSeconds: allowance.retryAfterSeconds,
            });
        }
      } catch (err) {
        request.log.error({ err }, "whisper rate-limit check failed");
        return noStore(503, { error: "whisper_unavailable" });
      }
      const targetName = typeof request.body?.target === "string" ? request.body.target.trim() : "";
      if (!targetName || targetName.length > 80) return noStore(400, { error: "invalid_target" });
      // The escrowed recipient MUST be who the client actually delivers to, or the
      // record is a lie (and a look-alike could later unseal it by reporting).
      const recipient = await findCharacterInRoom(
        db,
        session.roomUrl,
        targetName,
        session.player.id,
      );
      if ("error" in recipient) return noStore(404, { error: recipient.error });
      const recipientPlayerId = recipient.playerId;
      const now = Date.now();
      let persona: RpPersona;
      try {
        persona = await resolvePersona(db, session.player.id);
      } catch (err) {
        request.log.error({ err }, "whisper persona resolution failed");
        return noStore(503, { error: "whisper_unavailable" });
      }
      const candidate = parseWire({
        v: 1,
        verb: "whisper",
        reach: "whisper",
        body: request.body?.body,
        persona,
        x: request.body?.x,
        y: request.body?.y,
        ts: now,
      });
      if (!candidate || candidate.body.trim().length === 0) {
        return noStore(400, { error: "invalid_whisper" });
      }
      let attested;
      try {
        attested = emitSigner.attest(candidate, session.roomId, now);
      } catch (err) {
        request.log.error({ err }, "whisper attestation failed");
        return noStore(503, { error: "whisper_unavailable" });
      }
      // Escrow AFTER attestation, BEFORE returning: a whisper that cannot be
      // escrowed is not delivered, because the moderation contract players are
      // shown ("retained N days, unsealed only if reported") must hold.
      try {
        await whisperEscrow.record({
          senderPlayerId: session.player.id,
          recipientPlayerId,
          body: attested.body,
          at: new Date(now),
        });
      } catch (err) {
        request.log.error({ err }, "whisper escrow write failed");
        return noStore(503, { error: "whisper_unavailable" });
      }
      return noStore(200, { wire: attested });
    },
  );

  /**
   * File a conduct report against one unambiguous player who is present in the
   * reporter's verified room. The room token supplies both identities we may
   * trust here: the reporter directly and the room that bounds subject lookup.
   */
  app.post<{ Body: { target?: unknown; figure?: unknown; body?: unknown; category?: unknown } }>(
    "/chat/conduct/report",
    { bodyLimit: 16 * 1024 },
    async (request, reply) => {
      const noStore = (code: number, payload: unknown) =>
        reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(code)
          .send(payload);
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) return noStore(401, { error: "unauthenticated" });
      try {
        if ((await activeBanForPlayer(db, session.player.id, session.roomUrl)).banned) {
          return noStore(403, { error: "banned" });
        }
      } catch (err) {
        request.log.error({ err }, "conduct report platform-ban check failed");
        return noStore(503, { error: "conduct_report_unavailable" });
      }
      try {
        const allowance = await oocRateLimits.consume("conduct", session.player.authentikSub);
        if (!allowance.allowed) {
          return reply
            .header("cache-control", "private, no-store")
            .header("vary", ROOM_TOKEN_HEADER)
            .header("retry-after", String(allowance.retryAfterSeconds))
            .code(429)
            .send({
              error: "conduct rate limit reached",
              code: "conduct_rate_limited",
              retryAfterSeconds: allowance.retryAfterSeconds,
            });
        }
      } catch (err) {
        request.log.error({ err }, "conduct report rate-limit check failed");
        return noStore(503, { error: "conduct_report_unavailable" });
      }
      const targetName = typeof request.body?.target === "string" ? request.body.target.trim() : "";
      if (!targetName || targetName.length > 80) return noStore(400, { error: "invalid_target" });
      const seen = await findCharacterInRoom(
        db,
        session.roomUrl,
        targetName,
        session.player.id,
        null,
        true,
      );
      let subjectPlayerId = "error" in seen || seen.isNpc ? null : seen.playerId;
      let figureContext = "";
      let serverFigure = false;
      if (config.gameAdmin && (!subjectPlayerId || typeof request.body?.figure === "string")) {
        try {
          const list = await placedForSession(config, db, session, {
            do: "reports",
            ...(typeof request.body?.figure === "string" ? { ids: [request.body.figure] } : {}),
          });
          const matches = list.figures.filter((figure) =>
            typeof request.body?.figure === "string"
              ? figure.id === request.body.figure && plain(figure.name) === plain(targetName)
              : plain(figure.name) === plain(targetName),
          );
          if (matches.length > 1) return noStore(404, { error: "ambiguous_target" });
          const figure = matches[0];
          if (figure) {
            const owner = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(figure.movedBy)
              ? await db.query.players.findFirst({
                  columns: { id: true, isNpc: true, displayName: true, email: true },
                  where: (players, { eq }) => eq(players.id, figure.movedBy),
                })
              : undefined;
            subjectPlayerId = owner && !owner.isNpc ? owner.id : null;
            serverFigure = !owner && figure.movedBy === "server";
            const placer =
              figure.placedBy === figure.movedBy
                ? owner
                : /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(figure.placedBy)
                  ? await db.query.players.findFirst({
                      columns: { displayName: true, email: true },
                      where: (players, { eq }) => eq(players.id, figure.placedBy),
                    })
                  : undefined;
            const placedBy = placer
              ? `${nameForOthers(placer) ?? "Staff"} (${figure.placedBy})`
              : figure.placedBy;
            const movedBy = owner
              ? `${nameForOthers(owner) ?? "Staff"} (${figure.movedBy})`
              : figure.movedBy;
            figureContext = `Figure: ${figure.name} (${figure.id})\nPlaced by: ${placedBy}\nLast moved by: ${movedBy}\n\n`;
          } else if (typeof request.body?.figure === "string") {
            return noStore(404, { error: "unknown_target" });
          }
        } catch (err) {
          request.log.error({ err }, "placed figure report lookup failed");
          // Without an id it may be about somebody who just stepped out, whom the database knows.
          if (typeof request.body?.figure === "string")
            return noStore(503, { error: "conduct_report_unavailable" });
        }
      }
      if (!subjectPlayerId && !("error" in seen && seen.error === "ambiguous_target")) {
        // Stepping out of an NPC doesn't put what was done in it out of reach.
        subjectPlayerId = await lastSeenAs(db, targetName, session.player.id);
      }
      if (serverFigure) {
        const words = typeof request.body?.body === "string" ? request.body.body.trim() : "";
        if (!words) return noStore(400, { error: "invalid_report" });
        try {
          const result = await createPlayerReport(
            db,
            {
              authentikSub: session.player.authentikSub,
              persona: (await loadShownCharacter(db, session.player.id))?.name ?? "A player",
            },
            {
              type: "bug",
              title: `Report on ${targetName}`.slice(0, 120),
              body: figureContext + words.slice(0, 4000 - figureContext.length),
              category: "Placed figure",
              confirmedDistinct: true,
              referenceImageRef: null,
              licenseNote: null,
              assetRoute: null,
              placementUse: null,
              clientCoords: null,
              diagnostics: null,
            },
            { roomId: session.roomId, buildId: null, userAgent: null },
          );
          if (result.kind === "similar")
            return noStore(503, { error: "conduct_report_unavailable" });
          return noStore(200, { ok: true, id: result.item.id });
        } catch (err) {
          request.log.error({ err }, "server figure report write failed");
          return noStore(503, { error: "conduct_report_unavailable" });
        }
      }
      if (!subjectPlayerId) {
        return "error" in seen
          ? noStore(404, { error: seen.error })
          : noStore(422, { error: "system_actor_not_reportable" });
      }
      const at = new Date();
      const reportWords = typeof request.body?.body === "string" ? request.body.body : "";
      if (figureContext && !reportWords.trim()) return noStore(400, { error: "invalid_report" });
      try {
        const report = await conductReports.create({
          reporterPlayerId: session.player.id,
          subjectPlayerId,
          category: parseConductCategory(request.body?.category) ?? "other",
          body: figureContext + reportWords.slice(0, 4000 - figureContext.length),
          roomUrl: session.roomUrl,
          occurredAt: at,
          at,
        });
        return noStore(200, { ok: true, id: report.id });
      } catch (err) {
        if (err instanceof ConductReportError) {
          if (err.message === SYSTEM_ACTOR_CONDUCT_REPORT_ERROR) {
            return noStore(422, { error: "system_actor_not_reportable" });
          }
          return noStore(400, { error: "invalid_report" });
        }
        request.log.error({ err }, "conduct report write failed");
        return noStore(503, { error: "conduct_report_unavailable" });
      }
    },
  );

  /** The panel hides who it muted by name; this keeps who that was. */
  app.post<{ Body: { name?: unknown; on?: unknown } | null }>(
    "/chat/ooc/mute-name",
    async (request, reply) => {
      reply.header("cache-control", "private, no-store").header("vary", ROOM_TOKEN_HEADER);
      const session = await sessionOf(request);
      if (!session) return reply.code(401).send({ error: "unauthenticated" });
      const { name, on } = request.body ?? {};
      const asked = typeof name === "string" ? name.trim().slice(0, 80) : "";
      if (on === false) {
        await unmute(db, session.player.id, asked);
        return reply.send({});
      }
      const found = await findCharacterInRoom(
        db,
        session.roomUrl,
        asked,
        session.player.id,
        null,
        true,
      );
      if ("error" in found) return reply.code(409).send({ error: found.error });
      await mute(db, session.player.id, found);
      return reply.send({});
    },
  );

  /** Reporter-owned, status-only confirmation. The session supplies the filter. */
  app.get("/chat/conduct/mine", async (request, reply) => {
    const noStore = (code: number, payload: unknown) =>
      reply
        .header("cache-control", "private, no-store")
        .header("vary", ROOM_TOKEN_HEADER)
        .code(code)
        .send(payload);
    const session = await chatRoomTokenSession(request, db, config);
    if (!session) return noStore(401, { error: "unauthenticated" });
    try {
      const items = (await conductReports.list({ reporterPlayerId: session.player.id })).map(
        ({ id, category, status, createdAt }) => ({
          id,
          category,
          status,
          createdAt: createdAt.toISOString(),
        }),
      );
      return noStore(200, { items });
    } catch (err) {
      request.log.error({ err }, "conduct report status read failed");
      return noStore(503, { error: "conduct_reports_unavailable" });
    }
  });

  /**
   * Attach a whisper conversation to a report — the CONSENT act that unseals
   * it (PR-IC-3). Only a participant can do this, for their own thread, and
   * only for one day: staff have no route that unseals by their own authority
   * (that is break-glass, owner-only and separately audited).
   *
   * The counterparty is named the same way the whisper was addressed (their
   * character name); the day bounds the thread.
   */
  app.post<{ Body: { with?: unknown; day?: unknown; reportId?: unknown } }>(
    "/chat/whisper/attach-to-report",
    { bodyLimit: 8 * 1024 },
    async (request, reply) => {
      const noStore = (code: number, payload: unknown) =>
        reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(code)
          .send(payload);
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) return noStore(401, { error: "unauthenticated" });
      const withName = typeof request.body?.with === "string" ? request.body.with.trim() : "";
      const day = typeof request.body?.day === "string" ? request.body.day.trim() : "";
      const reportId =
        typeof request.body?.reportId === "string" ? request.body.reportId.trim() : "";
      if (
        !withName ||
        withName.length > 80 ||
        !/^\d{4}-\d{2}-\d{2}$/u.test(day) ||
        !UUID.test(reportId)
      ) {
        return noStore(400, { error: "invalid_attachment" });
      }
      const at = new Date(`${day}T00:00:00.000Z`);
      if (!Number.isFinite(at.getTime()) || at.toISOString().slice(0, 10) !== day) {
        return noStore(400, { error: "invalid_attachment" });
      }
      // Resolve through the immutable, reporter-owned report. The submitted
      // name is checked only against that subject's characters and the NPCs they
      // have played, so a look-alike
      // cannot redirect consent and a stale/forged mismatch is legible.
      try {
        const report = await conductReports.get(reportId);
        if (!report || report.reporterPlayerId !== session.player.id) {
          return noStore(404, { error: "unknown_report" });
        }
        const [subjectName] = await db
          .select({ id: schema.characters.id })
          .from(schema.characters)
          .where(
            and(
              eq(schema.characters.playerId, report.subjectPlayerId),
              sql`lower(${schema.characters.name}) = lower(${withName})`,
            ),
          )
          .limit(1);
        if (!subjectName && !(await hasPlayed(db, report.subjectPlayerId, withName))) {
          return noStore(409, { error: "attachment_subject_mismatch" });
        }
        const threadKey = whisperThreadKey(session.player.id, report.subjectPlayerId, at);
        // The service re-checks participation: this route's authority is the
        // session, and the service will not take its word for it.
        const unsealed = await conductReports.attachWhisperThread({
          reporterPlayerId: session.player.id,
          threadKey,
          reportId,
          at: new Date(),
        });
        return noStore(200, { unsealed });
      } catch (err) {
        if (err instanceof ConductReportError) {
          const error = err.message.includes("already has")
            ? "attachment_already_attached"
            : err.message.includes("no sealed conversation")
              ? "attachment_no_matching_conversation"
              : err.message.includes("expired")
                ? "attachment_expired"
                : err.message.includes("does not match")
                  ? "attachment_subject_mismatch"
                  : "attachment_refused";
          return noStore(409, { error });
        }
        request.log.error({ err }, "whisper report attachment failed");
        return noStore(503, { error: "attach_unavailable" });
      }
    },
  );

  // Method split on the already token-exempt co-website path: GET returns only
  // the caller's persona/public verifier; POST signs one caller-authored emit body.
  app.post<{ Body: { body?: unknown; x?: unknown; y?: unknown } }>(
    "/chat/persona.json",
    { bodyLimit: 16 * 1024 },
    async (request, reply) => {
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) {
        return reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(401)
          .send({ error: "unauthenticated" });
      }
      if (!session.player.isStaff && !session.player.isGm) {
        return reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(403)
          .send({ error: "emit_forbidden" });
      }
      try {
        if ((await activeBanForPlayer(db, session.player.id, session.roomUrl)).banned) {
          return reply
            .header("cache-control", "private, no-store")
            .header("vary", ROOM_TOKEN_HEADER)
            .code(403)
            .send({ error: "banned" });
        }
      } catch (err) {
        request.log.error({ err }, "emit platform-ban check failed");
        return reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(503)
          .send({ error: "emit_unavailable" });
      }
      const now = Date.now();
      let persona: RpPersona;
      try {
        persona = await resolvePersona(db, session.player.id);
      } catch (err) {
        request.log.error({ err }, "emit persona resolution failed");
        return reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(503)
          .send({ error: "emit_unavailable" });
      }
      const candidate = parseWire({
        v: 1,
        verb: "emit",
        reach: "scene",
        body: request.body?.body,
        persona,
        x: request.body?.x,
        y: request.body?.y,
        ts: now,
      });
      if (!candidate || candidate.verb !== "emit" || candidate.body.trim().length === 0) {
        return reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(400)
          .send({ error: "invalid_emit" });
      }
      try {
        return reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .send({ wire: emitSigner.attest(candidate, session.roomId, now) });
      } catch (err) {
        request.log.error({ err }, "emit attestation failed");
        return reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(503)
          .send({ error: "emit_unavailable" });
      }
    },
  );

  // Player travel picker (Map Manager): the world tree the panel's Travel tab
  // renders. PUBLIC (skip_path_regex) so the panel's cookie-free room-token request
  // reaches the api; chatPlayer() is the gate. staffView is derived ONLY from the
  // verified token (isStaff||isGm) — NEVER a query param — so a player cannot request
  // the staff tree. currentRoomUrl is UX-only ("you are here"); trusting it from the
  // client is safe because it changes no visibility.
  app.get<{ Querystring: { roomUrl?: string } }>("/chat/travel.json", async (request, reply) => {
    const player = await chatPlayer(request, db, config);
    if (!player) return reply.code(401).send({ error: "unauthenticated" });
    const staffView = player.isStaff || player.isGm;
    try {
      const tree = await worldTreeForPlayer(db, {
        staffView,
        isStaff: player.isStaff,
        playerId: player.id,
        currentRoomUrl: request.query.roomUrl,
        config,
      });
      return reply.header("cache-control", "no-store").send(tree);
    } catch (err) {
      request.log.error({ err }, "travel tree failed");
      // Degrade to an empty tree rather than block the panel — travel is optional.
      return reply.header("cache-control", "no-store").send({
        world: null,
        currentPath: null,
        staffView,
        personalModules: !player.isStaff,
        hubs: [],
        modules: [],
      });
    }
  });

  // Its lowest list: the other worlds of the setting, or a guest's way home.
  const { others } = createCrossing(db, config, game);
  app.get("/chat/other-worlds.json", async (request, reply) => {
    const player = await chatPlayer(request, db, config);
    if (!player) return reply.code(401).send({ error: "unauthenticated" });
    return reply
      .header("cache-control", "private, no-store")
      .header("vary", ROOM_TOKEN_HEADER)
      .send(await others(player));
  });

  const placesFor = deps.placesFor ?? createPlaces(db, config, mapAt, game.rooms);
  app.get("/chat/map", async (_request, reply) =>
    reply
      .type("text/html")
      .header("cache-control", "no-store")
      .send(navigationPage(config.playUrl)),
  );
  registerNavigationRoutes(app, {
    resolvePlayer: (request) => chatPlayer(request, db, config),
    sessionOf,
    placesFor,
    mapOf: game.rooms?.mapOf,
    navigation: game.navigation,
    pictures: createNavigationPictures(config),
    mayRender: createNavigationRoomApproval(db),
  });
  // The Travel tab's upper list: where the arrow can lead somebody in the town they are in.
  app.get<{ Querystring: { roomUrl?: string } }>("/chat/places.json", async (request, reply) => {
    const player = await chatPlayer(request, db, config);
    if (!player) return reply.code(401).send({ error: "unauthenticated" });
    const staffView = player.isStaff || player.isGm;
    return reply
      .header("cache-control", "private, no-store")
      .header("vary", ROOM_TOKEN_HEADER)
      .send(await placesFor({ id: player.id, staffView }, request.query.roomUrl));
  });

  const housingResponse = (reply: FastifyReply, code: number, payload: unknown) =>
    reply
      .header("cache-control", "private, no-store")
      .header("vary", ROOM_TOKEN_HEADER)
      .code(code)
      .send(payload);

  const housingUnavailable = (request: FastifyRequest, reply: FastifyReply, err?: unknown) => {
    if (err === undefined) request.log.error("housing readers are unavailable");
    else request.log.error({ err }, "housing occupancy unavailable");
    return housingResponse(reply, 503, {
      schemaVersion: "player-housing@3",
      complete: false,
      error: "housing_unavailable",
      code: "housing_unavailable",
    });
  };

  const publicClaim = ({
    id,
    roomPath,
    areaId,
    areaName,
    plotType,
    claimedAt,
  }: ActivePlotClaimView) => ({
    id,
    roomPath,
    areaId,
    areaName,
    plotType,
    claimedAt: claimedAt instanceof Date ? claimedAt.toISOString() : claimedAt,
  });

  const publicHousingUnit = ({
    roomPath,
    areaId,
    areaName,
    plotType,
    availability,
  }: Awaited<ReturnType<PlotOccupancyService["listHousingAvailability"]>>[number]) => ({
    roomPath,
    areaId,
    areaName,
    plotType,
    availability,
  });

  // Housing is deliberately room-token-only. A forward-auth cookie identifies
  // an account, but it does not prove the caller is the game player
  // holding the current panel. The served WAM remains authoritative; this
  // surface delegates availability to the shared occupancy reader and releases
  // to the lifecycle service that preserves the existing owner-only posture.
  app.get("/chat/housing.json", async (request, reply) => {
    const session = await chatRoomTokenSession(request, db, config);
    if (!session) {
      return housingResponse(reply, 401, {
        error: "unauthenticated",
        code: "unauthenticated",
      });
    }
    if (isVisitor(session.player)) {
      return housingResponse(reply, 403, { error: "visitor", code: "visitor" });
    }
    if (!deps.plotClaims || !deps.plotOccupancy) return housingUnavailable(request, reply);
    try {
      const [claims, units] = await Promise.all([
        deps.plotClaims.listActiveClaims(session.player.id),
        deps.plotOccupancy.listHousingAvailability(),
      ]);
      return housingResponse(reply, 200, {
        schemaVersion: "player-housing@3",
        complete: true,
        claims: claims.map(publicClaim),
        units: units.map(publicHousingUnit),
      });
    } catch (err) {
      return housingUnavailable(request, reply, err);
    }
  });

  app.post<{ Body: { claimId?: unknown } }>(
    "/chat/housing/release",
    { bodyLimit: 8 * 1024 },
    async (request, reply) => {
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) {
        return housingResponse(reply, 401, {
          error: "unauthenticated",
          code: "unauthenticated",
        });
      }
      const claimId = typeof request.body?.claimId === "string" ? request.body.claimId.trim() : "";
      if (!UUID.test(claimId)) {
        return housingResponse(reply, 400, {
          error: "invalid_claim_id",
          code: "invalid_claim_id",
        });
      }
      if (!deps.plotClaims) {
        request.log.error("plot claim lifecycle is unavailable");
        return housingResponse(reply, 503, {
          error: "housing_unavailable",
          code: "housing_unavailable",
        });
      }
      try {
        await deps.plotClaims.releaseOwnClaim({
          playerId: session.player.id,
          claimId,
        });
        return housingResponse(reply, 200, { released: true, claimId });
      } catch (err) {
        const lifecycleError = err as { code?: unknown; statusCode?: unknown };
        if (
          typeof lifecycleError.code === "string" &&
          Number.isInteger(lifecycleError.statusCode) &&
          Number(lifecycleError.statusCode) >= 400 &&
          Number(lifecycleError.statusCode) <= 599
        ) {
          return housingResponse(reply, Number(lifecycleError.statusCode), {
            error: lifecycleError.code,
            code: lifecycleError.code,
          });
        }
        request.log.error({ err }, "housing release unavailable");
        return housingResponse(reply, 503, {
          error: "housing_unavailable",
          code: "housing_unavailable",
        });
      }
    },
  );

  // Player News tab: the staff-authored release notes, newest version first,
  // plus which version is live. PUBLIC (skip_path_regex) like the other panel
  // routes so the cookie-free room-token request reaches the api; chatPlayer()
  // is the gate. `buildId` is staff-only — it is the identifier staff read off
  // receipts, and it means nothing to a player.
  app.get("/chat/news.json", async (request, reply) => {
    const player = await chatPlayer(request, db, config);
    if (!player) return reply.code(401).send({ error: "unauthenticated" });
    const staffView = player.isStaff || player.isGm;
    // The notes, the live version, and the game's own sections fail independently: a
    // version lookup that times out must still show the notes, and an unreadable notes table must
    // still show which version is live.
    const [notes, live, sections, word] = await Promise.all([
      listPublishedReleaseNotes(db, { limit: 20 }).catch((err: unknown) => {
        request.log.error({ err }, "release notes unavailable");
        return null;
      }),
      liveReleaseVersion(),
      game.news?.sections(new Date()).catch((err: unknown) => {
        request.log.error({ err }, "the game's news unavailable");
        return [];
      }) ?? [],
      boardWord(db).catch((err: unknown) => {
        request.log.error({ err }, "word in town unavailable");
        return [];
      }),
    ]);
    return reply.header("cache-control", "no-store").send({
      notes: notes ?? [],
      notesAvailable: notes !== null,
      live: live
        ? { releaseVersion: live.releaseVersion, ...(staffView ? { buildId: live.buildId } : {}) }
        : null,
      sections,
      word,
      staffView,
    });
  });

  registerOocChatRoutes(app, db, {
    resolveVisitor: async (request) => {
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) return null;
      const { player, roomId: room } = session;
      return { player, room, town: await townOf(db, room, game.places?.lounge) };
    },
    isBanned: (playerId) => playerHasActiveWorldBan(db, playerId),
    chat: createOocChat(db, {
      escrow: whisperEscrow,
      secret: createHmac("sha256", config.roomTokenSecret).update("ooc-chat/v1").digest("hex"),
    }),
    rateLimits: oocRateLimits,
    conductReports,
  });

  /**
   * IC backfill (PR-IC-2). Room-token lane only: whose transcript this is comes
   * from the token's verified roomId. The caller never chooses a room.
   */
  app.get<{ Querystring: { limit?: string; x?: string; y?: string } }>(
    "/chat/ic/history",
    async (request, reply) => {
      const noStore = (code: number, payload: unknown) =>
        reply
          .header("cache-control", "private, no-store")
          .header("vary", ROOM_TOKEN_HEADER)
          .code(code)
          .send(payload);
      const session = await chatRoomTokenSession(request, db, config);
      if (!session) return noStore(401, { error: "unauthenticated" });
      const parseCoordinate = (value: unknown): number | null => {
        if (
          typeof value !== "string" ||
          !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value)
        ) {
          return null;
        }
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const x = parseCoordinate(request.query.x);
      const y = parseCoordinate(request.query.y);
      if (x === null || y === null) return noStore(200, { enabled: true, records: [] });
      const limit = Number.parseInt(request.query.limit ?? "", 10);
      try {
        const records = await icLog.read(
          session.roomId,
          Number.isFinite(limit) ? Math.min(100, Math.max(1, limit)) : 50,
        );
        // Current-position approximation only; this is not historical presence reconstruction.
        // The coordinates are client-asserted, like the existing live game radius gate, so this
        // narrows stock-panel replay but is not a confidentiality boundary against modified clients.
        const listener = { x, y };
        const audible = records.filter((record) =>
          hears(distance(listener, record), record.verb, DEFAULT_BASE_SAY_RADIUS_PX),
        );
        return noStore(200, { enabled: true, records: audible });
      } catch (err) {
        request.log.error({ err }, "ic history read failed");
        return noStore(200, { enabled: true, records: [], degraded: true });
      }
    },
  );

  return { whisperEscrow, whosHere };
}
