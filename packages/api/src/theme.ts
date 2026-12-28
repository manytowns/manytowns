import { fileURLToPath } from "node:url";
import { readTheme } from "../../theme/src/index.ts";

/** Where the browser finds the fonts and pictures of the look (routes/viewer.ts). */
export const THEME_URL = "/assets/theme";

/** What this game looks like: the folder in THEME_DIR over Manytowns' own look (packages/theme). */
export const theme = readTheme(
  fileURLToPath(new URL("../../theme/manytowns", import.meta.url)),
  process.env.THEME_DIR || undefined,
);
