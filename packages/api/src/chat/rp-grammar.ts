/**
 * The roleplay chat grammar — the single source of truth for how a line a player
 * types becomes a tagged message. Pure and dependency-free, so it unit-tests
 * without a game or a browser and so the co-website panel, the transcript
 * log, and any future play-image patch all classify a message identically.
 *
 * What it keeps to:
 *   - HARD IC/OOC: a plain line is IN-CHARACTER speech; OOC is never inferred —
 *     it always needs an explicit marker (`/ooc …` or a fully-wrapped `((…))`).
 *   - GRADUATED RADIUS: every verb carries a `reach` the radius engine turns into
 *     a distance (see rp-radius.ts). No verb is "bubble-scoped".
 *   - NO DICE: there is deliberately no roll verb.
 *   - ONE CHARACTER / SESSION: the persona is supplied by the caller, not parsed.
 *
 * This module never sanitizes HTML — the render layer inserts `body` via
 * textContent. It only classifies, extracts, and length-clamps.
 */

export type Verb =
  | "say"
  | "pose"
  | "semipose"
  | "emit"
  | "whisper"
  | "yell"
  | "ooc"
  | "think"
  | "hold"
  | "layon"
  | "cut"
  | "block"
  | "unblock"
  | "report";

/** How far a message travels; the radius engine maps this to pixels. */
export type Reach = "self" | "whisper" | "say" | "yell" | "scene";

/**
 * Which native over-avatar bubble a verb pops (Track C, the SayManager bridge).
 * Owner policy (2026-07-13): say + yell pop a `speech` bubble; think pops a
 * (deliberately public) `think` cloud; poses/emit/whisper/ooc stay panel-only —
 * The game has no emote bubble type, so a pose would misread as spoken word.
 */
export type BubbleKind = "speech" | "think" | null;

export interface VerbMeta {
  /** in-character? drives the hard IC/OOC boundary (styling + OOC zones). */
  ic: boolean;
  reach: Reach;
  /** eligible for a native over-avatar bubble once the SayManager bridge lands. */
  bubble: BubbleKind;
  /** a parameterless safety/control verb (no body required). */
  control: boolean;
  /** a client-side moderation command (block/unblock/report); never a message. */
  moderation?: boolean;
  /** short human label for the transcript + accessibility log. */
  label: string;
}

/**
 * The canonical verb table. Everything downstream (panel styling, radius,
 * transcript, a11y labels) reads reach/ic/bubble from HERE — one place to change.
 */
export const VERB_META: Record<Verb, VerbMeta> = {
  say: { ic: true, reach: "say", bubble: "speech", control: false, label: "says" },
  // Poses stay panel-only: the game has no emote bubble, and a speech bubble reading the
  // raw action ("waves") misreads as spoken word (owner decision 2026-07-13).
  pose: { ic: true, reach: "say", bubble: null, control: false, label: "emote" },
  semipose: { ic: true, reach: "say", bubble: null, control: false, label: "emote" },
  emit: { ic: true, reach: "scene", bubble: null, control: false, label: "narration" },
  whisper: { ic: true, reach: "whisper", bubble: null, control: false, label: "whispers" },
  yell: { ic: true, reach: "yell", bubble: "speech", control: false, label: "yells" },
  // OOC travels only as far as SAY: nearby players "overhear" it, never the
  // whole map. A future OOC channel is separate.
  ooc: { ic: false, reach: "say", bubble: null, control: false, label: "OOC" },
  think: { ic: true, reach: "self", bubble: "think", control: false, label: "thinks" },
  // Safety/control verbs reach the whole scene so no one misses them.
  hold: { ic: false, reach: "scene", bubble: null, control: true, label: "HOLD" },
  layon: { ic: false, reach: "scene", bubble: null, control: true, label: "LAY ON" },
  cut: { ic: false, reach: "scene", bubble: null, control: true, label: "CUT" },
  // Moderation commands act on the local client (mute list) or POST a report;
  // they never travel as messages (reach "self", not broadcast).
  block: {
    ic: false,
    reach: "self",
    bubble: null,
    control: false,
    moderation: true,
    label: "block",
  },
  unblock: {
    ic: false,
    reach: "self",
    bubble: null,
    control: false,
    moderation: true,
    label: "unblock",
  },
  report: {
    ic: false,
    reach: "self",
    bubble: null,
    control: false,
    moderation: true,
    label: "report",
  },
};

export interface ParsedMessage {
  verb: Verb;
  ic: boolean;
  reach: Reach;
  bubble: BubbleKind;
  control: boolean;
  /** client-side moderation command (block/unblock/report). */
  moderation: boolean;
  /** content after the verb token, trimmed + clamped; "" for control verbs. */
  body: string;
  /** whisper/block/report target, exactly as typed (resolved to an id later). */
  target?: string;
}

export type ParseResult = { ok: true; msg: ParsedMessage } | { ok: false; error: string };

/** Generous vs the game's 100-char say cap; the render/bubble layer re-clamps per surface. */
export const MAX_BODY = 400;

const clamp = (s: string): string => (s.length > MAX_BODY ? s.slice(0, MAX_BODY) : s);

const build = (verb: Verb, body: string, target?: string): { ok: true; msg: ParsedMessage } => {
  const m = VERB_META[verb];
  return {
    ok: true,
    msg: {
      verb,
      ic: m.ic,
      reach: m.reach,
      bubble: m.bubble,
      control: m.control,
      moderation: m.moderation ?? false,
      body: clamp(body.trim()),
      ...(target !== undefined ? { target } : {}),
    },
  };
};

/** `"Big Bob" rest`; `\"` and `\\` keep those characters in a name. */
function splitQuoted(text: string): { target: string; body: string } | null {
  if (!text.startsWith('"')) return null;
  let target = "";
  for (let index = 1; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === '"') {
      const exactTarget = target.trim();
      return exactTarget ? { target: exactTarget, body: text.slice(index + 1).trim() } : null;
    }
    if (character === "\\") {
      const escaped = text[index + 1];
      if (escaped !== '"' && escaped !== "\\") return null;
      target += escaped;
      index += 1;
      continue;
    }
    target += character;
  }
  return null;
}

/** A name as `splitQuoted` reads it back. */
export const quoted = (name: string): string => `"${name.replace(/["\\]/gu, "\\$&")}"`;

/** `/w bob hi` / `/whisper "Big Bob" hi` → { target, body }. Quoted names allowed. */
function splitWhisper(rest: string): { target: string; body: string } | null {
  const trimmed = rest.trim();
  if (trimmed.startsWith('"')) {
    const split = splitQuoted(trimmed);
    return split?.body ? split : null;
  }
  const sp = trimmed.search(/\s/);
  return sp < 0 ? null : { target: trimmed.slice(0, sp), body: trimmed.slice(sp + 1).trim() };
}

/** `/block Big Bob`: the whole rest is the name, with or without quotes. */
const wholeName = (rest: string): string => splitQuoted(rest.trim())?.target ?? rest.trim();

/**
 * Parse one raw composer line into a tagged message (or a helpful error).
 * Order matters: control verbs, then whisper (needs a target), then the
 * single-char pose prefixes, then slash verbs, then the OOC wrap, then the
 * IC-speech default.
 */
export function parseInput(raw: string): ParseResult {
  const line = raw.replace(/\s+$/, "");
  const trimmed = line.trim();
  if (!trimmed) return { ok: false, error: "Say something first." };

  // ── single-char pose prefixes (MUSH idiom) ──
  if (trimmed.startsWith(";")) {
    const body = trimmed.slice(1).trim();
    return body ? build("semipose", body) : { ok: false, error: "Emote what?" };
  }
  if (trimmed.startsWith(":")) {
    const body = trimmed.slice(1).trim();
    return body ? build("pose", body) : { ok: false, error: "Emote what?" };
  }

  // ── fully-wrapped OOC: ((…)) ──
  if (trimmed.startsWith("((") && trimmed.endsWith("))") && trimmed.length > 4) {
    const body = trimmed.slice(2, -2).trim();
    return body ? build("ooc", body) : { ok: false, error: "OOC what?" };
  }

  // ── slash / @ verbs ──
  if (trimmed.startsWith("/") || trimmed.startsWith("@")) {
    const sp = trimmed.search(/\s/);
    const head = (sp < 0 ? trimmed : trimmed.slice(0, sp)).toLowerCase();
    const rest = sp < 0 ? "" : trimmed.slice(sp + 1);

    switch (head) {
      case "/me":
      case "/pose":
        return rest.trim() ? build("pose", rest) : { ok: false, error: "Emote what?" };
      case "@emit":
      case "/emit":
        return rest.trim() ? build("emit", rest) : { ok: false, error: "Narrate what?" };
      case "/yell":
      case "/shout":
        return rest.trim() ? build("yell", rest) : { ok: false, error: "Yell what?" };
      case "/ooc":
        return rest.trim() ? build("ooc", rest) : { ok: false, error: "OOC what?" };
      case "/think":
      case "/aside":
        return rest.trim() ? build("think", rest) : { ok: false, error: "Think what?" };
      case "/say":
        return rest.trim() ? build("say", rest) : { ok: false, error: "Say what?" };
      case "/w":
      case "/whisper":
      case "/tell": {
        const w = splitWhisper(rest);
        return w
          ? build("whisper", w.body, w.target)
          : { ok: false, error: "Whisper whom, and what? Try /w Name message." };
      }
      case "/block":
      case "/ignore": {
        const who = wholeName(rest);
        return who ? build("block", "", who) : { ok: false, error: "Block whom? Try /block Name." };
      }
      case "/unblock": {
        const who = wholeName(rest);
        return who
          ? build("unblock", "", who)
          : { ok: false, error: "Unblock whom? Try /unblock Name." };
      }
      case "/report": {
        const report = splitQuoted(rest.trim());
        if (!report) {
          return {
            ok: false,
            error: 'Put the full name in quotes. Try /report "Name" reason.',
          };
        }
        if (!report.body) {
          return {
            ok: false,
            error: 'Tell staff what happened. Try /report "Name" reason.',
          };
        }
        return build("report", report.body, report.target);
      }
      case "/hold":
        return build("hold", "");
      case "/layon":
      case "/game":
        return build("layon", "");
      case "/cut":
      case "/x":
        return build("cut", "");
      default:
        return {
          ok: false,
          error: `Unknown command "${head}". Plain text is spoken in-character; try /me, /w, /ooc, /yell, /hold.`,
        };
    }
  }

  // ── default: a plain line is IN-CHARACTER speech ──
  return build("say", trimmed);
}

/** "a Skill", "an Insight": for names that a game gives us. */
export const withA = (name: string): string => `${/^[aeiou]/iu.test(name) ? "an" : "a"} ${name}`;
