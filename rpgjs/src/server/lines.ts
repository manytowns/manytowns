/** The lines to players' browsers, and how one that broke without our noticing comes to its end. */
import type { WebSocket } from "ws";
import { useTicket } from "./visits.ts";

const ASK_MS = 10_000;
/**
 * A browser answers by itself, also in a tab behind another. So many questions in a row without a
 * word may be a slow line or a phone that slept for a moment. One more, and nobody is there.
 */
const MOST_UNANSWERED = 3;

export function playerLines(askMs = ASK_MS) {
  const lines = new Map<string, Set<WebSocket>>();
  return {
    /** From the start of a line, before they stand in the room. */
    take(line: WebSocket, ticket: unknown): void {
      const id = useTicket(ticket)?.id;
      if (id) lines.set(id, (lines.get(id) ?? new Set()).add(line));
      let unanswered = 0;
      const heard = () => (unanswered = 0);
      line.on("pong", heard);
      line.on("message", heard);
      // Questions are counted, not time: when we were too busy to listen, that isn't their silence.
      const asking = setInterval(() => {
        // Closing it politely would wait for an answer too.
        if (unanswered >= MOST_UNANSWERED) return line.terminate();
        unanswered++;
        line.ping();
      }, askMs);
      line.on("close", () => {
        clearInterval(asking);
        const mine = id && lines.get(id);
        if (mine && mine.delete(line) && !mine.size) lines.delete(id);
      });
    },
    /**
     * A page loaded again and names the ticket it had before: its figure goes at once. Only for the
     * same person, and only that tab of theirs.
     */
    endLeft(ticket: unknown, who: string): void {
      const visit = useTicket(ticket);
      if (visit?.who !== who) return;
      for (const line of lines.get(visit.id) ?? []) line.terminate();
    },
  };
}
