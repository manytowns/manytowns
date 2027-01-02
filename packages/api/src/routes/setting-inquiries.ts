import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db } from "@manytowns/db";
import { canonicalBrowserOrigin, isTrustedBrowserRequest } from "../browser-origin.ts";
import type { ApiConfig } from "../config.ts";
import {
  createSettingInquiryForms,
  createSettingInquiryService,
  createSettingInquiryThrottle,
  type SettingInquiryKind,
  type SettingInquiryPurpose,
  type SettingInquiryService,
} from "../setting-inquiries.ts";
import { sendPublicPage, type PublicPage, type DirectoryConfig } from "./public-page.ts";
import { listSettings, type Setting } from "./world-lists.ts";

export interface SettingInquiryFormValues {
  groupName: string;
  role: string;
  replyEmail: string;
  purpose: string;
  message: string;
}
export type SettingInquiryFormErrors = Partial<
  Record<keyof SettingInquiryFormValues | "form", string>
>;
export interface SettingInquiryFormModel {
  kind: SettingInquiryKind;
  nonce: string;
  action: string;
  values: SettingInquiryFormValues;
  errors: SettingInquiryFormErrors;
}
export interface SettingInquiryRenderers {
  renderForm(setting: Setting, model: SettingInquiryFormModel): PublicPage;
  renderReceived(setting: Setting, kind: SettingInquiryKind): PublicPage;
}
interface SettingInquiryRouteDependencies extends SettingInquiryRenderers {
  service?: SettingInquiryService;
  settings?: () => Promise<Setting[]>;
  now?: () => number;
}

const LIMITS = { groupName: 200, role: 120, replyEmail: 254, purpose: 20, message: 4000 };
const CONTROLS = /[\u0000-\u001f\u007f]/u;
const MESSAGE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const FIELDS = [...Object.keys(LIMITS), "nonce", "website"];
type FormBody = Record<string, unknown>;

function object(value: unknown): FormBody {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as FormBody)
    : {};
}

/** Retain duplicate fields so they can be rejected, rather than picking a winner. */
function parsePublicForm(body: string): FormBody {
  const form = new URLSearchParams(body);
  const fields: FormBody = Object.create(null);
  for (const key of form.keys()) {
    if (Object.hasOwn(fields, key)) continue;
    const values = form.getAll(key);
    fields[key] = values.length === 1 ? values[0] : values;
  }
  return fields;
}

export function parseSettingInquiryForm(body: unknown, purposes: readonly SettingInquiryPurpose[]) {
  const input = object(body);
  const errors: SettingInquiryFormErrors = {};
  const values = Object.fromEntries(
    Object.entries(LIMITS).map(([key, most]) => [
      key,
      typeof input[key] === "string"
        ? input[key].replaceAll("\r\n", "\n").trim().slice(0, most)
        : "",
    ]),
  ) as unknown as SettingInquiryFormValues;
  if (Object.keys(input).some((key) => !FIELDS.includes(key))) {
    errors.form = "Please use the fields on this form.";
  }
  for (const [key, most] of Object.entries(LIMITS)) {
    const field = key as keyof SettingInquiryFormValues;
    const raw = input[key];
    if (typeof raw !== "string" || !raw.trim()) errors[field] = "Please fill in this field.";
    else if (raw.replaceAll("\r\n", "\n").trim().length > most) {
      errors[field] = `Use ${most} characters or fewer.`;
    } else if ((key === "message" ? MESSAGE_CONTROLS : CONTROLS).test(raw)) {
      errors[field] = "Please use plain text.";
    }
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(values.replyEmail)) {
    errors.replyEmail = "Enter an email address where we can reply.";
  }
  if (!purposes.includes(values.purpose as SettingInquiryPurpose)) {
    errors.purpose = "Choose one of the options on this form.";
  }
  if (input.website !== undefined && input.website !== "") {
    errors.form = "Please leave the website field empty and try again.";
  }
  return { values, errors };
}

function unavailable(reply: FastifyReply) {
  return reply.code(404).header("Cache-Control", "no-store").send();
}

/** Public forms are registered in their own Fastify scope, without player identity. */
export function registerSettingInquiryRoutes(
  app: FastifyInstance,
  config: DirectoryConfig & Pick<ApiConfig, "proxyAssertionToken">,
  db: Db,
  dependencies: SettingInquiryRouteDependencies,
): void {
  if (config.setting || config.worldLists?.keepsList !== true) return;
  const settings = dependencies.settings ?? (() => listSettings(db));
  const service = dependencies.service ?? createSettingInquiryService(db);
  const forms = createSettingInquiryForms(config.proxyAssertionToken, dependencies.now);
  const throttle = createSettingInquiryThrottle(dependencies.now);
  const expectedOrigin = canonicalBrowserOrigin(config.playUrl);
  const findSetting = async (name: string) =>
    (await settings()).find((one) => one.isShown && one.setting === name && one.page);
  const enabled = (setting: Setting, kind: SettingInquiryKind) =>
    kind === "network" ? Boolean(setting.page?.network) : Boolean(setting.page?.inquiry);
  const model = (
    setting: Setting,
    kind: SettingInquiryKind,
    values?: SettingInquiryFormValues,
    errors: SettingInquiryFormErrors = {},
  ): SettingInquiryFormModel => ({
    kind,
    action: `/settings/${encodeURIComponent(setting.setting)}/inquiries`,
    nonce: forms.issue(setting.setting, kind),
    values: values ?? {
      groupName: "",
      role: "",
      replyEmail: "",
      purpose: kind === "network" ? "network" : (setting.page?.inquiry.purposes[0] ?? ""),
      message: "",
    },
    errors,
  });

  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, parsePublicForm(body as string)),
  );
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("Cache-Control", "no-store");
    return payload;
  });

  for (const [path, kind] of [
    ["contact", "chapter"],
    ["network", "network"],
  ] as const) {
    app.get<{ Params: { setting: string } }>(
      `/settings/:setting/${path}`,
      async ({ params }, reply) => {
        const setting = await findSetting(params.setting);
        if (!setting || !enabled(setting, kind)) return unavailable(reply);
        return sendPublicPage(
          reply,
          config,
          dependencies.renderForm(setting, model(setting, kind)),
        );
      },
    );
  }

  app.post<{ Params: { setting: string }; Body: unknown }>(
    "/settings/:setting/inquiries",
    { bodyLimit: 65_536 },
    async (request, reply) => {
      const setting = await findSetting(request.params.setting);
      if (!setting) return unavailable(reply);
      if (!isTrustedBrowserRequest(request.method, request.headers, expectedOrigin)) {
        return reply.code(403).type("text/plain").send("Forbidden");
      }
      if (!throttle.consume(request.ip)) {
        return reply
          .code(429)
          .header("Retry-After", "3600")
          .type("text/plain")
          .send("Please try again later.");
      }
      if (
        request.headers["content-type"]?.split(";", 1)[0]?.trim() !==
        "application/x-www-form-urlencoded"
      ) {
        return reply.code(415).type("text/plain").send("Please use the form on this page.");
      }
      const body = object(request.body);
      const form = forms.read(body.nonce, setting.setting);
      const kind = form?.kind ?? (body.purpose === "network" ? "network" : "chapter");
      if (!enabled(setting, kind)) return unavailable(reply);
      const purposes = kind === "network" ? ["network" as const] : setting.page!.inquiry.purposes;
      const { values, errors } = parseSettingInquiryForm(body, purposes);
      if (!form) errors.form = "This form has expired. Review your answers and send it again.";
      const sendForm = (code: number) => {
        reply.code(code);
        const next = model(setting, kind, values, errors);
        // Keep the same id after an uncertain write failure. Retrying must not
        // create another request if the first insert reached the database.
        if (form) next.nonce = body.nonce as string;
        return sendPublicPage(reply, config, dependencies.renderForm(setting, next));
      };
      if (Object.keys(errors).length || !form) return sendForm(400);
      try {
        await service.receive({
          id: form.id,
          setting: setting.setting,
          settingName: setting.name,
          groupName: values.groupName,
          role: values.role,
          replyEmail: values.replyEmail,
          message: values.message,
          purpose: values.purpose as SettingInquiryPurpose,
        });
      } catch {
        // Database errors can contain submitted values. Log only the event.
        request.log.error(
          { event: "setting-inquiry-storage-failed" },
          "Setting inquiry could not be stored.",
        );
        errors.form = "Your request could not be saved. Please try again.";
        return sendForm(503);
      }
      return sendPublicPage(reply, config, dependencies.renderReceived(setting, kind));
    },
  );
}
