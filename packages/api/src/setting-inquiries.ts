import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { desc, eq, schema, sql, type Db } from "@manytowns/db";

export type SettingInquiryPurpose = "walkthrough" | "pilot" | "network";
export type SettingInquiryStatus = "new" | "in-progress" | "closed";
export type SettingInquiryKind = "chapter" | "network";
export type SettingInquiry = typeof schema.settingInquiries.$inferSelect;
export type SettingInquirySummary = Pick<
  SettingInquiry,
  "id" | "settingName" | "purpose" | "groupName" | "role" | "status" | "createdAt"
>;
export type NewSettingInquiry = Pick<
  SettingInquiry,
  "id" | "setting" | "settingName" | "purpose" | "groupName" | "role" | "replyEmail" | "message"
>;

export interface SettingInquiryService {
  receive(input: NewSettingInquiry): Promise<void>;
  list(status: SettingInquiryStatus): Promise<SettingInquirySummary[]>;
  find(id: string): Promise<SettingInquiry | null>;
  setStatus(id: string, status: SettingInquiryStatus): Promise<boolean>;
}

/** Contact details stay in this inbox, never in a world or setting's public projection. */
export function createSettingInquiryService(db: Db): SettingInquiryService {
  const table = schema.settingInquiries;
  return {
    async receive(input) {
      // The signed form's random id is the primary key. A browser retry, even on
      // another replica, cannot create a second request or disclose the first.
      // A schema-wide Drizzle insert also names DEFAULT-valued status/timestamp
      // columns. The runtime may insert only the submitted answers, so name
      // those columns explicitly and let the database supply its own defaults.
      await db.execute(sql`
        INSERT INTO ${table}
          ("id", "setting", "setting_name", "purpose", "group_name", "role", "reply_email", "message")
        VALUES
          (${input.id}, ${input.setting}, ${input.settingName}, ${input.purpose},
           ${input.groupName}, ${input.role}, ${input.replyEmail}, ${input.message})
        ON CONFLICT ("id") DO NOTHING
      `);
    },
    async list(status) {
      return db
        .select({
          id: table.id,
          settingName: table.settingName,
          purpose: table.purpose,
          groupName: table.groupName,
          role: table.role,
          status: table.status,
          createdAt: table.createdAt,
        })
        .from(table)
        .where(eq(table.status, status))
        .orderBy(desc(table.createdAt), desc(table.id))
        .limit(100);
    },
    async find(id) {
      return (await db.query.settingInquiries.findFirst({ where: eq(table.id, id) })) ?? null;
    },
    async setStatus(id, status) {
      const rows = await db
        .update(table)
        .set({ status, updatedAt: new Date() })
        .where(eq(table.id, id))
        .returning({ id: table.id });
      return rows.length > 0;
    },
  };
}

export const SETTING_INQUIRY_FORM_LIFETIME_MS = 30 * 60_000;

/**
 * A short-lived, setting-bound form capability. Domain separation keeps this
 * use distinct from the proxy assertion itself. No submitted contact data is
 * signed, put in a cookie, or carried in a URL.
 */
export function createSettingInquiryForms(secret: string, now = Date.now) {
  const key = createHmac("sha256", secret).update("setting-inquiry-forms/key/v1").digest();
  const signature = (prefix: string, setting: string) =>
    createHmac("sha256", key).update(`${prefix}\n${setting}`).digest("base64url");
  return {
    issue(setting: string, kind: SettingInquiryKind): string {
      const prefix = `v1.${randomUUID()}.${now() + SETTING_INQUIRY_FORM_LIFETIME_MS}.${kind}`;
      return `${prefix}.${signature(prefix, setting)}`;
    },
    read(value: unknown, setting: string): { id: string; kind: SettingInquiryKind } | null {
      if (typeof value !== "string" || value.length > 200) return null;
      const match =
        /^(v1\.([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([0-9]{13})\.(chapter|network))\.([A-Za-z0-9_-]{43})$/u.exec(
          value,
        );
      if (!match) return null;
      const [, prefix, id, ends, kind, tag] = match;
      const expiresAt = Number(ends);
      const time = now();
      if (expiresAt <= time || expiresAt > time + SETTING_INQUIRY_FORM_LIFETIME_MS) return null;
      const expected = Buffer.from(signature(prefix!, setting));
      const supplied = Buffer.from(tag!);
      if (!timingSafeEqual(expected, supplied)) return null;
      return { id: id!, kind: kind as SettingInquiryKind };
    },
  };
}

/** Bounded process-local peer/global backstop; client-supplied IP headers are never trusted. */
export function createSettingInquiryThrottle(now = Date.now) {
  const clients = new Map<string, { startsAt: number; count: number }>();
  let global = { startsAt: now(), count: 0 };
  const period = 60 * 60_000;
  return {
    consume(ip: string): boolean {
      const time = now();
      if (global.startsAt + period <= time) global = { startsAt: time, count: 0 };
      for (const [key, entry] of clients) {
        if (entry.startsAt + period <= time) clients.delete(key);
      }
      const client = clients.get(ip) ?? { startsAt: time, count: 0 };
      // request.ip can be the shared proxy address. These are generous peer
      // limits; a deployment may add visitor limits at its trusted outer edge.
      if (
        global.count >= 600 ||
        client.count >= 300 ||
        (!clients.has(ip) && clients.size >= 1000)
      ) {
        return false;
      }
      client.count++;
      global.count++;
      clients.set(ip, client);
      return true;
    },
  };
}
