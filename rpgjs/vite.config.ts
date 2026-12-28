import { rpgjs } from "@rpgjs/vite";
import { defineConfig } from "vite";
import server from "./src/server/game";

export default defineConfig({
  plugins: [
    ...rpgjs({
      server,
      entryPoints: {
        rpg: "./src/client/main.ts",
        mmorpg: {
          client: "./src/client/main.ts",
          server: "./src/server/game.ts",
          adapters: { node: "./src/entries/node.ts" },
        },
      },
    } as any),
  ],
});
