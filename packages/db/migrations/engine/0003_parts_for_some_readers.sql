ALTER TABLE "paper_readers" ADD COLUMN "saw_lore" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "papers" ADD COLUMN "lore" text;--> statement-breakpoint
ALTER TABLE "plot_card_reads" ADD COLUMN "lores" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "plot_cards" ADD COLUMN "more" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "plot_cards" ADD COLUMN "seen_lore" text;--> statement-breakpoint
ALTER TABLE "plot_cards" ADD CONSTRAINT "plot_cards_seen_one_way" CHECK ("plot_cards"."seen_lore" is null or "plot_cards"."seen_by" = '[]'::jsonb);