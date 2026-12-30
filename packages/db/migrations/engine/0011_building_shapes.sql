CREATE TABLE "building_shapes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"shape" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "building_shapes_name_nonempty" CHECK (btrim("building_shapes"."name") <> '')
);
--> statement-breakpoint
ALTER TABLE "building_shapes" ADD CONSTRAINT "building_shapes_created_by_players_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "building_shapes_name_unique" ON "building_shapes" USING btree (lower("name"));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE "building_shapes" TO manytowns_api_runtime;
