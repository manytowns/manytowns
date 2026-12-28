import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import {
  isStaff,
  liftSilence,
  MAX_OOC_BODY,
  OocRefusal,
  silencePlayer,
  type OocChat,
  type Visitor as OocVisitor,
} from "../chat/ooc-chat.ts";
import { mute } from "../chat/mutes.ts";
import { silenceFor } from "../chat/rp-ooc-view.ts";
import { privateThreadKey } from "../chat/whisper-escrow.ts";
import {
  ConductReportError,
  SYSTEM_ACTOR_CONDUCT_REPORT_ERROR,
  type ConductReportService,
} from "../reports/conduct-service.ts";
import type { ReportRateLimitService } from "../reports/report-rate-limit.ts";
import { ROOM_TOKEN_HEADER } from "./map-script.ts";

type Visitor = OocVisitor & { player: { authentikSub: string } };
type Body = Record<string, unknown> | null;

const text = (body: Body, key: string): string => {
  const value = body?.[key];
  return typeof value === "string" ? value.trim() : "";
};

/**
 * The out-of-character half of the chat panel. Everything a panel may not do comes
 * back with a `message` to show as it stands.
 */
export function registerOocChatRoutes(
  app: FastifyInstance,
  db: Db,
  {
    resolveVisitor,
    isBanned,
    chat,
    rateLimits,
    conductReports,
  }: {
    /** Who asks, and from which room and town. */
    resolveVisitor: (request: FastifyRequest) => Promise<Visitor | null>;
    isBanned: (playerId: string) => Promise<boolean>;
    chat: OocChat;
    rateLimits: ReportRateLimitService;
    conductReports: ConductReportService;
  },
): void {
  const send = (reply: FastifyReply, code: number, payload: unknown) =>
    reply
      .header("cache-control", "private, no-store")
      .header("vary", ROOM_TOKEN_HEADER)
      .code(code)
      .send(payload);
  const refuse = (reply: FastifyReply, code: number, message: string) =>
    send(reply, code, { message });

  /** Answer as this player, or say why not. */
  const answer =
    (
      what: (visitor: Visitor, request: FastifyRequest, body: Body) => Promise<unknown>,
      limit?: "ooc" | "conduct",
    ) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const visitor = await resolveVisitor(request);
      if (!visitor) return refuse(reply, 401, "Sign in again to keep talking.");
      const { player } = visitor;
      try {
        if (await isBanned(player.id)) return refuse(reply, 403, "You are banned from the game.");
        if (limit) {
          const allowance = await rateLimits.consume(limit, player.authentikSub);
          if (!allowance.allowed) {
            const wait = Math.max(1, Math.ceil(allowance.retryAfterSeconds));
            reply.header("retry-after", String(wait));
            return refuse(
              reply,
              429,
              limit === "ooc"
                ? `Slow down a little. Try again in ${wait} second${wait === 1 ? "" : "s"}.`
                : "You have sent several reports. Try again later, or talk to staff.",
            );
          }
        }
        return send(
          reply,
          200,
          (await what(visitor, request, (request.body as Body | undefined) ?? null)) ?? {},
        );
      } catch (error) {
        if (error instanceof OocRefusal) return refuse(reply, error.status, error.message);
        request.log.error({ err: error }, "out-of-character chat failed");
        return refuse(reply, 503, "The chat is not answering. Nothing was sent.");
      }
    };

  const staffOnly = ({ player }: Visitor) => {
    if (!isStaff(player)) throw new OocRefusal(403, "Only staff can do that.");
  };
  const words = (body: Body) => {
    const said = text(body, "body").slice(0, MAX_OOC_BODY);
    if (!said) throw new OocRefusal(400, "Write something first.");
    return said;
  };
  const lineId = (body: Body) => {
    const id = body?.line;
    if (!Number.isSafeInteger(id)) throw new OocRefusal(400, "Pick a message first.");
    return id as number;
  };

  const limits = { bodyLimit: 16 * 1024 };

  app.get<{ Querystring: { rev?: string } }>(
    "/chat/ooc/now",
    answer(async (visitor, request) => {
      const { rev } = request.query as { rev?: string };
      return (await chat.now(visitor, rev)) ?? { rev };
    }),
  );

  app.get(
    "/chat/ooc/people",
    answer(async (visitor) => ({ people: await chat.people(visitor) })),
  );

  app.post(
    "/chat/ooc/send",
    limits,
    answer(async (visitor, _, body) => {
      const txn = text(body, "txn");
      if (!txn || txn.length > 80) throw new OocRefusal(400, "Write something first.");
      await chat.say(visitor, words(body), `ooc:${txn}`, {
        reach: body?.reach === "room" || body?.reach === "all" ? body.reach : "town",
        isAnnouncement: body?.announce === true,
      });
    }, "ooc"),
  );

  app.post(
    "/chat/ooc/private",
    limits,
    answer((visitor, _, body) => chat.sayPrivately(visitor, text(body, "to"), words(body)), "ooc"),
  );

  app.post(
    "/chat/ooc/mute",
    limits,
    answer(async (visitor, _, body) => {
      const { player } = visitor;
      const person = await chat.find(visitor, text(body, "to"));
      await mute(db, player.id, person);
      return { name: person.name };
    }),
  );

  // Reporting a line to everybody quotes it. Reporting a private conversation is the
  // reporter's own consent to staff reading it, for the day of the last message to them.
  app.post(
    "/chat/ooc/report",
    limits,
    answer(async (visitor, _, body) => {
      const { player } = visitor;
      const reason = text(body, "reason");
      if (!reason) throw new OocRefusal(400, "Tell staff what happened.");
      const said = body?.line === undefined ? null : await chat.line(lineId(body));
      const person = said ?? (await chat.find(visitor, text(body, "to")));
      const last = said
        ? null
        : await chat.lastWith(player, person as Awaited<ReturnType<OocChat["find"]>>);
      const at = new Date();
      let reportId: string;
      try {
        const report = await conductReports.create({
          reporterPlayerId: player.id,
          subjectPlayerId: person.playerId,
          category: "other",
          body: said
            ? `${reason}\n\nReported from the out-of-character chat, where ${said.name} wrote: "${said.body}"`
            : `${reason}\n\nReported from a private out-of-character conversation with ${person.name}.`,
          occurredAt: said?.at ?? last?.at ?? at,
          at,
        });
        reportId = report.id;
      } catch (error) {
        if (!(error instanceof ConductReportError)) throw error;
        throw new OocRefusal(
          409,
          error.message === SYSTEM_ACTOR_CONDUCT_REPORT_ERROR
            ? "That is a character the game runs. Use the Report tab to tell us what is wrong."
            : "That can't be reported.",
        );
      }
      if (!last) return {};
      try {
        await conductReports.attachWhisperThread({
          reportId,
          reporterPlayerId: player.id,
          threadKey: privateThreadKey(player.id, person.playerId, last.at),
          at,
        });
        return { isOpened: true };
      } catch (error) {
        // An earlier report already opened that day's messages, or they have run out.
        if (error instanceof ConductReportError) return {};
        throw error;
      }
    }, "conduct"),
  );

  app.post(
    "/chat/ooc/remove",
    limits,
    answer(async (visitor, _, body) => {
      const { player } = visitor;
      staffOnly(visitor);
      await chat.remove(player, lineId(body));
    }),
  );

  app.post(
    "/chat/ooc/all-towns",
    limits,
    answer(async (visitor, request, body) => {
      staffOnly(visitor);
      if (typeof body?.isOpen !== "boolean") throw new OocRefusal(400, "Say on or off.");
      await chat.openAllTowns(body.isOpen);
      request.log.info(
        { playerId: visitor.player.id, isOpen: body.isOpen },
        "the chat of all towns was turned on or off",
      );
    }),
  );

  app.post(
    "/chat/ooc/silence",
    limits,
    answer(async (visitor, _, body) => {
      const { player } = visitor;
      staffOnly(visitor);
      const { playerId } = await chat.line(lineId(body));
      if (body?.length === "none") {
        await liftSilence(db, player.id, playerId, "Lifted from the game's chat");
        return;
      }
      const length = silenceFor(body?.length);
      if (!length) throw new OocRefusal(400, "Say for how long.");
      await silencePlayer(db, player.id, playerId, length, text(body, "reason"));
    }),
  );
}
