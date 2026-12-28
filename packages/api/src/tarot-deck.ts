/** The deck of the game's look (packages/theme), with the address of each picture. */
import type { TarotCard, TarotDeck } from "../../theme/src/index.ts";
import { theme, THEME_URL } from "./theme.ts";

const urlOf = (file: string): string => `${THEME_URL}/${file}`;

export const DECK: TarotDeck = {
  ...theme.tarot,
  ...(theme.tarot.back ? { back: urlOf(theme.tarot.back) } : {}),
  cards: theme.tarot.cards.map((card) =>
    card.picture ? { ...card, picture: urlOf(card.picture) } : card,
  ),
};

const BY_ID = new Map(DECK.cards.map((card) => [card.id, card]));

/** A card by its id. A deck can change while a reading lies on the table. */
export const tarotCard = (id: string): TarotCard => BY_ID.get(id) ?? { id, name: id };
export const isTarotCard = (id: unknown): id is string => typeof id === "string" && BY_ID.has(id);
