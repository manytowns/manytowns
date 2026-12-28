import type {
  AvatarAvailabilityState,
  AvatarHealthStatus,
  AvatarLicenseAddition,
  AvatarModerationState,
  AvatarRegistryRecord,
  ValidationResult,
} from "./types.ts";

const SINGLE_LINE_CONTROLS = /[\u0000-\u001f\u007f]/u;
const MULTILINE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const SYSTEM_TAG_PREFIX = "sys:";
const LICENSE_VALUE_LIMIT = {
  license: 120,
  author: 200,
  url: 2_048,
  note: 1_000,
} as const;

const ok = <T>(value: T): ValidationResult<T> => ({ ok: true, value });
const failed = <T = never>(errors: string[]): ValidationResult<T> => ({ ok: false, errors });

const licenseKey = (entry: AvatarLicenseAddition): string => `${entry.kind}\u0000${entry.value}`;

export interface AvatarLicenseUpdate {
  licenseShareAlike: boolean;
  licenseAdditions: readonly AvatarLicenseAddition[];
}

/** Source SA is frozen and existing attribution entries must remain an exact prefix. */
export function validateAdditiveAvatarLicenseUpdate(
  current: AvatarLicenseUpdate,
  proposed: AvatarLicenseUpdate,
): ValidationResult<AvatarLicenseUpdate> {
  const errors: string[] = [];
  if (current.licenseShareAlike !== proposed.licenseShareAlike) {
    errors.push("The source share-alike classification cannot be changed.");
  }
  if (proposed.licenseAdditions.length > 64) {
    errors.push("At most 64 additive attribution entries are allowed.");
  }

  const normalized: AvatarLicenseAddition[] = [];
  const seen = new Set<string>();
  for (const entry of proposed.licenseAdditions) {
    if (
      !entry ||
      typeof entry.kind !== "string" ||
      typeof entry.value !== "string" ||
      !Object.hasOwn(LICENSE_VALUE_LIMIT, entry.kind)
    ) {
      errors.push(`Unsupported attribution entry or kind: ${String(entry?.kind)}`);
      continue;
    }
    const value = entry.value.trim();
    const controls = entry.kind === "note" ? MULTILINE_CONTROLS : SINGLE_LINE_CONTROLS;
    if (!value || controls.test(value)) {
      errors.push(`${entry.kind} attribution entries must be non-empty and contain no controls.`);
      continue;
    }
    const maxLength = LICENSE_VALUE_LIMIT[entry.kind];
    if (value.length > maxLength) {
      errors.push(`${entry.kind} attribution entries may not exceed ${maxLength} characters.`);
      continue;
    }
    if (entry.kind === "url") {
      try {
        const url = new URL(value);
        if (
          (url.protocol !== "https:" && url.protocol !== "http:") ||
          url.username ||
          url.password
        ) {
          errors.push("Attribution URLs must use http or https and contain no credentials.");
          continue;
        }
      } catch {
        errors.push("Attribution URLs must be valid absolute URLs.");
        continue;
      }
    }
    const normalizedEntry = { kind: entry.kind, value };
    const key = licenseKey(normalizedEntry);
    if (seen.has(key)) {
      errors.push(`Duplicate ${entry.kind} attribution entry: ${value}`);
      continue;
    }
    seen.add(key);
    normalized.push(normalizedEntry);
  }

  for (const [index, entry] of current.licenseAdditions.entries()) {
    const normalizedCurrent = { kind: entry.kind, value: entry.value };
    const proposedEntry = normalized[index];
    if (!proposedEntry || licenseKey(proposedEntry) !== licenseKey(normalizedCurrent)) {
      errors.push(
        `Existing ${entry.kind} attribution must remain unchanged at position ${index + 1}: ${entry.value}`,
      );
    }
  }
  return errors.length > 0
    ? failed(errors)
    : ok({
        licenseShareAlike: proposed.licenseShareAlike,
        licenseAdditions: normalized,
      });
}

export interface AvatarTagValidationOptions {
  maxTags?: number;
  maxTagLength?: number;
}

/**
 * Validate freely editable discovery tags while making the `sys:` namespace
 * immutable. Render predicates use sourceTags elsewhere and are unaffected.
 */
export function validateAvatarDiscoveryTagUpdate(
  current: readonly string[],
  proposed: readonly string[],
  options: AvatarTagValidationOptions = {},
): ValidationResult<string[]> {
  const maxTags = options.maxTags ?? 32;
  const maxTagLength = options.maxTagLength ?? 64;
  const errors: string[] = [];
  if (proposed.length > maxTags) errors.push(`At most ${maxTags} discovery tags are allowed.`);

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of proposed) {
    const tag = raw.trim();
    const comparisonKey = tag.toLowerCase();
    if (!tag || SINGLE_LINE_CONTROLS.test(tag)) {
      errors.push("Discovery tags must be non-empty and contain no controls.");
      continue;
    }
    if (tag.length > maxTagLength) {
      errors.push(`Discovery tags may not exceed ${maxTagLength} characters.`);
      continue;
    }
    if (seen.has(comparisonKey)) {
      errors.push(`Duplicate discovery tag: ${tag}`);
      continue;
    }
    seen.add(comparisonKey);
    normalized.push(tag);
  }

  const currentSystem = new Map(
    current
      .filter((tag) => tag.toLowerCase().startsWith(SYSTEM_TAG_PREFIX))
      .map((tag) => [tag.toLowerCase(), tag]),
  );
  const proposedSystem = new Map(
    normalized
      .filter((tag) => tag.toLowerCase().startsWith(SYSTEM_TAG_PREFIX))
      .map((tag) => [tag.toLowerCase(), tag]),
  );
  for (const [key, tag] of proposedSystem) {
    if (!currentSystem.has(key))
      errors.push(`The reserved system tag ${tag} cannot be added here.`);
  }
  for (const [key, tag] of currentSystem) {
    if (!proposedSystem.has(key))
      errors.push(`The reserved system tag ${tag} cannot be removed here.`);
  }
  return errors.length > 0 ? failed(errors) : ok(normalized);
}

export interface AvatarAvailabilityTransitionContext {
  moderationState: AvatarModerationState;
  healthStatus: AvatarHealthStatus;
  reason?: string | null;
}

const AVAILABILITY_TRANSITIONS: Record<
  AvatarAvailabilityState,
  ReadonlySet<AvatarAvailabilityState>
> = {
  draft: new Set(["draft", "live", "retired"]),
  live: new Set(["live", "disabled", "retired"]),
  disabled: new Set(["disabled", "live", "retired"]),
  // Restore to disabled first so restoration and public re-enable are distinct audited acts.
  retired: new Set(["retired", "draft", "disabled"]),
};

export function guardAvatarAvailabilityTransition(
  from: AvatarAvailabilityState,
  to: AvatarAvailabilityState,
  context: AvatarAvailabilityTransitionContext,
): ValidationResult<AvatarAvailabilityState> {
  const errors: string[] = [];
  if (!AVAILABILITY_TRANSITIONS[from].has(to)) {
    errors.push(`Availability cannot transition from ${from} to ${to}.`);
  }
  if (to === "live" && context.moderationState !== "live") {
    errors.push("An avatar asset cannot go live before moderation approval.");
  }
  if (to === "live" && context.healthStatus !== "healthy") {
    errors.push("An avatar asset cannot go live unless its catalog health is healthy.");
  }
  if (to === "retired" && from !== "retired" && !context.reason?.trim()) {
    errors.push("Retiring an avatar asset requires a reason.");
  }
  return errors.length > 0 ? failed(errors) : ok(to);
}

export interface AvatarModerationTransitionContext {
  healthStatus: AvatarHealthStatus;
  reason?: string | null;
}

export function guardAvatarModerationTransition(
  from: AvatarModerationState,
  to: AvatarModerationState,
  context: AvatarModerationTransitionContext,
): ValidationResult<AvatarModerationState> {
  const errors: string[] = [];
  if (to === "live" && context.healthStatus !== "healthy") {
    errors.push("An avatar asset cannot be approved unless its catalog health is healthy.");
  }
  if (from === "live" && to === "draft" && !context.reason?.trim()) {
    errors.push("Revoking avatar moderation approval requires a reason.");
  }
  return errors.length > 0 ? failed(errors) : ok(to);
}

export function canHardDeleteAvatarRecord(
  record: AvatarRegistryRecord,
  everPublished: boolean,
): boolean {
  return (
    record.source === "staff" &&
    !everPublished &&
    record.availabilityState === "draft" &&
    record.moderationState === "draft"
  );
}

const IMMUTABLE_SOURCE_FIELDS = [
  "manifestKey",
  "assetType",
  "source",
  "licenseShareAlike",
  "typeName",
  "zPositions",
  "supportedBodyTypes",
  "requiredTags",
  "sourceTags",
  "variants",
  "matchBodyColor",
] as const satisfies readonly (keyof AvatarRegistryRecord)[];

/** Guard write-once source/slot fields before an admin update reaches a repository. */
export function guardAvatarSourceSpineUpdate(
  current: AvatarRegistryRecord,
  proposed: AvatarRegistryRecord,
): ValidationResult<AvatarRegistryRecord> {
  const changed = IMMUTABLE_SOURCE_FIELDS.filter(
    (field) => JSON.stringify(current[field]) !== JSON.stringify(proposed[field]),
  );
  return changed.length > 0
    ? failed(changed.map((field) => `Immutable avatar source field cannot be edited: ${field}`))
    : ok(proposed);
}
