/** Nobody minds waiting this long. */
const SHORT_MS = 10_000;

/** How long work takes at `pace` times the speed of the books: more than once only on the demo. */
export const lastingAt = (ms: number, pace: number): number =>
  Math.max(Math.min(ms, SHORT_MS), ms / pace);
