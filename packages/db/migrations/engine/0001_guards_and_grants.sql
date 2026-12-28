-- What Drizzle does not write by itself: the triggers that keep histories unchangeable, the
-- role the API connects as, and what that role may do. The role's rights are narrow on
-- purpose. Rights on a new table are never given by themselves: each migration that makes
-- one has to grant them, and names the columns where only some may change.
CREATE FUNCTION asset_registry_audit_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'asset_registry_audit is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION asset_registry_protect_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD."source" <> 'staff'
    OR OLD."published_at" IS NOT NULL
    OR OLD."availability_state" <> 'draft'
    OR OLD."moderation_state" <> 'draft'
  THEN
    RAISE EXCEPTION 'asset_registry delete is limited to never-published staff drafts'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN OLD;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION asset_registry_protect_truncate()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'asset_registry truncate is not permitted'
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION asset_registry_protect_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."asset_type" IS DISTINCT FROM OLD."asset_type"
    OR NEW."manifest_key" IS DISTINCT FROM OLD."manifest_key"
    OR NEW."source" IS DISTINCT FROM OLD."source"
    OR (
      OLD."asset_type" = 'avatar_layer' AND (
        NEW."type_name" IS DISTINCT FROM OLD."type_name"
        OR NEW."z_positions" IS DISTINCT FROM OLD."z_positions"
        OR NEW."supported_body_types" IS DISTINCT FROM OLD."supported_body_types"
        OR NEW."source_tags" IS DISTINCT FROM OLD."source_tags"
        OR NEW."required_tags" IS DISTINCT FROM OLD."required_tags"
        OR NEW."variants" IS DISTINCT FROM OLD."variants"
        OR NEW."match_body_color" IS DISTINCT FROM OLD."match_body_color"
      )
    )
  THEN
    RAISE EXCEPTION 'asset_registry compiler identity is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;

  -- forcesShareAlike is catalog provenance, not staff-authored metadata. Exact
  -- attribution stays compositor-owned; supplemental license metadata has its
  -- own additive-only field below.
  IF NEW."license_share_alike" IS DISTINCT FROM OLD."license_share_alike" THEN
    RAISE EXCEPTION 'asset_registry license_share_alike provenance is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;

  -- Publication is historical: null -> first timestamp is allowed once; it can
  -- never be cleared, rewritten, or reassigned afterwards.
  IF OLD."published_at" IS NOT NULL AND (
    NEW."published_at" IS DISTINCT FROM OLD."published_at"
    OR NEW."published_by" IS DISTINCT FROM OLD."published_by"
  ) THEN
    RAISE EXCEPTION 'asset_registry first publication is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;

  -- Existing supplemental entries and display-name aliases must remain the
  -- exact prefix of their replacement arrays. Staff may append, but cannot
  -- remove or rewrite historical facts.
  IF jsonb_array_length(NEW."license_addl") < jsonb_array_length(OLD."license_addl")
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(OLD."license_addl") WITH ORDINALITY AS old_entry(value, position)
      WHERE NEW."license_addl" -> ((old_entry.position - 1)::integer)
        IS DISTINCT FROM old_entry.value
    )
  THEN
    RAISE EXCEPTION 'asset_registry license_addl is append-only'
      USING ERRCODE = 'raise_exception';
  END IF;

  IF cardinality(NEW."aliases") < cardinality(OLD."aliases")
    OR NEW."aliases"[1:cardinality(OLD."aliases")]
      IS DISTINCT FROM OLD."aliases"
  THEN
    RAISE EXCEPTION 'asset_registry aliases is append-only'
      USING ERRCODE = 'raise_exception';
  END IF;

  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_current_staff_actor()
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
DECLARE
  actor_setting text;
  actor_id uuid;
BEGIN
  actor_setting := nullif(
    current_setting('manytowns.conduct_actor_player_id', true),
    ''
  );
  IF actor_setting IS NULL THEN
    RAISE EXCEPTION 'conduct mutation requires manytowns.conduct_actor_player_id'
      USING ERRCODE = 'raise_exception';
  END IF;

  BEGIN
    actor_id := actor_setting::uuid;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'conduct actor must name a current staff or GM player'
        USING ERRCODE = 'raise_exception';
  END;
  IF NOT EXISTS (
    SELECT 1
      FROM players AS player
     WHERE player.id = actor_id
       AND (player.is_staff OR player.is_gm)
  ) THEN
    RAISE EXCEPTION 'conduct actor must name a current staff or GM player'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN actor_id;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_report_notes_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'conduct_report_notes is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_report_notes_require_actor()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  actor_id uuid;
BEGIN
  actor_id := conduct_current_staff_actor();
  IF NEW.author_player_id IS DISTINCT FROM actor_id THEN
    RAISE EXCEPTION 'conduct report note author must match the attributed actor'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_reports_advance_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_reports_guard_insert()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.status <> 'new' THEN
    RAISE EXCEPTION 'conduct_reports intake must begin with new status'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_reports_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.reporter_player_id IS DISTINCT FROM OLD.reporter_player_id
    OR NEW.subject_player_id IS DISTINCT FROM OLD.subject_player_id
    OR NEW.category IS DISTINCT FROM OLD.category
    OR NEW.body IS DISTINCT FROM OLD.body
    OR NEW.room_url IS DISTINCT FROM OLD.room_url
    OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'conduct_reports allegations are immutable: only triage columns may change'
      USING ERRCODE = 'raise_exception';
  END IF;
  -- The attached conversation may be set once (the reporter's consent act) but
  -- never swapped afterwards: re-pointing it would unseal a different thread
  -- under an unseal the participant already consented to.
  IF OLD.whisper_thread_key IS NOT NULL
    AND NEW.whisper_thread_key IS DISTINCT FROM OLD.whisper_thread_key
  THEN
    RAISE EXCEPTION 'conduct_reports attached whisper thread cannot be changed once set'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_reports_no_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'conduct_reports are not deletable: % is not permitted', TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION conduct_reports_require_actor()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- The reporter's exact one-shot consent write is not triage. Migration 0047
  -- stamps updated_at on every UPDATE, so it is deliberately excluded from the
  -- equality check while every other report column must remain unchanged.
  IF OLD.whisper_thread_key IS NULL
    AND NEW.whisper_thread_key IS NOT NULL
    AND NEW.id IS NOT DISTINCT FROM OLD.id
    AND NEW.reporter_player_id IS NOT DISTINCT FROM OLD.reporter_player_id
    AND NEW.subject_player_id IS NOT DISTINCT FROM OLD.subject_player_id
    AND NEW.category IS NOT DISTINCT FROM OLD.category
    AND NEW.body IS NOT DISTINCT FROM OLD.body
    AND NEW.room_url IS NOT DISTINCT FROM OLD.room_url
    AND NEW.occurred_at IS NOT DISTINCT FROM OLD.occurred_at
    AND NEW.status IS NOT DISTINCT FROM OLD.status
    AND NEW.subject_notified_at IS NOT DISTINCT FROM OLD.subject_notified_at
    AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
  THEN
    RETURN NEW;
  END IF;

  PERFORM conduct_current_staff_actor();
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_asset_handoff_validate()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM 1
    FROM "feedback_asset_license_reviews" AS review
    WHERE review."id" = NEW."review_id"
      AND review."item_id" = NEW."item_id"
      AND review."route" = NEW."route"
      AND review."decision" = 'approved';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'asset handoff must match an approved review for the same request and route'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' OR NEW."state" IN ('claimed', 'accepted') THEN
    PERFORM 1
      FROM "feedback_items" AS item
      WHERE item."id" = NEW."item_id"
        AND item."type" = 'asset'
        AND item."visibility" = 'public'
        AND item."status" IN ('new', 'triaged', 'linked')
        AND item."merged_into_id" IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'asset handoff advancement requires one active public request'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."item_id" IS DISTINCT FROM OLD."item_id"
      OR NEW."review_id" IS DISTINCT FROM OLD."review_id"
      OR NEW."route" IS DISTINCT FROM OLD."route"
      OR NEW."contract_version" IS DISTINCT FROM OLD."contract_version"
      OR NEW."payload" IS DISTINCT FROM OLD."payload"
      OR NEW."payload_sha256" IS DISTINCT FROM OLD."payload_sha256"
      OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
      OR NEW."prepared_by" IS DISTINCT FROM OLD."prepared_by"
      OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
      RAISE EXCEPTION 'asset handoff payload identity is immutable'
        USING ERRCODE = 'raise_exception';
    END IF;
    IF NOT (
      (OLD."state" = 'prepared' AND NEW."state" IN ('claimed', 'rejected', 'superseded'))
      OR (OLD."state" = 'claimed' AND NEW."state" IN ('accepted', 'rejected', 'superseded'))
    ) THEN
      RAISE EXCEPTION 'invalid asset handoff state transition'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."updated_at" < OLD."updated_at" THEN
      RAISE EXCEPTION 'asset handoff update time cannot move backwards'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_asset_license_review_validate()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  classified_route feedback_asset_route;
  prior_item_id uuid;
  prior_route feedback_asset_route;
BEGIN
  SELECT request."route"
    INTO classified_route
    FROM "feedback_asset_requests" AS request
    JOIN "feedback_items" AS item ON item."id" = request."item_id"
    WHERE request."item_id" = NEW."item_id"
      AND request."classification_state" = 'classified'
      AND item."type" = 'asset'
      AND item."visibility" = 'public'
      AND item."status" IN ('new', 'triaged', 'linked')
      AND item."merged_into_id" IS NULL;
  IF NOT FOUND OR classified_route IS DISTINCT FROM NEW."route" THEN
    RAISE EXCEPTION 'asset review must match one classified active public request'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."supersedes_review_id" IS NOT NULL THEN
    SELECT prior."item_id", prior."route"
      INTO prior_item_id, prior_route
      FROM "feedback_asset_license_reviews" AS prior
      WHERE prior."id" = NEW."supersedes_review_id";
    IF NOT FOUND OR prior_item_id IS DISTINCT FROM NEW."item_id"
      OR prior_route IS DISTINCT FROM NEW."route" THEN
      RAISE EXCEPTION 'asset review may supersede only the prior review for the same request and route'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_audit_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'feedback_audit is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_capture_protect_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."reporter_authentik_sub" IS DISTINCT FROM OLD."reporter_authentik_sub"
    OR NEW."room_id" IS DISTINCT FROM OLD."room_id"
    OR NEW."build_id" IS DISTINCT FROM OLD."build_id"
    OR NEW."coords" IS DISTINCT FROM OLD."coords"
    OR NEW."user_agent" IS DISTINCT FROM OLD."user_agent"
    OR NEW."diagnostics" IS DISTINCT FROM OLD."diagnostics"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
    OR NEW."screenshot_upload_expires_at" IS DISTINCT FROM OLD."screenshot_upload_expires_at" THEN
    RAISE EXCEPTION 'feedback capture evidence is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_extension_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_queue_matrix_delivery()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."kind" = 'shipped' AND NEW."recipient_player_id" IS NOT NULL AND EXISTS (
    SELECT 1
    FROM "feedback_matrix_preferences" AS p
    WHERE p."player_id" = NEW."recipient_player_id" AND p."enabled" = true
  ) AND EXISTS (
    SELECT 1
    FROM "feedback_subscriptions" AS s
    WHERE s."item_id" = NEW."item_id"
      AND s."authentik_sub" = NEW."recipient_authentik_sub"
      AND s."matrix_dm_enabled" = true
  ) THEN
    INSERT INTO "feedback_notification_deliveries" (
      "notification_id", "player_id", "not_before", "next_attempt_at", "matrix_txn_id"
    ) VALUES (
      NEW."id", NEW."recipient_player_id", NEW."created_at" + interval '15 minutes',
      NEW."created_at" + interval '15 minutes', 'feedback-' || NEW."id"::text
    ) ON CONFLICT ("notification_id", "channel") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_votes_sync_count()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE "feedback_items"
      SET "vote_count" = "vote_count" + 1,
          "weighted_signal" = "weighted_signal" + NEW."weight_milli",
          "updated_at" = now()
      WHERE "id" = NEW."item_id";
    RETURN NEW;
  END IF;

  UPDATE "feedback_items"
    SET "vote_count" = GREATEST("vote_count" - 1, 0),
        "weighted_signal" = GREATEST("weighted_signal" - OLD."weight_milli", 0),
        "updated_at" = now()
    WHERE "id" = OLD."item_id";
  RETURN OLD;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION feedback_votes_validate()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  item_type feedback_type;
  item_visibility feedback_visibility;
  item_status feedback_status;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'feedback_votes cannot be updated; delete and insert instead'
      USING ERRCODE = 'raise_exception';
  END IF;

  SELECT "type", "visibility", "status"
    INTO item_type, item_visibility, item_status
    FROM "feedback_items"
    WHERE "id" = NEW."item_id";

  IF item_type NOT IN ('feature', 'asset') OR
      item_visibility <> 'public' OR
      item_status NOT IN ('new', 'triaged', 'linked') THEN
    RAISE EXCEPTION 'feedback votes require an active public feature or asset request'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION moderation_audit_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'moderation_audit is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION player_admin_audit_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
	RAISE EXCEPTION 'player_admin_audit is append-only: % is not permitted', TG_OP
		USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION players_authentik_sub_reconciliation_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."authentik_sub" IS DISTINCT FROM OLD."authentik_sub"
    AND current_setting('manytowns.authentik_sub_reconciliation_protocol', true)
      IS DISTINCT FROM 'preserve-work-adventure-user-uuid@1'
  THEN
    RAISE EXCEPTION 'players.authentik_sub change requires candidate reconciliation protocol'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION players_work_adventure_user_uuid_default()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."work_adventure_user_uuid" IS NULL THEN
    NEW."work_adventure_user_uuid" := NEW."authentik_sub";
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION players_work_adventure_user_uuid_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."work_adventure_user_uuid" IS DISTINCT FROM OLD."work_adventure_user_uuid" THEN
    RAISE EXCEPTION 'players.work_adventure_user_uuid is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION plot_claims_guard_insert()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."released_at" IS NOT NULL THEN
    RAISE EXCEPTION 'plot_claims cannot be inserted already released'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION plot_claims_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."room_path" IS DISTINCT FROM OLD."room_path"
    OR NEW."area_id" IS DISTINCT FROM OLD."area_id"
    OR NEW."player_id" IS DISTINCT FROM OLD."player_id"
    OR NEW."plot_type" IS DISTINCT FROM OLD."plot_type"
    OR NEW."claimed_at" IS DISTINCT FROM OLD."claimed_at"
  THEN
    RAISE EXCEPTION 'plot_claims claim identity is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;

  IF OLD."released_at" IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'released plot_claims history is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;

  IF OLD."released_at" IS NULL AND NEW."released_at" IS NULL THEN
    RETURN NEW;
  END IF;
  IF OLD."released_at" IS NULL AND NEW."released_at" IS NOT NULL THEN
    IF NEW."area_name" IS DISTINCT FROM OLD."area_name" THEN
      RAISE EXCEPTION 'plot_claims area_name cannot change during release'
        USING ERRCODE = 'raise_exception';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'plot_claims released_at cannot be cleared or rewritten'
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION plot_claims_no_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'plot_claims retained history is not deletable: % is not permitted', TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION room_registry_audit_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'room_registry_audit is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION whisper_escrow_guard_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.expires_at > now() THEN
    RAISE EXCEPTION 'whisper_escrow rows may only be deleted after expiry (retention job)'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN OLD;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION whisper_escrow_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.thread_key IS DISTINCT FROM OLD.thread_key
    OR NEW.sender_player_id IS DISTINCT FROM OLD.sender_player_id
    OR NEW.recipient_player_id IS DISTINCT FROM OLD.recipient_player_id
    OR NEW.ciphertext IS DISTINCT FROM OLD.ciphertext
    OR NEW.nonce IS DISTINCT FROM OLD.nonce
    OR NEW.key_salt IS DISTINCT FROM OLD.key_salt
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
  THEN
    RAISE EXCEPTION 'whisper_escrow content is immutable: only unseal columns may change'
      USING ERRCODE = 'raise_exception';
  END IF;
  IF OLD.unsealed_at IS NOT NULL AND (
    NEW.unsealed_at IS DISTINCT FROM OLD.unsealed_at
    OR NEW.unseal_kind IS DISTINCT FROM OLD.unseal_kind
    OR NEW.unseal_report_id IS DISTINCT FROM OLD.unseal_report_id
    OR NEW.unsealed_by_player_id IS DISTINCT FROM OLD.unsealed_by_player_id
  ) THEN
    RAISE EXCEPTION 'whisper_escrow unseals are one-shot: an unsealed row cannot be re-written'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION whisper_escrow_no_expired_unseal()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.unsealed_at IS NOT NULL
    AND OLD.unsealed_at IS NULL
    AND NEW.expires_at <= now()
  THEN
    RAISE EXCEPTION 'expired whisper escrow cannot be unsealed'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION whisper_escrow_no_truncate()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'whisper_escrow TRUNCATE is not permitted'
    USING ERRCODE = 'raise_exception';
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION whisper_escrow_report_consent()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.unseal_kind = 'report' AND OLD.unsealed_at IS NULL AND NOT EXISTS (
    SELECT 1
    FROM conduct_reports AS report
    WHERE report.id = NEW.unseal_report_id
      -- the unsealing player filed it…
      AND report.reporter_player_id = NEW.unsealed_by_player_id
      -- …it names this exact conversation (pair + UTC day)…
      AND report.whisper_thread_key = NEW.thread_key
      -- …and the message is between the reporter and the person reported.
      AND (
        (
          NEW.sender_player_id = report.reporter_player_id
          AND NEW.recipient_player_id = report.subject_player_id
        ) OR (
          NEW.recipient_player_id = report.reporter_player_id
          AND NEW.sender_player_id = report.subject_player_id
        )
      )
  ) THEN
    RAISE EXCEPTION 'whisper report unseal does not match conduct-report consent'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER asset_registry_guard_delete BEFORE DELETE ON asset_registry FOR EACH ROW EXECUTE FUNCTION asset_registry_protect_delete();
--> statement-breakpoint
CREATE TRIGGER asset_registry_guard_truncate BEFORE TRUNCATE ON asset_registry FOR EACH STATEMENT EXECUTE FUNCTION asset_registry_protect_truncate();
--> statement-breakpoint
CREATE TRIGGER asset_registry_guard_update BEFORE UPDATE ON asset_registry FOR EACH ROW EXECUTE FUNCTION asset_registry_protect_update();
--> statement-breakpoint
CREATE TRIGGER asset_registry_audit_no_truncate BEFORE TRUNCATE ON asset_registry_audit FOR EACH STATEMENT EXECUTE FUNCTION asset_registry_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER asset_registry_audit_no_update_or_delete BEFORE DELETE OR UPDATE ON asset_registry_audit FOR EACH ROW EXECUTE FUNCTION asset_registry_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER conduct_report_notes_actor_authority_guard BEFORE INSERT ON conduct_report_notes FOR EACH ROW EXECUTE FUNCTION conduct_report_notes_require_actor();
--> statement-breakpoint
CREATE TRIGGER conduct_report_notes_no_truncate BEFORE TRUNCATE ON conduct_report_notes FOR EACH STATEMENT EXECUTE FUNCTION conduct_report_notes_immutable();
--> statement-breakpoint
CREATE TRIGGER conduct_report_notes_no_update_or_delete BEFORE DELETE OR UPDATE ON conduct_report_notes FOR EACH ROW EXECUTE FUNCTION conduct_report_notes_immutable();
--> statement-breakpoint
CREATE TRIGGER conduct_reports_actor_authority_guard BEFORE UPDATE ON conduct_reports FOR EACH ROW EXECUTE FUNCTION conduct_reports_require_actor();
--> statement-breakpoint
CREATE TRIGGER conduct_reports_delete_guard BEFORE DELETE ON conduct_reports FOR EACH ROW EXECUTE FUNCTION conduct_reports_no_delete();
--> statement-breakpoint
CREATE TRIGGER conduct_reports_insert_guard BEFORE INSERT ON conduct_reports FOR EACH ROW EXECUTE FUNCTION conduct_reports_guard_insert();
--> statement-breakpoint
CREATE TRIGGER conduct_reports_truncate_guard BEFORE TRUNCATE ON conduct_reports FOR EACH STATEMENT EXECUTE FUNCTION conduct_reports_no_delete();
--> statement-breakpoint
CREATE TRIGGER conduct_reports_update_guard BEFORE UPDATE ON conduct_reports FOR EACH ROW EXECUTE FUNCTION conduct_reports_guard_update();
--> statement-breakpoint
CREATE TRIGGER conduct_reports_updated_at_guard BEFORE UPDATE ON conduct_reports FOR EACH ROW EXECUTE FUNCTION conduct_reports_advance_updated_at();
--> statement-breakpoint
CREATE TRIGGER feedback_asset_handoff_events_no_truncate BEFORE TRUNCATE ON feedback_asset_handoff_events FOR EACH STATEMENT EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_asset_handoff_events_no_update_or_delete BEFORE DELETE OR UPDATE ON feedback_asset_handoff_events FOR EACH ROW EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_asset_handoffs_validate_insert_or_update BEFORE INSERT OR UPDATE ON feedback_asset_handoffs FOR EACH ROW EXECUTE FUNCTION feedback_asset_handoff_validate();
--> statement-breakpoint
CREATE TRIGGER feedback_asset_license_reviews_no_truncate BEFORE TRUNCATE ON feedback_asset_license_reviews FOR EACH STATEMENT EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_asset_license_reviews_no_update_or_delete BEFORE DELETE OR UPDATE ON feedback_asset_license_reviews FOR EACH ROW EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_asset_license_reviews_validate_insert BEFORE INSERT ON feedback_asset_license_reviews FOR EACH ROW EXECUTE FUNCTION feedback_asset_license_review_validate();
--> statement-breakpoint
CREATE TRIGGER feedback_audit_no_truncate BEFORE TRUNCATE ON feedback_audit FOR EACH STATEMENT EXECUTE FUNCTION feedback_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER feedback_audit_no_update_or_delete BEFORE DELETE OR UPDATE ON feedback_audit FOR EACH ROW EXECUTE FUNCTION feedback_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER feedback_captures_protect_evidence_update BEFORE UPDATE ON feedback_captures FOR EACH ROW EXECUTE FUNCTION feedback_capture_protect_update();
--> statement-breakpoint
CREATE TRIGGER feedback_github_deliveries_no_truncate BEFORE TRUNCATE ON feedback_github_deliveries FOR EACH STATEMENT EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_github_deliveries_no_update_or_delete BEFORE DELETE OR UPDATE ON feedback_github_deliveries FOR EACH ROW EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_notification_attempts_no_truncate BEFORE TRUNCATE ON feedback_notification_delivery_attempts FOR EACH STATEMENT EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_notification_attempts_no_update_or_delete BEFORE DELETE OR UPDATE ON feedback_notification_delivery_attempts FOR EACH ROW EXECUTE FUNCTION feedback_extension_append_only();
--> statement-breakpoint
CREATE TRIGGER feedback_notifications_queue_matrix AFTER INSERT ON feedback_notifications FOR EACH ROW EXECUTE FUNCTION feedback_queue_matrix_delivery();
--> statement-breakpoint
CREATE TRIGGER feedback_votes_sync_count_insert_or_delete AFTER INSERT OR DELETE ON feedback_votes FOR EACH ROW EXECUTE FUNCTION feedback_votes_sync_count();
--> statement-breakpoint
CREATE TRIGGER feedback_votes_validate_insert_or_update BEFORE INSERT OR UPDATE ON feedback_votes FOR EACH ROW EXECUTE FUNCTION feedback_votes_validate();
--> statement-breakpoint
CREATE TRIGGER moderation_audit_no_truncate BEFORE TRUNCATE ON moderation_audit FOR EACH STATEMENT EXECUTE FUNCTION moderation_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER moderation_audit_no_update_or_delete BEFORE DELETE OR UPDATE ON moderation_audit FOR EACH ROW EXECUTE FUNCTION moderation_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER player_admin_audit_no_truncate BEFORE TRUNCATE ON player_admin_audit FOR EACH STATEMENT EXECUTE FUNCTION player_admin_audit_append_only();
--> statement-breakpoint
CREATE TRIGGER player_admin_audit_no_update_or_delete BEFORE DELETE OR UPDATE ON player_admin_audit FOR EACH ROW EXECUTE FUNCTION player_admin_audit_append_only();
--> statement-breakpoint
CREATE TRIGGER players_authentik_sub_reconciliation_guard BEFORE UPDATE OF authentik_sub ON players FOR EACH ROW EXECUTE FUNCTION players_authentik_sub_reconciliation_guard();
--> statement-breakpoint
CREATE TRIGGER players_work_adventure_user_uuid_default BEFORE INSERT ON players FOR EACH ROW EXECUTE FUNCTION players_work_adventure_user_uuid_default();
--> statement-breakpoint
CREATE TRIGGER players_work_adventure_user_uuid_guard BEFORE UPDATE OF work_adventure_user_uuid ON players FOR EACH ROW EXECUTE FUNCTION players_work_adventure_user_uuid_immutable();
--> statement-breakpoint
CREATE TRIGGER plot_claims_delete_guard BEFORE DELETE ON plot_claims FOR EACH ROW EXECUTE FUNCTION plot_claims_no_delete();
--> statement-breakpoint
CREATE TRIGGER plot_claims_insert_guard BEFORE INSERT ON plot_claims FOR EACH ROW EXECUTE FUNCTION plot_claims_guard_insert();
--> statement-breakpoint
CREATE TRIGGER plot_claims_truncate_guard BEFORE TRUNCATE ON plot_claims FOR EACH STATEMENT EXECUTE FUNCTION plot_claims_no_delete();
--> statement-breakpoint
CREATE TRIGGER plot_claims_update_guard BEFORE UPDATE ON plot_claims FOR EACH ROW EXECUTE FUNCTION plot_claims_guard_update();
--> statement-breakpoint
CREATE TRIGGER room_registry_audit_no_truncate BEFORE TRUNCATE ON room_registry_audit FOR EACH STATEMENT EXECUTE FUNCTION room_registry_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER room_registry_audit_no_update_or_delete BEFORE DELETE OR UPDATE ON room_registry_audit FOR EACH ROW EXECUTE FUNCTION room_registry_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER whisper_escrow_delete_guard BEFORE DELETE ON whisper_escrow FOR EACH ROW EXECUTE FUNCTION whisper_escrow_guard_delete();
--> statement-breakpoint
CREATE TRIGGER whisper_escrow_expired_unseal_guard BEFORE UPDATE ON whisper_escrow FOR EACH ROW EXECUTE FUNCTION whisper_escrow_no_expired_unseal();
--> statement-breakpoint
CREATE TRIGGER whisper_escrow_report_consent_guard BEFORE UPDATE ON whisper_escrow FOR EACH ROW EXECUTE FUNCTION whisper_escrow_report_consent();
--> statement-breakpoint
CREATE TRIGGER whisper_escrow_truncate_guard BEFORE TRUNCATE ON whisper_escrow FOR EACH STATEMENT EXECUTE FUNCTION whisper_escrow_no_truncate();
--> statement-breakpoint
CREATE TRIGGER whisper_escrow_update_guard BEFORE UPDATE ON whisper_escrow FOR EACH ROW EXECUTE FUNCTION whisper_escrow_guard_update();
--> statement-breakpoint
DO $runtime_role$
BEGIN
  CREATE ROLE manytowns_api_runtime
    NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$runtime_role$;
--> statement-breakpoint
DO $runtime_database_privileges$
BEGIN
  EXECUTE format(
    'REVOKE CREATE, TEMPORARY ON DATABASE %I FROM PUBLIC, manytowns_api_runtime',
    current_database()
  );
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO manytowns_api_runtime',
    current_database()
  );
END
$runtime_database_privileges$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO manytowns_api_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "asset_registry",
  "asset_registry_audit",
  "character_appearance",
  "characters",
  "chat_messages",
  "chat_silences",
  "door_log",
  "door_passes",
  "door_people",
  "door_secrets",
  "doors",
  "events",
  "feedback_asset_handoff_events",
  "feedback_asset_handoffs",
  "feedback_asset_license_reviews",
  "feedback_asset_outputs",
  "feedback_asset_requests",
  "feedback_attachments",
  "feedback_audit",
  "feedback_captures",
  "feedback_comments",
  "feedback_github_deliveries",
  "feedback_github_issue_states",
  "feedback_items",
  "feedback_matrix_preferences",
  "feedback_notification_deliveries",
  "feedback_notification_delivery_attempts",
  "feedback_notifications",
  "feedback_player_presence",
  "feedback_rate_buckets",
  "feedback_reporters",
  "feedback_roadmap_entries",
  "feedback_subscriptions",
  "feedback_votes",
  "game_attendance",
  "homes",
  "hubs",
  "map_plans",
  "module_signups",
  "modules",
  "npc_assignments",
  "npc_scenarios",
  "npcs",
  "paper_offers",
  "paper_readers",
  "papers",
  "player_admin_audit",
  "player_art",
  "player_bans",
  "player_character_selections",
  "player_identity_lint_platform",
  "player_management_platform_summary",
  "player_matrix_identities",
  "player_room_presence",
  "players",
  "plot_card_reads",
  "plot_cards",
  "release_notes",
  "room_buildings",
  "rooms",
  "runner_kit_cards",
  "runner_kits",
  "staff_message_players",
  "staff_messages",
  "whisper_escrow",
  "world_material_families",
  "worlds"
TO manytowns_api_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE
  "conduct_reports",
  "game_feedback",
  "guide_calls",
  "inbox_visits",
  "live_table_seats",
  "live_tables",
  "npc_notes",
  "npc_parts",
  "npc_plays",
  "radio_station"
TO manytowns_api_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE
  "conduct_report_notes",
  "live_table_moves",
  "moderation_audit",
  "paper_moves",
  "plot_claims",
  "room_registry_audit"
TO manytowns_api_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE
  "npc_runtimes",
  "paper_pictures",
  "paper_refusals",
  "player_mutes",
  "radio_clips"
TO manytowns_api_runtime;
--> statement-breakpoint
GRANT SELECT, USAGE ON SEQUENCE
  "asset_registry_audit_id_seq",
  "chat_messages_id_seq",
  "conduct_report_notes_id_seq",
  "feedback_asset_handoff_events_id_seq",
  "feedback_asset_license_reviews_id_seq",
  "feedback_audit_id_seq",
  "feedback_notification_delivery_attempts_id_seq",
  "moderation_audit_id_seq",
  "player_admin_audit_id_seq",
  "room_registry_audit_id_seq",
  "whisper_escrow_id_seq"
TO manytowns_api_runtime;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE
  "paper_moves_id_seq"
TO manytowns_api_runtime;
--> statement-breakpoint
GRANT UPDATE (
  "display_name",
  "enabled",
  "last_error",
  "last_heartbeat_at",
  "possessed_by_player_id",
  "possession_expires_at",
  "possession_reason",
  "possession_started_at",
  "require_audience",
  "restart_count",
  "room_path",
  "scenario_key",
  "schedule_window",
  "speech_gap_seconds",
  "start_offset_seconds",
  "state",
  "station_facing",
  "station_x",
  "station_y",
  "summon_ends_at",
  "summon_restores_enabled",
  "summon_starts_at",
  "summoned_by_player_id",
  "supervisor_launch_id",
  "supervisor_session_uuid",
  "updated_at"
) ON TABLE "npc_runtimes" TO manytowns_api_runtime;
--> statement-breakpoint
GRANT UPDATE (
  "area_name",
  "released_at"
) ON TABLE "plot_claims" TO manytowns_api_runtime;
--> statement-breakpoint
GRANT UPDATE (
  "waiting_for"
) ON TABLE "radio_clips" TO manytowns_api_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION conduct_current_staff_actor() TO manytowns_api_runtime;
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON FUNCTION players_authentik_sub_reconciliation_guard() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON FUNCTION players_work_adventure_user_uuid_default() FROM PUBLIC;
