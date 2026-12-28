/** What the changes to a running game share: their refusals, and reading a typed line. */

/** Something staff can put right themselves; the message is shown to them. */
export class RunError extends Error {}

export type Body = Record<string, unknown>;

/** The longest line the town hears about one module. */
export const OUTCOME_MAX = 280;

/** A trimmed line of text, no longer than the box it was typed in. */
export function line(body: Body, key: string, max: number): string {
  const value = body[key];
  if (typeof value !== "string") return "";
  const trimmed = value.replace(/\s+/gu, " ").trim();
  if (trimmed.length > max) throw new RunError(`Keep it to ${max} characters.`);
  return trimmed;
}
