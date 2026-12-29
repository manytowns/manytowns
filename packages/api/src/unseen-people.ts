/**
 * Who a game hides from whom (game/figures.ts), for every list of who is in a room. Kept here once,
 * as worn-looks.ts keeps disguises, so that no list has to be handed the game server.
 */
export type UnseenBy = (roomUrl: string, playerId: string) => Promise<ReadonlySet<string>>;

let ask: UnseenBy = async () => new Set();
let warn = (_error: unknown, _message: string): void => {};

/** Called as the server starts, before anybody is let in. */
export function setUnseenBy(how: UnseenBy, warnWith: typeof warn): void {
  ask = how;
  warn = warnWith;
}

/**
 * The players in the room this one can't see. The game server keeps it in its memory: when that
 * doesn't answer there is no room for anybody to be in, and nobody is left out.
 */
export async function unseenBy(roomUrl: string, playerId: string): Promise<ReadonlySet<string>> {
  try {
    return await ask(roomUrl, playerId);
  } catch (error) {
    warn(error, "could not ask who is hidden");
    return new Set();
  }
}
