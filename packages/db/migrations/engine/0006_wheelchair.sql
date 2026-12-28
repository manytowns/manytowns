-- The wheelchair, live from the start. A part that activation finds by itself
-- waits as a draft until staff publish it, and nobody should have to wait for this one.
-- A site where it is already listed keeps what its staff chose.
WITH added AS (
  INSERT INTO asset_registry (
    asset_type, manifest_key, source, display_name,
    presentation_category, tags, availability_state,
    moderation_state, tier, health_status, license_share_alike,
    type_name, z_positions, supported_body_types, source_tags,
    required_tags, variants, match_body_color, published_at
  )
  VALUES (
    'avatar_layer', 'wheelchair', 'compiler', 'Wheelchair',
    'body', '{}', 'live',
    'live', 'public', 'healthy', false,
    'wheelchair', '{-2,140}', '{male,female,muscular,pregnant,teen}', '{}',
    '{}', '{black,blue,pink,tan,white}', false, now()
  )
  ON CONFLICT (asset_type, manifest_key) DO NOTHING
  RETURNING *
)
INSERT INTO asset_registry_audit (
  asset_id, actor_kind, action, to_state, new_value, reason
)
SELECT
  added.id,
  'system',
  'bootstrap',
  jsonb_build_object(
    'availabilityState', added.availability_state,
    'moderationState', added.moderation_state,
    'tier', added.tier,
    'healthStatus', added.health_status
  ),
  jsonb_build_object(
    'assetType', added.asset_type,
    'manifestKey', added.manifest_key,
    'source', added.source
  ),
  'The wheelchair joins the live catalog'
FROM added;
