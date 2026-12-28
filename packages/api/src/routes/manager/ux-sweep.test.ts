import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../../config.ts";
import { layout } from "../_layout.ts";

// The shared-layer UX sweep (audit patterns P1/P4/P5) lands its fix-once pieces in
// the layout: the admin a11y enhancer script, the primary-name emphasis style, and
// the neutral row rail. These lock that contract so a refactor can't silently drop
// them (per-page application — rails on Rooms/Reports rows, .row-name on the name
// links — is exercised by the page renderers + the preview:pages harness).
const cfg = {
  brandName: "Test",
  appExternalUrl: "https://app.test/",
  playUrl: "http://play.manytowns.localhost",
} as unknown as ApiConfig;

describe("manager shared-layer UX sweep", () => {
  it("admin pages ship the a11y enhancer (P4): focusable table-wrap + ok-note live region", () => {
    const html = layout(cfg, "Rooms", "<main></main>", { width: "admin" });
    expect(html).toContain("wrap.tabIndex = 0");
    expect(html).toContain('wrap.setAttribute("role", "region")');
    expect(html).toContain(".table-wrap");
    expect(html).toContain(".ok-note:not([role])");
    expect(html).toContain('note.setAttribute("role", "status")');
  });

  it("does not attach the admin-only enhancer to reading-width pages", () => {
    const html = layout(cfg, "x", "<main></main>", { width: "reading" });
    expect(html).not.toContain("wrap.tabIndex = 0");
  });

  it("ships the P1 name-emphasis style and the P5 neutral row rail", () => {
    const html = layout(cfg, "x", "", { width: "admin" });
    expect(html).toContain(".row-name");
    expect(html).toContain("tr.rail-neutral td:first-child");
  });

  it("ships the availability toggle style and honors data-confirm in the row-swap script (P3)", () => {
    const html = layout(cfg, "x", "<main></main>", { width: "admin" });
    expect(html).toContain(".seg-toggle");
    expect(html).toContain(".seg-on.seg-live");
    // The Live→Disabled confirm must run inside the fetch handler, not a bypassed
    // onsubmit, so it composes with the row-swap instead of firing after the POST.
    expect(html).toContain('form.getAttribute("data-confirm")');
    expect(html).toContain("window.confirm(confirmMessage)");
  });

  it("guards plain (non row-swap) destructive forms with data-confirm (P3)", () => {
    const html = layout(cfg, "x", "<main></main>", { width: "admin" });
    // A full-reload destructive form (e.g. the Buildings placement remove) gets a
    // native confirm; a declined confirm stops propagation so the pending-submit
    // handler can't disable and strand the button. stopImmediatePropagation is
    // unique to this guard, so it locks the generic path specifically.
    expect(html).toContain("event.stopImmediatePropagation()");
  });

  it("does not ship the confirm/row-swap guards on reading-width pages", () => {
    const html = layout(cfg, "x", "<main></main>", { width: "reading" });
    expect(html).not.toContain("event.stopImmediatePropagation()");
  });

  it("floors admin tables and keeps codes whole so they scroll, not cram (P12)", () => {
    const html = layout(cfg, "x", "<main></main>", { width: "admin" });
    // The table min-width lets the .table-wrap scroll a wide table as a unit; the
    // code break-word (not `anywhere`) keeps short tokens like `internal` whole so
    // columns size to real words instead of shattering mid-word on a narrow screen.
    expect(html).toContain(".table-wrap table { min-width:40rem");
    expect(html).toContain("overflow-wrap:break-word");
    expect(html).not.toContain("overflow-wrap:anywhere");
  });
});
