/**
 * The roleplay render model — turns a tagged message into a display record the
 * panel builds into DOM. Pure (no DOM), so the IC/OOC + accessibility contract is
 * unit-tested and cannot drift between the live panel and the transcript.
 *
 * Two hard requirements:
 *  - IC/OOC and verb are marked by a LABEL + shape, never colour alone (WCAG 1.4.1
 *    + a hard OOC boundary demand the same primitive). Every record carries an
 *    explicit `ariaLabel` and a verb `cssClass`; colour is decoration on top.
 *  - The panel inserts text via `textContent` from `segments` — never innerHTML —
 *    so a message body can never inject markup.
 */

import type { Verb } from "./rp-grammar.ts";
import type { RpPersona } from "./rp-events.ts";

export type SegmentStyle = "quote" | "italic" | "plain" | "strong";

export type RenderSegment =
  | { t: "name"; text: string }
  | { t: "meta"; text: string }
  | { t: "body"; text: string; style: SegmentStyle };

export interface RenderRecord {
  /** verb + IC/OOC class hook, e.g. "rp-msg rp-pose rp-ic". */
  cssClass: string;
  /** full screen-reader line (role="log" reads this), independent of colour. */
  ariaLabel: string;
  /** ordered visible pieces; the panel appends each as a textContent span. */
  segments: RenderSegment[];
}

export interface RenderInput {
  verb: Verb;
  body: string;
  persona: RpPersona;
  /** whisper target display name (for the full line and the bystander notice). */
  target?: string;
  /** render the bystander "whispers to X" notice instead of the private content. */
  asNotice?: boolean;
  /** true when the local player authored this (panel may style self differently). */
  self?: boolean;
}

const name = (p: RpPersona): RenderSegment => ({
  t: "name",
  text: p.name,
});

/** Build the verb+IC/OOC class list. */
function classFor(verb: Verb, ic: boolean, self: boolean): string {
  return ["rp-msg", `rp-${verb}`, ic ? "rp-ic" : "rp-ooc", self ? "rp-self" : ""]
    .filter(Boolean)
    .join(" ");
}

/**
 * Render a message. The `ic` flag is taken from the verb (the caller passes a verb
 * whose IC-ness the grammar already fixed); this function only shapes the display.
 */
export function renderMessage(input: RenderInput, ic: boolean): RenderRecord {
  const { verb, body, persona, target, asNotice, self = false } = input;
  const cssClass = classFor(verb, ic, self);
  const who = persona.name;

  switch (verb) {
    case "say":
      return {
        cssClass,
        ariaLabel: `${who} says: ${body}`,
        segments: [
          name(persona),
          { t: "meta", text: " says, " },
          { t: "body", text: body, style: "quote" },
        ],
      };
    case "yell":
      return {
        cssClass,
        ariaLabel: `${who} yells: ${body}`,
        segments: [
          name(persona),
          { t: "meta", text: " yells, " },
          { t: "body", text: body, style: "strong" },
        ],
      };
    case "pose":
      // "Marrow draws her blade" — name then a space then the action.
      return {
        cssClass,
        ariaLabel: `${who} ${body}`,
        segments: [name(persona), { t: "body", text: ` ${body}`, style: "italic" }],
      };
    case "semipose":
      // "Marrow's eyes narrow" — name immediately joined, no space.
      return {
        cssClass,
        ariaLabel: `${who}${body}`,
        segments: [name(persona), { t: "body", text: body, style: "italic" }],
      };
    case "emit":
      // GM narration stays unattributed, but its authority is explicit for players.
      return {
        cssClass,
        ariaLabel: `Narration (GM): ${body}`,
        segments: [
          { t: "meta", text: "Narration (GM): " },
          { t: "body", text: body, style: "italic" },
        ],
      };
    case "think":
      return {
        cssClass,
        ariaLabel: `${who} thinks: ${body}`,
        segments: [
          name(persona),
          { t: "meta", text: " thinks, " },
          { t: "body", text: body, style: "italic" },
        ],
      };
    case "ooc":
      return {
        cssClass,
        ariaLabel: `Out of character, ${who}: ${body}`,
        segments: [
          { t: "meta", text: "[OOC] " },
          name(persona),
          { t: "meta", text: ": " },
          { t: "body", text: body, style: "plain" },
        ],
      };
    case "whisper": {
      if (asNotice) {
        const to = target ?? "someone";
        return {
          cssClass,
          ariaLabel: `${who} whispers to ${to}`,
          segments: [name(persona), { t: "meta", text: ` whispers to ${to}` }],
        };
      }
      // Only the two of them ever read the words, so whoever didn't write it is "you".
      const to = self ? (target ?? "somebody") : "you";
      return {
        cssClass,
        ariaLabel: `${who} whispers to ${to}: ${body}`,
        segments: [
          name(persona),
          { t: "meta", text: ` whispers to ${to}, ` },
          { t: "body", text: body, style: "quote" },
        ],
      };
    }
    default:
      // control verbs (hold/layon/cut) are UI banners, not rendered messages
      return {
        cssClass,
        ariaLabel: `${who}: ${body}`,
        segments: [
          name(persona),
          { t: "meta", text: ": " },
          { t: "body", text: body, style: "plain" },
        ],
      };
  }
}
