ALTER TABLE "listed_settings" ALTER COLUMN "home" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "about" text;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "notice" text;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "is_shown" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "banner" "bytea";--> statement-breakpoint
ALTER TABLE "listed_settings" ADD COLUMN "logo" "bytea";