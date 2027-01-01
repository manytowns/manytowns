import { readFileSync } from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../src/config.ts";
import {
  createSettingInquiryForms,
  createSettingInquiryThrottle,
  SETTING_INQUIRY_FORM_LIFETIME_MS,
  type SettingInquiryService,
} from "../src/setting-inquiries.ts";
import {
  parseSettingInquiryForm,
  registerSettingInquiryRoutes,
  type SettingInquiryFormModel,
} from "../src/routes/setting-inquiries.ts";
import type { Setting } from "../src/routes/world-lists.ts";
import { TEST_PROXY_ASSERTION_TOKEN } from "./internal-secret-fixture.ts";

const config = {
  brandName: "Manytowns",
  playUrl: "https://play.example.com",
  appExternalUrl: "https://app.example.com",
  proxyAssertionToken: TEST_PROXY_ASSERTION_TOKEN,
  worldLists: { keepsList: true },
} as ApiConfig;
const profile = {
  format: 1 as const,
  audience: "Chapter runners",
  headline: "A shared town for your group",
  lead: "See the rules and staff tools.",
  hero: {
    src: "https://images.example.com/guide.webp",
    alt: "Staff tools",
    caption: "Sample data",
  },
  proof: [{ title: "Staff tools", text: "Guide a scene." }],
  facts: [{ title: "Your group", text: "Choose who can enter." }],
  faq: [{ question: "How do we try it?", answer: "Ask for a walkthrough." }],
  inquiry: {
    title: "Try it",
    text: "Tell us about your group.",
    button: "Ask",
    purposes: ["walkthrough", "pilot"] as ("walkthrough" | "pilot")[],
  },
  network: { title: "Network evaluation", text: "Talk about several chapters.", button: "Ask" },
};
const setting = (change: Partial<Setting> = {}): Setting => ({
  setting: "mill-valley",
  name: "Mill valley",
  home: null,
  about: null,
  site: null,
  siteWords: null,
  notice: null,
  look: {},
  isShown: true,
  updatedAt: new Date(),
  has: new Set(),
  page: profile,
  ...change,
});
const valid = {
  groupName: "River chapter",
  role: "Chapter runner",
  replyEmail: "runner@example.com",
  purpose: "pilot",
  message: "We want to try a scene with our staff.",
  website: "",
};
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function harness(settings = [setting()], options: Partial<ApiConfig> = {}) {
  const app = Fastify();
  apps.push(app);
  const service: SettingInquiryService = {
    receive: vi.fn(async () => {}),
    list: vi.fn(async () => []),
    find: vi.fn(async () => null),
    setStatus: vi.fn(async () => false),
  };
  let form: SettingInquiryFormModel;
  let now = Date.now();
  await app.register(async (scope) =>
    registerSettingInquiryRoutes(scope, { ...config, ...options }, {} as Db, {
      service,
      settings: async () => settings,
      now: () => now,
      renderForm: (_setting, model) => {
        form = model;
        return {
          path: `/settings/mill-valley/contact`,
          title: "Ask about a chapter",
          lead: "Private request",
          body: "<form></form>",
          cache: "no-store",
          forms: true,
        };
      },
      renderReceived: () => ({
        path: "/settings/mill-valley/contact",
        title: "Request received",
        lead: "Your request was received privately.",
        body: "<p>Thank you.</p>",
        cache: "no-store",
      }),
    }),
  );
  await app.ready();
  return {
    app,
    service,
    get form() {
      return form;
    },
    later(milliseconds: number) {
      now += milliseconds;
    },
    async open(path = "contact") {
      return app.inject({ url: `/settings/mill-valley/${path}` });
    },
    async post(fields: Record<string, string> = {}, headers: Record<string, string> = {}) {
      return app.inject({
        method: "POST",
        url: "/settings/mill-valley/inquiries",
        headers: {
          origin: config.playUrl,
          "content-type": "application/x-www-form-urlencoded",
          ...headers,
        },
        payload: new URLSearchParams({ ...valid, nonce: form?.nonce ?? "", ...fields }).toString(),
      });
    },
  };
}

describe("private setting inquiry forms", () => {
  it("shows separate chapter and network forms, and receives no player identity", async () => {
    const h = await harness();
    const response = await h.open();
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-security-policy"]).toContain("form-action 'self'");
    expect(h.form.kind).toBe("chapter");
    expect(h.form.values.purpose).toBe("walkthrough");
    expect(h.form.action).toBe("/settings/mill-valley/inquiries");
    const chapterNonce = h.form.nonce;
    await h.open("network");
    expect(h.form.kind).toBe("network");
    expect(h.form.values.purpose).toBe("network");
    expect(h.form.nonce).not.toBe(chapterNonce);
    const sent = await h.post({ purpose: "network" });
    expect(sent.statusCode).toBe(200);
    expect(h.service.receive).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "network", setting: "mill-valley" }),
    );
  });

  it("returns the same empty uncached 404 for hidden, unknown and disabled pages", async () => {
    const h = await harness([
      setting({ isShown: false }),
      setting({ setting: "no-profile", page: null }),
      setting({ setting: "chapter-only", page: { ...profile, network: undefined } }),
    ]);
    for (const path of [
      "mill-valley/contact",
      "mill-valley/network",
      "missing/contact",
      "no-profile/contact",
      "chapter-only/network",
    ]) {
      const response = await h.app.inject({ url: `/settings/${path}` });
      expect([response.statusCode, response.body, response.headers["cache-control"]]).toEqual([
        404,
        "",
        "no-store",
      ]);
    }
    for (const name of ["mill-valley", "missing", "no-profile"]) {
      const response = await h.app.inject({
        method: "POST",
        url: `/settings/${name}/inquiries`,
        headers: { origin: config.playUrl, "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams(valid).toString(),
      });
      expect([response.statusCode, response.body, response.headers["cache-control"]]).toEqual([
        404,
        "",
        "no-store",
      ]);
    }
    expect(h.service.receive).not.toHaveBeenCalled();
  });

  it("stores bounded contact details and never returns them in the receipt", async () => {
    const h = await harness();
    await h.open();
    const response = await h.post();
    expect(response.statusCode).toBe(200);
    const { website: _website, ...submitted } = valid;
    expect(h.service.receive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(submitted));
    expect(response.body).not.toContain(valid.replyEmail);
    expect(response.body).not.toContain(valid.message);
    expect(response.body).not.toContain(valid.groupName);
    expect(response.headers.location).toBeUndefined();
  });

  it("requires the play origin even with spoofed identity or the app origin", async () => {
    const h = await harness();
    await h.open();
    for (const origin of [config.appExternalUrl, "https://other.example.com", "null", ""]) {
      const response = await h.post(
        {},
        { origin, "x-authentik-uid": "staff", "x-authentik-email": "staff@example.com" },
      );
      expect(response.statusCode).toBe(403);
    }
    const response = await h.app.inject({
      method: "POST",
      url: "/settings/mill-valley/inquiries",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        referer: `${config.playUrl}/settings/mill-valley/contact`,
      },
      payload: new URLSearchParams({ ...valid, nonce: h.form.nonce }).toString(),
    });
    expect(response.statusCode).toBe(200);
    expect(h.service.receive).toHaveBeenCalledTimes(1);
  });

  it("requires a setting-bound unexpired form and validates the enabled purpose", async () => {
    const h = await harness();
    await h.open();
    expect((await h.post({ nonce: "bad" })).statusCode).toBe(400);
    expect((await h.post({ purpose: "network" })).statusCode).toBe(400);
    expect(h.form.errors.purpose).toBeDefined();
    const other = createSettingInquiryForms(TEST_PROXY_ASSERTION_TOKEN).issue(
      "another-setting",
      "chapter",
    );
    expect((await h.post({ nonce: other })).statusCode).toBe(400);
    h.later(SETTING_INQUIRY_FORM_LIFETIME_MS + 1);
    expect((await h.post()).statusCode).toBe(400);
    expect(h.form.errors.form).toContain("expired");
    expect(h.service.receive).not.toHaveBeenCalled();
  });

  it("rejects repeated fields, overlong values, controls and the honeypot", async () => {
    const h = await harness();
    await h.open();
    const invalid: Record<string, string>[] = [
      { groupName: "x".repeat(201) },
      { message: "x".repeat(4001) },
      { role: "Staff\u0000" },
      { replyEmail: "not-an-address" },
      { website: "https://spam.example.com" },
    ];
    for (const fields of invalid) {
      expect((await h.post(fields)).statusCode).toBe(400);
    }
    const response = await h.app.inject({
      method: "POST",
      url: "/settings/mill-valley/inquiries",
      headers: { origin: config.playUrl, "content-type": "application/x-www-form-urlencoded" },
      payload: `${new URLSearchParams({ ...valid, nonce: h.form.nonce }).toString()}&replyEmail=other%40example.com`,
    });
    expect(response.statusCode).toBe(400);
    expect(h.service.receive).not.toHaveBeenCalled();
  });

  it("rejects JSON and oversized bodies without storing a request", async () => {
    const h = await harness();
    await h.open();
    const json = await h.app.inject({
      method: "POST",
      url: "/settings/mill-valley/inquiries",
      headers: { origin: config.playUrl },
      payload: { ...valid, nonce: h.form.nonce },
    });
    expect(json.statusCode).toBe(415);
    expect((await h.post({ message: "x".repeat(65_536) })).statusCode).toBe(413);
    expect(h.service.receive).not.toHaveBeenCalled();
  });

  it("reports storage failures truthfully without exposing database details", async () => {
    const h = await harness();
    await h.open();
    vi.mocked(h.service.receive).mockRejectedValueOnce(
      new Error(`database contains ${valid.replyEmail}`),
    );
    const nonce = h.form.nonce;
    const response = await h.post();
    expect(response.statusCode).toBe(503);
    expect(h.form.errors.form).toContain("could not be saved");
    expect(response.body).not.toContain("database contains");
    expect(h.form.nonce).toBe(nonce);
  });

  it("applies the request throttle before another inbox write", async () => {
    const h = await harness();
    await h.open();
    for (let index = 0; index < 300; index++) expect((await h.post()).statusCode).toBe(200);
    const limited = await h.post();
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBe("3600");
    expect(limited.headers["cache-control"]).toBe("no-store");
    expect(h.service.receive).toHaveBeenCalledTimes(300);
  });
});

describe("inquiry validation and admission", () => {
  it("proxies only the exact public inquiry POST path", () => {
    const compose = readFileSync(new URL("../../../docker-compose.yml", import.meta.url), "utf8");
    const rule = compose.match(/traefik\.http\.routers\.setting-inquiries\.rule: "([^"]+)"/u)?.[1];
    expect(rule).toContain("Host(`${PLAY_DOMAIN}`)");
    expect(rule).toContain("Method(`POST`)");
    expect(rule).not.toContain("PathPrefix");
    const pattern = rule?.match(/PathRegexp\(`([^`]+)`\)/u)?.[1];
    expect(pattern).toBeDefined();
    const path = new RegExp(pattern!.replaceAll("$$", "$"));
    expect(path.test("/settings/mill-valley/inquiries")).toBe(true);
    for (const address of [
      "/settings/mill-valley",
      "/settings/mill-valley/edit",
      "/settings/mill-valley/inquiries/more",
      "/prefix/settings/mill-valley/inquiries",
      "/settings/mill-valley/other/inquiries",
    ]) {
      expect(path.test(address), address).toBe(false);
    }
  });
  it("keeps free text plain and does not coerce arrays or unknown fields", () => {
    expect(
      parseSettingInquiryForm({ ...valid, message: "First line\r\nSecond line" }, ["pilot"]).values
        .message,
    ).toBe("First line\nSecond line");
    const result = parseSettingInquiryForm({ ...valid, groupName: ["A", "B"], extra: "bad" }, [
      "pilot",
    ]);
    expect(result.errors.groupName).toBeDefined();
    expect(result.errors.form).toBeDefined();
  });

  it("checks signed form scope, tampering, expiry and kind", () => {
    let now = Date.now();
    const forms = createSettingInquiryForms(TEST_PROXY_ASSERTION_TOKEN, () => now);
    const token = forms.issue("town", "network");
    expect(forms.read(token, "town")).toMatchObject({ kind: "network" });
    expect(forms.read(token, "other")).toBeNull();
    expect(forms.read(`${token.slice(0, -1)}!`, "town")).toBeNull();
    expect(forms.read(token.replace("network", "chapter"), "town")).toBeNull();
    now += SETTING_INQUIRY_FORM_LIFETIME_MS;
    expect(forms.read(token, "town")).toBeNull();
  });

  it("bounds both peer and global admission and recovers after an hour", () => {
    let now = 0;
    const throttle = createSettingInquiryThrottle(() => now);
    for (let index = 0; index < 300; index++) expect(throttle.consume("one")).toBe(true);
    expect(throttle.consume("one")).toBe(false);
    for (let index = 0; index < 300; index++)
      expect(throttle.consume(`client-${index}`)).toBe(true);
    expect(throttle.consume("new-client")).toBe(false);
    now += 60 * 60_000;
    expect(throttle.consume("one")).toBe(true);
  });
});
