import type { TownNews } from "./runtime-repository.js";

/**
 * An NPC's lines while a game has it calling the news. Its routine still says where it
 * walks and when it speaks; at each of those moments this picks what is said, going
 * back and forth between the news and its usual lines.
 */
export function callTheNews(
  read: () => Promise<TownNews | null>,
  onError: (error: unknown) => void,
): (own: string) => Promise<string | null> {
  let newest: string | undefined;
  let newsSaid = 0;
  let usualSaid = 0;
  let wasNews = false;

  return async (own) => {
    let calls: TownNews | null;
    try {
      calls = await read();
    } catch (error) {
      // Not knowing the news is no reason to fall silent.
      onError(error);
      return own;
    }
    if (!calls) return own;
    const { news, usual } = calls;
    // Something new came in: that goes first.
    if (news[0] !== newest) {
      newest = news[0];
      newsSaid = 0;
      wasNews = false;
    }
    wasNews = news.length > 0 && (!wasNews || usual.length === 0);
    if (wasNews) return news[newsSaid++ % news.length]!;
    return usual.length > 0 ? usual[usualSaid++ % usual.length]! : null;
  };
}
