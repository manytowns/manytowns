/** Gives the tables the pictures and names of the game's look, on the server's side. */
import { setTableLook, type TableLook } from "./chat/rp-table-look.ts";
import { theme, THEME_URL } from "./theme.ts";

function served(pictures: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(pictures).map(([name, file]) => [name, `${THEME_URL}/${file}`]),
  );
}

export const TABLE_LOOK: TableLook = {
  ...theme.table,
  pictures: served(theme.table.pictures),
  decks: Object.fromEntries(
    Object.entries(theme.table.decks).map(([id, deck]) => [
      id,
      { ...deck, pictures: served(deck.pictures) },
    ]),
  ),
};
setTableLook(TABLE_LOOK);
