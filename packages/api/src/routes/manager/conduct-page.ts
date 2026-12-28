import type { WornLook } from "../../game/people.ts";
import type { ConductReportRow, ConductStatus } from "../../reports/conduct-service.ts";
import { CONDUCT_STATUSES } from "../../reports/conduct-service.ts";
import { esc } from "../_layout.ts";

export interface ConductPersonView {
  id: string;
  displayName: string | null;
}

/** Brief-level aliases retained for callers that do not use the `View` suffix. */
export type ConductPerson = ConductPersonView;

export interface ConductListItem {
  report: ConductReportRow;
  reporter: ConductPersonView;
  subject: ConductPersonView;
}

export interface ConductNoteView {
  authorPlayerId: string;
  author: ConductPersonView;
  body: string;
  statusAtNote: ConductStatus | null;
  createdAt: Date;
}

export interface ConductActiveBanView {
  id: string;
  scope: "world" | "room";
  roomUrl: string | null;
  reason: string;
  issuedAt: Date;
  expiresAt: Date | null;
}

export type ConductActiveBan = ConductActiveBanView;

export interface ConductDetailDrafts {
  transition?: {
    status?: ConductStatus;
    note?: string;
    notifiedSubject?: boolean;
  };
  note?: string;
  ban?: {
    scope?: "world" | "room";
    roomUrl?: string;
    expiresAt?: string;
    reason?: string;
  };
  lift?: {
    banId?: string;
    reason?: string;
  };
}

export interface ConductListOptions {
  status?: ConductStatus;
  now?: Date;
  page?: number;
  hasNext?: boolean;
}

export interface ConductDetailOptions {
  reporter: ConductPersonView;
  subject: ConductPersonView;
  notes: readonly ConductNoteView[];
  activeBans: readonly ConductActiveBanView[];
  /** The NPCs the subject was playing then: the reporter knew them by that name. */
  played?: readonly { name: string; startedAt: Date; endedAt: Date | null }[];
  disguised?: readonly WornLook[] | undefined;
  /** Supplied by the conduct service's authoritative transition graph. */
  allowedTransitions: readonly ConductStatus[];
  error?: string;
  notice?: string;
  drafts?: ConductDetailDrafts;
  now?: Date;
}

const STATUS_META: Record<ConductStatus, { label: string; chip: string; rail: string }> = {
  new: { label: "new", chip: "status-new", rail: "rail-warn" },
  reviewing: { label: "reviewing", chip: "status-triaged", rail: "" },
  needs_info: { label: "needs info", chip: "status-warn", rail: "rail-warn" },
  actioned: { label: "actioned", chip: "status-active", rail: "rail-ok" },
  declined: { label: "declined", chip: "status-declined", rail: "rail-danger" },
};

function validDate(value: Date): boolean {
  return Number.isFinite(value.getTime());
}

function iso(value: Date): string {
  return validDate(value) ? value.toISOString() : "";
}

function dateTime(value: Date | null): string {
  if (!value || !validDate(value)) return "—";
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(value);
}

function age(value: Date, now: Date): string {
  if (!validDate(value) || !validDate(now)) return "—";
  const elapsedMinutes = Math.floor(Math.max(0, now.getTime() - value.getTime()) / 60_000);
  if (elapsedMinutes < 1) return "<1m";
  if (elapsedMinutes < 60) return `${elapsedMinutes}m`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours}h ${elapsedMinutes % 60}m`;
  return `${Math.floor(elapsedHours / 24)}d ${elapsedHours % 24}h`;
}

function statusChip(status: ConductStatus): string {
  const meta = STATUS_META[status];
  return `<span class="status ${meta.chip}">${esc(meta.label)}</span>`;
}

function categoryChip(category: ConductReportRow["category"]): string {
  return `<span class="status status-type">${esc(category)}</span>`;
}

function playerHref(person: ConductPersonView): string {
  return `/manager/players/${encodeURIComponent(`db-${person.id}`)}`;
}

function personName(person: ConductPersonView): string {
  return person.displayName?.trim() || "Unnamed player";
}

function personLink(person: ConductPersonView): string {
  return `<a class="mini-link" href="${esc(playerHref(person))}">
    ${esc(personName(person))}</a><br><code>${esc(person.id)}</code>`;
}

function reportHref(reportId: string): string {
  return `/manager/conduct/${encodeURIComponent(reportId)}`;
}

function filterOptions(selected?: ConductStatus): string {
  return [
    `<option value=""${selected ? "" : " selected"}>all statuses</option>`,
    ...CONDUCT_STATUSES.map((status) => {
      const meta = STATUS_META[status];
      const selectedAttribute = selected === status ? " selected" : "";
      return `<option value="${esc(status)}"${selectedAttribute}>` + `${esc(meta.label)}</option>`;
    }),
  ].join("");
}

function listHref(status: ConductStatus | undefined, page: number): string {
  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (page > 1) query.set("page", String(page));
  const suffix = query.toString();
  return `/manager/conduct${suffix ? `?${suffix}` : ""}`;
}

function renderPagination(options: ConductListOptions): string {
  const page = Math.max(1, Math.floor(options.page ?? 1));
  if (page === 1 && !options.hasNext) return "";
  const previous =
    page > 1
      ? `<a class="mini-btn" rel="prev" href="${esc(listHref(options.status, page - 1))}">
          ← previous</a>`
      : "";
  const next = options.hasNext
    ? `<a class="mini-btn" rel="next" href="${esc(listHref(options.status, page + 1))}">
        next →</a>`
    : "";
  return `<nav class="actions" aria-label="Conduct queue pages">${previous}
    <span class="dim">page ${page}</span>${next}</nav>`;
}

function renderConductRow(item: ConductListItem, now: Date): string {
  const { report } = item;
  const meta = STATUS_META[report.status];
  const href = reportHref(report.id);
  const subject = `<a class="row-name" href="${esc(href)}">
    <b>${esc(personName(item.subject))}</b></a><br>
    <a class="mini-link" href="${esc(playerHref(item.subject))}">player record</a><br>
    <code>${esc(item.subject.id)}</code>`;
  return `<tr id="conduct-${esc(report.id)}"${meta.rail ? ` class="${meta.rail}"` : ""}>
    <td>${personLink(item.reporter)}</td>
    <td>${subject}</td>
    <td>${categoryChip(report.category)}</td>
    <td>${statusChip(report.status)}</td>
    <td><a class="mini-link" href="${esc(href)}">
      <time datetime="${esc(iso(report.createdAt))}"
        title="${esc(dateTime(report.createdAt))} UTC">
        ${esc(age(report.createdAt, now))}</time></a></td>
  </tr>`;
}

export function renderConductList(
  items: readonly ConductListItem[],
  options: ConductListOptions = {},
): string {
  const now = options.now ?? new Date();
  const newestFirst = [...items].sort(
    (left, right) => right.report.createdAt.getTime() - left.report.createdAt.getTime(),
  );
  const rows = newestFirst.length
    ? newestFirst.map((item) => renderConductRow(item, now)).join("")
    : `<tr><td colspan="5" class="dim">No conduct reports match this status.</td></tr>`;
  return `<div class="section-head"><h2>Conduct queue</h2>
    <p>Private reports about player conduct. This queue never syncs to GitHub,
      voting, or a public work board.</p></div>
  <form method="get" action="/manager/conduct" class="toolbar">
    <label class="field"><span class="flabel">Status</span>
      <select name="status">${filterOptions(options.status)}</select></label>
    <div class="actions">
      <button class="mini-btn mini-btn-primary" type="submit">Apply</button>
      <a class="mini-link" href="/manager/conduct">clear</a>
    </div>
  </form>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Reporter &amp; Contact</th>
      <th scope="col">Reported Player</th>
      <th scope="col">Category</th><th scope="col">Status</th>
      <th scope="col">Age</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>${renderPagination(options)}`;
}

function renderIdentity(label: string, person: ConductPersonView, description: string): string {
  return `<section class="panel"><h2>${esc(label)}</h2>
    <p>${personLink(person)}</p><p class="dim">${esc(description)}</p></section>`;
}

function evidencePanel(report: ConductReportRow): string {
  if (!report.whisperThreadKey) {
    return `<section class="panel"><h2>Whisper evidence</h2>
      <p class="dim">No conversation was attached by the reporter.</p></section>`;
  }
  const query = new URLSearchParams({ thread: report.whisperThreadKey });
  const href = `/manager/whispers?${query.toString()}`;
  return `<section class="panel rail-neutral"><h2>Whisper evidence</h2>
    <p><a class="mini-btn" href="${esc(href)}">Read attached conversation</a></p>
    <p class="dim">Read-only from this report. Opening the evidence does not change its
      seal or consent state.</p></section>`;
}

function notificationFact(report: ConductReportRow): string {
  if (report.status !== "actioned") return "";
  if (!report.subjectNotifiedAt) {
    return `<span>Subject <span class="status status-warn">not notified</span></span>`;
  }
  return `<span>Subject <span class="status status-active">notified</span>
    <time datetime="${esc(iso(report.subjectNotifiedAt))}">
      ${esc(dateTime(report.subjectNotifiedAt))} UTC</time></span>`;
}

function allegationPanel(report: ConductReportRow): string {
  const room = report.roomUrl
    ? `<span>Room <code>${esc(report.roomUrl)}</code></span>`
    : `<span>Room <b>not captured</b></span>`;
  const occurred = report.occurredAt
    ? `<span>Occurred <time datetime="${esc(iso(report.occurredAt))}">
        ${esc(dateTime(report.occurredAt))} UTC</time></span>`
    : `<span>Occurred <b>not stated</b></span>`;
  return `<section class="panel panel-full ${STATUS_META[report.status].rail}">
    <div class="facts"><span>Category ${categoryChip(report.category)}</span>
      <span>Status ${statusChip(report.status)}</span>${notificationFact(report)}</div>
    <h2>Allegation</h2><p style="white-space:pre-wrap">${esc(report.body)}</p>
    <div class="facts">${room}${occurred}<span>Filed
      <time datetime="${esc(iso(report.createdAt))}">
        ${esc(dateTime(report.createdAt))} UTC</time></span>
      <span>Report <code>${esc(report.id)}</code></span></div>
  </section>`;
}

function renderNotes(notes: readonly ConductNoteView[]): string {
  const newestFirst = [...notes].sort(
    (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
  );
  const history = newestFirst.length
    ? newestFirst
        .map((note) => {
          const status = note.statusAtNote
            ? `<span>Transition ${statusChip(note.statusAtNote)}</span>`
            : `<span class="status status-source">note</span>`;
          const rail = note.statusAtNote ? STATUS_META[note.statusAtNote].rail : "rail-neutral";
          return `<article class="panel ${rail}"><div class="facts">${status}
            <span>By <a class="mini-link" href="${esc(playerHref(note.author))}">
              ${esc(personName(note.author))}</a></span>
            <span><time datetime="${esc(iso(note.createdAt))}">
              ${esc(dateTime(note.createdAt))} UTC</time></span></div>
            <p style="white-space:pre-wrap">${esc(note.body)}</p></article>`;
        })
        .join("")
    : `<p class="dim">No staff notes yet.</p>`;
  return `<section class="panel panel-full"><h2>Triage history</h2>${history}</section>`;
}

function transitionVerb(status: ConductStatus): string {
  switch (status) {
    case "reviewing":
      return "Start review";
    case "needs_info":
      return "Request more information";
    case "actioned":
      return "Record action taken";
    case "declined":
      return "Decline report";
    case "new":
      return "Return to new";
  }
}

function renderTransitionActions(
  report: ConductReportRow,
  allowedTransitions: readonly ConductStatus[],
  draft?: ConductDetailDrafts["transition"],
): string {
  if (allowedTransitions.length === 0) {
    return `<section class="panel panel-full rail-neutral"><h2>Triage decision</h2>
      <p class="dim">This report is terminal. No further status transitions are
        permitted.</p></section>`;
  }
  const actions = allowedTransitions
    .map((status) => {
      const selectedDraft = draft?.status === status;
      const note = selectedDraft ? (draft.note ?? "") : "";
      const notifiedAttribute = selectedDraft && draft.notifiedSubject ? " checked" : "";
      const subjectCopy =
        "I told the subject about the action taken, without identifying the " + "reporter.";
      const subjectNotice =
        status === "actioned"
          ? `<label class="field"><span class="flabel">Subject communication</span>
              <span><input type="checkbox" name="notifiedSubject" value="1"${notifiedAttribute}>
                ${esc(subjectCopy)}</span></label>`
          : "";
      const danger = status === "actioned" || status === "declined";
      const buttonClass = danger ? " mini-btn-danger" : " mini-btn-primary";
      return `<details${selectedDraft ? " open" : ""}>
        <summary class="mini-btn${danger ? " mini-btn-danger" : ""}">
          ${esc(transitionVerb(status))}</summary>
        <form method="post" action="${esc(`${reportHref(report.id)}/transition`)}"
          class="fields">
        <input type="hidden" name="status" value="${esc(status)}">
        <input type="hidden" name="expectedStatus" value="${esc(report.status)}">
        <input type="hidden" name="expectedUpdatedAt"
          value="${esc(report.updatedAt.toISOString())}">
        <label class="field field-stacked"><span class="flabel">Required triage note</span>
          <textarea name="note" maxlength="4000" required>${esc(note)}</textarea></label>
        ${subjectNotice}<button class="mini-btn${buttonClass}" type="submit">
          ${esc(transitionVerb(status))}</button>
      </form></details>`;
    })
    .join("");
  return `<section class="panel panel-full"><h2>Triage decision</h2>
    <p class="dim">Only transitions currently allowed by the conduct service are shown.
      Decisions require a note.</p><div class="actions">${actions}</div></section>`;
}

function renderNoteForm(report: ConductReportRow, draft = ""): string {
  return `<section class="panel panel-full"><h2>Add staff note</h2>
    <form method="post" action="${esc(`${reportHref(report.id)}/note`)}" class="fields">
    <label class="field field-stacked"><span class="flabel">Note</span>
      <textarea name="note" maxlength="4000" required>${esc(draft)}</textarea></label>
    <div class="actions"><button class="mini-btn mini-btn-primary" type="submit">
      Add note</button></div>
  </form></section>`;
}

function renderActiveBans(
  report: ConductReportRow,
  activeBans: readonly ConductActiveBanView[],
  draft?: ConductDetailDrafts["lift"],
): string {
  if (activeBans.length === 0) return `<p class="dim">No active platform bans.</p>`;
  return `<ul>${[...activeBans]
    .sort((left, right) => right.issuedAt.getTime() - left.issuedAt.getTime())
    .map((ban) => {
      const selectedDraft = draft?.banId === ban.id;
      const room = ban.roomUrl ? ` · <code>${esc(ban.roomUrl)}</code>` : "";
      const expiry = ban.expiresAt ? ` until ${esc(dateTime(ban.expiresAt))} UTC` : "";
      const action = `${reportHref(report.id)}/bans/${encodeURIComponent(ban.id)}/lift`;
      const reason = selectedDraft ? (draft.reason ?? "") : "";
      return `<li class="rail-danger"><b>${esc(ban.scope)} ban</b>${room}<br>
        ${esc(ban.reason)} · <span class="dim">${esc(dateTime(ban.issuedAt))}
          UTC${expiry}</span>
        <details${selectedDraft ? " open" : ""}>
          <summary class="mini-btn mini-btn-danger">Lift ban</summary>
          <form method="post" action="${esc(action)}" class="fields">
            <input type="hidden" name="confirm" value="UNBAN">
            <label class="field field-stacked"><span class="flabel">Lift reason</span>
              <textarea name="reason" maxlength="2000" required>${esc(reason)}</textarea>
            </label>
            <button class="mini-btn mini-btn-danger" type="submit">
              Lift platform ban</button>
          </form>
        </details>
      </li>`;
    })
    .join("")}</ul>`;
}

function renderModerationPanel(
  report: ConductReportRow,
  activeBans: readonly ConductActiveBanView[],
  drafts: ConductDetailDrafts,
): string {
  const ban = drafts.ban ?? {};
  const scope = ban.scope ?? "world";
  return `<section class="panel panel-full"><h2>Platform moderation</h2>
    <p class="dim">These controls use the existing platform ban authority. A ban does
      not itself change the report status.</p>
    <h3>Active bans</h3>${renderActiveBans(report, activeBans, drafts.lift)}
    <details${drafts.ban ? " open" : ""}>
      <summary class="mini-btn mini-btn-danger">Issue platform ban</summary>
      <form method="post" action="${esc(`${reportHref(report.id)}/ban`)}" class="fields">
      <label class="field"><span class="flabel">Scope</span><select name="scope">
        <option value="world"${scope === "world" ? " selected" : ""}>world</option>
        <option value="room"${scope === "room" ? " selected" : ""}>room</option>
      </select></label>
      <label class="field"><span class="flabel">Room URL (room scope)</span>
        <input type="url" name="roomUrl"
          value="${esc(ban.roomUrl ?? report.roomUrl ?? "")}"></label>
      <label class="field"><span class="flabel">Expires (optional UTC)</span>
        <input type="datetime-local" name="expiresAt"
          value="${esc(ban.expiresAt ?? "")}"></label>
      <label class="field field-stacked"><span class="flabel">Private staff rationale</span>
        <textarea name="reason" maxlength="2000" required>${esc(ban.reason ?? "")}</textarea>
      </label>
      <p class="dim">Recorded only in the staff moderation ledger. The subject receives a
        fixed conduct-policy reason; never put reporter-identifying information in a
        player-visible message.</p>
      <label class="field"><span class="flabel">Type BAN</span>
        <input name="confirm" autocomplete="off" required></label>
      <button class="mini-btn mini-btn-danger" type="submit">Issue platform ban</button>
    </form></details>
  </section>`;
}

function noticeBlock(options: Pick<ConductDetailOptions, "error" | "notice">): string {
  const error = options.error ? `<p class="err-note" role="alert">${esc(options.error)}</p>` : "";
  const notice = options.notice
    ? `<p class="ok-note" role="status">${esc(options.notice)}</p>`
    : "";
  return `${error}${notice}`;
}

export function renderConductDetail(
  report: ConductReportRow,
  options: ConductDetailOptions,
): string {
  const drafts = options.drafts ?? {};
  return `<p class="back-link"><a href="/manager/conduct">← Conduct</a></p>
  ${noticeBlock(options)}
  <div class="section-head"><h2>Conduct report</h2>
    <p>Private staff triage. Conduct reports never publish to GitHub or player
      voting.</p></div>
  ${allegationPanel(report)}
  <div class="sheet-grid">
    ${renderIdentity(
      "Reporter",
      options.reporter,
      "Visible to triaging staff so needs-info follow-up remains possible. " +
        "Never disclose this identity to the subject.",
    )}
    ${renderIdentity(
      "Subject",
      options.subject,
      "Filing sends this player nothing. If action is taken, communicate only " +
        "the action — never who reported it." +
        (options.played ?? [])
          .map(
            ({ name, startedAt, endedAt }) =>
              ` Was playing the NPC ${name}, ${dateTime(startedAt)} to ` +
              `${endedAt ? `${dateTime(endedAt)} UTC` : "now"}.`,
          )
          .join("") +
        (options.disguised ?? [])
          .map(
            ({ name, own, putOnBy, startedAt, endedAt }) =>
              ` Was disguised as ${name} (character ${own}), ${dateTime(startedAt)} to ` +
              `${endedAt ? `${dateTime(endedAt)} UTC` : "now"}` +
              `${putOnBy ? `, put on by ${putOnBy}` : ""}.`,
          )
          .join(""),
    )}
  </div>
  ${evidencePanel(report)}
  ${renderNotes(options.notes)}
  ${renderTransitionActions(report, options.allowedTransitions, drafts.transition)}
  ${renderNoteForm(report, drafts.note)}
  ${renderModerationPanel(report, options.activeBans, drafts)}`;
}
