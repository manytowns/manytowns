import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import {
  createSettingInquiryService,
  type SettingInquiryPurpose,
  type SettingInquiryService,
  type SettingInquiryStatus,
} from "../../setting-inquiries.ts";
import { esc } from "../_layout.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

const BASE = "/manager/setting-inquiries";
const STATUSES: readonly SettingInquiryStatus[] = ["new", "in-progress", "closed"];
const STATUS_NAMES: Record<SettingInquiryStatus, string> = {
  new: "New",
  "in-progress": "In progress",
  closed: "Closed",
};
const PURPOSE_NAMES: Record<SettingInquiryPurpose, string> = {
  walkthrough: "Chapter walkthrough",
  pilot: "Chapter pilot",
  network: "Network evaluation",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function hasStaff(request: FastifyRequest): boolean {
  const actor = request.staffPlayer;
  return Boolean(actor?.id && (actor.isStaff || actor.isGm));
}

/** Register only beneath the manager's verified identity, staff and origin guards. */
export function registerSettingInquiryManagerRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  service: SettingInquiryService = createSettingInquiryService(db),
): void {
  if (config.setting || config.worldLists?.keepsList !== true) return;
  const page = (title: string, body: string) =>
    managerLayout(config, title, body, { current: "setting-inquiries" });
  const message = (title: string, text: string) =>
    managerPageMessage(config, title, text, "setting-inquiries");

  app.get<{ Querystring: { status?: unknown } }>("/setting-inquiries", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!hasStaff(request)) return reply.code(401).send();
    const raw = request.query.status;
    const status = STATUSES.includes(raw as SettingInquiryStatus)
      ? (raw as SettingInquiryStatus)
      : "new";
    const inquiries = await service.list(status);
    const filters = STATUSES.map(
      (one) =>
        `<a href="${BASE}?status=${one}"${one === status ? ' aria-current="page"' : ""}>${STATUS_NAMES[one]}</a>`,
    ).join(" · ");
    const rows = inquiries
      .map(
        (one) => `<li class="panel"><h2><a href="${BASE}/${one.id}">${esc(one.groupName)}</a></h2>
      <p>${esc(one.settingName)} · ${PURPOSE_NAMES[one.purpose]}</p>
      <p>${esc(one.role)} · <time datetime="${one.createdAt.toISOString()}">${esc(one.createdAt.toISOString().slice(0, 10))}</time></p></li>`,
      )
      .join("");
    return reply.type("text/html").send(
      page(
        "Setting inquiries",
        `<h1>Setting inquiries</h1>
      <p>Private requests from setting pages. Only staff and GMs can read them. Contact details are on each request.</p>
      <nav aria-label="Inquiry status">${filters}</nav><h2>${STATUS_NAMES[status]}</h2>
      <p class="dim">The latest 100 requests with this status.</p>
      ${inquiries.length ? `<ul style="list-style:none;padding:0;display:grid;gap:1rem">${rows}</ul>` : "<p>No requests with this status.</p>"}`,
      ),
    );
  });

  app.get<{ Params: { id: string } }>("/setting-inquiries/:id", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!hasStaff(request)) return reply.code(401).send();
    const one = UUID.test(request.params.id) ? await service.find(request.params.id) : null;
    if (!one)
      return reply.code(404).type("text/html").send(message("Not found", "No such inquiry."));
    const options = STATUSES.map(
      (status) =>
        `<option value="${status}"${status === one.status ? " selected" : ""}>${STATUS_NAMES[status]}</option>`,
    ).join("");
    return reply.type("text/html").send(
      page(
        "Setting inquiry",
        `<p><a href="${BASE}?status=${one.status}">Back to inquiries</a></p>
      <h1>${esc(one.groupName)}</h1><p>${esc(one.settingName)} · ${PURPOSE_NAMES[one.purpose]}</p>
      <dl><dt>Role</dt><dd>${esc(one.role)}</dd><dt>Reply address</dt><dd style="overflow-wrap:anywhere">${esc(one.replyEmail)}</dd>
      <dt>Received</dt><dd><time datetime="${one.createdAt.toISOString()}">${esc(one.createdAt.toISOString())}</time></dd></dl>
      <h2>What they want to try</h2><p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(one.message)}</p>
      <form method="post" action="${BASE}/${one.id}/status"><label for="inquiry-status">Status</label>
      <select id="inquiry-status" name="status">${options}</select><button type="submit" class="btn">Save status</button></form>
      <p class="dim">Saving a status does not send a reply. Use the reply address privately.</p>`,
      ),
    );
  });

  app.post<{ Params: { id: string }; Body: { status?: unknown } | null }>(
    "/setting-inquiries/:id/status",
    { bodyLimit: 1024 },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!hasStaff(request)) return reply.code(401).send();
      if (!UUID.test(request.params.id)) {
        return reply.code(404).type("text/html").send(message("Not found", "No such inquiry."));
      }
      const status = request.body?.status;
      if (!STATUSES.includes(status as SettingInquiryStatus)) {
        return reply
          .code(400)
          .type("text/html")
          .send(message("Choose a status", "Choose one of the statuses on the form."));
      }
      if (!(await service.setStatus(request.params.id, status as SettingInquiryStatus))) {
        return reply.code(404).type("text/html").send(message("Not found", "No such inquiry."));
      }
      return reply.redirect(`${BASE}/${request.params.id}`, 303);
    },
  );
}
