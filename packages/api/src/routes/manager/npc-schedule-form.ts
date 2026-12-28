import { schema } from "@manytowns/db";
import {
  WORLD_TIME_ZONE,
  resolveWorldLocalMilliseconds,
} from "../../../../spatial-bot/src/npc-schedule.ts";

export type NpcScheduleWindow = NonNullable<(typeof schema.npcs.$inferSelect)["scheduleWindow"]>;

export interface NpcScheduleFormValues {
  scheduleKind: string;
  startsAt: string;
  endsAt: string;
  startTime: string;
  endTime: string;
}

export type NpcScheduleParseResult =
  { ok: true; scheduleWindow: NpcScheduleWindow | null } | { ok: false; error: string };

const ZONED_ISO =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/u;
const LOCAL_TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u;
const NAIVE_LOCAL_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/u;

function leapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function zonedIso(value: string): { source: string; milliseconds: number } | null {
  const match = ZONED_ISO.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = Number(match[8] ?? "0");
  const offsetMinute = Number(match[9] ?? "0");
  const days = [31, leapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > days[month - 1]! ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 14 ||
    offsetMinute > 59 ||
    (offsetHour === 14 && offsetMinute !== 0)
  ) {
    return null;
  }
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? { source: value, milliseconds } : null;
}

/**
 * A timestamp with no offset means "world time" — nobody should hand-compute
 * whether the world is on EST or EDT that week, and a wrong guess parses
 * silently. Boundary rule mirrors daily windows: a fold start takes its first
 * instant and a fold end its last (one continuous interval through the
 * repeated hour); a spring-forward gap is refused by name, never shifted.
 */
function worldLocalIso(value: string, boundary: "start" | "end"): string | null {
  const match = NAIVE_LOCAL_ISO.exec(value);
  if (!match) return null;
  const resolved = resolveWorldLocalMilliseconds({
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
  });
  if (resolved.status === "gap") return null;
  const milliseconds =
    resolved.status === "resolved"
      ? resolved.milliseconds
      : boundary === "start"
        ? resolved.earliest
        : resolved.latest;
  return new Date(milliseconds).toISOString();
}

function scheduleTextPresent(values: NpcScheduleFormValues): boolean {
  return Boolean(values.startsAt || values.endsAt || values.startTime || values.endTime);
}

/**
 * `scheduled` is the caller's own answer to "should this thing have a window at
 * all", because the two layers answer it differently: script NPCs carry a
 * lifecycle enum that says so, while runtimes have no such flag — for them the
 * chosen schedule kind IS the answer, and choosing none is choosing to stand
 * whenever on duty.
 */
export function parseNpcScheduleForm(
  scheduled: boolean,
  values: NpcScheduleFormValues,
): NpcScheduleParseResult {
  if (!scheduled) {
    return scheduleTextPresent(values)
      ? { ok: false, error: "Only scheduled NPCs can have a schedule window." }
      : { ok: true, scheduleWindow: null };
  }

  if (values.scheduleKind === "absolute") {
    if (values.startTime || values.endTime) {
      return {
        ok: false,
        error: "An absolute schedule cannot also include daily local times.",
      };
    }
    const startsAtSource = values.startsAt.trim();
    const endsAtSource = values.endsAt.trim();
    const startsAtWorld = worldLocalIso(startsAtSource, "start");
    const endsAtWorld = worldLocalIso(endsAtSource, "end");
    const startsAt = zonedIso(startsAtSource) ?? (startsAtWorld ? zonedIso(startsAtWorld) : null);
    const endsAt = zonedIso(endsAtSource) ?? (endsAtWorld ? zonedIso(endsAtWorld) : null);
    if (!startsAt || !endsAt) {
      const gap =
        (NAIVE_LOCAL_ISO.test(startsAtSource) && startsAtWorld === null) ||
        (NAIVE_LOCAL_ISO.test(endsAtSource) && endsAtWorld === null);
      return {
        ok: false,
        error: gap
          ? `That local time does not exist in ${WORLD_TIME_ZONE} on that date — ` +
            "spring-forward skips it. Pick a time outside the skipped hour."
          : "Absolute schedules need start and end timestamps: either " +
            `${WORLD_TIME_ZONE} local like 2026-08-15T20:00, or ISO with an explicit offset.`,
      };
    }
    if (startsAt.milliseconds >= endsAt.milliseconds) {
      return { ok: false, error: "The scheduled end must be later than the start." };
    }
    return {
      ok: true,
      scheduleWindow: { startsAt: startsAt.source, endsAt: endsAt.source },
    };
  }

  if (values.scheduleKind === "daily") {
    if (values.startsAt || values.endsAt) {
      return {
        ok: false,
        error: "A daily schedule cannot also include absolute timestamps.",
      };
    }
    if (!LOCAL_TIME.test(values.startTime) || !LOCAL_TIME.test(values.endTime)) {
      return {
        ok: false,
        error: "Daily schedules need start and end local times in 24-hour HH:mm format.",
      };
    }
    if (values.startTime === values.endTime) {
      return { ok: false, error: "Daily schedule start and end times must be different." };
    }
    return {
      ok: true,
      scheduleWindow: {
        kind: "daily",
        startTime: values.startTime,
        endTime: values.endTime,
      },
    };
  }

  return { ok: false, error: "Choose an absolute or daily schedule." };
}

/**
 * `kindWhenAbsent` is what the kind select should show for a thing with no
 * window. Script NPCs pre-arm "absolute" because a separate lifecycle select
 * decides whether the window is read at all; runtimes pass "" because for them
 * an absent window is itself a valid, submittable choice.
 */
export function npcScheduleFormValues(
  scheduleWindow: unknown,
  kindWhenAbsent = "absolute",
): NpcScheduleFormValues {
  if (
    typeof scheduleWindow !== "object" ||
    scheduleWindow === null ||
    Array.isArray(scheduleWindow)
  ) {
    return {
      scheduleKind: kindWhenAbsent,
      startsAt: "",
      endsAt: "",
      startTime: "",
      endTime: "",
    };
  }
  const record = scheduleWindow as Record<string, unknown>;
  if (
    record.kind === "daily" &&
    typeof record.startTime === "string" &&
    typeof record.endTime === "string"
  ) {
    return {
      scheduleKind: "daily",
      startsAt: "",
      endsAt: "",
      startTime: record.startTime,
      endTime: record.endTime,
    };
  }
  if (
    !("kind" in record) &&
    typeof record.startsAt === "string" &&
    typeof record.endsAt === "string"
  ) {
    return {
      scheduleKind: "absolute",
      startsAt: record.startsAt,
      endsAt: record.endsAt,
      startTime: "",
      endTime: "",
    };
  }
  return {
    scheduleKind: "absolute",
    startsAt: "",
    endsAt: "",
    startTime: "",
    endTime: "",
  };
}

function serializedSchedule(scheduleWindow: unknown): string {
  try {
    const serialized = JSON.stringify(scheduleWindow);
    return serialized === undefined ? String(scheduleWindow) : serialized;
  } catch {
    return "unreadable schedule value";
  }
}

/** Plain text only. Page renderers must escape the returned description. */
const WORLD_CLOCK_DESCRIBE = new Intl.DateTimeFormat("en-US", {
  timeZone: WORLD_TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function describeNpcSchedule(scheduleWindow: unknown): string {
  if (
    typeof scheduleWindow !== "object" ||
    scheduleWindow === null ||
    Array.isArray(scheduleWindow)
  ) {
    return `invalid schedule: ${serializedSchedule(scheduleWindow)}`;
  }
  const record = scheduleWindow as Record<string, unknown>;
  if (record.kind === "daily") {
    if (
      typeof record.startTime === "string" &&
      typeof record.endTime === "string" &&
      LOCAL_TIME.test(record.startTime) &&
      LOCAL_TIME.test(record.endTime) &&
      record.startTime !== record.endTime
    ) {
      return `daily ${record.startTime}–${record.endTime} (${WORLD_TIME_ZONE})`;
    }
    return `invalid daily schedule: ${serializedSchedule(scheduleWindow)}`;
  }
  if (!("kind" in record)) {
    const startsAt = typeof record.startsAt === "string" ? zonedIso(record.startsAt) : null;
    const endsAt = typeof record.endsAt === "string" ? zonedIso(record.endsAt) : null;
    if (startsAt && endsAt && startsAt.milliseconds < endsAt.milliseconds) {
      // Staff typed these in world-local time; echoing UTC-Z back would make
      // the one field they authored the one field the world clock skips.
      return (
        `absolute ${WORLD_CLOCK_DESCRIBE.format(new Date(startsAt.milliseconds))} until ` +
        `${WORLD_CLOCK_DESCRIBE.format(new Date(endsAt.milliseconds))} (${WORLD_TIME_ZONE})`
      );
    }
    return `invalid absolute schedule: ${serializedSchedule(scheduleWindow)}`;
  }
  return `invalid schedule: ${serializedSchedule(scheduleWindow)}`;
}

export function npcScheduleWindowsEqual(
  left: NpcScheduleWindow | null,
  right: NpcScheduleWindow | null,
): boolean {
  if (left === null || right === null) return left === right;
  if ("kind" in left || "kind" in right) {
    return (
      "kind" in left &&
      "kind" in right &&
      left.kind === "daily" &&
      right.kind === "daily" &&
      left.startTime === right.startTime &&
      left.endTime === right.endTime
    );
  }
  return left.startsAt === right.startsAt && left.endsAt === right.endsAt;
}
