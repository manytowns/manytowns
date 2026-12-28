import { describe, expect, it } from "vitest";
import type { ConductReportRow, ConductStatus } from "../../reports/conduct-service.ts";
import {
  renderConductDetail,
  renderConductList,
  type ConductActiveBanView,
  type ConductListItem,
  type ConductNoteView,
  type ConductPersonView,
} from "./conduct-page.ts";

const reporter: ConductPersonView = {
  id: "10000000-0000-4000-8000-000000000001",
  displayName: "Riley Reporter",
};
const subject: ConductPersonView = {
  id: "10000000-0000-4000-8000-000000000002",
  displayName: "Sam Subject",
};
const author: ConductPersonView = {
  id: "10000000-0000-4000-8000-000000000003",
  displayName: "Terry Triage",
};

function report(overrides: Partial<ConductReportRow> = {}): ConductReportRow {
  return {
    id: "20000000-0000-4000-8000-000000000001",
    reporterPlayerId: reporter.id,
    subjectPlayerId: subject.id,
    category: "harassment",
    body: "Repeated hostile messages after I asked them to stop.",
    roomUrl: "https://play.example.test/~/maps/town/main.wam",
    occurredAt: new Date("2026-08-12T10:00:00.000Z"),
    status: "new",
    whisperThreadKey: null,
    subjectNotifiedAt: null,
    createdAt: new Date("2026-08-12T11:00:00.000Z"),
    updatedAt: new Date("2026-08-12T11:00:00.000Z"),
    ...overrides,
  };
}

function item(overrides: Partial<ConductReportRow> = {}): ConductListItem {
  return { report: report(overrides), reporter, subject };
}

function detail(
  reportRow: ConductReportRow,
  allowedTransitions: readonly ConductStatus[],
  overrides: {
    reporter?: ConductPersonView;
    subject?: ConductPersonView;
    notes?: readonly ConductNoteView[];
    activeBans?: readonly ConductActiveBanView[];
    error?: string;
    notice?: string;
  } = {},
): string {
  return renderConductDetail(reportRow, {
    reporter: overrides.reporter ?? reporter,
    subject: overrides.subject ?? subject,
    notes: overrides.notes ?? [],
    activeBans: overrides.activeBans ?? [],
    allowedTransitions,
    error: overrides.error,
    notice: overrides.notice,
    now: new Date("2026-08-12T12:00:00.000Z"),
  });
}

describe("conduct manager pages", () => {
  it("renders the status filter and orders queue rows newest first", () => {
    const older = item({
      id: "20000000-0000-4000-8000-000000000010",
      body: "older",
      createdAt: new Date("2026-08-10T10:00:00.000Z"),
      status: "needs_info",
    });
    const newer = item({
      id: "20000000-0000-4000-8000-000000000020",
      body: "newer",
      createdAt: new Date("2026-08-12T11:30:00.000Z"),
      status: "needs_info",
    });
    const html = renderConductList([older, newer], {
      status: "needs_info",
      now: new Date("2026-08-12T12:00:00.000Z"),
      page: 2,
      hasNext: true,
    });

    expect(html).toContain('method="get" action="/manager/conduct" class="toolbar"');
    expect(html).toContain('<option value="needs_info" selected>needs info</option>');
    expect(html).toContain('aria-label="Conduct queue pages"');
    expect(html).toContain('href="/manager/conduct?status=needs_info"');
    expect(html).toContain('href="/manager/conduct?status=needs_info&amp;page=3"');
    expect(html).toContain("page 2");
    expect(html.indexOf(newer.report.id)).toBeLessThan(html.indexOf(older.report.id));
    expect(html).toContain("30m");
    expect(html).toContain("2d 2h");
  });

  it("uses table-wrap, status chips, and semantic rails for queue states", () => {
    const statuses: ConductStatus[] = ["new", "reviewing", "needs_info", "actioned", "declined"];
    const html = renderConductList(
      statuses.map((status, index) =>
        item({
          id: `20000000-0000-4000-8000-00000000010${index}`,
          status,
          createdAt: new Date(`2026-08-12T0${index}:00:00.000Z`),
        }),
      ),
      { now: new Date("2026-08-12T12:00:00.000Z") },
    );

    expect(html).toContain('<div class="table-wrap"><table>');
    expect(html).toContain('class="rail-warn"');
    expect(html).toContain('class="rail-ok"');
    expect(html).toContain('class="rail-danger"');
    expect(html).toContain('class="status status-new">new</span>');
    expect(html).toContain('class="status status-triaged">reviewing</span>');
    expect(html).toContain('class="status status-warn">needs info</span>');
    expect(html).toContain('class="status status-active">actioned</span>');
    expect(html).toContain('class="status status-declined">declined</span>');
  });

  it("escapes interpolated queue and detail content, including preserved drafts", () => {
    const unsafeReporter = { ...reporter, displayName: '<script data-x="reporter">' };
    const unsafeSubject = { ...subject, displayName: "Subject <img src=x>" };
    const unsafeReport = report({
      body: '<script>alert("body")</script>',
      roomUrl: 'https://play.example.test/<room>?q="x"',
      whisperThreadKey: "thread&<one>",
    });
    const unsafeNote: ConductNoteView = {
      authorPlayerId: author.id,
      author: { ...author, displayName: "Staff <b>name</b>" },
      body: "note <svg/onload=alert(1)>",
      statusAtNote: "reviewing",
      createdAt: new Date("2026-08-12T11:15:00.000Z"),
    };
    const queueHtml = renderConductList([
      { report: unsafeReport, reporter: unsafeReporter, subject: unsafeSubject },
    ]);
    const html = renderConductDetail(unsafeReport, {
      reporter: unsafeReporter,
      subject: unsafeSubject,
      notes: [unsafeNote],
      activeBans: [
        {
          id: "ban/<one>",
          scope: "room",
          roomUrl: "https://play.example.test/<ban-room>",
          reason: "ban <reason>",
          issuedAt: new Date("2026-08-12T11:30:00.000Z"),
          expiresAt: null,
        },
      ],
      allowedTransitions: ["reviewing"],
      error: "error <unsafe>",
      notice: "notice <unsafe>",
      drafts: {
        transition: { status: "reviewing", note: "draft <note>" },
        note: "plain <note>",
        ban: { reason: "draft <ban>" },
        lift: { banId: "ban/<one>", reason: "draft <lift>" },
      },
    });

    expect(html).not.toContain("<script data-x");
    expect(html).not.toContain('<script>alert("body")</script>');
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("<svg/onload");
    expect(html).toContain("&lt;script data-x=&quot;reporter&quot;&gt;");
    expect(html).toContain("&lt;script&gt;alert(&quot;body&quot;)&lt;/script&gt;");
    expect(html).toContain("Subject &lt;img src=x&gt;");
    expect(html).toContain("note &lt;svg/onload=alert(1)&gt;");
    expect(html).toContain("draft &lt;note&gt;");
    expect(html).toContain("draft &lt;ban&gt;");
    expect(html).toContain("draft &lt;lift&gt;");
    expect(html).toContain("error &lt;unsafe&gt;");
    expect(html).toContain("notice &lt;unsafe&gt;");
    expect(queueHtml).not.toContain("<script data-x");
    expect(queueHtml).not.toContain("<img src=x>");
    expect(queueHtml).toContain("&lt;script data-x=&quot;reporter&quot;&gt;");
    expect(queueHtml).toContain("Subject &lt;img src=x&gt;");
  });

  it("renders only service-authorized transitions and suppresses terminal actions", () => {
    const active = detail(report({ status: "reviewing" }), ["needs_info", "declined"]);

    expect(active).toContain('name="status" value="needs_info"');
    expect(active).toContain('name="status" value="declined"');
    expect(active).toContain('name="expectedStatus" value="reviewing"');
    expect(active).toContain('name="expectedUpdatedAt"');
    expect(active).toContain('value="2026-08-12T11:00:00.000Z"');
    expect(active).not.toContain('name="status" value="actioned"');
    expect(active).not.toContain('name="status" value="new"');

    const terminal = detail(report({ status: "declined" }), []);
    expect(terminal).toContain("This report is terminal");
    expect(terminal).not.toContain(`${reportHrefForTest(report().id)}/transition`);
    expect(terminal).toContain(`${reportHrefForTest(report().id)}/note`);
  });

  it("offers subject-notified recording only for an actioned transition", () => {
    const actionAvailable = detail(report({ status: "reviewing" }), ["needs_info", "actioned"]);
    expect(actionAvailable.match(/name="notifiedSubject"/gu)).toHaveLength(1);
    expect(actionAvailable).toContain("without identifying the reporter");

    const noAction = detail(report({ status: "reviewing" }), ["needs_info"]);
    expect(noAction).not.toContain('name="notifiedSubject"');

    const reviewing = detail(
      report({
        status: "reviewing",
        subjectNotifiedAt: new Date("2026-08-12T11:30:00.000Z"),
      }),
      ["actioned"],
    );
    expect(reviewing).not.toContain(">notified</span>");

    const actioned = detail(
      report({
        status: "actioned",
        subjectNotifiedAt: new Date("2026-08-12T11:30:00.000Z"),
      }),
      [],
    );
    expect(actioned).toContain('<span class="status status-active">notified</span>');
  });

  it("links attached whisper evidence read-only and exposes no unseal control", () => {
    const withoutEvidence = detail(report({ whisperThreadKey: null }), ["reviewing"]);
    expect(withoutEvidence).toContain("No conversation was attached by the reporter");
    expect(withoutEvidence).not.toContain('href="/manager/whispers?thread=');

    const withEvidence = detail(report({ whisperThreadKey: "thread&<one>" }), ["reviewing"]);
    expect(withEvidence).toContain(
      'href="/manager/whispers?thread=thread%26%3Cone%3E">Read attached conversation</a>',
    );
    expect(withEvidence).toContain("Read-only from this report");
    expect(withEvidence).not.toContain("break-glass");
    expect(withEvidence).not.toContain("/manager/whispers/break-glass");
    expect(withEvidence).not.toMatch(/<form[^>]+action="\/manager\/whispers/iu);
  });

  it("shows newest-first note history and existing platform ban/lift forms", () => {
    const older: ConductNoteView = {
      authorPlayerId: author.id,
      author,
      body: "older note",
      statusAtNote: null,
      createdAt: new Date("2026-08-12T09:00:00.000Z"),
    };
    const newer: ConductNoteView = {
      ...older,
      body: "newer note",
      statusAtNote: "reviewing",
      createdAt: new Date("2026-08-12T11:00:00.000Z"),
    };
    const activeBan: ConductActiveBanView = {
      id: "30000000-0000-4000-8000-000000000001",
      scope: "world",
      roomUrl: null,
      reason: "Repeated harassment",
      issuedAt: new Date("2026-08-12T11:30:00.000Z"),
      expiresAt: null,
    };
    const html = renderConductDetail(report(), {
      reporter,
      subject,
      notes: [older, newer],
      activeBans: [activeBan],
      allowedTransitions: ["reviewing"],
    });

    expect(html.indexOf("newer note")).toBeLessThan(html.indexOf("older note"));
    expect(html).toContain(`/manager/conduct/${report().id}/ban`);
    expect(html).toContain(`/manager/conduct/${report().id}/bans/${activeBan.id}/lift`);
    expect(html).toContain('<span class="flabel">Type BAN</span>');
    expect(html).toContain("Private staff rationale");
    expect(html).toContain("The subject receives a");
    expect(html).toContain("fixed conduct-policy reason");
    expect(html).toContain('<input name="confirm" autocomplete="off" required>');
    expect(html).toContain('name="confirm" value="UNBAN"');
    expect(html).toContain("Never disclose this identity to the subject");
    expect(html).not.toMatch(/(?:tell|disclose|reveal)[^<]{0,80}reporter[^<]{0,80}subject/iu);
  });
});

function reportHrefForTest(reportId: string): string {
  return `/manager/conduct/${encodeURIComponent(reportId)}`;
}
