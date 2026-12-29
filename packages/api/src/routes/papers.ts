/**
 * Letters, handouts and the Post Office: the screens, their art, and what they ask.
 *
 * Like the rest of /chat, each path is listed in the forward-auth skip_path_regex, and every
 * data route takes only the room token, which carries the room the server saw the player enter.
 * The room's script puts papers down and hands them over, so those answer its origin too.
 */
import { readdirSync, readFileSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../config.ts";
import { Refusal } from "../game/town.ts";
import { PaperError, type Papers, type PaperSession } from "../papers.ts";
import { ConductReportError } from "../reports/conduct-service.ts";
import { theme } from "../theme.ts";
import { gameScreenHtml } from "./game-screen.ts";
import { answerPreflight, forScript } from "./map-script.ts";
import { bagTabs } from "./bag-tabs.ts";
import { PAPERS_CSS, papersBody } from "./papers-page.ts";

interface Session extends PaperSession {
  player: PaperSession["player"] & { authentikSub: string };
}

/** Ten pages as pictures, with room to spare. */
const HANDOUT_BYTES = 24 * 1024 * 1024;
/** What draws a PDF in the Guide's browser: the reader, its fonts and its decoders. */
const PDF = new URL("../", import.meta.resolve("pdfjs-dist/legacy/build/pdf.min.mjs"));
const PDF_FILES = [
  ["build/", /^pdf(?:\.worker)?\.min\.mjs$/u, "text/javascript"],
  ["../standard_fonts/", /\.(?:pfb|ttf)$/u, "application/octet-stream"],
  ["../wasm/", /^(?:jbig2|openjpeg|qcms_bg)\.wasm$/u, "application/wasm"],
  // Whoever is sent a font or a decoder has to be able to read its license.
  ["../", /^LICENSE$/u, "text/plain"],
  ["../standard_fonts/", /^LICENSE_/u, "text/plain"],
  ["../wasm/", /^LICENSE_(?:PDFJS_)?(?:JBIG2|OPENJPEG|QCMS)$/u, "text/plain"],
] as const;

const ASSETS = new URL("../assets/papers/", import.meta.url);

export function registerPaperRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<Session | null>;
    papers: Papers;
    /** Staff hear of so many reports from one player in an hour. */
    mayReport: (session: Session) => Promise<boolean>;
  },
): void {
  const { papers } = deps;
  const page = (title: string, module: string, tabs: string) =>
    gameScreenHtml(config.playUrl, {
      title,
      module,
      css: PAPERS_CSS,
      body: papersBody(title, tabs),
    });
  for (const [path, html] of [
    ["/chat/papers", page("Papers", "rp-papers", bagTabs("papers"))],
    ["/chat/papers/desk", page("Handouts and mail", "rp-papers-desk", "")],
  ] as const) {
    app.get(path, async (_request, reply) =>
      reply.type("text/html").header("cache-control", "no-store").send(html),
    );
  }
  for (const [folder, end, type] of [
    ["", ".png", "image/png"],
    ["fonts/", ".woff2", "font/woff2"],
  ] as const) {
    for (const name of readdirSync(new URL(folder, ASSETS)).filter((one) => one.endsWith(end))) {
      const own = theme.file(theme.letters.pictures[name.slice(0, -end.length)] ?? "");
      if (own && end === ".png") {
        const file = readFileSync(own.path);
        app.get(`/chat/papers/${name}`, async (_request, reply) =>
          reply.type(own.type).header("cache-control", "public, max-age=3600").send(file),
        );
        continue;
      }
      const file = readFileSync(new URL(folder + name, ASSETS));
      app.get(`/chat/papers/${name}`, async (_request, reply) =>
        reply.type(type).header("cache-control", "public, max-age=3600").send(file),
      );
    }
  }

  for (const [folder, wanted, type] of PDF_FILES) {
    for (const name of readdirSync(new URL(folder, PDF)).filter((one) => wanted.test(one))) {
      app.get(`/chat/papers/pdf/${name}`, (_request, reply) =>
        reply
          .type(type)
          .header("cache-control", "public, max-age=3600")
          .send(readFileSync(new URL(folder + name, PDF))),
      );
    }
  }

  /** Ask as the player in this room. A refusal is sent in words they can read. */
  async function answer(
    request: FastifyRequest,
    reply: FastifyReply,
    ask: (session: Session) => Promise<object>,
  ) {
    forScript(request, reply);
    const session = await deps.resolveSession(request);
    if (!session) return reply.code(401).send({ error: "unauthenticated" });
    try {
      return await reply.send(await ask(session));
    } catch (error) {
      if (!(error instanceof Refusal) && !(error instanceof ConductReportError)) throw error;
      if (error.cause) request.log.warn({ err: error.cause }, "paper not moved");
      return reply.code(400).send({ message: error.message });
    }
  }

  app.get<{ Querystring: Record<string, unknown> }>("/chat/papers.json", (request, reply) =>
    answer(request, reply, (session) => papers.list(session, request.query)),
  );
  app.get<{ Querystring: { paper?: string; peek?: string } }>(
    "/chat/papers/one.json",
    (request, reply) =>
      answer(request, reply, (session) =>
        papers.read(session, request.query.paper, request.query.peek !== undefined),
      ),
  );
  app.get("/chat/papers/post.json", (request, reply) => answer(request, reply, papers.post));
  app.get("/chat/papers/desk.json", (request, reply) =>
    answer(request, reply, async (session) => {
      if (session.player.isStaff || session.player.isGm) return papers.desk(session);
      throw new PaperError("Only Guides and staff can open this.");
    }),
  );

  app.get<{ Querystring: { paper?: string; page?: string } }>(
    "/chat/papers/page",
    async (request, reply) => {
      const session = await deps.resolveSession(request);
      if (!session) return reply.code(401).send({ error: "unauthenticated" });
      try {
        const { paper, page } = request.query;
        const picture = await papers.picture(session, paper, Number(page ?? Number.NaN));
        return await reply
          .type("image/webp")
          .header("cache-control", "no-store")
          .header("x-content-type-options", "nosniff")
          .send(picture);
      } catch (error) {
        if (!(error instanceof PaperError)) throw error;
        return reply.code(404).send({ message: error.message });
      }
    },
  );

  const runsGames = (session: Session | null) =>
    session !== null && (session.player.isStaff || session.player.isGm);
  app.post<{ Body: Record<string, unknown> | null }>(
    "/chat/papers/handout",
    {
      bodyLimit: HANDOUT_BYTES,
      // Before the pictures are read, which only a Guide may send.
      onRequest: async (request, reply) => {
        if (runsGames(await deps.resolveSession(request))) return;
        return reply.code(403).send({ message: "Only Guides and staff can make handouts." });
      },
    },
    (request, reply) =>
      answer(request, reply, (session) => papers.act(session, { ...request.body, do: "handout" })),
  );

  answerPreflight(app, ["/chat/papers.json", "/chat/papers/act"]);
  app.post<{ Body: Record<string, unknown> | null }>(
    "/chat/papers/act",
    { bodyLimit: 32 * 1024 },
    (request, reply) =>
      answer(request, reply, async (session) => {
        const asked = request.body ?? {};
        if (asked.do === "report" && !(await deps.mayReport(session))) {
          throw new PaperError("You have sent a lot of reports. Try again in an hour.");
        }
        const change = await papers.act(session, asked);
        request.log.info(
          { playerId: session.player.id, act: asked.do, paper: asked.paper },
          "paper moved",
        );
        return change;
      }),
  );
}
