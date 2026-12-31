import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { listedSettings } from "./other-worlds.ts";

/** Requests from a public setting page. Only directory staff may read or change them. */
export const settingInquiries = pgTable(
  "setting_inquiries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** A request stays in the private inbox if its public setting is removed. */
    setting: text("setting").references(() => listedSettings.setting, { onDelete: "set null" }),
    settingName: text("setting_name").notNull(),
    purpose: text("purpose", { enum: ["walkthrough", "pilot", "network"] }).notNull(),
    groupName: text("group_name").notNull(),
    role: text("role").notNull(),
    replyEmail: text("reply_email").notNull(),
    message: text("message").notNull(),
    status: text("status", { enum: ["new", "in-progress", "closed"] }).notNull().default("new"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("setting_inquiries_name_valid", sql`char_length(btrim(${t.settingName})) between 1 and 160`),
    check("setting_inquiries_purpose_known", sql`${t.purpose} in ('walkthrough', 'pilot', 'network')`),
    check("setting_inquiries_group_valid", sql`char_length(btrim(${t.groupName})) between 1 and 200`),
    check("setting_inquiries_role_valid", sql`char_length(btrim(${t.role})) between 1 and 120`),
    check("setting_inquiries_email_valid", sql`char_length(${t.replyEmail}) <= 254 and ${t.replyEmail} ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'`),
    check("setting_inquiries_message_valid", sql`char_length(btrim(${t.message})) between 1 and 4000`),
    check("setting_inquiries_status_known", sql`${t.status} in ('new', 'in-progress', 'closed')`),
    index("setting_inquiries_status_created_idx").on(t.status, t.createdAt),
  ],
);
