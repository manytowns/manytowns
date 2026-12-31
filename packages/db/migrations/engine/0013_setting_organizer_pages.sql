CREATE TABLE "setting_inquiries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"setting" text,
	"setting_name" text NOT NULL,
	"purpose" text NOT NULL,
	"group_name" text NOT NULL,
	"role" text NOT NULL,
	"reply_email" text NOT NULL,
	"message" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "setting_inquiries_name_valid" CHECK (char_length(btrim("setting_inquiries"."setting_name")) between 1 and 160),
	CONSTRAINT "setting_inquiries_purpose_known" CHECK ("setting_inquiries"."purpose" in ('walkthrough', 'pilot', 'network')),
	CONSTRAINT "setting_inquiries_group_valid" CHECK (char_length(btrim("setting_inquiries"."group_name")) between 1 and 200),
	CONSTRAINT "setting_inquiries_role_valid" CHECK (char_length(btrim("setting_inquiries"."role")) between 1 and 120),
	CONSTRAINT "setting_inquiries_email_valid" CHECK (char_length("setting_inquiries"."reply_email") <= 254 and "setting_inquiries"."reply_email" ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'),
	CONSTRAINT "setting_inquiries_message_valid" CHECK (char_length(btrim("setting_inquiries"."message")) between 1 and 4000),
	CONSTRAINT "setting_inquiries_status_known" CHECK ("setting_inquiries"."status" in ('new', 'in-progress', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "page" jsonb;--> statement-breakpoint
ALTER TABLE "setting_inquiries" ADD CONSTRAINT "setting_inquiries_setting_listed_settings_setting_fk" FOREIGN KEY ("setting") REFERENCES "public"."listed_settings"("setting") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "setting_inquiries_status_created_idx" ON "setting_inquiries" USING btree ("status","created_at");--> statement-breakpoint
GRANT SELECT ON TABLE "setting_inquiries" TO manytowns_api_runtime;--> statement-breakpoint
GRANT INSERT ("id", "setting", "setting_name", "purpose", "group_name", "role", "reply_email", "message") ON TABLE "setting_inquiries" TO manytowns_api_runtime;--> statement-breakpoint
GRANT UPDATE ("status", "updated_at") ON TABLE "setting_inquiries" TO manytowns_api_runtime;
