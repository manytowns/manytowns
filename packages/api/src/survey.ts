/**
 * What the forms that ask how it was have in common: the demo's survey (demo/demo-survey.ts)
 * and the form after a game (game-feedback.ts). Answers are kept in words, so that they still
 * say the same after a question changes.
 */

export type Question = { id: string; text: string; hint?: string } & (
  | { kind: "one"; options: readonly string[] }
  | { kind: "two"; options: readonly string[] }
  | { kind: "rows"; options: readonly string[]; rows: Readonly<Record<string, string>> }
  | { kind: "text" }
);

/** By the question's id: the words picked or written, or the pick for each row. */
export type Said = Record<string, string | string[] | Record<string, string>>;

export const LONGEST_ANSWER = 1500;

/** What people mostly come to an online game for. */
export const DRAWS = [
  "Fights",
  "Talking in character",
  "Plot and mysteries",
  "Crafting and trade",
  "Healing and helping",
  "Hanging out with people",
] as const;

export const wordsIn = (value: unknown, longest: number): string =>
  typeof value === "string" ? value.replace(/\r\n?/gu, "\n").trim().slice(0, longest) : "";

/** What the form says to these questions. Picks come as their place in the list. */
export function readSaid(questions: readonly Question[], form: URLSearchParams): Said {
  const pick = (options: readonly string[], value: string | null) =>
    value !== null && /^\d$/u.test(value) ? options[Number(value)] : undefined;
  const said: Said = {};
  for (const question of questions) {
    const { id } = question;
    if (question.kind === "text") {
      const words = wordsIn(form.get(id), LONGEST_ANSWER);
      if (words) said[id] = words;
    } else if (question.kind === "one") {
      const one = pick(question.options, form.get(id));
      if (one) said[id] = one;
    } else if (question.kind === "two") {
      const some = question.options.filter((_, index) => form.getAll(id).includes(`${index}`));
      if (some.length > 0) said[id] = some.slice(0, 2);
    } else {
      const rows = Object.keys(question.rows).flatMap((row) => {
        const one = pick(question.options, form.get(`${id}.${row}`));
        return one ? [[row, one] as const] : [];
      });
      if (rows.length > 0) said[id] = Object.fromEntries(rows);
    }
  }
  return said;
}
