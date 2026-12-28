import { pgEnum } from "drizzle-orm/pg-core";

export const characterStatus = pgEnum("character_status", [
  "active",
  "inactive",
  "retired",
  "dead",
]);

// Avatar base body for the character creator. A game may suggest
// one; the player may deviate. Maps to lpc2woka body_base: human=body,
// zombie=body_zombie+heads_zombie (CC-BY-SA), skeleton=body_skeleton.
export const bodyBase = pgEnum("body_base", ["human", "zombie", "skeleton"]);

export const moduleSignupStatus = pgEnum("module_signup_status", [
  "signed_up",
  "waitlisted",
  "withdrawn",
  "attended",
]);

// Map Manager (room registry). Mirrors the frozen RoomDefinition/HubDefinition
// "public" | "staff" visibility in world-registry.ts.
export const roomVisibility = pgEnum("room_visibility", ["public", "staff"]);

// Registration authority for a registry row — the "one source of truth"
// discriminator so the compiler manifest never clobbers staff intent:
//   compiler — navigable rooms the map compiler builds (seeded from world-registry,
//              later reconciled from the room manifest)
//   staff    — created/edited by hand via the manager UI
//   module   — a module antechamber (linked to its owning module; access still
//              gated by /api/room/access checkModuleGate)
//   claimed  — a player-claimed personal space (not used yet)
export const roomSource = pgEnum("room_source", ["compiler", "staff", "module", "claimed"]);

// Map Manager — per-room overlay persistence policy across deploys. Every
// deploy re-ships each .wam and the compiler emits entities:{}, so staff in-game
// edits (props/areas) are wiped unless the deploy fetch-merge-reships per this flag:
//   regenerate — compiler owns the whole overlay; staff edits ARE wiped (default,
//                today's behavior — safe until a room is deliberately opted in)
//   merge      — compiler owns areas (deterministic UUIDs) + entityCollections;
//                the served WAM's `entities` (props) + staff-added areas are kept
//   frozen     — staff own the whole overlay; the compiler only refreshes the base
//                linkage (mapUrl/buildId + version)
export const overlayPolicy = pgEnum("overlay_policy", ["regenerate", "merge", "frozen"]);

// Runtime-owned personal-area claims. The reconciler reports a player holding
// more than one active plot of the same type; the game's dynamic claim
// mode cannot prevent that race at claim time.
export const plotType = pgEnum("plot_type", ["home", "shop", "market"]);

// Asset Admin. The runtime registry governs metadata around an immutable
// compiler/catalog identity; the source asset bytes remain build-time owned.
export const assetType = pgEnum("asset_type", ["world_prop", "avatar_layer"]);

export const assetAvailabilityState = pgEnum("asset_availability_state", [
  "draft",
  "live",
  "disabled",
  "retired",
]);

export const assetModerationState = pgEnum("asset_moderation_state", ["draft", "live"]);

// This is platform authority (players.isStaff/isGm), not a room-token claim.
export const assetTier = pgEnum("asset_tier", ["public", "staff", "gm"]);

export const assetHealthStatus = pgEnum("asset_health_status", [
  "pending",
  "healthy",
  "invalid",
  "orphaned",
]);

export const assetSource = pgEnum("asset_source", ["compiler", "staff"]);

export const assetAuditActorKind = pgEnum("asset_audit_actor_kind", ["system", "staff"]);
export const registryAuditActorKind = pgEnum("registry_audit_actor_kind", ["system", "staff"]);
export const whisperUnsealKind = pgEnum("whisper_unseal_kind", ["report", "break_glass"]);

// Reporting a person. Kept apart from `feedbackType` on purpose: conduct
// reports must never reach GitHub, a public board, or a vote count.
export const conductReportCategory = pgEnum("conduct_report_category", [
  "harassment",
  "impersonation",
  "cheating",
  "other",
]);

// Mirrors the feedback triage vocabulary without sharing its enum, so the two
// state machines can diverge without one silently changing the other.
export const conductReportStatus = pgEnum("conduct_report_status", [
  "new",
  "reviewing",
  "needs_info",
  "actioned",
  "declined",
]);

// Shared lifecycle vocabulary for layer-1 map presentation and layer-2 browser
// runtimes. "summoned" means explicitly enabled by an authoritative caller;
// v1 has no additional per-player or presence state.
export const npcLifecycle = pgEnum("npc_lifecycle", ["always", "scheduled", "summoned"]);

export const npcRuntimeState = pgEnum("npc_runtime_state", [
  "stopped",
  "starting",
  "running",
  "failed",
]);
