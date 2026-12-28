import type { Express } from "express";
import type { Theme } from "../../../packages/theme/src/index";

/** What the game looks like: its colors at /theme/map.css, its fonts and pictures beside it. */
export function addTheme(app: Express, theme: Theme): void {
  const css = theme.css("map", "/theme");
  // Asked for again each time, so that nobody has last week's colors around this week's page.
  app.get("/theme/map.css", (_request, reply) =>
    reply.set("cache-control", "no-cache").type("css").send(css),
  );
  app.get(/^\/theme\/(.+)$/u, (request, reply) => {
    const file = theme.file(request.params[0]!);
    if (!file) return reply.sendStatus(404);
    const isStyle = file.type === "text/css";
    reply.type(file.type).set("cache-control", isStyle ? "no-cache" : "public, max-age=3600");
    reply.sendFile(file.path, { dotfiles: "allow" });
  });
}
