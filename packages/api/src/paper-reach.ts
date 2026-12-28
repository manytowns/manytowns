/**
 * Whether somebody can put their hand on a spot. Only the game knows where people stand and
 * where the walls are (rpgjs/src/server/reach.ts), so without its answer nothing moves.
 */
import type { ApiConfig } from "./config.ts";
import { PaperError } from "./papers.ts";

const DEADLINE_MS = 5_000;

export type Reached = "ok" | "far" | "wall";
export type Reach = (
  roomUrl: string,
  /** What the game may know them by. */
  who: (string | null | undefined)[],
  at: { x: number; y: number },
) => Promise<Reached>;

export function createReach(
  config: Pick<ApiConfig, "gameAdmin" | "adminApiToken">,
  fetchImpl: typeof fetch = (...asked) => fetch(...asked),
): Reach {
  return async (roomUrl, who, at) => {
    try {
      const answer = await fetchImpl(new URL("/reach", config.gameAdmin?.httpUrl), {
        method: "POST",
        headers: { Authorization: config.adminApiToken, "Content-Type": "application/json" },
        body: JSON.stringify({ room: roomUrl, who: who.filter(Boolean), at }),
        signal: AbortSignal.timeout(DEADLINE_MS),
      });
      if (!answer.ok) throw new Error(`the game answered ${answer.status}`);
      const { reach } = (await answer.json()) as { reach?: Reached };
      if (reach === "ok" || reach === "far" || reach === "wall") return reach;
      throw new Error("the game answered something else");
    } catch (error) {
      throw new PaperError("The game isn't answering. Try again.", { cause: error });
    }
  };
}
