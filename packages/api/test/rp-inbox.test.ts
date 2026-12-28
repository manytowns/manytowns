/** The inbox as the panel puts it together, and staff's page for writing to it. */
import { describe, expect, it } from "vitest";
import { inboxLines, newsSince, shortly, withTimes, type InboxItem } from "../src/chat/rp-inbox.ts";
import { seenLabel, sendLabel } from "../src/chat/rp-messages.ts";

const item = (id: string, at: string, over: Partial<InboxItem> = {}): InboxItem => ({
  ...{ id, at, text: `The ${id}`, about: "More of it" },
  ...over,
});
const EARLY = "2026-12-20T10:00:00.000Z";
const LATE = "2026-12-21T10:00:00.000Z";
const LATEST = "2026-12-22T10:00:00.000Z";

describe("the inbox", () => {
  it("puts private messages among the rest, and marks what came in since", () => {
    const lines = inboxLines({ seenAt: EARLY, items: [item("key", EARLY), item("mail", LATEST)] }, [
      { to: "abc", name: "Juno", body: "Still up for it?", at: LATE, isNew: true },
    ]);
    expect(lines.map(({ text, isNew }) => [text, isNew])).toEqual([
      ["The mail", true],
      ["Juno wrote to you", true],
      ["The key", false],
    ]);
  });

  it("tells of each new thing once, and never what somebody wrote", () => {
    const lines = inboxLines({ seenAt: "", items: [item("mail", LATEST)] }, []);
    expect(newsSince(lines, "")).toBe("The mail. More of it.");
    expect(newsSince(lines, LATEST)).toBeNull();
    const staff = inboxLines({ seenAt: "", items: [item("staff", LATE, { isMessage: true })] }, []);
    expect(newsSince(staff, EARLY)).toBe("The staff.");
    expect(newsSince([...lines, ...staff], EARLY)).toBe("2 new things in your inbox.");
    expect(
      newsSince(inboxLines({ seenAt: LATEST, items: [item("mail", LATE)] }, []), ""),
    ).toBeNull();
  });

  it("writes times as the reader's clock has them", () => {
    expect(withTimes(`{${LATE}}, was {${EARLY}}`)).not.toContain("2026-12");
    expect(withTimes("{not a time}")).toBe("{not a time}");
    const now = new Date("2026-12-22T20:00:00");
    expect(shortly("2026-12-22T09:05:00", now)).toMatch(/9:05/u);
    expect(shortly("2026-12-20T09:05:00", now)).toBe("Sun");
    expect(shortly("2026-12-03T09:05:00", now)).toBe("Dec 3");
  });
});

it("says on the button how many get a staff message, and after that how many saw it", () => {
  const view = { signedUp: 42, here: 1 };
  expect(["signedUp", "here", "one"].map((to) => sendLabel(to, view))).toEqual([
    "Send to 42 players",
    "Send to 1 player",
    "Send to this player",
  ]);
  expect(seenLabel({ count: 42, seen: 31 })).toBe("31 of 42 have seen it");
  expect(seenLabel({ count: 1, seen: 0 })).toBe("Not seen yet");
});
