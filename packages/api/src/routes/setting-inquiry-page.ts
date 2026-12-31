/** Public inquiry forms never expose the people or addresses that receive them. */
import type { SettingInquiryKind } from "../setting-inquiries.ts";
import { esc } from "./_layout.ts";
import type { PublicPage } from "./public-page.ts";
import type { SettingInquiryFormModel, SettingInquiryFormValues } from "./setting-inquiries.ts";
import { SETTING_PROFILE_STYLE } from "./setting-profile-page.ts";
import { settingAppearance } from "./setting-presentation.ts";
import type { Setting } from "./world-lists.ts";

const FORM_STYLE = `<style>
  .top-profile:has(+main .inquiry-page){padding-bottom:1.5rem;gap:1.5rem}
  .top-profile:has(+main .inquiry-page) .login-logo{max-height:4rem;margin-bottom:1rem}
  .top-profile:has(+main .inquiry-page) h1{max-width:48rem;font-size:clamp(2rem,3vw,2.6rem)}
  .top-profile:has(+main .inquiry-page) .lead{max-width:46rem;margin-bottom:0}
  .inquiry-page{max-width:58rem}
  .inquiry-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,.45fr);gap:2.5rem;align-items:start}
  .inquiry-form{min-width:0}
  .inquiry-form .inquiry-field{margin-bottom:1.4rem}
  .inquiry-form label,.inquiry-form legend{display:block;font:700 1rem/1.5 var(--font-body);color:var(--do-ink);margin-bottom:.4rem}
  .inquiry-form input:not([type=radio]),.inquiry-form textarea{display:block;width:100%;max-width:100%;font:400 1rem/1.5 var(--font-body);color:var(--do-ink);background:var(--do-black);border:1px solid var(--do-line-2);border-radius:3px;padding:.7rem .8rem;min-height:48px}
  .inquiry-form textarea{min-height:10rem;resize:vertical}
  .inquiry-form input:focus-visible,.inquiry-form textarea:focus-visible{outline:var(--focus-ring);outline-offset:3px}
  .inquiry-form [aria-invalid=true]{border-color:var(--do-low)}
  .inquiry-form .inquiry-hint{font-size:.875rem;color:var(--do-dim);margin:0 0 .5rem}
  .inquiry-form .inquiry-error{font-size:.9rem;color:var(--do-low);margin:.4rem 0 0}
  .inquiry-form fieldset{border:0;padding:0;min-width:0}
  .inquiry-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.7rem}
  .inquiry-options label{display:flex;align-items:center;gap:.6rem;padding:.8rem;border:1px solid var(--do-line-2);background:var(--do-panel);cursor:pointer;font-weight:400;margin:0;min-height:48px}
  .inquiry-options label:has(:checked){border-color:var(--do-amber);background:var(--do-amber-wash)}
  .inquiry-options input[type=radio]{appearance:auto;accent-color:var(--do-amber);width:1.1rem;height:1.1rem;flex:0 0 auto;margin:0}
  .inquiry-form .inquiry-submit{display:flex;align-items:center;flex-wrap:wrap;gap:1rem;margin-top:1.5rem}
  .inquiry-form .btn{font-size:1rem;padding:.8rem 1.2rem;min-height:48px;cursor:pointer}
  .inquiry-side{padding:1.5rem;background:var(--do-panel);border-top:2px solid var(--do-amber);font-size:.95rem}
  .inquiry-side h2{font:700 1.1rem/1.4 var(--font-body);margin-bottom:.7rem}
  .inquiry-side p:last-child{margin:0}
  .inquiry-errors{padding:1.25rem;border:1px solid var(--do-low);background:var(--do-low-wash);margin-bottom:1.5rem}
  .inquiry-errors h2{font:700 1.1rem/1.4 var(--font-body);color:var(--do-ink);margin-bottom:.5rem}
  .inquiry-errors ul{list-style:disc;padding-left:1.25rem}
  .inquiry-errors a{color:var(--do-ink)}
  .inquiry-form .inquiry-trap{display:none}
  .inquiry-receipt{padding:1.5rem;border:1px solid var(--do-line-2);border-top:2px solid var(--do-amber);background:var(--do-panel);max-width:42rem}
  .inquiry-receipt h2{font:700 1.3rem/1.4 var(--font-body);margin-bottom:.75rem}
  @container profile-content (max-width:42rem){.inquiry-layout{grid-template-columns:minmax(0,1fr);gap:1.5rem}.inquiry-side{padding:20px}.inquiry-options{grid-template-columns:minmax(0,1fr)}}
</style>`;

function inquiryShell(
  setting: Setting,
  kind: SettingInquiryKind,
): Pick<PublicPage, "identity" | "variant" | "picturesFrom" | "cache" | "eyebrow"> {
  const art = settingAppearance(setting);
  return {
    identity: { name: setting.name, logo: art.logo },
    variant: "profile",
    picturesFrom: art.picturesFrom,
    cache: "no-store",
    eyebrow: kind === "network" ? "Organization and network evaluation" : setting.page?.audience,
  };
}

export function settingInquiryPage(setting: Setting, model: SettingInquiryFormModel): PublicPage {
  const profile = setting.page;
  if (!profile) throw new Error("A published profile is required for an inquiry page");
  const network = model.kind === "network";
  const path = `/settings/${setting.setting}` as const;
  const labels: Record<keyof SettingInquiryFormValues, string> = {
    groupName: network ? "Organization" : "Game or group",
    role: "Your role",
    replyEmail: "Reply email",
    purpose: "What would you like to do?",
    message: "What would you like to evaluate?",
  };
  const invalid = (field: keyof SettingInquiryFormValues) =>
    model.errors[field]
      ? ` aria-invalid="true" aria-describedby="${field}-error${field === "message" ? " message-hint" : ""}"`
      : field === "message"
        ? ' aria-describedby="message-hint"'
        : "";
  const error = (field: keyof SettingInquiryFormValues) =>
    model.errors[field]
      ? `<p class="inquiry-error" id="${field}-error">${esc(model.errors[field])}</p>`
      : "";
  const input = (
    field: "groupName" | "role" | "replyEmail",
    most: number,
    type = "text",
    autocomplete = "off",
  ) =>
    `<div class="inquiry-field"><label for="${field}">${labels[field]}</label><input id="${field}" name="${field}" type="${type}" autocomplete="${autocomplete}" maxlength="${most}" value="${esc(model.values[field])}" required${invalid(field)}>${error(field)}</div>`;
  const purposeWords = { walkthrough: "Guided demo", pilot: "Group pilot" } as const;
  const errors = Object.entries(model.errors).filter(([, value]) => value);
  return {
    ...inquiryShell(setting, model.kind),
    path: `${path}/${network ? "network" : "contact"}`,
    title: network
      ? `Evaluate ${setting.name} for your organization`
      : `Request a ${setting.name} demo or pilot`,
    headline: network
      ? (profile.network?.title ?? "Evaluate this for your organization")
      : profile.inquiry.title,
    lead: esc(
      network
        ? (profile.network?.text ?? "Tell us what your organization needs to evaluate.")
        : profile.inquiry.text,
    ),
    forms: true,
    body: `${SETTING_PROFILE_STYLE}${FORM_STYLE}<div class="setting-profile inquiry-page">
      ${errors.length ? `<div class="inquiry-errors" role="alert"><h2>Check your request</h2><ul>${errors.map(([field, words]) => `<li>${field === "form" ? esc(words) : `<a href="#${field}">${labels[field as keyof SettingInquiryFormValues]}: ${esc(words)}</a>`}</li>`).join("")}</ul></div>` : ""}
      <div class="inquiry-layout"><form class="inquiry-form" method="post" action="${esc(model.action)}">
        <input type="hidden" name="nonce" value="${esc(model.nonce)}">
        <div class="inquiry-trap" aria-hidden="true"><label for="website">Leave this empty</label><input id="website" name="website" type="text" value="" tabindex="-1" autocomplete="off"></div>
        <p class="inquiry-hint">All fields are required.</p>
        ${input("groupName", 200, "text", "organization")}${input("role", 120, "text", "organization-title")}${input("replyEmail", 254, "email", "email")}
        ${network ? '<input type="hidden" name="purpose" value="network">' : `<fieldset id="purpose" class="inquiry-field"${invalid("purpose")}><legend>${labels.purpose}</legend><div class="inquiry-options">${profile.inquiry.purposes.map((purpose) => `<label><input type="radio" name="purpose" value="${purpose}"${model.values.purpose === purpose ? " checked" : ""} required>${purposeWords[purpose]}</label>`).join("")}</div>${error("purpose")}</fieldset>`}
        <div class="inquiry-field"><label for="message">${labels.message}</label><p class="inquiry-hint" id="message-hint">Tell us which player or staff workflows matter to you, or what you need to check before a pilot. Please leave out passwords, player records and private agreements.</p><textarea id="message" name="message" rows="6" maxlength="4000" required${invalid("message")}>${esc(model.values.message)}</textarea>${error("message")}</div>
        <p class="inquiry-hint">Your request and reply address are stored in a private staff inbox so the team can respond.</p>
        <div class="inquiry-submit"><button class="btn btn-primary" type="submit">Send request</button><a href="${path}">Back to ${esc(setting.name)}</a></div>
      </form><aside class="inquiry-side" aria-labelledby="next-title"><h2 id="next-title">Start with a conversation.</h2><p>${network ? "Tell us what you need to assess across your organization. This request is separate from an individual game’s demo or pilot." : "A demo uses sample data. For a pilot, we can define the scenes, staff tools and record connections you want to evaluate."}</p><p>Sending this form does not book an event or authorize access to official records.</p></aside></div>
    </div>`,
  };
}

export function settingInquiryReceivedPage(setting: Setting, kind: SettingInquiryKind): PublicPage {
  const path = `/settings/${setting.setting}` as const;
  return {
    ...inquiryShell(setting, kind),
    path: `${path}/${kind === "network" ? "network" : "contact"}`,
    title: "Request received",
    headline: "Request received.",
    lead: "Your request is in the team’s private inbox.",
    body: `${SETTING_PROFILE_STYLE}${FORM_STYLE}<div class="setting-profile inquiry-page"><div class="inquiry-receipt"><h2>Thanks for telling us about your ${kind === "network" ? "organization" : "group"}.</h2><p>The team can use the reply address you provided to continue the conversation.</p><a href="${path}">Back to ${esc(setting.name)}</a></div></div>`,
  };
}
