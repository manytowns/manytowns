/** What the form after a game, and staff's view of the answers, are told. Types only. */
import type { Question } from "../survey.ts";

export type FeedbackView =
  | { state: "ask"; game: string; questions: Question[] }
  | { state: "done"; game: string }
  /** `staff`: they read the answers, and don't fill it in. */
  | { state: "staff" | "nothing" };

export interface Quote {
  text: string;
  /** The player's name, when they wanted it said. */
  by: string | null;
}

/** The answers to one question: how many picked what, or what they wrote. */
export type FeedbackPart = { id: string; title: string } & (
  | { options: readonly string[]; rows: Array<{ id: string; name: string; counts: number[] }> }
  | { quotes: Quote[] }
);

export interface GameFeedback {
  answered: number;
  parts: FeedbackPart[];
  /** The page to send players to. The demo has none. */
  link: string | null;
}
