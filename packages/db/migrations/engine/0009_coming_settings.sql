CREATE TABLE "listed_setting_files" (
	"setting" text NOT NULL,
	"kind" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "listed_setting_files_setting_kind_pk" PRIMARY KEY("setting","kind"),
	CONSTRAINT "listed_setting_files_kind_known" CHECK ("listed_setting_files"."kind" in ('banner', 'phone', 'logo', 'panel', 'post', 'font', 'license'))
);
--> statement-breakpoint
ALTER TABLE "listed_settings" ALTER COLUMN "home" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "about" text;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "site" text;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "site_words" text;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "notice" text;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "is_shown" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "look" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "listed_setting_files" ADD CONSTRAINT "listed_setting_files_setting_listed_settings_setting_fk" FOREIGN KEY ("setting") REFERENCES "public"."listed_settings"("setting") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD CONSTRAINT "listed_settings_site_valid" CHECK ("listed_settings"."site" ~ '^https://[^[:space:]]+$');--> statement-breakpoint
ALTER TABLE "listed_settings" ADD CONSTRAINT "listed_settings_site_has_words" CHECK (("listed_settings"."site" is null) = ("listed_settings"."site_words" is null));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "listed_setting_files" TO manytowns_api_runtime;
