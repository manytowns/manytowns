/**
 * Server-side normalization for optional diagnostics captured by the report
 * panel iframe. These records describe only that iframe: they are not evidence
 * of errors from the parent game client.
 *
 * The browser payload is deliberately small and JSON-only. Arbitrary objects
 * are never traversed or stringified; callers may send only primitives or the
 * explicit Error-like shape below.
 */

export const REPORT_PANEL_DIAGNOSTICS_VERSION = "report-panel-diagnostics/v1" as const;
export const REPORT_PANEL_DIAGNOSTICS_MAX_ENTRIES = 20;
export const REPORT_PANEL_DIAGNOSTICS_MAX_BYTES = 16 * 1024;
export const REPORT_PANEL_DIAGNOSTIC_MESSAGE_MAX_BYTES = 1024;
export const REPORT_PANEL_DIAGNOSTIC_STACK_MAX_BYTES = 2 * 1024;

const MAX_CONSOLE_ARGUMENTS = 20;
const MAX_LOCATION_NUMBER = 10_000_000;

export type ReportPanelDiagnosticKind = "window_error" | "unhandled_rejection" | "console_error";

export type ReportPanelDiagnosticPrimitive = string | number | boolean | null;

export interface ReportPanelErrorLikeV1 {
  name?: ReportPanelDiagnosticPrimitive;
  message?: ReportPanelDiagnosticPrimitive;
  stack?: ReportPanelDiagnosticPrimitive;
}

export interface ReportPanelWindowErrorV1 {
  kind: "window_error";
  timestampMs: number;
  message: ReportPanelDiagnosticPrimitive;
  error?: ReportPanelErrorLikeV1;
  filename?: string;
  line?: number;
  column?: number;
}

export interface ReportPanelUnhandledRejectionV1 {
  kind: "unhandled_rejection";
  timestampMs: number;
  reason: ReportPanelDiagnosticPrimitive | ReportPanelErrorLikeV1;
}

export interface ReportPanelConsoleErrorV1 {
  kind: "console_error";
  timestampMs: number;
  args: Array<ReportPanelDiagnosticPrimitive | ReportPanelErrorLikeV1>;
}

export type ReportPanelDiagnosticInputV1 =
  ReportPanelWindowErrorV1 | ReportPanelUnhandledRejectionV1 | ReportPanelConsoleErrorV1;

/** Versioned wire payload accepted from the report panel. */
export interface ReportPanelDiagnosticsInputV1 {
  version: typeof REPORT_PANEL_DIAGNOSTICS_VERSION;
  entries: ReportPanelDiagnosticInputV1[];
}

/** Bounded, redacted representation safe to persist in a staff-only record. */
export interface ReportPanelDiagnosticV1 {
  kind: ReportPanelDiagnosticKind;
  timestampMs: number;
  message: string;
  stack?: string;
}

export interface ReportPanelDiagnosticsPayloadV1 {
  version: typeof REPORT_PANEL_DIAGNOSTICS_VERSION;
  entries: ReportPanelDiagnosticV1[];
}

type DataRecord = Record<string, unknown>;

interface NormalizedValue {
  message: string;
  stack?: string;
}

const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/giu;
const JWT_LIKE =
  /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/gu;
const ROOM_TOKEN_LIKE =
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/gu;
const LONG_HEX = /(?<![A-Fa-f0-9])[A-Fa-f0-9]{32,}(?![A-Fa-f0-9])/gu;
const LONG_BASE64 = /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_-])/gu;
const URL_LIKE = /\b(?:https?|wss?):\/\/[^\s<>"']+/giu;

function dataRecord(value: unknown): DataRecord | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const result: DataRecord = Object.create(null) as DataRecord;
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== "string") return null;
      const descriptor = descriptors[key];
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return null;
      result[key] = descriptor.value;
    }
    return result;
  } catch {
    return null;
  }
}

function hasOnlyKeys(record: DataRecord, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}

function primitive(value: unknown): value is ReportPanelDiagnosticPrimitive {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function primitiveText(value: ReportPanelDiagnosticPrimitive): string {
  if (value === null) return "null";
  return String(value);
}

function errorLike(value: unknown): ReportPanelErrorLikeV1 | null {
  const record = dataRecord(value);
  if (!record || !hasOnlyKeys(record, new Set(["name", "message", "stack"]))) return null;
  if (!("name" in record) && !("message" in record) && !("stack" in record)) return null;
  if (
    ("name" in record && !primitive(record.name)) ||
    ("message" in record && !primitive(record.message)) ||
    ("stack" in record && !primitive(record.stack))
  ) {
    return null;
  }
  return {
    ...("name" in record ? { name: record.name as ReportPanelDiagnosticPrimitive } : {}),
    ...("message" in record ? { message: record.message as ReportPanelDiagnosticPrimitive } : {}),
    ...("stack" in record ? { stack: record.stack as ReportPanelDiagnosticPrimitive } : {}),
  };
}

function redactUrl(raw: string): string {
  let trailing = "";
  let candidate = raw;
  while (/[),.;\]}]$/u.test(candidate)) {
    trailing = candidate.slice(-1) + trailing;
    candidate = candidate.slice(0, -1);
  }
  try {
    const parsed = new URL(candidate);
    const query = parsed.search ? "?[REDACTED]" : "";
    const hash = parsed.hash ? "#[REDACTED]" : "";
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${query}${hash}${trailing}`;
  } catch {
    const queryAt = candidate.indexOf("?");
    const hashAt = candidate.indexOf("#");
    const indexes = [queryAt, hashAt].filter((index) => index >= 0);
    if (!indexes.length) return raw;
    const first = Math.min(...indexes);
    return `${candidate.slice(0, first)}[REDACTED]${trailing}`;
  }
}

/** Redact credential- and identity-shaped text without logging or decoding it. */
export function redactReportDiagnosticText(value: string): string {
  return value
    .replace(URL_LIKE, redactUrl)
    .replace(BEARER, "Bearer [REDACTED]")
    .replace(JWT_LIKE, "[JWT_REDACTED]")
    .replace(ROOM_TOKEN_LIKE, "[ROOM_TOKEN_REDACTED]")
    .replace(EMAIL, "[EMAIL_REDACTED]")
    .replace(LONG_HEX, "[HEX_REDACTED]")
    .replace(LONG_BASE64, "[BASE64_REDACTED]");
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  // A UTF-8 byte is never shorter than one UTF-16 code unit. Slice first so a
  // hostile multi-megabyte string cannot make the trimming loop unbounded.
  let candidate = value.slice(0, maxBytes);
  while (candidate && Buffer.byteLength(candidate, "utf8") > maxBytes) {
    candidate = candidate.slice(0, -1);
  }
  if (candidate && /[\uD800-\uDBFF]$/u.test(candidate)) candidate = candidate.slice(0, -1);
  return candidate;
}

function safeText(value: string, maxBytes: number, multiline: boolean): string {
  // Redaction work is also bounded. Text beyond this prefix could not survive
  // the output cap even if it consisted entirely of single-byte characters.
  const boundedInput = value.slice(0, maxBytes * 8);
  const controlsRemoved = multiline
    ? boundedInput
        .replace(/\r\n?/gu, "\n")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ")
    : boundedInput.replace(/[\u0000-\u001f\u007f]/gu, " ");
  return truncateUtf8(redactReportDiagnosticText(controlsRemoved).trim(), maxBytes);
}

function normalizeError(value: ReportPanelErrorLikeV1): NormalizedValue {
  const name = value.name === undefined ? "" : primitiveText(value.name).trim();
  const detail = value.message === undefined ? "" : primitiveText(value.message).trim();
  const message = name && detail ? `${name}: ${detail}` : detail || name || "Error";
  const stack = value.stack === undefined ? "" : primitiveText(value.stack);
  return {
    message,
    ...(stack ? { stack } : {}),
  };
}

function normalizeValue(value: unknown): NormalizedValue | null {
  if (primitive(value)) return { message: primitiveText(value) };
  const candidate = errorLike(value);
  return candidate ? normalizeError(candidate) : null;
}

function timestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function locationNumber(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_LOCATION_NUMBER
    ? value
    : null;
}

function finalize(
  kind: ReportPanelDiagnosticKind,
  timestampMs: number,
  message: string,
  stack?: string,
): ReportPanelDiagnosticV1 | null {
  const safeMessage = safeText(message, REPORT_PANEL_DIAGNOSTIC_MESSAGE_MAX_BYTES, false);
  if (!safeMessage) return null;
  const safeStack = stack ? safeText(stack, REPORT_PANEL_DIAGNOSTIC_STACK_MAX_BYTES, true) : "";
  return {
    kind,
    timestampMs,
    message: safeMessage,
    ...(safeStack ? { stack: safeStack } : {}),
  };
}

function normalizeWindowError(record: DataRecord): ReportPanelDiagnosticV1 | null {
  if (
    !hasOnlyKeys(
      record,
      new Set(["kind", "timestampMs", "message", "error", "filename", "line", "column"]),
    ) ||
    !primitive(record.message)
  ) {
    return null;
  }
  const timestampMs = timestamp(record.timestampMs);
  if (timestampMs === null) return null;

  let normalized = { message: primitiveText(record.message) } as NormalizedValue;
  if (record.error !== undefined) {
    const parsedError = errorLike(record.error);
    if (!parsedError) return null;
    const fromError = normalizeError(parsedError);
    normalized = {
      message: fromError.message || normalized.message,
      ...(fromError.stack ? { stack: fromError.stack } : {}),
    };
  }

  if (record.filename !== undefined) {
    if (typeof record.filename !== "string") return null;
    const line = record.line === undefined ? null : locationNumber(record.line);
    const column = record.column === undefined ? null : locationNumber(record.column);
    if (
      (record.line !== undefined && line === null) ||
      (record.column !== undefined && column === null)
    ) {
      return null;
    }
    const suffix = `${line === null ? "" : `:${line}`}${column === null ? "" : `:${column}`}`;
    normalized.message = `${normalized.message} at ${record.filename}${suffix}`;
  } else if (record.line !== undefined || record.column !== undefined) {
    return null;
  }

  return finalize("window_error", timestampMs, normalized.message, normalized.stack);
}

function normalizeUnhandledRejection(record: DataRecord): ReportPanelDiagnosticV1 | null {
  if (!hasOnlyKeys(record, new Set(["kind", "timestampMs", "reason"]))) return null;
  const timestampMs = timestamp(record.timestampMs);
  const reason = normalizeValue(record.reason);
  return timestampMs === null || !reason
    ? null
    : finalize("unhandled_rejection", timestampMs, reason.message, reason.stack);
}

function normalizeConsoleError(record: DataRecord): ReportPanelDiagnosticV1 | null {
  if (!hasOnlyKeys(record, new Set(["kind", "timestampMs", "args"]))) return null;
  const timestampMs = timestamp(record.timestampMs);
  if (timestampMs === null || !Array.isArray(record.args) || record.args.length === 0) return null;

  const messages: string[] = [];
  const stacks: string[] = [];
  for (const argument of record.args.slice(0, MAX_CONSOLE_ARGUMENTS)) {
    const normalized = normalizeValue(argument);
    if (!normalized) return null;
    messages.push(normalized.message);
    if (normalized.stack) stacks.push(normalized.stack);
  }
  return finalize(
    "console_error",
    timestampMs,
    messages.join(" "),
    stacks.length ? stacks.join("\n") : undefined,
  );
}

function normalizeEntry(value: unknown): ReportPanelDiagnosticV1 | null {
  const record = dataRecord(value);
  if (!record || typeof record.kind !== "string") return null;
  if (record.kind === "window_error") return normalizeWindowError(record);
  if (record.kind === "unhandled_rejection") return normalizeUnhandledRejection(record);
  if (record.kind === "console_error") return normalizeConsoleError(record);
  return null;
}

/**
 * Validate, redact, and bound an untrusted report-panel payload. A malformed
 * envelope is rejected as null. Malformed entries are omitted so optional
 * diagnostics can never make the durable player report itself fail.
 */
export function sanitizeReportPanelDiagnostics(
  value: unknown,
): ReportPanelDiagnosticsPayloadV1 | null {
  const envelope = dataRecord(value);
  if (
    !envelope ||
    !hasOnlyKeys(envelope, new Set(["version", "entries"])) ||
    envelope.version !== REPORT_PANEL_DIAGNOSTICS_VERSION ||
    !Array.isArray(envelope.entries)
  ) {
    return null;
  }

  const normalized = envelope.entries
    .slice(-REPORT_PANEL_DIAGNOSTICS_MAX_ENTRIES)
    .map(normalizeEntry)
    .filter((entry): entry is ReportPanelDiagnosticV1 => entry !== null);

  // Prefer the newest ring entries when the aggregate byte cap is tighter than
  // the individual entry caps. Repeated serialization is bounded to 20 entries.
  const entries: ReportPanelDiagnosticV1[] = [];
  for (let index = normalized.length - 1; index >= 0; index -= 1) {
    const candidate = [normalized[index]!, ...entries];
    const payload: ReportPanelDiagnosticsPayloadV1 = {
      version: REPORT_PANEL_DIAGNOSTICS_VERSION,
      entries: candidate,
    };
    if (Buffer.byteLength(JSON.stringify(payload), "utf8") <= REPORT_PANEL_DIAGNOSTICS_MAX_BYTES) {
      entries.unshift(normalized[index]!);
    }
  }

  return { version: REPORT_PANEL_DIAGNOSTICS_VERSION, entries };
}
