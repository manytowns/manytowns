/** Local presentation fixture: no identity, database, uploads or activation. */
import Fastify from "fastify";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../src/config.ts";
import { registerArtIntakeRoutes } from "../src/routes/manager/art-intake-routes.ts";
import { ART_BODY, ART_CSS } from "../src/routes/player-art-page.ts";
import { gameScreenHtml } from "../src/routes/game-screen.ts";

const app = Fastify();
const theme = fileURLToPath(new URL("../../theme/manytowns", import.meta.url));
const config = {
  brandName: "Manytowns preview",
  appExternalUrl: "http://localhost",
  playUrl: "http://localhost",
} as ApiConfig;
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/chat/rp-art.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  write: false,
});

app.addHook("onRequest", async (request, reply) => {
  reply.header("cache-control", "no-store");
  if (request.method !== "GET" && request.method !== "HEAD") {
    return reply.code(403).send({
      message: "This is a presentation preview. Sending and review actions are disabled.",
    });
  }
});
app.addHook("onSend", async (_request, reply, payload) => {
  if (
    String(reply.getHeader("content-type")).includes("text/html") &&
    typeof payload === "string"
  ) {
    return payload.replace(/<h1>/u, '<h1><span style="font:inherit">Preview · </span>');
  }
  return payload;
});
app.get("/", async (_request, reply) => reply.redirect("/manager/assets/add"));
app.get("/chat/mod/rp-art.js", async (_request, reply) =>
  reply.type("application/javascript").send(bundle.outputFiles[0]!.text),
);
app.get("/before/prop", async (_request, reply) =>
  reply.type("text/html").send(
    gameScreenHtml(config.playUrl, {
      title: "Existing individual uploader",
      module: "rp-art",
      css: ART_CSS,
      body: ART_BODY,
      isOutside: true,
    }),
  ),
);
app.get("/chat/art.json", async () => ({ staff: true, you: "A maker", figure: null, art: [] }));
app.get<{ Params: { "*": string } }>("/theme/*", async (request, reply) => {
  const path = resolve(theme, request.params["*"]);
  if (!path.startsWith(theme + sep)) return reply.code(404).send();
  try {
    const types: Record<string, string> = {
      ".png": "image/png",
      ".webp": "image/webp",
      ".woff2": "font/woff2",
    };
    return reply
      .type(types[extname(path)] ?? "application/octet-stream")
      .send(await readFile(path));
  } catch {
    return reply.code(404).send();
  }
});
await app.register(
  async (scope) => {
    // Fixtures use the existing response shape; they make no authority or identity claim.
    scope.get("/assets/add/prop.json", async () => ({
      staff: true,
      you: "A maker",
      figure: null,
      art: [],
    }));
    const presentation = Fastify();
    registerArtIntakeRoutes(presentation, config, {} as Db);
    await presentation.ready();
    for (const path of ["/assets/add", "/assets/add/prop", "/assets/add/pack"]) {
      scope.get(path, async (_request, reply) => {
        const response = await presentation.inject(path);
        for (const name of ["content-type", "content-security-policy"])
          if (response.headers[name]) reply.header(name, response.headers[name]);
        return reply.code(response.statusCode).send(response.body);
      });
    }
    scope.addHook("onClose", async () => presentation.close());
  },
  { prefix: "/manager" },
);
await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? "0") });
console.log(JSON.stringify({ preview: app.server.address(), fixture: true, writes: false }));
