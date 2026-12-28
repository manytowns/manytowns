export const WORLD_TIME_ZONE = "America/New_York" as const;

export type NpcScheduleEvaluation = "active" | "inactive" | "invalid" | "unsupported";

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const LOCAL_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const MILLISECONDS_PER_MINUTE = 60_000;
const MILLISECONDS_PER_DAY = 24 * 60 * MILLISECONDS_PER_MINUTE;

interface LocalDate {
  year: number;
  month: number;
  day: number;
}

interface LocalDateTime extends LocalDate {
  hour: number;
  minute: number;
}

const worldDateTimeFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: WORLD_TIME_ZONE,
  calendar: "iso8601",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * Whether a runtime should be standing right now, and if so, where.
 *
 * "summoned" is an answer, not a kind of NPC. There used to be a lifecycle enum
 * of always/scheduled/summoned, which was derivable from exactly these two
 * inputs and therefore added nothing — but storing it made a summon permanent,
 * because nothing ever wrote it back, and made a summon destructive, because it
 * reused the schedule's own column for its window.
 *
 * A summon is an overlay. It applies while its window is open and is simply
 * absent otherwise, so an expired one leaves the runtime standing its ordinary
 * shift with nothing to undo.
 */
export type NpcDutyEvaluation = "summoned" | "active" | "inactive" | "invalid";

/**
 * Layer-1 script NPCs keep their own lifecycle enum, and legitimately so: a
 * registry definition has no browser, no station, and no summon overlay, so
 * "always | scheduled | summoned" is the whole of what it can be. This is only
 * for those; browser runtimes use evaluateNpcDuty.
 */
export function evaluateNpcLifecycle(
  lifecycle: unknown,
  scheduleWindow: unknown,
  now: Date,
): NpcScheduleEvaluation {
  if (lifecycle === "always") {
    return scheduleWindow === null || scheduleWindow === undefined ? "active" : "invalid";
  }
  if (lifecycle === "scheduled") return evaluateNpcSchedule(scheduleWindow, now);
  if (lifecycle === "summoned") {
    const nowMilliseconds = now.valueOf();
    if (
      !Number.isFinite(nowMilliseconds) ||
      !isRecord(scheduleWindow) ||
      Object.hasOwn(scheduleWindow, "kind")
    ) {
      return "invalid";
    }
    return evaluateAbsoluteSchedule(scheduleWindow, nowMilliseconds);
  }
  return "unsupported";
}

export function evaluateNpcDuty(
  scheduleWindow: unknown,
  summonWindow: unknown,
  now: Date,
  /**
   * The summon's still-pending "go back off duty when this ends" intent.
   * Passing it makes an EXPIRED summon read as off duty instead of falling
   * through to the schedule — which is what stops the supervisor from
   * relaunching a borrowed NPC at its home post for the few seconds between
   * expiry and the restore actually landing on the row.
   */
  summonRestoresEnabled: boolean | null = null,
): NpcDutyEvaluation {
  const nowMilliseconds = now.valueOf();
  if (!Number.isFinite(nowMilliseconds)) return "invalid";
  if (summonWindow !== null && summonWindow !== undefined) {
    // A summon window is always absolute: a recurring posting is a schedule.
    if (!isRecord(summonWindow) || Object.hasOwn(summonWindow, "kind")) return "invalid";
    const summoned = evaluateAbsoluteSchedule(summonWindow, nowMilliseconds);
    if (summoned === "invalid") return "invalid";
    if (summoned === "active") return "summoned";
    // Outside its window the overlay does not apply. Falling through to the
    // schedule below is what makes a summon temporary — UNLESS the posting
    // still owes the NPC its off-duty state back, in which case the only
    // honest answer between expiry and the restore landing is "off duty".
    if (summonRestoresEnabled === true) return "inactive";
  }
  // No schedule means no constraint: stand whenever on duty.
  if (scheduleWindow === null || scheduleWindow === undefined) return "active";
  const scheduled = evaluateNpcSchedule(scheduleWindow, now);
  return scheduled === "unsupported" ? "invalid" : scheduled;
}

export function evaluateNpcSchedule(scheduleWindow: unknown, now: Date): NpcScheduleEvaluation {
  const nowMilliseconds = now.valueOf();
  if (!Number.isFinite(nowMilliseconds) || !isRecord(scheduleWindow)) return "invalid";

  if (Object.hasOwn(scheduleWindow, "kind")) {
    if (scheduleWindow.kind !== "daily") {
      return typeof scheduleWindow.kind === "string" ? "unsupported" : "invalid";
    }
    return evaluateDailySchedule(scheduleWindow, nowMilliseconds);
  }
  return evaluateAbsoluteSchedule(scheduleWindow, nowMilliseconds);
}

function evaluateAbsoluteSchedule(
  scheduleWindow: Record<string, unknown>,
  nowMilliseconds: number,
): NpcScheduleEvaluation {
  if (!Object.hasOwn(scheduleWindow, "startsAt") || !Object.hasOwn(scheduleWindow, "endsAt")) {
    return "invalid";
  }
  const startsAt = parseIsoTimestamp(scheduleWindow.startsAt);
  const endsAt = parseIsoTimestamp(scheduleWindow.endsAt);
  if (startsAt === null || endsAt === null || startsAt >= endsAt) return "invalid";
  return startsAt <= nowMilliseconds && nowMilliseconds < endsAt ? "active" : "inactive";
}

function evaluateDailySchedule(
  scheduleWindow: Record<string, unknown>,
  nowMilliseconds: number,
): NpcScheduleEvaluation {
  if (!Object.hasOwn(scheduleWindow, "startTime") || !Object.hasOwn(scheduleWindow, "endTime")) {
    return "invalid";
  }
  const startTime = parseLocalTime(scheduleWindow.startTime);
  const endTime = parseLocalTime(scheduleWindow.endTime);
  if (!startTime || !endTime || startTime.totalMinutes === endTime.totalMinutes) {
    return "invalid";
  }

  const today = localDateAt(nowMilliseconds);
  for (const dayOffset of [-1, 0]) {
    const anchor = addLocalDays(today, dayOffset);
    const endDay = endTime.totalMinutes < startTime.totalMinutes ? addLocalDays(anchor, 1) : anchor;
    const startsAt = resolveLocalDateTime({ ...anchor, ...startTime });
    const endsAt = resolveLocalDateTime({ ...endDay, ...endTime });

    // A spring-forward boundary may not exist. That local day's entire
    // occurrence is inactive rather than silently shifting to another time.
    if (startsAt.length === 0 || endsAt.length === 0) continue;

    // During fall-back the repeated hour has two UTC representations. Treat
    // the occurrence as one continuous interval: earliest start, latest end.
    const intervalStart = startsAt[0]!;
    const intervalEnd = endsAt.at(-1)!;
    if (
      intervalStart < intervalEnd &&
      intervalStart <= nowMilliseconds &&
      nowMilliseconds < intervalEnd
    ) {
      return "active";
    }
  }
  return "inactive";
}

function parseIsoTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !ISO_TIMESTAMP.test(value)) return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

function parseLocalTime(
  value: unknown,
): { hour: number; minute: number; totalMinutes: number } | null {
  if (typeof value !== "string" || !LOCAL_TIME.test(value)) return null;
  const [hourSource, minuteSource] = value.split(":");
  const hour = Number(hourSource);
  const minute = Number(minuteSource);
  return { hour, minute, totalMinutes: hour * 60 + minute };
}

function localDateAt(milliseconds: number): LocalDate {
  const parts = localDateTimeAt(milliseconds);
  return { year: parts.year, month: parts.month, day: parts.day };
}

function localDateTimeAt(milliseconds: number): LocalDateTime {
  const values = new Map(
    worldDateTimeFormat
      .formatToParts(milliseconds)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: values.get("year")!,
    month: values.get("month")!,
    day: values.get("day")!,
    hour: values.get("hour")!,
    minute: values.get("minute")!,
  };
}

function addLocalDays(date: LocalDate, days: number): LocalDate {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/**
 * Resolve a naive world-local wall-clock time to UTC, honestly. "resolved" is
 * the ordinary case; a spring-forward gap has NO instant and says so instead
 * of inventing one; a fall-back fold has TWO and returns both so the caller
 * applies its own rule (schedule starts take the earliest, ends the latest —
 * one continuous interval through the repeated hour, same as daily windows).
 */
export function resolveWorldLocalMilliseconds(local: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}):
  | { status: "resolved"; milliseconds: number }
  | { status: "gap" }
  | { status: "fold"; earliest: number; latest: number } {
  const candidates = resolveLocalDateTime(local);
  if (candidates.length === 0) return { status: "gap" };
  if (candidates.length === 1) return { status: "resolved", milliseconds: candidates[0]! };
  return { status: "fold", earliest: candidates[0]!, latest: candidates.at(-1)! };
}

function resolveLocalDateTime(local: LocalDateTime): number[] {
  const nominalMilliseconds = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
  );
  const offsets = new Set<number>();

  // Discover every offset in force around this local date through Intl, then
  // verify candidates by formatting them back into the IANA zone. Sampling
  // both neighboring days captures both sides of a transition without ever
  // treating EST or EDT as a permanent offset.
  for (
    let sample = nominalMilliseconds - 2 * MILLISECONDS_PER_DAY;
    sample <= nominalMilliseconds + 2 * MILLISECONDS_PER_DAY;
    sample += 6 * 60 * MILLISECONDS_PER_MINUTE
  ) {
    const zoned = localDateTimeAt(sample);
    const zonedAsUtc = Date.UTC(zoned.year, zoned.month - 1, zoned.day, zoned.hour, zoned.minute);
    offsets.add(zonedAsUtc - sample);
  }

  const candidates = [...offsets]
    .map((offset) => nominalMilliseconds - offset)
    .filter((candidate) => sameLocalDateTime(localDateTimeAt(candidate), local))
    .sort((left, right) => left - right);
  return [...new Set(candidates)];
}

function sameLocalDateTime(left: LocalDateTime, right: LocalDateTime): boolean {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.hour === right.hour &&
    left.minute === right.minute
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
