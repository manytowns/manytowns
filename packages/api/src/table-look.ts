/** Gives the tables the pictures and names of the game's look, on the server's side. */
import { setTableLook, type TableLook } from "./chat/rp-table-look.ts";
import { theme, THEME_URL } from "./theme.ts";

export const TABLE_LOOK: TableLook = {
  ...theme.table,
  pictures: Object.fromEntries(
    Object.entries(theme.table.pictures).map(([name, file]) => [name, `${THEME_URL}/${file}`]),
  ),
};
setTableLook(TABLE_LOOK);
