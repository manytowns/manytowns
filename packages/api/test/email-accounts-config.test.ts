import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertOnlySignIn, loadEmailAccounts } from "../src/accounts/email-accounts.ts";
import { renderNotice } from "../src/accounts/privacy-notice.ts";
import { signedOutPage } from "../src/accounts/signed-out-page.ts";
import { loadShowPoweredBy, type ApiConfig } from "../src/config.ts";

const on = { EMAIL_ACCOUNTS: "true", PRIVACY_NOTICE_FILE: "/notices/privacy.md" };

describe("the switch for email accounts", () => {
  it("is off unless asked for", () => {
    expect(loadEmailAccounts({})).toBeUndefined();
    expect(loadEmailAccounts({ EMAIL_ACCOUNTS: "false" })).toBeUndefined();
    expect(() => loadEmailAccounts({ EMAIL_ACCOUNTS: "yes" })).toThrow('"true" or "false"');
  });

  it("comes on with a privacy notice only", () => {
    expect(loadEmailAccounts(on)).toEqual({
      privacyNoticeFile: "/notices/privacy.md",
      services: [],
    });
    expect(() => loadEmailAccounts({ EMAIL_ACCOUNTS: "true" })).toThrow("PRIVACY_NOTICE_FILE");
  });

  it("knows the services the sign-in server has, and no other", () => {
    // What docker-compose.blank.yml makes of two pairs of keys, one pair, and none.
    const services = (names: string) => loadEmailAccounts({ ...on, SIGN_IN_WITH: names })?.services;
    expect(services("discord google")).toEqual(["discord", "google"]);
    expect(services(" google")).toEqual(["google"]);
    expect(services(" ")).toEqual([]);
    expect(() => services("discord constructor")).toThrow('"constructor"');
  });

  it("stops the start where people sign in another way", () => {
    const refused = "signs people in itself";
    expect(() => assertOnlySignIn({ hasOwnSignIn: true })).toThrow(refused);
    expect(() => assertOnlySignIn({ outsideAccount: {} as never })).toThrow(refused);
    expect(() => assertOnlySignIn({})).not.toThrow();
    expect(() => loadEmailAccounts({ ...on, DEMO_SITE: "true" })).toThrow("DEMO_SITE");
  });
});

describe("the sign-in server's half", () => {
  const root = new URL("../../../", import.meta.url);
  const read = (path: string) => readFileSync(new URL(path, root), "utf8");
  const accounts = read("infra/authentik/email-accounts/email-accounts.yaml");
  const services = read("infra/authentik/email-accounts/other-services.yaml");

  it("refuses beside any other sign-in, at each step that makes or changes an account", () => {
    expect(accounts).toMatch(/Source\.objects\.exclude\(managed=Source\.MANAGED_INBUILT\)/u);
    expect(accounts).toMatch(/if others\.exclude\(pk__in=ours\.values\("pk"\)\)\.exists\(\)/u);
    expect(accounts).toMatch(/open_here = ak_call_policy\("email-accounts-lock"\)/u);
    const bindings = accounts
      .split("\n  - model: ")
      .filter((entry) => entry.includes("policybinding\n"));
    const lock = bindings.filter((entry) => entry.includes("policy: !KeyOf lock\n"));
    expect(lock.map((entry) => /target: !KeyOf (\S+)/u.exec(entry)?.[1])).toEqual(["sign-up"]);
    const stops = bindings.filter((entry) => entry.includes("policy: !KeyOf must-stop\n"));
    expect(stops).toHaveLength(2);
    // An error in the check has to stop people too.
    for (const stop of stops) expect(stop).toContain("failure_result: true");
  });

  it("never matches somebody from another service by their address", () => {
    expect(services.match(/user_matching_mode: .*/gu)).toEqual([
      "user_matching_mode: identifier",
      "user_matching_mode: identifier",
    ]);
  });
});

describe("Powered by Manytowns", () => {
  const css = readFileSync(
    new URL("../../../infra/authentik/email-accounts/powered-by.css", import.meta.url),
    "utf8",
  );
  const page = (showPoweredBy: boolean) =>
    signedOutPage({
      brandName: "Mill & Co",
      appExternalUrl: "",
      playUrl: "",
      showPoweredBy,
    } as ApiConfig);

  it("goes under the game's own logo, only when the game asks for it", () => {
    expect(page(false)).toContain('/logo.webp" alt="Mill &amp; Co"');
    expect(page(false)).not.toContain("Powered by");
    expect(page(true)).toMatch(/logo\.webp"[^>]*><p class="powered-by">Powered by Manytowns</u);
    expect(css).toContain('content: "Powered by Manytowns"');
  });

  it("is off when empty, and refuses what the sign-in would take for a yes", () => {
    expect(loadShowPoweredBy({})).toBe(false);
    expect(loadShowPoweredBy({ SHOW_POWERED_BY: "" })).toBe(false);
    expect(loadShowPoweredBy({ SHOW_POWERED_BY: "true" })).toBe(true);
    expect(() => loadShowPoweredBy({ SHOW_POWERED_BY: "false" })).toThrow('"true" or empty');
  });
});

describe("the privacy notice", () => {
  it("shows headings, lists and links, and nothing else as HTML", () => {
    const { title, body } = renderNotice(
      "# Our notice\n\nRun by [us](mailto:us@example.test).\nReally.\n\n## Kept\n\n- One\n- <b>Two</b>\n\n[bad](javascript:alert(1))",
    );
    expect(title).toBe("Our notice");
    expect(body).toContain('<p>Run by <a href="mailto:us@example.test">us</a>. Really.</p>');
    expect(body).toContain("<h2>Kept</h2>");
    expect(body).toContain("<ul><li>One</li><li>&lt;b&gt;Two&lt;/b&gt;</li></ul>");
    expect(body).not.toContain('href="javascript');
  });

  it("keeps a list apart from the heading right above it", () => {
    expect(renderNotice("## Kept\n- One").body).toBe("<h2>Kept</h2>\n<ul><li>One</li></ul>");
  });
});
