CREATE TYPE "public"."asset_audit_actor_kind" AS ENUM('system', 'staff');--> statement-breakpoint
CREATE TYPE "public"."asset_availability_state" AS ENUM('draft', 'live', 'disabled', 'retired');--> statement-breakpoint
CREATE TYPE "public"."asset_health_status" AS ENUM('pending', 'healthy', 'invalid', 'orphaned');--> statement-breakpoint
CREATE TYPE "public"."asset_moderation_state" AS ENUM('draft', 'live');--> statement-breakpoint
CREATE TYPE "public"."asset_source" AS ENUM('compiler', 'staff');--> statement-breakpoint
CREATE TYPE "public"."asset_tier" AS ENUM('public', 'staff', 'gm');--> statement-breakpoint
CREATE TYPE "public"."asset_type" AS ENUM('world_prop', 'avatar_layer');--> statement-breakpoint
CREATE TYPE "public"."body_base" AS ENUM('human', 'zombie', 'skeleton');--> statement-breakpoint
CREATE TYPE "public"."character_status" AS ENUM('active', 'inactive', 'retired', 'dead');--> statement-breakpoint
CREATE TYPE "public"."conduct_report_category" AS ENUM('harassment', 'impersonation', 'cheating', 'other');--> statement-breakpoint
CREATE TYPE "public"."conduct_report_status" AS ENUM('new', 'reviewing', 'needs_info', 'actioned', 'declined');--> statement-breakpoint
CREATE TYPE "public"."module_signup_status" AS ENUM('signed_up', 'waitlisted', 'withdrawn', 'attended');--> statement-breakpoint
CREATE TYPE "public"."npc_lifecycle" AS ENUM('always', 'scheduled', 'summoned');--> statement-breakpoint
CREATE TYPE "public"."npc_runtime_state" AS ENUM('stopped', 'starting', 'running', 'failed');--> statement-breakpoint
CREATE TYPE "public"."overlay_policy" AS ENUM('regenerate', 'merge', 'frozen');--> statement-breakpoint
CREATE TYPE "public"."plot_type" AS ENUM('home', 'shop', 'market');--> statement-breakpoint
CREATE TYPE "public"."registry_audit_actor_kind" AS ENUM('system', 'staff');--> statement-breakpoint
CREATE TYPE "public"."room_source" AS ENUM('compiler', 'staff', 'module', 'claimed');--> statement-breakpoint
CREATE TYPE "public"."room_visibility" AS ENUM('public', 'staff');--> statement-breakpoint
CREATE TYPE "public"."whisper_unseal_kind" AS ENUM('report', 'break_glass');--> statement-breakpoint
CREATE TYPE "public"."feedback_github_sync_mode" AS ENUM('follow', 'manual');--> statement-breakpoint
CREATE TYPE "public"."feedback_notification_kind" AS ENUM('needs_info', 'shipped', 'declined', 'reopened');--> statement-breakpoint
CREATE TYPE "public"."feedback_status" AS ENUM('new', 'triaged', 'linked', 'shipped', 'declined', 'duplicate');--> statement-breakpoint
CREATE TYPE "public"."feedback_status_source" AS ENUM('platform', 'github');--> statement-breakpoint
CREATE TYPE "public"."feedback_type" AS ENUM('bug', 'feature', 'asset');--> statement-breakpoint
CREATE TYPE "public"."feedback_visibility" AS ENUM('staff', 'public');--> statement-breakpoint
CREATE TYPE "public"."feedback_asset_classification_state" AS ENUM('classified', 'needs_manual_classification');--> statement-breakpoint
CREATE TYPE "public"."feedback_asset_handoff_state" AS ENUM('prepared', 'claimed', 'accepted', 'rejected', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."feedback_asset_license_decision" AS ENUM('approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."feedback_asset_route" AS ENUM('avatar_layer', 'world_prop');--> statement-breakpoint
CREATE TYPE "public"."feedback_asset_source_use" AS ENUM('direct_source', 'reference_only', 'derivative_reference', 'concept_only', 'commissioned_original');--> statement-breakpoint
CREATE TYPE "public"."feedback_attachment_state" AS ENUM('pending', 'ready', 'purged');--> statement-breakpoint
CREATE TYPE "public"."feedback_roadmap_lane" AS ENUM('considering', 'planned', 'in_progress');--> statement-breakpoint
CREATE TYPE "public"."feedback_github_delivery_result" AS ENUM('processed', 'duplicate', 'ignored', 'stale', 'conflict');--> statement-breakpoint
CREATE TYPE "public"."feedback_notification_delivery_state" AS ENUM('pending', 'leased', 'delivered', 'suppressed', 'dead');--> statement-breakpoint
CREATE TYPE "public"."player_ban_scope" AS ENUM('world', 'room');--> statement-breakpoint
CREATE TABLE "character_appearance" (
	"character_id" uuid PRIMARY KEY NOT NULL,
	"body_base" "body_base" DEFAULT 'human' NOT NULL,
	"body_type" text DEFAULT 'male' NOT NULL,
	"skin_tint" text NOT NULL,
	"layers" jsonb NOT NULL,
	"marker_body" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_registry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_type" "asset_type" NOT NULL,
	"manifest_key" text NOT NULL,
	"source" "asset_source" NOT NULL,
	"display_name" text NOT NULL,
	"presentation_category" text NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"availability_state" "asset_availability_state" DEFAULT 'draft' NOT NULL,
	"moderation_state" "asset_moderation_state" DEFAULT 'draft' NOT NULL,
	"tier" "asset_tier" DEFAULT 'public' NOT NULL,
	"health_status" "asset_health_status" DEFAULT 'pending' NOT NULL,
	"health_reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"overlay_policy" "overlay_policy" DEFAULT 'regenerate' NOT NULL,
	"license_share_alike" boolean NOT NULL,
	"license_addl" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"current_source_spine_sha256" text,
	"reviewed_source_spine_sha256" text,
	"type_name" text,
	"z_positions" integer[],
	"supported_body_types" text[],
	"source_tags" text[],
	"required_tags" text[],
	"variants" text[],
	"match_body_color" boolean,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"retired_by" uuid,
	"retired_at" timestamp with time zone,
	"retired_reason" text,
	CONSTRAINT "asset_registry_type_manifest_key_unique" UNIQUE("asset_type","manifest_key"),
	CONSTRAINT "asset_registry_manifest_key_nonempty" CHECK (btrim("asset_registry"."manifest_key") <> ''),
	CONSTRAINT "asset_registry_display_name_nonempty" CHECK (btrim("asset_registry"."display_name") <> ''),
	CONSTRAINT "asset_registry_presentation_category_nonempty" CHECK (btrim("asset_registry"."presentation_category") <> ''),
	CONSTRAINT "asset_registry_tags_capped" CHECK (cardinality("asset_registry"."tags") <= 32),
	CONSTRAINT "asset_registry_aliases_capped" CHECK (cardinality("asset_registry"."aliases") <= 32),
	CONSTRAINT "asset_registry_license_addl_array" CHECK (jsonb_typeof("asset_registry"."license_addl") = 'array'),
	CONSTRAINT "asset_registry_avatar_spine_complete" CHECK ("asset_registry"."asset_type" <> 'avatar_layer' OR (
        "asset_registry"."type_name" IS NOT NULL AND btrim("asset_registry"."type_name") <> '' AND
        "asset_registry"."z_positions" IS NOT NULL AND cardinality("asset_registry"."z_positions") > 0 AND
        "asset_registry"."supported_body_types" IS NOT NULL AND cardinality("asset_registry"."supported_body_types") > 0 AND
        "asset_registry"."source_tags" IS NOT NULL AND
        "asset_registry"."required_tags" IS NOT NULL AND
        "asset_registry"."variants" IS NOT NULL AND cardinality("asset_registry"."variants") > 0 AND
        "asset_registry"."match_body_color" IS NOT NULL
      )),
	CONSTRAINT "asset_registry_world_prop_spine_complete" CHECK ("asset_registry"."asset_type" <> 'world_prop' OR (
        "asset_registry"."current_source_spine_sha256" IS NOT NULL AND
        "asset_registry"."current_source_spine_sha256" ~ '^[0-9a-f]{64}$' AND
        "asset_registry"."reviewed_source_spine_sha256" IS NOT NULL AND
        "asset_registry"."reviewed_source_spine_sha256" ~ '^[0-9a-f]{64}$'
      )),
	CONSTRAINT "asset_registry_source_spine_sha256_format" CHECK ((
        "asset_registry"."current_source_spine_sha256" IS NULL OR
        "asset_registry"."current_source_spine_sha256" ~ '^[0-9a-f]{64}$'
      ) AND (
        "asset_registry"."reviewed_source_spine_sha256" IS NULL OR
        "asset_registry"."reviewed_source_spine_sha256" ~ '^[0-9a-f]{64}$'
      )),
	CONSTRAINT "asset_registry_live_is_published" CHECK ("asset_registry"."moderation_state" <> 'live' OR "asset_registry"."published_at" IS NOT NULL),
	CONSTRAINT "asset_registry_available_is_moderated" CHECK ("asset_registry"."availability_state" NOT IN ('live', 'disabled') OR "asset_registry"."moderation_state" = 'live'),
	CONSTRAINT "asset_registry_publisher_consistent" CHECK ("asset_registry"."published_at" IS NOT NULL OR "asset_registry"."published_by" IS NULL),
	CONSTRAINT "asset_registry_retirement_consistent" CHECK ((
        "asset_registry"."availability_state" = 'retired' AND
        "asset_registry"."retired_at" IS NOT NULL AND
        "asset_registry"."retired_reason" IS NOT NULL AND btrim("asset_registry"."retired_reason") <> ''
      ) OR (
        "asset_registry"."availability_state" <> 'retired' AND
        "asset_registry"."retired_at" IS NULL AND
        "asset_registry"."retired_by" IS NULL AND
        "asset_registry"."retired_reason" IS NULL
      ))
);
--> statement-breakpoint
CREATE TABLE "asset_registry_audit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "asset_registry_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"asset_id" uuid NOT NULL,
	"actor_kind" "asset_audit_actor_kind" NOT NULL,
	"actor_player_id" uuid,
	"action" text NOT NULL,
	"from_state" jsonb,
	"to_state" jsonb,
	"field" text,
	"old_value" jsonb,
	"new_value" jsonb,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_registry_audit_action_nonempty" CHECK (btrim("asset_registry_audit"."action") <> '')
);
--> statement-breakpoint
CREATE TABLE "room_buildings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"x" integer NOT NULL,
	"y" integer NOT NULL,
	"width" integer NOT NULL,
	"depth" integer NOT NULL,
	"roof_recipe" text,
	"roof_family" text NOT NULL,
	"floors" jsonb NOT NULL,
	"storefront" text,
	"door" jsonb,
	"windows" jsonb,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "characters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"name" text NOT NULL,
	"notes" text,
	"status" character_status DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "characters_player_name_unique" UNIQUE("player_id","name"),
	CONSTRAINT "characters_player_id_id_unique" UNIQUE("player_id","id")
);
--> statement-breakpoint
CREATE TABLE "player_character_selections" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"character_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chat_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"lane" text NOT NULL,
	"player_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_own_name" boolean DEFAULT true NOT NULL,
	"body" text NOT NULL,
	"txn" text NOT NULL,
	"town" text,
	"room_id" text,
	"verb" text,
	"x" double precision,
	"y" double precision,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	CONSTRAINT "chat_messages_player_txn_unique" UNIQUE("player_id","txn"),
	CONSTRAINT "chat_messages_body_nonempty" CHECK (btrim("chat_messages"."body") <> ''),
	CONSTRAINT "chat_messages_lane_known" CHECK ("chat_messages"."lane" in ('ooc', 'room', 'announcement', 'ic')),
	CONSTRAINT "chat_messages_room_placed" CHECK (("chat_messages"."lane" in ('ic', 'room')) = ("chat_messages"."room_id" is not null)),
	CONSTRAINT "chat_messages_room_townless" CHECK ("chat_messages"."room_id" is null or "chat_messages"."town" is null),
	CONSTRAINT "chat_messages_ic_placed" CHECK (("chat_messages"."lane" = 'ic') = ("chat_messages"."verb" is not null and "chat_messages"."x" is not null and "chat_messages"."y" is not null))
);
--> statement-breakpoint
CREATE TABLE "chat_silences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"issued_by" uuid,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"until" timestamp with time zone,
	"lifted_at" timestamp with time zone,
	CONSTRAINT "chat_silences_reason_nonempty" CHECK (btrim("chat_silences"."reason") <> '')
);
--> statement-breakpoint
CREATE TABLE "conduct_report_notes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "conduct_report_notes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"report_id" uuid NOT NULL,
	"author_player_id" uuid NOT NULL,
	"body" text NOT NULL,
	"status_at_note" "conduct_report_status",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conduct_report_notes_body_nonempty" CHECK (btrim("conduct_report_notes"."body") <> '')
);
--> statement-breakpoint
CREATE TABLE "conduct_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reporter_player_id" uuid NOT NULL,
	"subject_player_id" uuid NOT NULL,
	"category" "conduct_report_category" NOT NULL,
	"body" text NOT NULL,
	"room_url" text,
	"occurred_at" timestamp with time zone,
	"status" "conduct_report_status" DEFAULT 'new' NOT NULL,
	"whisper_thread_key" text,
	"subject_notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conduct_reports_body_nonempty" CHECK (btrim("conduct_reports"."body") <> ''),
	CONSTRAINT "conduct_reports_not_self" CHECK ("conduct_reports"."reporter_player_id" <> "conduct_reports"."subject_player_id")
);
--> statement-breakpoint
CREATE TABLE "door_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"door_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"detail" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "door_log_outcome_known" CHECK ("door_log"."outcome" in ('opened', 'refused', 'knocked', 'let_in', 'picked', 'stopped', 'checked', 'found', 'disarmed', 'failed', 'set_off', 'relocked'))
);
--> statement-breakpoint
CREATE TABLE "door_passes" (
	"character_id" uuid NOT NULL,
	"target_path" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "door_passes_character_id_target_path_pk" PRIMARY KEY("character_id","target_path")
);
--> statement-breakpoint
CREATE TABLE "door_people" (
	"door_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"role" text NOT NULL,
	"known_as" text[] DEFAULT '{}' NOT NULL,
	"added_by_player_id" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "door_people_door_id_character_id_role_pk" PRIMARY KEY("door_id","character_id","role"),
	CONSTRAINT "door_people_role_known" CHECK ("door_people"."role" in ('owner', 'key', 'guest'))
);
--> statement-breakpoint
CREATE TABLE "door_secrets" (
	"door_id" uuid PRIMARY KEY NOT NULL,
	"lights" jsonb NOT NULL,
	"panels" jsonb NOT NULL,
	"panel_text" text NOT NULL,
	"leave_lit" jsonb NOT NULL,
	"touches" integer DEFAULT 2 NOT NULL,
	"opening" jsonb NOT NULL,
	"lights_out" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"touched_by" uuid,
	"touched" integer DEFAULT 0 NOT NULL,
	"touched_at" timestamp with time zone,
	CONSTRAINT "door_secrets_touches_positive" CHECK ("door_secrets"."touches" > 0)
);
--> statement-breakpoint
CREATE TABLE "doors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"room_path" text NOT NULL,
	"area_name" text NOT NULL,
	"target_path" text,
	"target_entry" text,
	"opens_for" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unlocked" boolean DEFAULT false NOT NULL,
	"locks_inside" boolean DEFAULT false NOT NULL,
	"shuts_after_seconds" integer,
	"sound" text DEFAULT 'wood' NOT NULL,
	"opened_at" timestamp with time zone,
	"map_plan_id" uuid,
	"plan_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doors_room_area_unique" UNIQUE("room_path","area_name"),
	CONSTRAINT "doors_plan_key_unique" UNIQUE("map_plan_id","plan_key"),
	CONSTRAINT "doors_plan_together" CHECK (("doors"."map_plan_id" is null) = ("doors"."plan_key" is null)),
	CONSTRAINT "doors_name_nonempty" CHECK (btrim("doors"."name") <> ''),
	CONSTRAINT "doors_area_nonempty" CHECK (btrim("doors"."area_name") <> ''),
	CONSTRAINT "doors_leads_elsewhere" CHECK ("doors"."room_path" <> "doors"."target_path"),
	CONSTRAINT "doors_shuts_after_positive" CHECK ("doors"."shuts_after_seconds" > 0),
	CONSTRAINT "doors_sound_known" CHECK ("doors"."sound" in ('wood', 'creaky', 'metal', 'silent'))
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"notes" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"announcement" text,
	"announced_at" timestamp with time zone,
	"town_word" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_attendance" (
	"event_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"character_id" uuid,
	"seconds" integer DEFAULT 0 NOT NULL,
	"tables" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "game_attendance_event_id_player_id_pk" PRIMARY KEY("event_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "game_feedback" (
	"event_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"said" jsonb NOT NULL,
	"is_named" boolean DEFAULT false NOT NULL,
	"said_at" timestamp with time zone NOT NULL,
	CONSTRAINT "game_feedback_event_id_player_id_pk" PRIMARY KEY("event_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "module_signups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"status" "module_signup_status" DEFAULT 'signed_up' NOT NULL,
	"called_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_signups_module_character_unique" UNIQUE("module_id","character_id")
);
--> statement-breakpoint
CREATE TABLE "modules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"kind" text DEFAULT 'module' NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"place" text,
	"open_to" jsonb,
	"wave" integer,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"retimed_at" timestamp with time zone,
	"retimed_from" timestamp with time zone,
	"door" integer,
	"door_pinned" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"outcome" text,
	"outcome_at" timestamp with time zone,
	"ending" text,
	"happened" text,
	"capacity" integer DEFAULT 6 NOT NULL,
	"gm_player_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modules_capacity_range" CHECK ("modules"."capacity" >= 1 AND "modules"."capacity" <= 99),
	CONSTRAINT "modules_kind_known" CHECK ("modules"."kind" in ('module', 'scene', 'social', 'break', 'meeting')),
	CONSTRAINT "modules_open_to_meeting" CHECK ("modules"."open_to" is null or "modules"."kind" = 'meeting')
);
--> statement-breakpoint
CREATE TABLE "feedback_audit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "feedback_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"item_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"from_state" jsonb,
	"to_state" jsonb,
	"field" text,
	"old_value" jsonb,
	"new_value" jsonb,
	"reason" text,
	"reverses_audit_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_audit_reverses_unique" UNIQUE("reverses_audit_id"),
	CONSTRAINT "feedback_audit_actor_nonempty" CHECK (btrim("feedback_audit"."actor") <> ''),
	CONSTRAINT "feedback_audit_action_nonempty" CHECK (btrim("feedback_audit"."action") <> ''),
	CONSTRAINT "feedback_audit_not_self_reversing" CHECK ("feedback_audit"."reverses_audit_id" IS NULL OR "feedback_audit"."reverses_audit_id" <> "feedback_audit"."id")
);
--> statement-breakpoint
CREATE TABLE "feedback_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"source_item_id" uuid,
	"author_authentik_sub" text NOT NULL,
	"persona" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_comments_source_item_unique" UNIQUE("source_item_id"),
	CONSTRAINT "feedback_comments_author_nonempty" CHECK (btrim("feedback_comments"."author_authentik_sub") <> ''),
	CONSTRAINT "feedback_comments_persona_nonempty" CHECK (btrim("feedback_comments"."persona") <> ''),
	CONSTRAINT "feedback_comments_body_nonempty" CHECK (btrim("feedback_comments"."body") <> ''),
	CONSTRAINT "feedback_comments_distinct_source" CHECK ("feedback_comments"."source_item_id" IS NULL OR "feedback_comments"."source_item_id" <> "feedback_comments"."item_id")
);
--> statement-breakpoint
CREATE TABLE "feedback_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "feedback_type" NOT NULL,
	"status" "feedback_status" DEFAULT 'new' NOT NULL,
	"visibility" "feedback_visibility" DEFAULT 'staff' NOT NULL,
	"reporter_authentik_sub" text NOT NULL,
	"persona" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"category" text NOT NULL,
	"fingerprint" text,
	"room_id" text,
	"build_id" text,
	"coords" jsonb,
	"user_agent" text,
	"reference_image_ref" text,
	"license_note" text,
	"linked_issue_number" integer,
	"linked_issue_node_id" text,
	"github_sync_mode" "feedback_github_sync_mode" DEFAULT 'follow' NOT NULL,
	"status_source" "feedback_status_source" DEFAULT 'platform' NOT NULL,
	"merged_into_id" uuid,
	"occurrence_count" integer DEFAULT 1 NOT NULL,
	"vote_count" integer DEFAULT 0 NOT NULL,
	"weighted_signal" integer DEFAULT 0 NOT NULL,
	"decline_reason" text,
	"shipped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_items_fingerprint_unique" UNIQUE("fingerprint"),
	CONSTRAINT "feedback_items_bug_staff_only" CHECK ("feedback_items"."type" <> 'bug' OR "feedback_items"."visibility" = 'staff'),
	CONSTRAINT "feedback_items_reporter_nonempty" CHECK (btrim("feedback_items"."reporter_authentik_sub") <> ''),
	CONSTRAINT "feedback_items_persona_nonempty" CHECK (btrim("feedback_items"."persona") <> ''),
	CONSTRAINT "feedback_items_title_nonempty" CHECK (btrim("feedback_items"."title") <> ''),
	CONSTRAINT "feedback_items_body_nonempty" CHECK (btrim("feedback_items"."body") <> ''),
	CONSTRAINT "feedback_items_category_nonempty" CHECK (btrim("feedback_items"."category") <> ''),
	CONSTRAINT "feedback_items_fingerprint_format" CHECK ("feedback_items"."fingerprint" IS NULL OR "feedback_items"."fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "feedback_items_optional_context_nonempty" CHECK (("feedback_items"."room_id" IS NULL OR btrim("feedback_items"."room_id") <> '') AND
        ("feedback_items"."build_id" IS NULL OR btrim("feedback_items"."build_id") <> '') AND
        ("feedback_items"."user_agent" IS NULL OR btrim("feedback_items"."user_agent") <> '')),
	CONSTRAINT "feedback_items_coords_shape" CHECK ("feedback_items"."coords" IS NULL OR (
        jsonb_typeof("feedback_items"."coords") = 'object' AND
        jsonb_typeof("feedback_items"."coords" -> 'x') = 'number' AND
        jsonb_typeof("feedback_items"."coords" -> 'y') = 'number'
      )),
	CONSTRAINT "feedback_items_link_pair" CHECK (("feedback_items"."linked_issue_number" IS NULL AND "feedback_items"."linked_issue_node_id" IS NULL) OR (
        "feedback_items"."linked_issue_number" > 0 AND
        "feedback_items"."linked_issue_node_id" IS NOT NULL AND btrim("feedback_items"."linked_issue_node_id") <> ''
      )),
	CONSTRAINT "feedback_items_linked_status_has_issue" CHECK ("feedback_items"."status" <> 'linked' OR "feedback_items"."linked_issue_number" IS NOT NULL),
	CONSTRAINT "feedback_items_duplicate_target" CHECK (("feedback_items"."status" = 'duplicate' AND "feedback_items"."merged_into_id" IS NOT NULL) OR
        ("feedback_items"."status" <> 'duplicate' AND "feedback_items"."merged_into_id" IS NULL)),
	CONSTRAINT "feedback_items_not_merged_into_self" CHECK ("feedback_items"."merged_into_id" IS NULL OR "feedback_items"."merged_into_id" <> "feedback_items"."id"),
	CONSTRAINT "feedback_items_occurrence_positive" CHECK ("feedback_items"."occurrence_count" > 0),
	CONSTRAINT "feedback_items_vote_count_nonnegative" CHECK ("feedback_items"."vote_count" >= 0),
	CONSTRAINT "feedback_items_weighted_signal_nonnegative" CHECK ("feedback_items"."weighted_signal" >= 0),
	CONSTRAINT "feedback_items_decline_reason" CHECK (("feedback_items"."status" = 'declined' AND "feedback_items"."decline_reason" IS NOT NULL AND
          btrim("feedback_items"."decline_reason") <> '') OR
        ("feedback_items"."status" <> 'declined' AND "feedback_items"."decline_reason" IS NULL)),
	CONSTRAINT "feedback_items_updated_after_created" CHECK ("feedback_items"."updated_at" >= "feedback_items"."created_at")
);
--> statement-breakpoint
CREATE TABLE "feedback_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"recipient_authentik_sub" text NOT NULL,
	"kind" "feedback_notification_kind" NOT NULL,
	"message" text,
	"recipient_player_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "feedback_notifications_recipient_nonempty" CHECK (btrim("feedback_notifications"."recipient_authentik_sub") <> ''),
	CONSTRAINT "feedback_notifications_message_required" CHECK ("feedback_notifications"."kind" IN ('shipped', 'reopened') OR
        ("feedback_notifications"."message" IS NOT NULL AND btrim("feedback_notifications"."message") <> '')),
	CONSTRAINT "feedback_notifications_read_after_created" CHECK ("feedback_notifications"."read_at" IS NULL OR "feedback_notifications"."read_at" >= "feedback_notifications"."created_at"),
	CONSTRAINT "feedback_notifications_revoked_pair" CHECK (("feedback_notifications"."revoked_at" IS NULL AND "feedback_notifications"."revoked_reason" IS NULL) OR
        ("feedback_notifications"."revoked_at" IS NOT NULL AND "feedback_notifications"."revoked_at" >= "feedback_notifications"."created_at" AND
          "feedback_notifications"."revoked_reason" IS NOT NULL AND btrim("feedback_notifications"."revoked_reason") <> ''))
);
--> statement-breakpoint
CREATE TABLE "feedback_reporters" (
	"item_id" uuid NOT NULL,
	"authentik_sub" text NOT NULL,
	"persona" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_reporters_item_sub_pk" PRIMARY KEY("item_id","authentik_sub"),
	CONSTRAINT "feedback_reporters_sub_nonempty" CHECK (btrim("feedback_reporters"."authentik_sub") <> ''),
	CONSTRAINT "feedback_reporters_persona_nonempty" CHECK (btrim("feedback_reporters"."persona") <> '')
);
--> statement-breakpoint
CREATE TABLE "feedback_subscriptions" (
	"item_id" uuid NOT NULL,
	"authentik_sub" text NOT NULL,
	"matrix_dm_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_subscriptions_item_sub_pk" PRIMARY KEY("item_id","authentik_sub"),
	CONSTRAINT "feedback_subscriptions_sub_nonempty" CHECK (btrim("feedback_subscriptions"."authentik_sub") <> '')
);
--> statement-breakpoint
CREATE TABLE "feedback_votes" (
	"item_id" uuid NOT NULL,
	"authentik_sub" text NOT NULL,
	"segment_key" text DEFAULT 'community' NOT NULL,
	"weight_milli" integer DEFAULT 1000 NOT NULL,
	"policy_version" text DEFAULT 'segment-v1' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_votes_item_sub_pk" PRIMARY KEY("item_id","authentik_sub"),
	CONSTRAINT "feedback_votes_sub_nonempty" CHECK (btrim("feedback_votes"."authentik_sub") <> ''),
	CONSTRAINT "feedback_votes_segment_nonempty" CHECK (btrim("feedback_votes"."segment_key") <> ''),
	CONSTRAINT "feedback_votes_weight_bounded" CHECK ("feedback_votes"."weight_milli" BETWEEN 1 AND 10000),
	CONSTRAINT "feedback_votes_policy_nonempty" CHECK (btrim("feedback_votes"."policy_version") <> '')
);
--> statement-breakpoint
CREATE TABLE "feedback_asset_handoff_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "feedback_asset_handoff_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"handoff_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor" text NOT NULL,
	"from_state" "feedback_asset_handoff_state",
	"to_state" "feedback_asset_handoff_state" NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_asset_handoff_event_action_nonempty" CHECK (btrim("feedback_asset_handoff_events"."action") <> ''),
	CONSTRAINT "feedback_asset_handoff_event_actor_nonempty" CHECK (btrim("feedback_asset_handoff_events"."actor") <> '')
);
--> statement-breakpoint
CREATE TABLE "feedback_asset_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"review_id" bigint NOT NULL,
	"route" "feedback_asset_route" NOT NULL,
	"contract_version" text NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_sha256" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"state" "feedback_asset_handoff_state" DEFAULT 'prepared' NOT NULL,
	"prepared_by" uuid,
	"claimed_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_asset_handoff_review_unique" UNIQUE("review_id"),
	CONSTRAINT "feedback_asset_handoff_contract_version" CHECK ("feedback_asset_handoffs"."contract_version" = 'asset-request-handoff@1'),
	CONSTRAINT "feedback_asset_handoff_payload_object" CHECK (jsonb_typeof("feedback_asset_handoffs"."payload") = 'object'),
	CONSTRAINT "feedback_asset_handoff_payload_sha256_format" CHECK ("feedback_asset_handoffs"."payload_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "feedback_asset_handoff_idempotency_nonempty" CHECK (btrim("feedback_asset_handoffs"."idempotency_key") <> ''),
	CONSTRAINT "feedback_asset_handoff_claimed_fields" CHECK (("feedback_asset_handoffs"."state" = 'prepared' AND "feedback_asset_handoffs"."claimed_by" IS NULL) OR
        ("feedback_asset_handoffs"."state" <> 'prepared' AND "feedback_asset_handoffs"."claimed_by" IS NOT NULL AND btrim("feedback_asset_handoffs"."claimed_by") <> '')),
	CONSTRAINT "feedback_asset_handoff_updated_after_created" CHECK ("feedback_asset_handoffs"."updated_at" >= "feedback_asset_handoffs"."created_at")
);
--> statement-breakpoint
CREATE TABLE "feedback_asset_license_reviews" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "feedback_asset_license_reviews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"item_id" uuid NOT NULL,
	"supersedes_review_id" bigint,
	"route" "feedback_asset_route" NOT NULL,
	"decision" "feedback_asset_license_decision" NOT NULL,
	"curator_brief" text NOT NULL,
	"source_use" "feedback_asset_source_use",
	"origin_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"offered_licenses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"license_evidence_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposed_elected_license" text,
	"authors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attribution_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence_ref" text,
	"verified_at" timestamp with time zone,
	"source_sha256" text,
	"policy_version" text NOT NULL,
	"reviewer_id" uuid,
	"reviewer_actor" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_asset_license_review_supersedes_unique" UNIQUE("supersedes_review_id"),
	CONSTRAINT "feedback_asset_license_review_not_self_superseding" CHECK ("feedback_asset_license_reviews"."supersedes_review_id" IS NULL OR "feedback_asset_license_reviews"."supersedes_review_id" <> "feedback_asset_license_reviews"."id"),
	CONSTRAINT "feedback_asset_license_review_brief_bounded" CHECK (btrim("feedback_asset_license_reviews"."curator_brief") <> '' AND char_length("feedback_asset_license_reviews"."curator_brief") <= 4000),
	CONSTRAINT "feedback_asset_license_review_json_arrays" CHECK (jsonb_typeof("feedback_asset_license_reviews"."origin_urls") = 'array' AND
        jsonb_typeof("feedback_asset_license_reviews"."offered_licenses") = 'array' AND
        jsonb_typeof("feedback_asset_license_reviews"."license_evidence_urls") = 'array' AND
        jsonb_typeof("feedback_asset_license_reviews"."authors") = 'array' AND
        jsonb_typeof("feedback_asset_license_reviews"."attribution_urls") = 'array'),
	CONSTRAINT "feedback_asset_license_review_approved_fields" CHECK ("feedback_asset_license_reviews"."decision" <> 'approved' OR (
        "feedback_asset_license_reviews"."source_use" IS NOT NULL AND jsonb_array_length("feedback_asset_license_reviews"."origin_urls") > 0 AND
        jsonb_array_length("feedback_asset_license_reviews"."offered_licenses") > 0 AND
        jsonb_array_length("feedback_asset_license_reviews"."license_evidence_urls") > 0 AND
        "feedback_asset_license_reviews"."proposed_elected_license" IS NOT NULL AND
        btrim("feedback_asset_license_reviews"."proposed_elected_license") <> '' AND
        jsonb_array_length("feedback_asset_license_reviews"."authors") > 0 AND
        jsonb_array_length("feedback_asset_license_reviews"."attribution_urls") > 0 AND
        "feedback_asset_license_reviews"."evidence_ref" IS NOT NULL AND btrim("feedback_asset_license_reviews"."evidence_ref") <> '' AND
        "feedback_asset_license_reviews"."verified_at" IS NOT NULL AND
        ("feedback_asset_license_reviews"."source_use" <> 'direct_source' OR "feedback_asset_license_reviews"."source_sha256" IS NOT NULL)
      )),
	CONSTRAINT "feedback_asset_license_review_sha256_format" CHECK ("feedback_asset_license_reviews"."source_sha256" IS NULL OR "feedback_asset_license_reviews"."source_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "feedback_asset_license_review_actor_nonempty" CHECK (btrim("feedback_asset_license_reviews"."reviewer_actor") <> ''),
	CONSTRAINT "feedback_asset_license_review_reason_nonempty" CHECK (btrim("feedback_asset_license_reviews"."reason") <> ''),
	CONSTRAINT "feedback_asset_license_review_policy_nonempty" CHECK (btrim("feedback_asset_license_reviews"."policy_version") <> '')
);
--> statement-breakpoint
CREATE TABLE "feedback_asset_requests" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"route" "feedback_asset_route",
	"placement_use" text,
	"player_reference_url" text,
	"player_license_claim" text,
	"classification_state" "feedback_asset_classification_state" DEFAULT 'needs_manual_classification' NOT NULL,
	"classified_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_asset_requests_classified_fields" CHECK ("feedback_asset_requests"."classification_state" <> 'classified' OR (
        "feedback_asset_requests"."route" IS NOT NULL AND "feedback_asset_requests"."placement_use" IS NOT NULL AND
        btrim("feedback_asset_requests"."placement_use") <> ''
      )),
	CONSTRAINT "feedback_asset_requests_optional_nonempty" CHECK (("feedback_asset_requests"."placement_use" IS NULL OR btrim("feedback_asset_requests"."placement_use") <> '') AND
        ("feedback_asset_requests"."player_reference_url" IS NULL OR btrim("feedback_asset_requests"."player_reference_url") <> '') AND
        ("feedback_asset_requests"."player_license_claim" IS NULL OR btrim("feedback_asset_requests"."player_license_claim") <> '')),
	CONSTRAINT "feedback_asset_requests_updated_after_created" CHECK ("feedback_asset_requests"."updated_at" >= "feedback_asset_requests"."created_at")
);
--> statement-breakpoint
CREATE TABLE "feedback_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"capture_id" uuid NOT NULL,
	"state" "feedback_attachment_state" DEFAULT 'pending' NOT NULL,
	"storage_key" text,
	"plaintext_sha256" text,
	"byte_count" integer,
	"width" integer,
	"height" integer,
	"encryption_version" integer,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	CONSTRAINT "feedback_attachments_capture_unique" UNIQUE("capture_id"),
	CONSTRAINT "feedback_attachments_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "feedback_attachments_storage_key_format" CHECK ("feedback_attachments"."storage_key" IS NULL OR "feedback_attachments"."storage_key" ~ '^[0-9a-f]{64}\.bin$'),
	CONSTRAINT "feedback_attachments_sha256_format" CHECK ("feedback_attachments"."plaintext_sha256" IS NULL OR "feedback_attachments"."plaintext_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "feedback_attachments_dimensions_positive" CHECK (("feedback_attachments"."byte_count" IS NULL OR "feedback_attachments"."byte_count" > 0) AND
        ("feedback_attachments"."width" IS NULL OR "feedback_attachments"."width" > 0) AND
        ("feedback_attachments"."height" IS NULL OR "feedback_attachments"."height" > 0) AND
        ("feedback_attachments"."encryption_version" IS NULL OR "feedback_attachments"."encryption_version" > 0)),
	CONSTRAINT "feedback_attachments_ready_fields" CHECK ("feedback_attachments"."state" <> 'ready' OR (
        "feedback_attachments"."storage_key" IS NOT NULL AND "feedback_attachments"."plaintext_sha256" IS NOT NULL AND
        "feedback_attachments"."byte_count" IS NOT NULL AND "feedback_attachments"."width" IS NOT NULL AND
        "feedback_attachments"."height" IS NOT NULL AND "feedback_attachments"."encryption_version" IS NOT NULL AND
        "feedback_attachments"."ready_at" IS NOT NULL AND "feedback_attachments"."purged_at" IS NULL
      )),
	CONSTRAINT "feedback_attachments_purged_fields" CHECK ("feedback_attachments"."state" <> 'purged' OR (
        "feedback_attachments"."storage_key" IS NULL AND "feedback_attachments"."plaintext_sha256" IS NULL AND
        "feedback_attachments"."byte_count" IS NULL AND "feedback_attachments"."width" IS NULL AND "feedback_attachments"."height" IS NULL AND
        "feedback_attachments"."encryption_version" IS NULL AND "feedback_attachments"."purged_at" IS NOT NULL
      )),
	CONSTRAINT "feedback_attachments_timestamps" CHECK ("feedback_attachments"."expires_at" >= "feedback_attachments"."created_at" AND
        ("feedback_attachments"."ready_at" IS NULL OR "feedback_attachments"."ready_at" >= "feedback_attachments"."created_at") AND
        ("feedback_attachments"."purged_at" IS NULL OR "feedback_attachments"."purged_at" >= "feedback_attachments"."created_at"))
);
--> statement-breakpoint
CREATE TABLE "feedback_captures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"reporter_authentik_sub" text NOT NULL,
	"room_id" text,
	"build_id" text,
	"coords" jsonb,
	"user_agent" text,
	"diagnostics" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"screenshot_upload_expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "feedback_captures_reporter_nonempty" CHECK (btrim("feedback_captures"."reporter_authentik_sub") <> ''),
	CONSTRAINT "feedback_captures_optional_context_nonempty" CHECK (("feedback_captures"."room_id" IS NULL OR btrim("feedback_captures"."room_id") <> '') AND
        ("feedback_captures"."build_id" IS NULL OR btrim("feedback_captures"."build_id") <> '') AND
        ("feedback_captures"."user_agent" IS NULL OR btrim("feedback_captures"."user_agent") <> '')),
	CONSTRAINT "feedback_captures_coords_shape" CHECK ("feedback_captures"."coords" IS NULL OR (
        jsonb_typeof("feedback_captures"."coords") = 'object' AND
        jsonb_typeof("feedback_captures"."coords" -> 'x') = 'number' AND
        jsonb_typeof("feedback_captures"."coords" -> 'y') = 'number'
      )),
	CONSTRAINT "feedback_captures_diagnostics_shape" CHECK ("feedback_captures"."diagnostics" IS NULL OR (
        jsonb_typeof("feedback_captures"."diagnostics") = 'object' AND
        "feedback_captures"."diagnostics" ->> 'version' = 'report-panel-diagnostics/v1' AND
        jsonb_typeof("feedback_captures"."diagnostics" -> 'entries') = 'array'
      )),
	CONSTRAINT "feedback_captures_upload_after_created" CHECK ("feedback_captures"."screenshot_upload_expires_at" >= "feedback_captures"."created_at")
);
--> statement-breakpoint
CREATE TABLE "feedback_rate_buckets" (
	"actor_key" text NOT NULL,
	"action" text NOT NULL,
	"tokens_milli" bigint NOT NULL,
	"refilled_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_rate_buckets_actor_action_pk" PRIMARY KEY("actor_key","action"),
	CONSTRAINT "feedback_rate_buckets_actor_format" CHECK ("feedback_rate_buckets"."actor_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "feedback_rate_buckets_action_nonempty" CHECK (btrim("feedback_rate_buckets"."action") <> ''),
	CONSTRAINT "feedback_rate_buckets_tokens_nonnegative" CHECK ("feedback_rate_buckets"."tokens_milli" >= 0),
	CONSTRAINT "feedback_rate_buckets_updated_after_refill" CHECK ("feedback_rate_buckets"."updated_at" >= "feedback_rate_buckets"."refilled_at")
);
--> statement-breakpoint
CREATE TABLE "feedback_roadmap_entries" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"lane" "feedback_roadmap_lane" NOT NULL,
	"rank" integer NOT NULL,
	"public_note" text,
	"published_at" timestamp with time zone,
	"published_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "feedback_roadmap_rank_nonnegative" CHECK ("feedback_roadmap_entries"."rank" >= 0),
	CONSTRAINT "feedback_roadmap_public_note_bounded" CHECK ("feedback_roadmap_entries"."public_note" IS NULL OR (
        btrim("feedback_roadmap_entries"."public_note") <> '' AND char_length("feedback_roadmap_entries"."public_note") <= 500
      )),
	CONSTRAINT "feedback_roadmap_publish_pair" CHECK ("feedback_roadmap_entries"."published_by" IS NULL OR "feedback_roadmap_entries"."published_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "feedback_asset_outputs" (
	"item_id" uuid NOT NULL,
	"asset_registry_id" uuid NOT NULL,
	"source_spine_sha256" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"linked_by" uuid,
	CONSTRAINT "feedback_asset_outputs_item_registry_pk" PRIMARY KEY("item_id","asset_registry_id"),
	CONSTRAINT "feedback_asset_outputs_spine_sha256_format" CHECK ("feedback_asset_outputs"."source_spine_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "feedback_github_deliveries" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"payload_sha256" text NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"repository_id" text,
	"issue_number" integer,
	"result" "feedback_github_delivery_result" NOT NULL,
	"result_code" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_github_delivery_id_nonempty" CHECK (btrim("feedback_github_deliveries"."delivery_id") <> ''),
	CONSTRAINT "feedback_github_delivery_sha256_format" CHECK ("feedback_github_deliveries"."payload_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "feedback_github_delivery_event_nonempty" CHECK (btrim("feedback_github_deliveries"."event") <> ''),
	CONSTRAINT "feedback_github_delivery_repository_nonempty" CHECK ("feedback_github_deliveries"."repository_id" IS NULL OR btrim("feedback_github_deliveries"."repository_id") <> ''),
	CONSTRAINT "feedback_github_delivery_issue_positive" CHECK ("feedback_github_deliveries"."issue_number" IS NULL OR "feedback_github_deliveries"."issue_number" > 0),
	CONSTRAINT "feedback_github_delivery_result_code_nonempty" CHECK (btrim("feedback_github_deliveries"."result_code") <> ''),
	CONSTRAINT "feedback_github_delivery_processed_after_received" CHECK ("feedback_github_deliveries"."processed_at" >= "feedback_github_deliveries"."received_at")
);
--> statement-breakpoint
CREATE TABLE "feedback_github_issue_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" text NOT NULL,
	"repository_full_name" text NOT NULL,
	"issue_number" integer NOT NULL,
	"issue_node_id" text NOT NULL,
	"issue_state" text NOT NULL,
	"state_reason" text,
	"reserved_labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mapped_status" "feedback_status",
	"mapped_reason" text,
	"map_version" text NOT NULL,
	"issue_updated_at" timestamp with time zone NOT NULL,
	"last_delivery_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_github_issue_repo_number_unique" UNIQUE("repository_id","issue_number"),
	CONSTRAINT "feedback_github_issue_repo_node_unique" UNIQUE("repository_id","issue_node_id"),
	CONSTRAINT "feedback_github_issue_repository_nonempty" CHECK (btrim("feedback_github_issue_states"."repository_id") <> ''),
	CONSTRAINT "feedback_github_issue_repository_name_nonempty" CHECK (btrim("feedback_github_issue_states"."repository_full_name") <> ''),
	CONSTRAINT "feedback_github_issue_number_positive" CHECK ("feedback_github_issue_states"."issue_number" > 0),
	CONSTRAINT "feedback_github_issue_node_nonempty" CHECK (btrim("feedback_github_issue_states"."issue_node_id") <> ''),
	CONSTRAINT "feedback_github_issue_state_known" CHECK ("feedback_github_issue_states"."issue_state" IN ('open', 'closed')),
	CONSTRAINT "feedback_github_issue_labels_array" CHECK (jsonb_typeof("feedback_github_issue_states"."reserved_labels") = 'array'),
	CONSTRAINT "feedback_github_issue_map_version_nonempty" CHECK (btrim("feedback_github_issue_states"."map_version") <> ''),
	CONSTRAINT "feedback_github_issue_delivery_nonempty" CHECK (btrim("feedback_github_issue_states"."last_delivery_id") <> ''),
	CONSTRAINT "feedback_github_issue_updated_after_created" CHECK ("feedback_github_issue_states"."updated_at" >= "feedback_github_issue_states"."created_at")
);
--> statement-breakpoint
CREATE TABLE "feedback_matrix_preferences" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"notification_id" uuid,
	"channel" text DEFAULT 'matrix' NOT NULL,
	"state" "feedback_notification_delivery_state" DEFAULT 'pending' NOT NULL,
	"player_id" uuid,
	"not_before" timestamp with time zone NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"matrix_txn_id" text NOT NULL,
	"external_event_id" text,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "feedback_notification_delivery_channel_unique" UNIQUE("notification_id","channel"),
	CONSTRAINT "feedback_notification_delivery_txn_unique" UNIQUE("matrix_txn_id"),
	CONSTRAINT "feedback_notification_delivery_channel_matrix" CHECK ("feedback_notification_deliveries"."channel" = 'matrix'),
	CONSTRAINT "feedback_notification_delivery_attempt_nonnegative" CHECK ("feedback_notification_deliveries"."attempt_count" >= 0),
	CONSTRAINT "feedback_notification_delivery_lease_pair" CHECK (("feedback_notification_deliveries"."state" = 'leased' AND "feedback_notification_deliveries"."lease_token" IS NOT NULL AND
          "feedback_notification_deliveries"."lease_expires_at" IS NOT NULL) OR
        ("feedback_notification_deliveries"."state" <> 'leased' AND "feedback_notification_deliveries"."lease_token" IS NULL AND
          "feedback_notification_deliveries"."lease_expires_at" IS NULL)),
	CONSTRAINT "feedback_notification_delivery_txn_nonempty" CHECK (btrim("feedback_notification_deliveries"."matrix_txn_id") <> ''),
	CONSTRAINT "feedback_notification_delivery_delivered_fields" CHECK ("feedback_notification_deliveries"."state" <> 'delivered' OR
        ("feedback_notification_deliveries"."delivered_at" IS NOT NULL AND "feedback_notification_deliveries"."external_event_id" IS NOT NULL)),
	CONSTRAINT "feedback_notification_delivery_finished_fields" CHECK ("feedback_notification_deliveries"."state" NOT IN ('delivered', 'suppressed', 'dead') OR "feedback_notification_deliveries"."finished_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "feedback_notification_delivery_attempts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "feedback_notification_delivery_attempts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"delivery_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"outcome" text NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_notification_attempt_number_unique" UNIQUE("delivery_id","attempt_number"),
	CONSTRAINT "feedback_notification_attempt_positive" CHECK ("feedback_notification_delivery_attempts"."attempt_number" > 0),
	CONSTRAINT "feedback_notification_attempt_outcome_nonempty" CHECK (btrim("feedback_notification_delivery_attempts"."outcome") <> '')
);
--> statement-breakpoint
CREATE TABLE "feedback_player_presence" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "player_matrix_identities" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"mxid" text NOT NULL,
	"provider_key" text NOT NULL,
	"external_id" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "player_matrix_identities_mxid_unique" UNIQUE("mxid"),
	CONSTRAINT "player_matrix_identities_provider_external_unique" UNIQUE("provider_key","external_id"),
	CONSTRAINT "player_matrix_identity_mxid_format" CHECK ("player_matrix_identities"."mxid" ~ '^@[^:]+:[^:]+$'),
	CONSTRAINT "player_matrix_identity_provider_nonempty" CHECK (btrim("player_matrix_identities"."provider_key") <> ''),
	CONSTRAINT "player_matrix_identity_external_nonempty" CHECK (btrim("player_matrix_identities"."external_id") <> ''),
	CONSTRAINT "player_matrix_identity_updated_after_verified" CHECK ("player_matrix_identities"."updated_at" >= "player_matrix_identities"."verified_at")
);
--> statement-breakpoint
CREATE TABLE "guide_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"why" text NOT NULL,
	"note" text,
	"room_url" text NOT NULL,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"taken_by" uuid,
	"taken_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	CONSTRAINT "guide_calls_why_known" CHECK ("guide_calls"."why" in ('rules', 'death', 'break', 'other')),
	CONSTRAINT "guide_calls_ended_pair" CHECK (("guide_calls"."ended_at" is null) = ("guide_calls"."ended_by" is null)),
	CONSTRAINT "guide_calls_ended_by_known" CHECK ("guide_calls"."ended_by" in ('player', 'guide', 'gone'))
);
--> statement-breakpoint
CREATE TABLE "homes" (
	"claim_id" uuid PRIMARY KEY NOT NULL,
	"character_id" uuid NOT NULL,
	"name" text NOT NULL,
	"door_id" uuid,
	"lets_in" text DEFAULT 'anyone' NOT NULL,
	"is_open" boolean DEFAULT false NOT NULL,
	"offers" text DEFAULT '' NOT NULL,
	CONSTRAINT "homes_door_id_unique" UNIQUE("door_id"),
	CONSTRAINT "homes_name_nonempty" CHECK (btrim("homes"."name") <> ''),
	CONSTRAINT "homes_lets_in_known" CHECK ("homes"."lets_in" in ('anyone', 'keys', 'owner'))
);
--> statement-breakpoint
CREATE TABLE "inbox_visits" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_message_players" (
	"message_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"seen_at" timestamp with time zone,
	CONSTRAINT "staff_message_players_message_id_player_id_pk" PRIMARY KEY("message_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "staff_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_player_id" uuid,
	"sent_to" text NOT NULL,
	"sent_count" integer NOT NULL,
	"body" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"taken_back_at" timestamp with time zone,
	CONSTRAINT "staff_messages_body_nonempty" CHECK (btrim("staff_messages"."body") <> '')
);
--> statement-breakpoint
CREATE TABLE "live_table_moves" (
	"table_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"player_id" uuid,
	"action" jsonb NOT NULL,
	"state" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_table_moves_table_id_number_pk" PRIMARY KEY("table_id","number")
);
--> statement-breakpoint
CREATE TABLE "live_table_seats" (
	"table_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"name" text NOT NULL,
	"bought" integer DEFAULT 0 NOT NULL,
	"balance" integer DEFAULT 0 NOT NULL,
	"sat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	CONSTRAINT "live_table_seats_table_id_character_id_pk" PRIMARY KEY("table_id","character_id"),
	CONSTRAINT "live_table_seats_bought_not_negative" CHECK ("live_table_seats"."bought" >= 0)
);
--> statement-breakpoint
CREATE TABLE "live_tables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_path" text NOT NULL,
	"area_name" text NOT NULL,
	"game" text NOT NULL,
	"stakes" text NOT NULL,
	"stakes_text" text,
	"state" jsonb NOT NULL,
	"moves" integer DEFAULT 0 NOT NULL,
	"turn_ends_at" timestamp with time zone,
	"started_by_player_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "live_tables_stakes_known" CHECK ("live_tables"."stakes" in ('fun', 'currency', 'own')),
	CONSTRAINT "live_tables_own_words" CHECK (("live_tables"."stakes" = 'own') = ("live_tables"."stakes_text" is not null))
);
--> statement-breakpoint
CREATE TABLE "map_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"plan" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"built_plan" jsonb,
	"built_version" integer,
	"built_at" timestamp with time zone,
	"previous_plan" jsonb,
	"room_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "map_plans_slug_unique" UNIQUE("slug"),
	CONSTRAINT "map_plans_slug_shape" CHECK ("map_plans"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "map_plans_name_nonempty" CHECK (btrim("map_plans"."name") <> ''),
	CONSTRAINT "map_plans_built_together" CHECK (("map_plans"."built_plan" is null) = ("map_plans"."built_version" is null) and ("map_plans"."built_plan" is null) = ("map_plans"."built_at" is null))
);
--> statement-breakpoint
CREATE TABLE "world_material_families" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"family_id" text NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "world_material_families_world_family_unique" UNIQUE("world_id","family_id")
);
--> statement-breakpoint
CREATE TABLE "moderation_audit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "moderation_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_player_id" uuid NOT NULL,
	"action" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"reason" text NOT NULL,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moderation_audit_action_nonempty" CHECK (btrim("moderation_audit"."action") <> ''),
	CONSTRAINT "moderation_audit_reason_nonempty" CHECK (btrim("moderation_audit"."reason") <> '')
);
--> statement-breakpoint
CREATE TABLE "npc_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"part_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"every_game" boolean NOT NULL,
	"event_id" uuid,
	"assigned_by" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "npc_assignments_once" UNIQUE NULLS NOT DISTINCT("part_id","player_id","every_game","event_id"),
	CONSTRAINT "npc_assignments_scope" CHECK (NOT ("npc_assignments"."every_game" AND "npc_assignments"."event_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "npc_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"part_id" uuid NOT NULL,
	"body" text NOT NULL,
	"written_by" uuid,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "npc_notes_length" CHECK (char_length("npc_notes"."body") <= 600)
);
--> statement-breakpoint
CREATE TABLE "npc_parts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"runtime_id" uuid,
	"character_id" uuid,
	"kit_id" uuid,
	"cast_key" text,
	"kind" text,
	"line" text DEFAULT '' NOT NULL,
	"how_to_play" text DEFAULT '' NOT NULL,
	"handed_back_by" uuid,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "npc_parts_runtime_id_unique" UNIQUE("runtime_id"),
	CONSTRAINT "npc_parts_character_id_unique" UNIQUE("character_id"),
	CONSTRAINT "npc_parts_kind_unique" UNIQUE("kind"),
	CONSTRAINT "npc_parts_cast_unique" UNIQUE("kit_id","cast_key"),
	CONSTRAINT "npc_parts_one_source" CHECK (num_nonnulls("npc_parts"."runtime_id", "npc_parts"."character_id", "npc_parts"."kit_id", "npc_parts"."kind") = 1
        AND ("npc_parts"."kit_id" IS NULL) = ("npc_parts"."cast_key" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "npc_plays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"part_id" uuid,
	"player_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"name" text NOT NULL,
	"room_path" text NOT NULL,
	"own_x" double precision,
	"own_y" double precision,
	"arrive_x" double precision,
	"arrive_y" double precision,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"told_at" timestamp with time zone,
	CONSTRAINT "npc_plays_ended_pair" CHECK (("npc_plays"."ended_at" IS NULL) = ("npc_plays"."ended_by" IS NULL)),
	CONSTRAINT "npc_plays_ended_by_known" CHECK ("npc_plays"."ended_by" IN ('player', 'staff', 'game-over', 'gone', 'died'))
);
--> statement-breakpoint
CREATE TABLE "npc_runtimes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"display_name" text NOT NULL,
	"player_id" uuid NOT NULL,
	"player_is_npc" boolean DEFAULT true NOT NULL,
	"character_id" uuid NOT NULL,
	"room_path" text NOT NULL,
	"scenario_key" text NOT NULL,
	"schedule_window" jsonb,
	"summon_starts_at" timestamp with time zone,
	"summon_ends_at" timestamp with time zone,
	"summon_restores_enabled" boolean,
	"station_x" integer,
	"station_y" integer,
	"station_facing" text,
	"summoned_by_player_id" uuid,
	"possessed_by_player_id" uuid,
	"possession_started_at" timestamp with time zone,
	"possession_expires_at" timestamp with time zone,
	"possession_reason" text,
	"supervisor_session_uuid" uuid,
	"require_audience" boolean DEFAULT true NOT NULL,
	"speech_gap_seconds" integer,
	"start_offset_seconds" integer,
	"enabled" boolean DEFAULT false NOT NULL,
	"state" "npc_runtime_state" DEFAULT 'stopped' NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"last_error" text,
	"restart_count" integer DEFAULT 0 NOT NULL,
	"supervisor_launch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "npc_runtimes_key_unique" UNIQUE("key"),
	CONSTRAINT "npc_runtimes_supervisor_session_uuid_unique" UNIQUE("supervisor_session_uuid"),
	CONSTRAINT "npc_runtimes_key_slug" CHECK ("npc_runtimes"."key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "npc_runtimes_display_name_nonempty" CHECK (btrim("npc_runtimes"."display_name") <> ''),
	CONSTRAINT "npc_runtimes_player_is_npc_true" CHECK ("npc_runtimes"."player_is_npc" = true),
	CONSTRAINT "npc_runtimes_room_path_nonempty" CHECK (btrim("npc_runtimes"."room_path") <> ''),
	CONSTRAINT "npc_runtimes_scenario_key_slug" CHECK ("npc_runtimes"."scenario_key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "npc_runtimes_last_error_nonempty" CHECK ("npc_runtimes"."last_error" IS NULL OR btrim("npc_runtimes"."last_error") <> ''),
	CONSTRAINT "npc_runtimes_schedule_window_valid" CHECK ("npc_runtimes"."schedule_window" IS NULL OR CASE
        WHEN jsonb_typeof("npc_runtimes"."schedule_window") = 'object'
          AND NOT ("npc_runtimes"."schedule_window" ? 'kind')
          AND jsonb_typeof("npc_runtimes"."schedule_window"->'startsAt') = 'string'
          AND jsonb_typeof("npc_runtimes"."schedule_window"->'endsAt') = 'string'
        THEN ("npc_runtimes"."schedule_window"->>'startsAt')::timestamptz
          < ("npc_runtimes"."schedule_window"->>'endsAt')::timestamptz
        WHEN jsonb_typeof("npc_runtimes"."schedule_window") = 'object'
          AND jsonb_typeof("npc_runtimes"."schedule_window"->'kind') = 'string'
          AND "npc_runtimes"."schedule_window"->>'kind' = 'daily'
          AND jsonb_typeof("npc_runtimes"."schedule_window"->'startTime') = 'string'
          AND jsonb_typeof("npc_runtimes"."schedule_window"->'endTime') = 'string'
        THEN "npc_runtimes"."schedule_window"->>'startTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND "npc_runtimes"."schedule_window"->>'endTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND "npc_runtimes"."schedule_window"->>'startTime' <> "npc_runtimes"."schedule_window"->>'endTime'
        ELSE false
      END),
	CONSTRAINT "npc_runtimes_summon_all_or_none" CHECK (("npc_runtimes"."summon_starts_at" IS NULL AND "npc_runtimes"."summon_ends_at" IS NULL
           AND "npc_runtimes"."station_x" IS NULL AND "npc_runtimes"."station_y" IS NULL
           AND "npc_runtimes"."station_facing" IS NULL AND "npc_runtimes"."summoned_by_player_id" IS NULL
           AND "npc_runtimes"."summon_restores_enabled" IS NULL)
        OR ("npc_runtimes"."summon_starts_at" IS NOT NULL AND "npc_runtimes"."summon_ends_at" IS NOT NULL
           AND "npc_runtimes"."station_x" IS NOT NULL AND "npc_runtimes"."station_y" IS NOT NULL
           AND "npc_runtimes"."station_facing" IS NOT NULL AND "npc_runtimes"."summoned_by_player_id" IS NOT NULL
           AND "npc_runtimes"."summon_restores_enabled" IS NOT NULL)),
	CONSTRAINT "npc_runtimes_summon_window_ordered" CHECK ("npc_runtimes"."summon_starts_at" IS NULL OR "npc_runtimes"."summon_ends_at" > "npc_runtimes"."summon_starts_at"),
	CONSTRAINT "npc_runtimes_summon_window_finite" CHECK ("npc_runtimes"."summon_starts_at" IS NULL
        OR (isfinite("npc_runtimes"."summon_starts_at") AND isfinite("npc_runtimes"."summon_ends_at"))),
	CONSTRAINT "npc_runtimes_summon_window_bounded" CHECK ("npc_runtimes"."summon_starts_at" IS NULL
        OR "npc_runtimes"."summon_ends_at" <= "npc_runtimes"."summon_starts_at" + interval '1 day'),
	CONSTRAINT "npc_runtimes_station_coordinates_nonnegative" CHECK (("npc_runtimes"."station_x" IS NULL OR "npc_runtimes"."station_x" >= 0)
        AND ("npc_runtimes"."station_y" IS NULL OR "npc_runtimes"."station_y" >= 0)),
	CONSTRAINT "npc_runtimes_station_facing_valid" CHECK ("npc_runtimes"."station_facing" IS NULL OR "npc_runtimes"."station_facing" IN ('north', 'south', 'east', 'west')),
	CONSTRAINT "npc_runtimes_possession_all_or_none" CHECK (("npc_runtimes"."possessed_by_player_id" IS NULL
          AND "npc_runtimes"."possession_started_at" IS NULL
          AND "npc_runtimes"."possession_expires_at" IS NULL
          AND "npc_runtimes"."possession_reason" IS NULL)
        OR ("npc_runtimes"."possessed_by_player_id" IS NOT NULL
          AND "npc_runtimes"."possession_started_at" IS NOT NULL
          AND "npc_runtimes"."possession_expires_at" IS NOT NULL
          AND "npc_runtimes"."possession_reason" IS NOT NULL)),
	CONSTRAINT "npc_runtimes_possession_expires_after_started" CHECK ("npc_runtimes"."possession_started_at" IS NULL
        OR "npc_runtimes"."possession_expires_at" > "npc_runtimes"."possession_started_at"),
	CONSTRAINT "npc_runtimes_possession_timestamps_finite" CHECK ("npc_runtimes"."possession_started_at" IS NULL
        OR (isfinite("npc_runtimes"."possession_started_at") AND isfinite("npc_runtimes"."possession_expires_at"))),
	CONSTRAINT "npc_runtimes_possession_duration_bounded" CHECK ("npc_runtimes"."possession_started_at" IS NULL
        OR "npc_runtimes"."possession_expires_at" <= "npc_runtimes"."possession_started_at" + interval '1 day'),
	CONSTRAINT "npc_runtimes_possession_reason_nonempty" CHECK ("npc_runtimes"."possession_reason" IS NULL OR btrim("npc_runtimes"."possession_reason") <> ''),
	CONSTRAINT "npc_runtimes_possession_reason_bounded" CHECK ("npc_runtimes"."possession_reason" IS NULL OR char_length("npc_runtimes"."possession_reason") <= 500),
	CONSTRAINT "npc_runtimes_possession_excludes_supervisor_session" CHECK ("npc_runtimes"."possessed_by_player_id" IS NULL OR "npc_runtimes"."supervisor_session_uuid" IS NULL),
	CONSTRAINT "npc_runtimes_speech_gap_seconds_nonnegative" CHECK ("npc_runtimes"."speech_gap_seconds" IS NULL OR "npc_runtimes"."speech_gap_seconds" >= 0),
	CONSTRAINT "npc_runtimes_start_offset_seconds_nonnegative" CHECK ("npc_runtimes"."start_offset_seconds" IS NULL OR "npc_runtimes"."start_offset_seconds" >= 0),
	CONSTRAINT "npc_runtimes_restart_count_nonnegative" CHECK ("npc_runtimes"."restart_count" >= 0),
	CONSTRAINT "npc_runtimes_updated_after_created" CHECK ("npc_runtimes"."updated_at" >= "npc_runtimes"."created_at")
);
--> statement-breakpoint
CREATE TABLE "npc_scenarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"room_path" text NOT NULL,
	"document" jsonb NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"authored_by_player_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "npc_scenarios_key_unique" UNIQUE("key"),
	CONSTRAINT "npc_scenarios_key_slug" CHECK ("npc_scenarios"."key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "npc_scenarios_name_nonempty" CHECK (btrim("npc_scenarios"."name") <> ''),
	CONSTRAINT "npc_scenarios_room_path_nonempty" CHECK (btrim("npc_scenarios"."room_path") <> ''),
	CONSTRAINT "npc_scenarios_document_object" CHECK (jsonb_typeof("npc_scenarios"."document") = 'object'),
	CONSTRAINT "npc_scenarios_updated_after_created" CHECK ("npc_scenarios"."updated_at" >= "npc_scenarios"."created_at")
);
--> statement-breakpoint
CREATE TABLE "npcs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"display_name" text NOT NULL,
	"room_path" text NOT NULL,
	"area_name" text NOT NULL,
	"lines" jsonb NOT NULL,
	"lifecycle" "npc_lifecycle" DEFAULT 'always' NOT NULL,
	"schedule_window" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "npcs_key_unique" UNIQUE("key"),
	CONSTRAINT "npcs_key_slug" CHECK ("npcs"."key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "npcs_display_name_nonempty" CHECK (btrim("npcs"."display_name") <> ''),
	CONSTRAINT "npcs_room_path_nonempty" CHECK (btrim("npcs"."room_path") <> ''),
	CONSTRAINT "npcs_area_name_nonempty" CHECK (btrim("npcs"."area_name") <> ''),
	CONSTRAINT "npcs_lines_nonempty_array" CHECK (jsonb_typeof("npcs"."lines") = 'array' AND jsonb_array_length("npcs"."lines") > 0),
	CONSTRAINT "npcs_lines_entries_valid" CHECK (NOT jsonb_path_exists("npcs"."lines", '$[*] ? (@.type() != "object" || !exists(@.text) || @.text.type() != "string" || @.text like_regex "^[[:space:]]*$")')),
	CONSTRAINT "npcs_schedule_window_lifecycle" CHECK (("npcs"."lifecycle" = 'scheduled') = ("npcs"."schedule_window" IS NOT NULL)),
	CONSTRAINT "npcs_schedule_window_valid" CHECK ("npcs"."schedule_window" IS NULL OR CASE
        WHEN jsonb_typeof("npcs"."schedule_window") = 'object'
          AND NOT ("npcs"."schedule_window" ? 'kind')
          AND jsonb_typeof("npcs"."schedule_window"->'startsAt') = 'string'
          AND jsonb_typeof("npcs"."schedule_window"->'endsAt') = 'string'
        THEN ("npcs"."schedule_window"->>'startsAt')::timestamptz
          < ("npcs"."schedule_window"->>'endsAt')::timestamptz
        WHEN jsonb_typeof("npcs"."schedule_window") = 'object'
          AND jsonb_typeof("npcs"."schedule_window"->'kind') = 'string'
          AND "npcs"."schedule_window"->>'kind' = 'daily'
          AND jsonb_typeof("npcs"."schedule_window"->'startTime') = 'string'
          AND jsonb_typeof("npcs"."schedule_window"->'endTime') = 'string'
        THEN "npcs"."schedule_window"->>'startTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND "npcs"."schedule_window"->>'endTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND "npcs"."schedule_window"->>'startTime' <> "npcs"."schedule_window"->>'endTime'
        ELSE false
      END),
	CONSTRAINT "npcs_updated_after_created" CHECK ("npcs"."updated_at" >= "npcs"."created_at")
);
--> statement-breakpoint
CREATE TABLE "paper_moves" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"paper_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"what" text NOT NULL,
	"player_id" uuid,
	"character_id" uuid,
	"room_path" text
);
--> statement-breakpoint
CREATE TABLE "paper_offers" (
	"paper_id" uuid NOT NULL,
	"to_player_id" uuid NOT NULL,
	"from_player_id" uuid NOT NULL,
	"from_name" text NOT NULL,
	"is_to_read" boolean NOT NULL,
	"room_path" text NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "paper_offers_paper_id_to_player_id_pk" PRIMARY KEY("paper_id","to_player_id")
);
--> statement-breakpoint
CREATE TABLE "paper_pictures" (
	"set_id" uuid NOT NULL,
	"page" smallint NOT NULL,
	"width" smallint NOT NULL,
	"height" smallint NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"nonce" text NOT NULL,
	"key_salt" text NOT NULL,
	"key_version" integer NOT NULL,
	CONSTRAINT "paper_pictures_set_id_page_pk" PRIMARY KEY("set_id","page")
);
--> statement-breakpoint
CREATE TABLE "paper_readers" (
	"paper_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"read_at" timestamp with time zone,
	"note" text DEFAULT '' NOT NULL,
	CONSTRAINT "paper_readers_paper_id_character_id_pk" PRIMARY KEY("paper_id","character_id")
);
--> statement-breakpoint
CREATE TABLE "paper_refusals" (
	"player_id" uuid NOT NULL,
	"from_player_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "paper_refusals_player_id_from_player_id_pk" PRIMARY KEY("player_id","from_player_id")
);
--> statement-breakpoint
CREATE TABLE "papers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"outside" text NOT NULL,
	"signed" text,
	"ciphertext" text NOT NULL,
	"nonce" text NOT NULL,
	"key_salt" text NOT NULL,
	"key_version" integer NOT NULL,
	"paper" text NOT NULL,
	"hand" text NOT NULL,
	"picture_set" uuid,
	"wax" smallint,
	"mark" smallint,
	"broken_at" timestamp with time zone,
	"writer_player_id" uuid,
	"writer_character_id" uuid,
	"place" text NOT NULL,
	"holder_id" uuid,
	"room_path" text,
	"x" integer,
	"y" integer,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_by" uuid,
	"sent_to" text,
	"due_at" timestamp with time zone,
	"is_refused" boolean DEFAULT false NOT NULL,
	"is_returned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "papers_kind_known" CHECK ("papers"."kind" in ('letter', 'handout')),
	CONSTRAINT "papers_place_known" CHECK ("papers"."place" in ('bag', 'box', 'ground', 'mail', 'torn', 'withdrawn')),
	CONSTRAINT "papers_outside_nonempty" CHECK (btrim("papers"."outside") <> ''),
	CONSTRAINT "papers_sealed_together" CHECK (("papers"."wax" is null) = ("papers"."mark" is null)),
	CONSTRAINT "papers_spot_on_the_ground" CHECK (("papers"."place" = 'ground') = ("papers"."room_path" is not null) and ("papers"."room_path" is null) = ("papers"."x" is null) and ("papers"."room_path" is null) = ("papers"."y" is null)),
	CONSTRAINT "papers_mail_has_a_time" CHECK ("papers"."place" <> 'mail' or "papers"."due_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "player_art" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"credit_name" text NOT NULL,
	"artist_name" text,
	"name" text NOT NULL,
	"sit" text NOT NULL,
	"sprite" "bytea" NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"picture" "bytea" NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"reviewed_by_player_id" uuid,
	"reviewed_at" timestamp with time zone,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "player_art_credit_name_nonempty" CHECK (btrim("player_art"."credit_name") <> ''),
	CONSTRAINT "player_art_name_nonempty" CHECK (btrim("player_art"."name") <> ''),
	CONSTRAINT "player_art_sit_known" CHECK ("player_art"."sit" in ('stand', 'flat', 'wall', 'table')),
	CONSTRAINT "player_art_state_known" CHECK ("player_art"."state" in ('waiting', 'approved', 'turned_down')),
	CONSTRAINT "player_art_size_whole_tiles" CHECK ("player_art"."width" between 32 and 160 and "player_art"."width" % 32 = 0 and "player_art"."height" between 32 and 160 and "player_art"."height" % 32 = 0),
	CONSTRAINT "player_art_reviewed_iff_decided" CHECK (("player_art"."state" = 'waiting') = ("player_art"."reviewed_at" is null)),
	CONSTRAINT "player_art_reason_iff_turned_down" CHECK (("player_art"."state" = 'turned_down') = ("player_art"."reason" is not null)),
	CONSTRAINT "player_art_hidden_only_approved" CHECK ("player_art"."state" = 'approved' or not "player_art"."hidden")
);
--> statement-breakpoint
CREATE TABLE "player_admin_audit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "player_admin_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"correlation_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_player_id" uuid NOT NULL,
	"target_player_id" uuid,
	"target_authentik_sub" text,
	"action" text NOT NULL,
	"outcome" text DEFAULT 'succeeded' NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "player_admin_audit_action_nonempty" CHECK (btrim("player_admin_audit"."action") <> ''),
	CONSTRAINT "player_admin_audit_outcome_known" CHECK ("player_admin_audit"."outcome" IN ('requested', 'succeeded', 'failed')),
	CONSTRAINT "player_admin_audit_reason_nonempty" CHECK (btrim("player_admin_audit"."reason") <> ''),
	CONSTRAINT "player_admin_audit_target_present" CHECK ("player_admin_audit"."target_player_id" IS NOT NULL OR coalesce(btrim("player_admin_audit"."target_authentik_sub"), '') <> '')
);
--> statement-breakpoint
CREATE TABLE "player_bans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"scope" "player_ban_scope" DEFAULT 'world' NOT NULL,
	"room_url" text,
	"reason" text NOT NULL,
	"issued_by_player_id" uuid NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"lifted_at" timestamp with time zone,
	"lifted_by_player_id" uuid,
	"lifted_reason" text,
	CONSTRAINT "player_bans_reason_nonempty" CHECK (btrim("player_bans"."reason") <> ''),
	CONSTRAINT "player_bans_scope_room_pair" CHECK (("player_bans"."scope" = 'world' AND "player_bans"."room_url" IS NULL) OR
          ("player_bans"."scope" = 'room' AND "player_bans"."room_url" IS NOT NULL AND btrim("player_bans"."room_url") <> '')),
	CONSTRAINT "player_bans_expiry_after_issue" CHECK ("player_bans"."expires_at" IS NULL OR "player_bans"."expires_at" > "player_bans"."issued_at"),
	CONSTRAINT "player_bans_lift_fields" CHECK (("player_bans"."lifted_at" IS NULL AND "player_bans"."lifted_by_player_id" IS NULL AND "player_bans"."lifted_reason" IS NULL) OR
          ("player_bans"."lifted_at" IS NOT NULL AND "player_bans"."lifted_by_player_id" IS NOT NULL AND
           "player_bans"."lifted_reason" IS NOT NULL AND btrim("player_bans"."lifted_reason") <> '')),
	CONSTRAINT "player_bans_lift_after_issue" CHECK ("player_bans"."lifted_at" IS NULL OR "player_bans"."lifted_at" >= "player_bans"."issued_at")
);
--> statement-breakpoint
CREATE TABLE "player_room_presence" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"room_url" text NOT NULL,
	"last_access_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "player_room_presence_room_nonempty" CHECK (btrim("player_room_presence"."room_url") <> ''),
	CONSTRAINT "player_room_presence_updated_after_access" CHECK ("player_room_presence"."updated_at" >= "player_room_presence"."last_access_at")
);
--> statement-breakpoint
CREATE TABLE "player_mutes" (
	"muter_id" uuid NOT NULL,
	"muted_id" uuid NOT NULL,
	"name" text NOT NULL,
	"of_disguise" boolean NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "player_mutes_muter_id_muted_id_name_pk" PRIMARY KEY("muter_id","muted_id","name")
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"authentik_sub" text NOT NULL,
	"work_adventure_user_uuid" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"is_staff" boolean DEFAULT false NOT NULL,
	"is_gm" boolean DEFAULT false NOT NULL,
	"is_npc" boolean DEFAULT false NOT NULL,
	"identity_active" boolean DEFAULT true NOT NULL,
	"room_token_version" integer DEFAULT 0 NOT NULL,
	"room_token_reauth_required" boolean DEFAULT false NOT NULL,
	"room_token_reauth_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "players_authentik_sub_unique" UNIQUE("authentik_sub"),
	CONSTRAINT "players_work_adventure_user_uuid_unique" UNIQUE("work_adventure_user_uuid"),
	CONSTRAINT "players_id_is_npc_unique" UNIQUE("id","is_npc"),
	CONSTRAINT "players_email_canonical" CHECK ("players"."email" = lower(btrim("players"."email"))),
	CONSTRAINT "players_work_adventure_user_uuid_valid" CHECK (char_length("players"."work_adventure_user_uuid") BETWEEN 1 AND 512
          AND "players"."work_adventure_user_uuid" = btrim("players"."work_adventure_user_uuid")
          AND "players"."work_adventure_user_uuid" !~ '[[:cntrl:]]'),
	CONSTRAINT "players_retired_is_npc" CHECK ("players"."retired_at" IS NULL OR "players"."is_npc" = true),
	CONSTRAINT "players_room_token_version_nonnegative" CHECK ("players"."room_token_version" >= 0),
	CONSTRAINT "players_room_token_reauth_pair" CHECK ("players"."room_token_reauth_required" = ("players"."room_token_reauth_after" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "plot_card_reads" (
	"card_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plot_card_reads_card_id_character_id_pk" PRIMARY KEY("card_id","character_id")
);
--> statement-breakpoint
CREATE TABLE "plot_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"front" text NOT NULL,
	"look" text DEFAULT 'paper' NOT NULL,
	"seen_by" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"room_path" text,
	"x" integer,
	"y" integer,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plot_cards_name_nonempty" CHECK (btrim("plot_cards"."name") <> ''),
	CONSTRAINT "plot_cards_front_nonempty" CHECK (btrim("plot_cards"."front") <> ''),
	CONSTRAINT "plot_cards_placed_together" CHECK (("plot_cards"."room_path" is null) = ("plot_cards"."x" is null) and ("plot_cards"."room_path" is null) = ("plot_cards"."y" is null))
);
--> statement-breakpoint
CREATE TABLE "plot_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_path" text NOT NULL,
	"area_id" uuid NOT NULL,
	"area_name" text NOT NULL,
	"player_id" uuid NOT NULL,
	"plot_type" "plot_type" NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "plot_claims_room_path_nonempty" CHECK (btrim("plot_claims"."room_path") <> ''),
	CONSTRAINT "plot_claims_area_name_nonempty" CHECK (btrim("plot_claims"."area_name") <> ''),
	CONSTRAINT "plot_claims_release_chronology" CHECK ("plot_claims"."released_at" IS NULL OR "plot_claims"."released_at" >= "plot_claims"."claimed_at")
);
--> statement-breakpoint
CREATE TABLE "radio_clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"seconds" real NOT NULL,
	"license" text,
	"credit" text,
	"style" text,
	"block" text,
	"until" timestamp with time zone,
	"audio" "bytea" NOT NULL,
	"waiting_for" uuid,
	CONSTRAINT "radio_clips_kind_known" CHECK ("radio_clips"."kind" in ('news', 'ad', 'psa', 'id', 'song', 'opening')),
	CONSTRAINT "radio_clips_length" CHECK ("radio_clips"."seconds" > 0 and "radio_clips"."seconds" <= 900),
	CONSTRAINT "radio_clips_song_licensed" CHECK ("radio_clips"."kind" <> 'song' or ("radio_clips"."license" is not null and "radio_clips"."credit" is not null))
);
--> statement-breakpoint
CREATE TABLE "radio_station" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"on_air" boolean DEFAULT true NOT NULL,
	"static" text DEFAULT 'some' NOT NULL,
	"zone" text DEFAULT 'UTC' NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "radio_station_only_one" CHECK ("radio_station"."id" = 1),
	CONSTRAINT "radio_station_static_known" CHECK ("radio_station"."static" in ('clear', 'some', 'heavy'))
);
--> statement-breakpoint
CREATE TABLE "release_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"release_version" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"published_at" timestamp with time zone,
	"authored_by_player_id" uuid NOT NULL,
	"last_edited_by_player_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "release_notes_release_version_unique" UNIQUE("release_version")
);
--> statement-breakpoint
CREATE TABLE "runner_kit_cards" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"kit_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"npc_id" text NOT NULL,
	"character_name" text NOT NULL,
	"handed_by_player_id" uuid NOT NULL,
	"handed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runner_kits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_key" text NOT NULL,
	"game_name" text NOT NULL,
	"starts_at" text,
	"modules" jsonb NOT NULL,
	"imported_by_player_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runner_kits_game_key_unique" UNIQUE("game_key"),
	CONSTRAINT "runner_kits_game_key_nonempty" CHECK (btrim("runner_kits"."game_key") <> ''),
	CONSTRAINT "runner_kits_game_name_nonempty" CHECK (btrim("runner_kits"."game_name") <> ''),
	CONSTRAINT "runner_kits_modules_array" CHECK (jsonb_typeof("runner_kits"."modules") = 'array'),
	CONSTRAINT "runner_kits_updated_after_created" CHECK ("runner_kits"."updated_at" >= "runner_kits"."created_at")
);
--> statement-breakpoint
CREATE TABLE "whisper_escrow" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "whisper_escrow_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"thread_key" text NOT NULL,
	"sender_player_id" uuid NOT NULL,
	"recipient_player_id" uuid NOT NULL,
	"sender_name" text,
	"recipient_name" text,
	"ciphertext" text NOT NULL,
	"nonce" text NOT NULL,
	"key_salt" text NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"unsealed_at" timestamp with time zone,
	"unseal_kind" "whisper_unseal_kind",
	"unseal_report_id" uuid,
	"unsealed_by_player_id" uuid,
	CONSTRAINT "whisper_escrow_names_together" CHECK (("whisper_escrow"."sender_name" IS NULL) = ("whisper_escrow"."recipient_name" IS NULL)),
	CONSTRAINT "whisper_escrow_ciphertext_nonempty" CHECK (btrim("whisper_escrow"."ciphertext") <> ''),
	CONSTRAINT "whisper_escrow_key_version_positive" CHECK ("whisper_escrow"."key_version" > 0),
	CONSTRAINT "whisper_escrow_unseal_consistent" CHECK (("whisper_escrow"."unsealed_at" IS NULL) = ("whisper_escrow"."unseal_kind" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "hubs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"visibility" "room_visibility" DEFAULT 'public' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"source" "room_source" DEFAULT 'staff' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hubs_world_slug_unique" UNIQUE("world_id","slug"),
	CONSTRAINT "hubs_world_id_id_unique" UNIQUE("world_id","id")
);
--> statement-breakpoint
CREATE TABLE "room_registry_audit" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "room_registry_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"room_id" uuid NOT NULL,
	"actor_kind" "registry_audit_actor_kind" NOT NULL,
	"actor_player_id" uuid,
	"action" text NOT NULL,
	"from_state" jsonb,
	"to_state" jsonb,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_registry_audit_action_nonempty" CHECK (btrim("room_registry_audit"."action") <> '')
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"hub_id" uuid,
	"module_id" uuid,
	"path" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"visibility" "room_visibility" DEFAULT 'public' NOT NULL,
	"is_entry" boolean DEFAULT false NOT NULL,
	"is_listed" boolean DEFAULT true NOT NULL,
	"editor_visible" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"source" "room_source" DEFAULT 'staff' NOT NULL,
	"overlay_policy" "overlay_policy" DEFAULT 'merge' NOT NULL,
	"retired_at" timestamp with time zone,
	"retired_reason" text,
	"last_seen_in_manifest_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rooms_world_path_unique" UNIQUE("world_id","path")
);
--> statement-breakpoint
CREATE TABLE "worlds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"all_towns_chat" boolean DEFAULT true NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "worlds_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "character_appearance" ADD CONSTRAINT "character_appearance_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_registry" ADD CONSTRAINT "asset_registry_created_by_players_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_registry" ADD CONSTRAINT "asset_registry_updated_by_players_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_registry" ADD CONSTRAINT "asset_registry_published_by_players_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_registry" ADD CONSTRAINT "asset_registry_retired_by_players_id_fk" FOREIGN KEY ("retired_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_registry_audit" ADD CONSTRAINT "asset_registry_audit_actor_player_id_players_id_fk" FOREIGN KEY ("actor_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_buildings" ADD CONSTRAINT "room_buildings_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_character_selections" ADD CONSTRAINT "player_character_selections_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_character_selections" ADD CONSTRAINT "player_character_selections_character_owner_fk" FOREIGN KEY ("player_id","character_id") REFERENCES "public"."characters"("player_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_removed_by_players_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_silences" ADD CONSTRAINT "chat_silences_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_silences" ADD CONSTRAINT "chat_silences_issued_by_players_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conduct_report_notes" ADD CONSTRAINT "conduct_report_notes_report_id_conduct_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."conduct_reports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conduct_report_notes" ADD CONSTRAINT "conduct_report_notes_author_player_id_players_id_fk" FOREIGN KEY ("author_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conduct_reports" ADD CONSTRAINT "conduct_reports_reporter_player_id_players_id_fk" FOREIGN KEY ("reporter_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conduct_reports" ADD CONSTRAINT "conduct_reports_subject_player_id_players_id_fk" FOREIGN KEY ("subject_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_log" ADD CONSTRAINT "door_log_door_id_doors_id_fk" FOREIGN KEY ("door_id") REFERENCES "public"."doors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_log" ADD CONSTRAINT "door_log_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_passes" ADD CONSTRAINT "door_passes_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_people" ADD CONSTRAINT "door_people_door_id_doors_id_fk" FOREIGN KEY ("door_id") REFERENCES "public"."doors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_people" ADD CONSTRAINT "door_people_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_people" ADD CONSTRAINT "door_people_added_by_player_id_players_id_fk" FOREIGN KEY ("added_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_secrets" ADD CONSTRAINT "door_secrets_door_id_doors_id_fk" FOREIGN KEY ("door_id") REFERENCES "public"."doors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_secrets" ADD CONSTRAINT "door_secrets_touched_by_characters_id_fk" FOREIGN KEY ("touched_by") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doors" ADD CONSTRAINT "doors_map_plan_id_map_plans_id_fk" FOREIGN KEY ("map_plan_id") REFERENCES "public"."map_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_attendance" ADD CONSTRAINT "game_attendance_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_attendance" ADD CONSTRAINT "game_attendance_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_attendance" ADD CONSTRAINT "game_attendance_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_feedback" ADD CONSTRAINT "game_feedback_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_feedback" ADD CONSTRAINT "game_feedback_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_signups" ADD CONSTRAINT "module_signups_module_id_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."modules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_signups" ADD CONSTRAINT "module_signups_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "modules" ADD CONSTRAINT "modules_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "modules" ADD CONSTRAINT "modules_gm_player_id_players_id_fk" FOREIGN KEY ("gm_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_audit" ADD CONSTRAINT "feedback_audit_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_audit" ADD CONSTRAINT "feedback_audit_reverses_audit_id_feedback_audit_id_fk" FOREIGN KEY ("reverses_audit_id") REFERENCES "public"."feedback_audit"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_comments" ADD CONSTRAINT "feedback_comments_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_comments" ADD CONSTRAINT "feedback_comments_source_item_id_feedback_items_id_fk" FOREIGN KEY ("source_item_id") REFERENCES "public"."feedback_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_items" ADD CONSTRAINT "feedback_items_merged_into_id_feedback_items_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."feedback_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_items" ADD CONSTRAINT "feedback_items_updated_by_players_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_notifications" ADD CONSTRAINT "feedback_notifications_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_notifications" ADD CONSTRAINT "feedback_notifications_recipient_player_id_players_id_fk" FOREIGN KEY ("recipient_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_reporters" ADD CONSTRAINT "feedback_reporters_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_subscriptions" ADD CONSTRAINT "feedback_subscriptions_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_votes" ADD CONSTRAINT "feedback_votes_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_handoff_events" ADD CONSTRAINT "feedback_asset_handoff_events_handoff_id_feedback_asset_handoffs_id_fk" FOREIGN KEY ("handoff_id") REFERENCES "public"."feedback_asset_handoffs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_handoffs" ADD CONSTRAINT "feedback_asset_handoffs_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_handoffs" ADD CONSTRAINT "feedback_asset_handoffs_review_id_feedback_asset_license_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."feedback_asset_license_reviews"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_handoffs" ADD CONSTRAINT "feedback_asset_handoffs_prepared_by_players_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_license_reviews" ADD CONSTRAINT "feedback_asset_license_reviews_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_license_reviews" ADD CONSTRAINT "feedback_asset_license_reviews_supersedes_review_id_feedback_asset_license_reviews_id_fk" FOREIGN KEY ("supersedes_review_id") REFERENCES "public"."feedback_asset_license_reviews"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_license_reviews" ADD CONSTRAINT "feedback_asset_license_reviews_reviewer_id_players_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_requests" ADD CONSTRAINT "feedback_asset_requests_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_requests" ADD CONSTRAINT "feedback_asset_requests_classified_by_players_id_fk" FOREIGN KEY ("classified_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_attachments" ADD CONSTRAINT "feedback_attachments_capture_id_feedback_captures_id_fk" FOREIGN KEY ("capture_id") REFERENCES "public"."feedback_captures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_captures" ADD CONSTRAINT "feedback_captures_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_roadmap_entries" ADD CONSTRAINT "feedback_roadmap_entries_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_roadmap_entries" ADD CONSTRAINT "feedback_roadmap_entries_published_by_players_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_roadmap_entries" ADD CONSTRAINT "feedback_roadmap_entries_updated_by_players_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_outputs" ADD CONSTRAINT "feedback_asset_outputs_item_id_feedback_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."feedback_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_outputs" ADD CONSTRAINT "feedback_asset_outputs_asset_registry_id_asset_registry_id_fk" FOREIGN KEY ("asset_registry_id") REFERENCES "public"."asset_registry"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_asset_outputs" ADD CONSTRAINT "feedback_asset_outputs_linked_by_players_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_matrix_preferences" ADD CONSTRAINT "feedback_matrix_preferences_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_notification_deliveries" ADD CONSTRAINT "feedback_notification_deliveries_notification_id_feedback_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."feedback_notifications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_notification_deliveries" ADD CONSTRAINT "feedback_notification_deliveries_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_notification_delivery_attempts" ADD CONSTRAINT "feedback_notification_delivery_attempts_delivery_id_feedback_notification_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."feedback_notification_deliveries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_player_presence" ADD CONSTRAINT "feedback_player_presence_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_matrix_identities" ADD CONSTRAINT "player_matrix_identities_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guide_calls" ADD CONSTRAINT "guide_calls_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guide_calls" ADD CONSTRAINT "guide_calls_taken_by_players_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "homes" ADD CONSTRAINT "homes_claim_id_plot_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."plot_claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "homes" ADD CONSTRAINT "homes_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "homes" ADD CONSTRAINT "homes_door_id_doors_id_fk" FOREIGN KEY ("door_id") REFERENCES "public"."doors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_visits" ADD CONSTRAINT "inbox_visits_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_message_players" ADD CONSTRAINT "staff_message_players_message_id_staff_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."staff_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_message_players" ADD CONSTRAINT "staff_message_players_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_messages" ADD CONSTRAINT "staff_messages_from_player_id_players_id_fk" FOREIGN KEY ("from_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_moves" ADD CONSTRAINT "live_table_moves_table_id_live_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."live_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_moves" ADD CONSTRAINT "live_table_moves_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_seats" ADD CONSTRAINT "live_table_seats_table_id_live_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."live_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_seats" ADD CONSTRAINT "live_table_seats_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_seats" ADD CONSTRAINT "live_table_seats_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_tables" ADD CONSTRAINT "live_tables_started_by_player_id_players_id_fk" FOREIGN KEY ("started_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_plans" ADD CONSTRAINT "map_plans_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_plans" ADD CONSTRAINT "map_plans_created_by_players_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_plans" ADD CONSTRAINT "map_plans_updated_by_players_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "world_material_families" ADD CONSTRAINT "world_material_families_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_audit" ADD CONSTRAINT "moderation_audit_actor_player_id_players_id_fk" FOREIGN KEY ("actor_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_assignments" ADD CONSTRAINT "npc_assignments_part_id_npc_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."npc_parts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_assignments" ADD CONSTRAINT "npc_assignments_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_assignments" ADD CONSTRAINT "npc_assignments_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_assignments" ADD CONSTRAINT "npc_assignments_assigned_by_players_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_notes" ADD CONSTRAINT "npc_notes_part_id_npc_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."npc_parts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_notes" ADD CONSTRAINT "npc_notes_written_by_players_id_fk" FOREIGN KEY ("written_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_parts" ADD CONSTRAINT "npc_parts_runtime_id_npc_runtimes_id_fk" FOREIGN KEY ("runtime_id") REFERENCES "public"."npc_runtimes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_parts" ADD CONSTRAINT "npc_parts_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_parts" ADD CONSTRAINT "npc_parts_kit_id_runner_kits_id_fk" FOREIGN KEY ("kit_id") REFERENCES "public"."runner_kits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_parts" ADD CONSTRAINT "npc_parts_handed_back_by_players_id_fk" FOREIGN KEY ("handed_back_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_plays" ADD CONSTRAINT "npc_plays_part_id_npc_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."npc_parts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_plays" ADD CONSTRAINT "npc_plays_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_plays" ADD CONSTRAINT "npc_plays_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_runtimes" ADD CONSTRAINT "npc_runtimes_npc_player_fk" FOREIGN KEY ("player_id","player_is_npc") REFERENCES "public"."players"("id","is_npc") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_runtimes" ADD CONSTRAINT "npc_runtimes_character_owner_fk" FOREIGN KEY ("player_id","character_id") REFERENCES "public"."characters"("player_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_runtimes" ADD CONSTRAINT "npc_runtimes_summoned_by_player_fk" FOREIGN KEY ("summoned_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_runtimes" ADD CONSTRAINT "npc_runtimes_possessed_by_player_fk" FOREIGN KEY ("possessed_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npc_scenarios" ADD CONSTRAINT "npc_scenarios_authored_by_player_id_players_id_fk" FOREIGN KEY ("authored_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_moves" ADD CONSTRAINT "paper_moves_paper_id_papers_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_moves" ADD CONSTRAINT "paper_moves_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_moves" ADD CONSTRAINT "paper_moves_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_offers" ADD CONSTRAINT "paper_offers_paper_id_papers_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_offers" ADD CONSTRAINT "paper_offers_to_player_id_players_id_fk" FOREIGN KEY ("to_player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_offers" ADD CONSTRAINT "paper_offers_from_player_id_players_id_fk" FOREIGN KEY ("from_player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_readers" ADD CONSTRAINT "paper_readers_paper_id_papers_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_readers" ADD CONSTRAINT "paper_readers_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_refusals" ADD CONSTRAINT "paper_refusals_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_refusals" ADD CONSTRAINT "paper_refusals_from_player_id_players_id_fk" FOREIGN KEY ("from_player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "papers" ADD CONSTRAINT "papers_writer_player_id_players_id_fk" FOREIGN KEY ("writer_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "papers" ADD CONSTRAINT "papers_writer_character_id_characters_id_fk" FOREIGN KEY ("writer_character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "papers" ADD CONSTRAINT "papers_holder_id_characters_id_fk" FOREIGN KEY ("holder_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "papers" ADD CONSTRAINT "papers_sent_by_characters_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_art" ADD CONSTRAINT "player_art_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_art" ADD CONSTRAINT "player_art_reviewed_by_player_id_players_id_fk" FOREIGN KEY ("reviewed_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_admin_audit" ADD CONSTRAINT "player_admin_audit_actor_player_id_players_id_fk" FOREIGN KEY ("actor_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_admin_audit" ADD CONSTRAINT "player_admin_audit_target_player_id_players_id_fk" FOREIGN KEY ("target_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_bans" ADD CONSTRAINT "player_bans_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_bans" ADD CONSTRAINT "player_bans_issued_by_player_id_players_id_fk" FOREIGN KEY ("issued_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_bans" ADD CONSTRAINT "player_bans_lifted_by_player_id_players_id_fk" FOREIGN KEY ("lifted_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_room_presence" ADD CONSTRAINT "player_room_presence_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_mutes" ADD CONSTRAINT "player_mutes_muter_id_players_id_fk" FOREIGN KEY ("muter_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_mutes" ADD CONSTRAINT "player_mutes_muted_id_players_id_fk" FOREIGN KEY ("muted_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plot_card_reads" ADD CONSTRAINT "plot_card_reads_card_id_plot_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."plot_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plot_card_reads" ADD CONSTRAINT "plot_card_reads_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plot_cards" ADD CONSTRAINT "plot_cards_created_by_players_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plot_claims" ADD CONSTRAINT "plot_claims_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notes" ADD CONSTRAINT "release_notes_authored_by_player_id_players_id_fk" FOREIGN KEY ("authored_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notes" ADD CONSTRAINT "release_notes_last_edited_by_player_id_players_id_fk" FOREIGN KEY ("last_edited_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runner_kit_cards" ADD CONSTRAINT "runner_kit_cards_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runner_kit_cards" ADD CONSTRAINT "runner_kit_cards_kit_id_runner_kits_id_fk" FOREIGN KEY ("kit_id") REFERENCES "public"."runner_kits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runner_kit_cards" ADD CONSTRAINT "runner_kit_cards_handed_by_player_id_players_id_fk" FOREIGN KEY ("handed_by_player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runner_kits" ADD CONSTRAINT "runner_kits_imported_by_player_id_players_id_fk" FOREIGN KEY ("imported_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whisper_escrow" ADD CONSTRAINT "whisper_escrow_sender_player_id_players_id_fk" FOREIGN KEY ("sender_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whisper_escrow" ADD CONSTRAINT "whisper_escrow_recipient_player_id_players_id_fk" FOREIGN KEY ("recipient_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whisper_escrow" ADD CONSTRAINT "whisper_escrow_unseal_report_id_conduct_reports_id_fk" FOREIGN KEY ("unseal_report_id") REFERENCES "public"."conduct_reports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whisper_escrow" ADD CONSTRAINT "whisper_escrow_unsealed_by_player_id_players_id_fk" FOREIGN KEY ("unsealed_by_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hubs" ADD CONSTRAINT "hubs_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_registry_audit" ADD CONSTRAINT "room_registry_audit_actor_player_id_players_id_fk" FOREIGN KEY ("actor_player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_module_id_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."modules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_hub_fk" FOREIGN KEY ("world_id","hub_id") REFERENCES "public"."hubs"("world_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_registry_policy_idx" ON "asset_registry" USING btree ("asset_type","moderation_state","availability_state","tier");--> statement-breakpoint
CREATE INDEX "asset_registry_presentation_category_idx" ON "asset_registry" USING btree ("asset_type","presentation_category");--> statement-breakpoint
CREATE INDEX "asset_registry_audit_asset_created_idx" ON "asset_registry_audit" USING btree ("asset_id","created_at");--> statement-breakpoint
CREATE INDEX "asset_registry_audit_actor_created_idx" ON "asset_registry_audit" USING btree ("actor_player_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_messages_lane_idx" ON "chat_messages" USING btree ("lane","town","id");--> statement-breakpoint
CREATE INDEX "chat_messages_room_idx" ON "chat_messages" USING btree ("room_id","lane","id") WHERE "chat_messages"."room_id" is not null;--> statement-breakpoint
CREATE INDEX "chat_messages_at_idx" ON "chat_messages" USING btree ("at");--> statement-breakpoint
CREATE INDEX "chat_messages_removed_idx" ON "chat_messages" USING btree ("removed_at") WHERE "chat_messages"."removed_at" is not null;--> statement-breakpoint
CREATE INDEX "chat_silences_player_idx" ON "chat_silences" USING btree ("player_id","issued_at");--> statement-breakpoint
CREATE INDEX "conduct_report_notes_report_created_idx" ON "conduct_report_notes" USING btree ("report_id","created_at");--> statement-breakpoint
CREATE INDEX "conduct_reports_status_created_idx" ON "conduct_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "conduct_reports_subject_idx" ON "conduct_reports" USING btree ("subject_player_id","created_at");--> statement-breakpoint
CREATE INDEX "conduct_reports_reporter_idx" ON "conduct_reports" USING btree ("reporter_player_id","created_at");--> statement-breakpoint
CREATE INDEX "door_log_door_at_idx" ON "door_log" USING btree ("door_id","at");--> statement-breakpoint
CREATE INDEX "door_people_character_idx" ON "door_people" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "doors_target_idx" ON "doors" USING btree ("target_path");--> statement-breakpoint
CREATE INDEX "feedback_audit_item_created_idx" ON "feedback_audit" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_audit_actor_created_idx" ON "feedback_audit" USING btree ("actor","created_at");--> statement-breakpoint
CREATE INDEX "feedback_comments_item_created_idx" ON "feedback_comments" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_items_triage_idx" ON "feedback_items" USING btree ("status","type","created_at");--> statement-breakpoint
CREATE INDEX "feedback_items_public_idx" ON "feedback_items" USING btree ("visibility","type","status","created_at");--> statement-breakpoint
CREATE INDEX "feedback_items_reporter_created_idx" ON "feedback_items" USING btree ("reporter_authentik_sub","created_at");--> statement-breakpoint
CREATE INDEX "feedback_items_linked_issue_idx" ON "feedback_items" USING btree ("linked_issue_number");--> statement-breakpoint
CREATE INDEX "feedback_items_merged_into_idx" ON "feedback_items" USING btree ("merged_into_id");--> statement-breakpoint
CREATE INDEX "feedback_notifications_recipient_unread_idx" ON "feedback_notifications" USING btree ("recipient_authentik_sub","read_at","created_at");--> statement-breakpoint
CREATE INDEX "feedback_notifications_item_created_idx" ON "feedback_notifications" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_reporters_sub_created_idx" ON "feedback_reporters" USING btree ("authentik_sub","created_at");--> statement-breakpoint
CREATE INDEX "feedback_subscriptions_sub_created_idx" ON "feedback_subscriptions" USING btree ("authentik_sub","created_at");--> statement-breakpoint
CREATE INDEX "feedback_votes_sub_created_idx" ON "feedback_votes" USING btree ("authentik_sub","created_at");--> statement-breakpoint
CREATE INDEX "feedback_asset_handoff_events_handoff_idx" ON "feedback_asset_handoff_events" USING btree ("handoff_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_asset_handoff_state_created_idx" ON "feedback_asset_handoffs" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "feedback_asset_license_reviews_item_created_idx" ON "feedback_asset_license_reviews" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_asset_requests_classification_idx" ON "feedback_asset_requests" USING btree ("classification_state","created_at");--> statement-breakpoint
CREATE INDEX "feedback_attachments_state_expiry_idx" ON "feedback_attachments" USING btree ("state","expires_at");--> statement-breakpoint
CREATE INDEX "feedback_captures_item_created_idx" ON "feedback_captures" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_captures_reporter_created_idx" ON "feedback_captures" USING btree ("reporter_authentik_sub","created_at");--> statement-breakpoint
CREATE INDEX "feedback_roadmap_public_order_idx" ON "feedback_roadmap_entries" USING btree ("published_at","lane","rank");--> statement-breakpoint
CREATE INDEX "feedback_github_deliveries_received_idx" ON "feedback_github_deliveries" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "feedback_github_issue_dispatch_idx" ON "feedback_github_issue_states" USING btree ("mapped_status","issue_updated_at");--> statement-breakpoint
CREATE INDEX "feedback_notification_delivery_claim_idx" ON "feedback_notification_deliveries" USING btree ("state","next_attempt_at","not_before");--> statement-breakpoint
CREATE INDEX "feedback_notification_attempt_delivery_idx" ON "feedback_notification_delivery_attempts" USING btree ("delivery_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "guide_calls_one_open" ON "guide_calls" USING btree ("player_id") WHERE "guide_calls"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "guide_calls_open_idx" ON "guide_calls" USING btree ("called_at") WHERE "guide_calls"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "homes_character_idx" ON "homes" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "staff_message_players_player_idx" ON "staff_message_players" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "staff_messages_sent_idx" ON "staff_messages" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "live_table_seats_player_idx" ON "live_table_seats" USING btree ("player_id","sat_at");--> statement-breakpoint
CREATE UNIQUE INDEX "live_tables_one_open_per_area" ON "live_tables" USING btree ("room_path","area_name") WHERE "live_tables"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "live_tables_started_idx" ON "live_tables" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "moderation_audit_actor_created_idx" ON "moderation_audit" USING btree ("actor_player_id","created_at");--> statement-breakpoint
CREATE INDEX "moderation_audit_subject_idx" ON "moderation_audit" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "npc_assignments_every_game_unique" ON "npc_assignments" USING btree ("part_id") WHERE "npc_assignments"."every_game";--> statement-breakpoint
CREATE INDEX "npc_assignments_player_idx" ON "npc_assignments" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "npc_notes_part_idx" ON "npc_notes" USING btree ("part_id","written_at");--> statement-breakpoint
CREATE UNIQUE INDEX "npc_plays_one_per_player" ON "npc_plays" USING btree ("player_id") WHERE "npc_plays"."ended_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "npc_plays_one_per_character" ON "npc_plays" USING btree ("character_id") WHERE "npc_plays"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX "npc_plays_player_idx" ON "npc_plays" USING btree ("player_id","started_at");--> statement-breakpoint
CREATE INDEX "npc_plays_name_idx" ON "npc_plays" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "npc_runtimes_room_path_idx" ON "npc_runtimes" USING btree ("room_path");--> statement-breakpoint
CREATE INDEX "npcs_room_path_idx" ON "npcs" USING btree ("room_path");--> statement-breakpoint
CREATE INDEX "paper_moves_paper_idx" ON "paper_moves" USING btree ("paper_id","at");--> statement-breakpoint
CREATE INDEX "paper_offers_to_idx" ON "paper_offers" USING btree ("to_player_id");--> statement-breakpoint
CREATE INDEX "paper_readers_character_idx" ON "paper_readers" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "papers_holder_idx" ON "papers" USING btree ("holder_id","place");--> statement-breakpoint
CREATE INDEX "papers_room_idx" ON "papers" USING btree ("room_path") WHERE "papers"."place" = 'ground';--> statement-breakpoint
CREATE INDEX "papers_sent_by_idx" ON "papers" USING btree ("sent_by");--> statement-breakpoint
CREATE INDEX "papers_picture_set_idx" ON "papers" USING btree ("picture_set");--> statement-breakpoint
CREATE INDEX "papers_writer_idx" ON "papers" USING btree ("writer_player_id","created_at");--> statement-breakpoint
CREATE INDEX "player_art_player_idx" ON "player_art" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "player_art_state_idx" ON "player_art" USING btree ("state");--> statement-breakpoint
CREATE INDEX "player_admin_audit_target_created_idx" ON "player_admin_audit" USING btree ("target_player_id","created_at");--> statement-breakpoint
CREATE INDEX "player_admin_audit_actor_created_idx" ON "player_admin_audit" USING btree ("actor_player_id","created_at");--> statement-breakpoint
CREATE INDEX "player_admin_audit_correlation_idx" ON "player_admin_audit" USING btree ("correlation_id","created_at");--> statement-breakpoint
CREATE INDEX "player_admin_audit_target_sub_action_created_idx" ON "player_admin_audit" USING btree ("target_authentik_sub","action","created_at");--> statement-breakpoint
CREATE INDEX "player_admin_audit_action_outcome_created_idx" ON "player_admin_audit" USING btree ("action","outcome","created_at");--> statement-breakpoint
CREATE INDEX "player_bans_player_active_idx" ON "player_bans" USING btree ("player_id","lifted_at","expires_at");--> statement-breakpoint
CREATE INDEX "player_bans_room_active_idx" ON "player_bans" USING btree ("room_url","lifted_at","expires_at");--> statement-breakpoint
CREATE INDEX "player_room_presence_access_idx" ON "player_room_presence" USING btree ("last_access_at");--> statement-breakpoint
CREATE UNIQUE INDEX "players_email_lower_unique" ON "players" USING btree (lower("email")) WHERE btrim("players"."email") <> '';--> statement-breakpoint
CREATE INDEX "plot_cards_room_idx" ON "plot_cards" USING btree ("room_path");--> statement-breakpoint
CREATE UNIQUE INDEX "plot_claims_active_area_unique" ON "plot_claims" USING btree ("room_path","area_id") WHERE "plot_claims"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "plot_claims_active_player_idx" ON "plot_claims" USING btree ("player_id","plot_type") WHERE "plot_claims"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "plot_claims_player_idx" ON "plot_claims" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "plot_claims_area_history_idx" ON "plot_claims" USING btree ("room_path","area_id","claimed_at");--> statement-breakpoint
CREATE INDEX "release_notes_published_idx" ON "release_notes" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "runner_kit_cards_kit_idx" ON "runner_kit_cards" USING btree ("kit_id");--> statement-breakpoint
CREATE INDEX "whisper_escrow_thread_created_idx" ON "whisper_escrow" USING btree ("thread_key","created_at");--> statement-breakpoint
CREATE INDEX "whisper_escrow_expires_idx" ON "whisper_escrow" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "whisper_escrow_sender_private_idx" ON "whisper_escrow" USING btree ("sender_player_id","id") WHERE "whisper_escrow"."sender_name" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "whisper_escrow_recipient_private_idx" ON "whisper_escrow" USING btree ("recipient_player_id","id") WHERE "whisper_escrow"."sender_name" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "hubs_world_idx" ON "hubs" USING btree ("world_id");--> statement-breakpoint
CREATE INDEX "room_registry_audit_room_created_idx" ON "room_registry_audit" USING btree ("room_id","created_at");--> statement-breakpoint
CREATE INDEX "room_registry_audit_actor_created_idx" ON "room_registry_audit" USING btree ("actor_player_id","created_at");--> statement-breakpoint
CREATE INDEX "rooms_world_hub_idx" ON "rooms" USING btree ("world_id","hub_id");--> statement-breakpoint
CREATE INDEX "rooms_module_idx" ON "rooms" USING btree ("module_id");--> statement-breakpoint
CREATE UNIQUE INDEX "worlds_one_default" ON "worlds" USING btree ("is_default") WHERE "worlds"."is_default";--> statement-breakpoint
CREATE VIEW "public"."player_identity_lint_platform" AS (
  SELECT
    player.id,
    player.authentik_sub,
    player.email,
    player.display_name,
    player.is_staff,
    player.is_gm,
    player.created_at,
    player.updated_at
  FROM players AS player
);--> statement-breakpoint
CREATE VIEW "public"."player_management_platform_summary" AS (
  SELECT
    player.id AS player_id,
    (
      SELECT count(*)::integer
      FROM characters AS character
      WHERE character.player_id = player.id
    ) AS character_count,
    (
      SELECT count(*)::integer
      FROM player_bans AS ban
      WHERE ban.player_id = player.id
        AND ban.lifted_at IS NULL
        AND (ban.expires_at IS NULL OR ban.expires_at > CURRENT_TIMESTAMP)
    ) AS active_ban_count,
    room.room_url,
    room.last_access_at AS room_observed_at,
    feedback.last_seen_at AS feedback_observed_at
  FROM players AS player
  LEFT JOIN player_room_presence AS room ON room.player_id = player.id
  LEFT JOIN feedback_player_presence AS feedback ON feedback.player_id = player.id
);