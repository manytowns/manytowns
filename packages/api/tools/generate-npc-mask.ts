/**
 * Draws the "Play an NPC" action-bar button, src/assets/npc/mask.png. Our own drawing.
 *
 *   pnpm exec tsx tools/generate-npc-mask.ts    (from packages/api)
 */
import { mkdirSync } from "node:fs";
import sharp from "sharp";

const MASK = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24">
  <path fill="none" stroke="#d99a3d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
    d="M4 5c5 2 11 2 16 0v7c0 5-4 8-8 9-4-1-8-4-8-9zM8 11h2.500M13.500 11H16M9 15.500c2 1.500 4 1.500 6 0"/></svg>`;

mkdirSync("src/assets/npc", { recursive: true });
await sharp(Buffer.from(MASK)).png().toFile("src/assets/npc/mask.png");
