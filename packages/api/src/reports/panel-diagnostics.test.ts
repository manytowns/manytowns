import { describe, expect, it } from "vitest";
import {
  redactReportDiagnosticText,
  REPORT_PANEL_DIAGNOSTICS_MAX_BYTES,
  REPORT_PANEL_DIAGNOSTICS_MAX_ENTRIES,
  REPORT_PANEL_DIAGNOSTICS_VERSION,
  REPORT_PANEL_DIAGNOSTIC_MESSAGE_MAX_BYTES,
  REPORT_PANEL_DIAGNOSTIC_STACK_MAX_BYTES,
  sanitizeReportPanelDiagnostics,
} from "./panel-diagnostics.ts";

function payload(entries: unknown[]) {
  return { version: REPORT_PANEL_DIAGNOSTICS_VERSION, entries };
}

describe("report-panel diagnostics", () => {
  it("normalizes the three supported event shapes and primitive console arguments", () => {
    const result = sanitizeReportPanelDiagnostics(
      payload([
        {
          kind: "window_error",
          timestampMs: 100,
          message: "Script error",
          error: { name: "TypeError", message: "door is undefined", stack: "at open (door.ts:3)" },
          filename: "https://app.example/chat/mod/rp-report.js",
          line: 3,
          column: 9,
        },
        {
          kind: "unhandled_rejection",
          timestampMs: 101,
          reason: { name: "Error", message: "request failed", stack: "at submit (report.ts:7)" },
        },
        {
          kind: "console_error",
          timestampMs: 102,
          args: ["failed", 503, false, null, { name: "Error", message: "offline" }],
        },
      ]),
    );

    expect(result).toEqual({
      version: REPORT_PANEL_DIAGNOSTICS_VERSION,
      entries: [
        {
          kind: "window_error",
          timestampMs: 100,
          message: "TypeError: door is undefined at https://app.example/chat/mod/rp-report.js:3:9",
          stack: "at open (door.ts:3)",
        },
        {
          kind: "unhandled_rejection",
          timestampMs: 101,
          message: "Error: request failed",
          stack: "at submit (report.ts:7)",
        },
        {
          kind: "console_error",
          timestampMs: 102,
          message: "failed 503 false null Error: offline",
        },
      ],
    });
  });

  it("rejects unknown or malformed envelopes without inspecting payload-shaped neighbors", () => {
    expect(sanitizeReportPanelDiagnostics(null)).toBeNull();
    expect(sanitizeReportPanelDiagnostics({ version: "v2", entries: [] })).toBeNull();
    expect(
      sanitizeReportPanelDiagnostics({
        version: REPORT_PANEL_DIAGNOSTICS_VERSION,
        entries: [],
        reporter: "private",
      }),
    ).toBeNull();
    expect(
      sanitizeReportPanelDiagnostics({
        version: REPORT_PANEL_DIAGNOSTICS_VERSION,
        entries: "not-an-array",
      }),
    ).toBeNull();
  });

  it("omits malformed entries and never recursively serializes arbitrary objects", () => {
    let getterRead = false;
    const accessor = Object.defineProperty({}, "message", {
      enumerable: true,
      get() {
        getterRead = true;
        return "secret";
      },
    });
    const result = sanitizeReportPanelDiagnostics(
      payload([
        { kind: "console_error", timestampMs: 1, args: [{ nested: { secret: true } }] },
        { kind: "console_error", timestampMs: 2, args: [accessor] },
        { kind: "console_error", timestampMs: 3, args: ["safe"] },
        { kind: "other", timestampMs: 4, message: "unsupported" },
      ]),
    );

    expect(getterRead).toBe(false);
    expect(result?.entries).toEqual([{ kind: "console_error", timestampMs: 3, message: "safe" }]);
  });

  it("rejects non-finite primitives, invalid locations, and unexpected entry fields", () => {
    const result = sanitizeReportPanelDiagnostics(
      payload([
        { kind: "console_error", timestampMs: 1, args: [Number.NaN] },
        { kind: "console_error", timestampMs: 1, args: [{ message: undefined }] },
        { kind: "unhandled_rejection", timestampMs: -1, reason: "bad time" },
        { kind: "window_error", timestampMs: 2, message: "bad", line: 1 },
        {
          kind: "window_error",
          timestampMs: 3,
          message: "bad",
          filename: "panel.js",
          line: 1.5,
        },
        { kind: "console_error", timestampMs: 4, args: ["bad"], identity: "private" },
        { kind: "unhandled_rejection", timestampMs: 5, reason: true },
      ]),
    );

    expect(result?.entries).toEqual([
      { kind: "unhandled_rejection", timestampMs: 5, message: "true" },
    ]);
  });

  it("redacts email, bearer, JWT, room token, URL secrets, long hex, and long base64", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcml2YXRlIn0.abcdefghijklmnopqrstuvwxyzABCDE";
    const roomToken =
      "eyJ1aWQiOiJwbGF5ZXJAZXhhbXBsZS50ZXN0IiwiZXhwIjo5OTk5OTk5OTk5OTl9.abcdefghijklmnopqrstuvwxyzABCDEFGH123456789";
    const hex = "a".repeat(64);
    const base64 = "Q".repeat(48) + "==";
    const original =
      `player@example.test Bearer top.secret-token ${jwt} ${roomToken} ` +
      `https://user:pass@app.example/path?token=private#persona ${hex} ${base64}`;
    const redacted = redactReportDiagnosticText(original);

    expect(redacted).toContain("[EMAIL_REDACTED]");
    expect(redacted).toContain("Bearer [REDACTED]");
    expect(redacted).toContain("[JWT_REDACTED]");
    expect(redacted).toContain("[ROOM_TOKEN_REDACTED]");
    expect(redacted).toContain("https://app.example/path?[REDACTED]#[REDACTED]");
    expect(redacted).toContain("[HEX_REDACTED]");
    expect(redacted).toContain("[BASE64_REDACTED]");
    for (const secret of [
      "player@example.test",
      "top.secret-token",
      jwt,
      roomToken,
      "user:pass",
      "token=private",
      "persona",
      hex,
      base64,
    ]) {
      expect(redacted).not.toContain(secret);
    }
  });

  it("applies redaction to messages, stacks, and source URLs before returning data", () => {
    const result = sanitizeReportPanelDiagnostics(
      payload([
        {
          kind: "window_error",
          timestampMs: 10,
          message: "ignored@example.test",
          error: {
            message: "Bearer abcdefghijklmnopqrstuvwxyz.123456789",
            stack: "at https://app.example/panel.js?session=private#player@example.test",
          },
          filename: "https://app.example/panel.js?room=secret#private",
        },
      ]),
    );
    const rendered = JSON.stringify(result);

    expect(rendered).not.toContain("ignored@example.test");
    expect(rendered).not.toContain("abcdefghijklmnopqrstuvwxyz.123456789");
    expect(rendered).not.toContain("session=private");
    expect(rendered).not.toContain("room=secret");
    expect(rendered).toContain("[REDACTED]");
  });

  it("retains only the newest twenty ring entries in their original order", () => {
    const entries = Array.from({ length: 27 }, (_, index) => ({
      kind: "console_error",
      timestampMs: index,
      args: [`entry-${index}`],
    }));
    const result = sanitizeReportPanelDiagnostics(payload(entries));

    expect(result?.entries).toHaveLength(REPORT_PANEL_DIAGNOSTICS_MAX_ENTRIES);
    expect(result?.entries[0]?.message).toBe("entry-7");
    expect(result?.entries.at(-1)?.message).toBe("entry-26");
  });

  it("caps message and stack fields by UTF-8 bytes without splitting Unicode", () => {
    const result = sanitizeReportPanelDiagnostics(
      payload([
        {
          kind: "unhandled_rejection",
          timestampMs: 1,
          reason: { message: "🧟".repeat(1000), stack: "荒".repeat(2000) },
        },
      ]),
    );
    const entry = result?.entries[0];
    expect(entry).toBeDefined();
    expect(Buffer.byteLength(entry!.message, "utf8")).toBeLessThanOrEqual(
      REPORT_PANEL_DIAGNOSTIC_MESSAGE_MAX_BYTES,
    );
    expect(Buffer.byteLength(entry!.stack!, "utf8")).toBeLessThanOrEqual(
      REPORT_PANEL_DIAGNOSTIC_STACK_MAX_BYTES,
    );
    expect(entry!.message.endsWith("\uFFFD")).toBe(false);
    expect(entry!.stack!.endsWith("\uFFFD")).toBe(false);
  });

  it("caps the complete serialized payload at sixteen KiB and prefers newer entries", () => {
    const entries = Array.from({ length: REPORT_PANEL_DIAGNOSTICS_MAX_ENTRIES }, (_, index) => ({
      kind: "unhandled_rejection",
      timestampMs: index,
      reason: {
        message: `message-${index}-${"message ".repeat(300)}`,
        stack: "stack line\n".repeat(400),
      },
    }));
    const result = sanitizeReportPanelDiagnostics(payload(entries));

    expect(result).not.toBeNull();
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(
      REPORT_PANEL_DIAGNOSTICS_MAX_BYTES,
    );
    expect(result!.entries.length).toBeLessThan(REPORT_PANEL_DIAGNOSTICS_MAX_ENTRIES);
    expect(result!.entries.at(-1)?.timestampMs).toBe(19);
  });

  it("bounds console arguments and removes unsafe control characters", () => {
    const result = sanitizeReportPanelDiagnostics(
      payload([
        {
          kind: "console_error",
          timestampMs: 1,
          args: Array.from({ length: 40 }, (_, index) => `arg-${index}`),
        },
        {
          kind: "unhandled_rejection",
          timestampMs: 2,
          reason: { message: "bad\u0000 value", stack: "first\r\nsecond\u0007" },
        },
      ]),
    );

    expect(result?.entries[0]?.message).toContain("arg-19");
    expect(result?.entries[0]?.message).not.toContain("arg-20");
    expect(result?.entries[1]).toMatchObject({ message: "bad  value", stack: "first\nsecond" });
  });
});
