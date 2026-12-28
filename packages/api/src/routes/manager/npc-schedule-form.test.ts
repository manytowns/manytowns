import { describe, expect, it } from "vitest";
import {
  describeNpcSchedule,
  npcScheduleFormValues,
  npcScheduleWindowsEqual,
  parseNpcScheduleForm,
  type NpcScheduleFormValues,
} from "./npc-schedule-form.ts";

function schedule(overrides: Partial<NpcScheduleFormValues> = {}): NpcScheduleFormValues {
  return {
    scheduleKind: "absolute",
    startsAt: "2026-08-15T20:00:00-04:00",
    endsAt: "2026-08-16T02:00:00-04:00",
    startTime: "",
    endTime: "",
    ...overrides,
  };
}

describe("NPC manager schedule forms", () => {
  it("accepts the existing absolute shape unchanged", () => {
    expect(parseNpcScheduleForm(true, schedule())).toEqual({
      ok: true,
      scheduleWindow: {
        startsAt: "2026-08-15T20:00:00-04:00",
        endsAt: "2026-08-16T02:00:00-04:00",
      },
    });
  });

  it("accepts non-wrapping and wrapping daily shapes but rejects an ambiguous full day", () => {
    expect(
      parseNpcScheduleForm(
        true,
        schedule({
          scheduleKind: "daily",
          startsAt: "",
          endsAt: "",
          startTime: "18:30",
          endTime: "23:15",
        }),
      ),
    ).toEqual({
      ok: true,
      scheduleWindow: { kind: "daily", startTime: "18:30", endTime: "23:15" },
    });
    expect(
      parseNpcScheduleForm(
        true,
        schedule({
          scheduleKind: "daily",
          startsAt: "",
          endsAt: "",
          startTime: "22:00",
          endTime: "02:00",
        }),
      ),
    ).toEqual({
      ok: true,
      scheduleWindow: { kind: "daily", startTime: "22:00", endTime: "02:00" },
    });
    expect(
      parseNpcScheduleForm(
        true,
        schedule({
          scheduleKind: "daily",
          startsAt: "",
          endsAt: "",
          startTime: "22:00",
          endTime: "22:00",
        }),
      ),
    ).toEqual({ ok: false, error: "Daily schedule start and end times must be different." });
  });

  it("fails closed for mixed, malformed, and non-scheduled values", () => {
    expect(
      parseNpcScheduleForm(
        true,
        schedule({ scheduleKind: "daily", startTime: "22:00", endTime: "02:00" }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseNpcScheduleForm(
        true,
        schedule({
          scheduleKind: "daily",
          startsAt: "",
          endsAt: "",
          startTime: "2:00",
          endTime: "25:00",
        }),
      ),
    ).toMatchObject({ ok: false });
    // Window text with nothing to hold it: refuse rather than silently drop it.
    expect(parseNpcScheduleForm(false, schedule())).toMatchObject({ ok: false });
    // No kind and no text is the real "stands whenever on duty" answer.
    expect(
      parseNpcScheduleForm(false, {
        scheduleKind: "",
        startsAt: "",
        endsAt: "",
        startTime: "",
        endTime: "",
      }),
    ).toEqual({ ok: true, scheduleWindow: null });
  });

  it("accepts world-local timestamps without an offset, resolving DST honestly", () => {
    // 2026-08-15 is EDT (-04:00): 20:00 local = 00:00Z next day.
    expect(
      parseNpcScheduleForm(true, {
        scheduleKind: "absolute",
        startsAt: "2026-08-15T20:00",
        endsAt: "2026-08-15T22:30",
        startTime: "",
        endTime: "",
      }),
    ).toEqual({
      ok: true,
      scheduleWindow: { startsAt: "2026-08-16T00:00:00.000Z", endsAt: "2026-08-16T02:30:00.000Z" },
    });

    // Fall-back fold (US 2026: Nov 1, 01:xx repeats): a start takes its FIRST
    // instant and an end its LAST — one continuous interval through the
    // repeated hour, the same rule daily windows use.
    expect(
      parseNpcScheduleForm(true, {
        scheduleKind: "absolute",
        startsAt: "2026-11-01T01:30",
        endsAt: "2026-11-01T01:45",
        startTime: "",
        endTime: "",
      }),
    ).toEqual({
      ok: true,
      scheduleWindow: { startsAt: "2026-11-01T05:30:00.000Z", endsAt: "2026-11-01T06:45:00.000Z" },
    });

    // Spring-forward gap (US 2026: Mar 8, 02:xx does not exist): refused by
    // name, never silently shifted.
    expect(
      parseNpcScheduleForm(true, {
        scheduleKind: "absolute",
        startsAt: "2026-03-08T02:30",
        endsAt: "2026-03-08T04:00",
        startTime: "",
        endTime: "",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("spring-forward skips it") });

    // Explicit offsets keep working unchanged.
    expect(parseNpcScheduleForm(true, schedule())).toMatchObject({ ok: true });
  });

  it("round-trips both shapes and compares them structurally", () => {
    const absolute = {
      startsAt: "2026-08-15T20:00:00-04:00",
      endsAt: "2026-08-16T02:00:00-04:00",
    };
    const daily = { kind: "daily" as const, startTime: "22:00", endTime: "02:00" };

    expect(npcScheduleFormValues(absolute)).toEqual(schedule());
    // Callers choose what an absent window pre-arms the kind select with.
    expect(npcScheduleFormValues(null).scheduleKind).toBe("absolute");
    expect(npcScheduleFormValues(null, "").scheduleKind).toBe("");
    expect(npcScheduleFormValues(daily)).toEqual({
      scheduleKind: "daily",
      startsAt: "",
      endsAt: "",
      startTime: "22:00",
      endTime: "02:00",
    });
    expect(npcScheduleWindowsEqual(absolute, { ...absolute })).toBe(true);
    expect(npcScheduleWindowsEqual(daily, { ...daily })).toBe(true);
    expect(npcScheduleWindowsEqual(daily, { ...daily, endTime: "03:00" })).toBe(false);
  });

  it("describes absolute windows in the world clock staff typed them in", () => {
    // 2026-08-16T00:00Z is 8:00 PM EDT the previous evening — the wall-clock
    // time the staffer actually authored.
    expect(
      describeNpcSchedule({
        startsAt: "2026-08-16T00:00:00.000Z",
        endsAt: "2026-08-16T02:30:00.000Z",
      }),
    ).toBe("absolute Aug 15, 2026, 8:00 PM until Aug 15, 2026, 10:30 PM (America/New_York)");
  });

  it("returns hostile malformed values as plain text for the renderer to escape", () => {
    expect(
      describeNpcSchedule({ kind: "daily", startTime: "<script>alert(1)</script>", endTime: 2 }),
    ).toContain("<script>alert(1)</script>");
    expect(describeNpcSchedule({ kind: "weekly", value: '<img src=x onerror="x">' })).toContain(
      "<img src=x",
    );
  });
});
