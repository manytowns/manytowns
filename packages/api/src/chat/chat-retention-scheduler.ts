/**
 * Chat retention sweep (PR-IC-3 follow-through). The panel promises players
 * that chat is kept for 30 days — a promise nothing enforced
 * until this scheduler ran the sweep. Without it the escrow grows forever and
 * the disclosure is false, so the two must ship together.
 *
 * Mirrors the Matrix notice scheduler: one in-process interval, unref'd so it
 * never holds the process open, guarded against overlapping runs, and
 * best-effort — a failed sweep is logged and retried next tick rather than
 * taking the api down.
 */
import type { FastifyInstance } from "fastify";

/** Hourly: the window is 30 days, so sweep precision costs nothing. */
export const CHAT_SWEEP_INTERVAL_MS = 60 * 60_000;

export function registerChatRetentionScheduler(
  app: FastifyInstance,
  /** What to sweep, each saying how many rows went. */
  sweeps: Record<string, () => Promise<number>>,
): void {
  let timer: NodeJS.Timeout | null = null;
  let initialRun: NodeJS.Immediate | null = null;
  let runActive = false;

  const run = async (): Promise<void> => {
    if (runActive) return;
    runActive = true;
    for (const [what, sweep] of Object.entries(sweeps)) {
      try {
        const deleted = await sweep();
        // Count only, never identities. Nobody reads these rows, and that
        // includes the operator watching the logs.
        if (deleted > 0) app.log.info({ deleted }, `retention sweep removed expired ${what}`);
      } catch (err) {
        app.log.warn({ err }, `retention sweep of ${what} failed; retrying next interval`);
      }
    }
    runActive = false;
  };

  app.addHook("onReady", () => {
    initialRun = setImmediate(() => {
      initialRun = null;
      void run();
    });
    initialRun.unref();
    timer = setInterval(() => void run(), CHAT_SWEEP_INTERVAL_MS);
    timer.unref();
  });

  app.addHook("onClose", () => {
    if (initialRun) clearImmediate(initialRun);
    if (timer) clearInterval(timer);
    initialRun = null;
    timer = null;
  });
}
