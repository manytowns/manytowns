import { describe, expect, it } from "vitest";
import { sentAt, splitLinks, unreadIn } from "../src/chat/rp-ooc.ts";

describe("the out-of-character half of the chat panel", () => {
  const at = (minute: number) => `2026-12-26T02:0${minute}:00.000Z`;
  const line = (id: number, more: object = {}) => ({
    id,
    name: "Bo",
    body: "hi",
    at: at(id),
    ...more,
  });

  it("counts what came in since each conversation was read, and never one's own lines", () => {
    const now = {
      room: "r",
      inRoom: [line(3)],
      town: "x",
      lines: [line(1), line(2), line(3, { isMine: true }), line(4, { isRemoved: true }), line(5)],
      threads: [
        { to: "a", name: "Ana", lines: [{ id: "1", isMine: false, body: "psst", at: at(1) }] },
        { to: "b", name: "Cy", lines: [{ id: "2", isMine: true, body: "yes", at: at(2) }] },
      ],
    };
    expect(unreadIn(now, { "town x": at(1) })).toEqual({
      room: 1,
      town: 2,
      threads: { a: 1 },
    });
    expect(unreadIn(now, { "room r": at(3), "town x": at(5), "town y": at(1), a: at(1) })).toEqual({
      room: 0,
      town: 0,
      threads: {},
    });
  });

  it("links https addresses only, without the full stop after one", () => {
    expect(splitLinks("see https://example.com/a?b=1. Then http://x.test javascript:x")).toEqual([
      { text: "see ", isLink: false },
      { text: "https://example.com/a?b=1", isLink: true },
      { text: ". Then http://x.test javascript:x", isLink: false },
    ]);
  });

  it("gives the hour, and the day too when it was not today", () => {
    const now = new Date(2026, 11, 26, 12);
    const today = sentAt(new Date(2026, 11, 26, 9, 5).toISOString(), now);
    const before = sentAt(new Date(2026, 11, 24, 9, 5).toISOString(), now);
    expect(today).toMatch(/9:05/u);
    expect(before.length).toBeGreaterThan(today.length);
  });
});
