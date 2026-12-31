import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import { sendPublicPage } from "../src/routes/public-page.ts";
import {
  settingInquiryPage,
  settingInquiryReceivedPage,
} from "../src/routes/setting-inquiry-page.ts";
import type { SettingInquiryFormModel } from "../src/routes/setting-inquiries.ts";
import type { Setting } from "../src/routes/world-lists.ts";
import { settingPageProfileFixture } from "./support/setting-page-profile-fixture.ts";

const config = {
  brandName: "Manytowns",
  playUrl: "https://play.example.com",
  appExternalUrl: "https://app.example.com",
  hasAboutPage: true,
  worldLists: { keepsList: true },
} as ApiConfig;
const setting: Setting = {
  setting: "town",
  name: "A town",
  home: null,
  about: null,
  site: null,
  siteWords: null,
  notice: null,
  look: {},
  isShown: true,
  page: settingPageProfileFixture(),
  updatedAt: new Date(),
  has: new Set(),
};
const model: SettingInquiryFormModel = {
  kind: "chapter",
  action: "/settings/town/inquiries",
  nonce: "a-signed-nonce",
  values: { groupName: "", role: "", replyEmail: "", purpose: "walkthrough", message: "" },
  errors: {},
};

describe("the public inquiry presentation", () => {
  it("uses a native on-site POST form with no scripts or public recipient", async () => {
    const app = Fastify();
    app.get("/form", (_request, reply) =>
      sendPublicPage(reply, config, settingInquiryPage(setting, model)),
    );
    const response = await app.inject("/form");
    await app.close();
    expect(response.headers["content-security-policy"]).toContain("form-action 'self'");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["referrer-policy"]).toBe("same-origin");
    expect(response.body).toContain('method="post" action="/settings/town/inquiries"');
    expect(response.body).toContain('name="nonce" value="a-signed-nonce"');
    expect(response.body).toContain('name="website" type="text" value="" tabindex="-1"');
    expect(response.body).not.toContain("mailto:");
    expect(response.body).not.toContain("<script");
    expect(response.body).not.toContain("email sent");
  });

  it("escapes retained input and connects errors to their fields", () => {
    const page = settingInquiryPage(setting, {
      ...model,
      values: {
        ...model.values,
        groupName: '\"><img src=x>',
        message: "</textarea><script>bad</script>",
      },
      errors: { groupName: "Check this name.", purpose: "Choose an option." },
    });
    expect(page.body).toContain("&quot;&gt;&lt;img src=x&gt;");
    expect(page.body).toContain("&lt;/textarea&gt;&lt;script&gt;bad&lt;/script&gt;");
    expect(page.body).toContain('href="#groupName"');
    expect(page.body).toContain('aria-describedby="groupName-error"');
    expect(page.body).toContain('id="groupName-error"');
    expect(page.body).toContain('id="purpose"');
    expect(page.body).not.toContain("<script>");
  });

  it("keeps organization evaluation distinct and receipts free of submitted details", () => {
    const organization = {
      ...setting,
      page: {
        ...setting.page!,
        network: {
          title: "Organization evaluation",
          text: "Plan an evaluation.",
          button: "Discuss it",
        },
      },
    };
    const page = settingInquiryPage(organization, { ...model, kind: "network" });
    expect(page.path).toBe("/settings/town/network");
    expect(page.body).toContain('name="purpose" value="network"');
    expect(page.body).not.toContain('value="pilot"');
    expect(page.body).toContain("Organization</label>");
    const receipt = settingInquiryReceivedPage(setting, "chapter");
    expect(receipt.forms).toBeUndefined();
    expect(receipt.lead).toContain("private inbox");
    expect(receipt.body).not.toContain("<form");
  });
});
