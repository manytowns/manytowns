import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import { theme } from "../src/theme.ts";
import { layout } from "../src/routes/_layout.ts";

// The staff-surface vocabulary ships inside the shared layout stylesheet.
// These are contract greps (the established page-test idiom): they pin the
// admin-scoped rules and the pending-submit script so a refactor cannot
// silently drop them.
const config = {
  brandName: "Manytowns",
  appExternalUrl: "https://app.example.test",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

describe("shared layout — staff-surface contract", () => {
  const admin = layout(config, "Rooms", "<p>body</p>", { width: "admin" });
  const reading = layout(config, "Sheet", "<p>body</p>", { width: "reading" });

  it("defines the AA panel-context dim token and applies it to labels and panel help text", () => {
    expect(admin).toContain(`--do-dim-panel:${theme.values("pages").colors.quietPanel}`);
    expect(admin).toContain(
      ".flabel { display:block; margin-bottom:.3rem; color:var(--do-dim-panel)",
    );
    expect(admin).toContain(".panel .dim { color:var(--do-dim-panel); }");
  });

  it("gives danger controls a shape signal, not hue alone", () => {
    expect(admin).toContain(
      ".mini-btn-danger { color:var(--do-ink); border:2px solid var(--do-low)",
    );
    expect(admin).toContain(
      ".status-declined { color:var(--do-ink); border-color:var(--do-low-border); background:var(--do-low-wash); }",
    );
  });

  it("ships the admin-scoped dense-table rules (sticky header, hover, target highlight, tabular numerals)", () => {
    expect(admin).toContain("body.page-admin thead th { position:sticky; top:0;");
    expect(admin).toContain("body.page-admin .table-wrap { max-height:75vh; overflow:auto; }");
    expect(admin).toContain("body.page-admin tbody tr:hover td { background:var(--do-strip); }");
    expect(admin).toContain("body.page-admin tr:target td { background:var(--do-amber-wash); }");
    expect(admin).toContain("body.page-admin table { font-variant-numeric:tabular-nums; }");
  });

  it("ships the toolbar, tone-rail, corner-action, and detail-grid vocabulary", () => {
    expect(admin).toContain("body.page-admin .toolbar { display:flex; flex-wrap:wrap;");
    expect(admin).toContain(
      "body.page-admin .rail-danger { border-left:3px solid var(--do-low); }",
    );
    expect(admin).toContain("body.page-admin .corner-act { position:absolute;");
    expect(admin).toContain(
      "body.page-admin .detail-grid { display:grid; grid-template-columns:260px minmax(0,1fr);",
    );
    expect(admin).toContain("body.page-admin .home-grid { display:grid;");
    expect(admin).toContain(".field-stacked { display:block; }");
  });

  it("styles current-section navigation and the disclosure control", () => {
    expect(admin).toContain('a[aria-current="page"]');
    expect(admin).toContain("summary.mini-btn::-webkit-details-marker { display:none; }");
    expect(admin).toContain(
      "summary:focus-visible { outline:var(--focus-ring); outline-offset:1px; }",
    );
  });

  it("injects the pending-submit script on admin pages only", () => {
    expect(admin).toContain("working…");
    expect(admin).toContain("button.dataset.pendingLabel");
    expect(reading).not.toContain("working…");
    expect(reading).not.toContain("button.dataset.pendingLabel");
  });

  it("injects the row-swap contract on admin pages only, registered before the pending script", () => {
    expect(admin).toContain('form.hasAttribute("data-swap-row")');
    expect(admin).toContain("text/vnd.mt.row-fragment+html");
    // preventDefault in the swap handler must suppress the pending handler,
    // so the swap script must register first.
    expect(admin.indexOf("data-swap-row")).toBeLessThan(
      admin.indexOf("button.dataset.pendingLabel"),
    );
    expect(reading).not.toContain("data-swap-row");
  });
});

describe("manager chrome — deploy-freeze banner", () => {
  it("renders the banner while the freeze flag file exists, and clears when it is gone", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { managerLayout } = await import("../src/routes/manager/pages.ts");
    const dir = mkdtempSync(join(tmpdir(), "freeze-banner-"));
    const flag = join(dir, "deploy-freeze");
    const frozenConfig = {
      ...config,
      releaseFlags: { versionFilePath: join(dir, "version.json"), freezeFlagPath: flag },
    } as ApiConfig;
    try {
      const before = managerLayout(frozenConfig, "Rooms", "<p>body</p>", { current: "rooms" });
      // The stylesheet always ships the rule; only the MARKUP is conditional.
      expect(before).not.toContain('class="freeze-banner"');

      writeFileSync(flag, "");
      const during = managerLayout(frozenConfig, "Rooms", "<p>body</p>", { current: "rooms" });
      expect(during).toContain('class="freeze-banner" role="status"');
      expect(during).toContain("Shared-world writes are frozen");
      // The stylesheet ships the banner's shape+hue signal.
      expect(during).toContain(".freeze-banner { border:2px solid var(--do-low)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
