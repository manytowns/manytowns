import { describe, expect, it } from "vitest";
import type { GameReport, ReportModule } from "../src/chat/rp-game-report-view.ts";
import { dates, lasted, reportText, unwritten } from "../src/chat/rp-game-report.ts";

const module = (over: Partial<ReportModule> = {}): ReportModule => ({
  id: "ferry",
  name: "The Quiet Ferry",
  startsAt: "2026-12-18T20:00:00",
  minutes: 130,
  runner: "Morgan Reyes",
  played: [{ name: "Jordan Ames", character: "Dell Marsh" }],
  seats: 6,
  endings: ["Pim is home"],
  ask: "",
  ending: "",
  happened: "",
  town: "",
  ...over,
});
const report = (over: Partial<GameReport> = {}): GameReport => ({
  id: "dec",
  name: "Millbrook Online",
  startsAt: "2026-12-18T18:00:00",
  endsAt: "2026-12-20T14:00:00",
  isOver: true,
  modules: [module()],
  cancelled: [],
  players: {
    came: Array.from({ length: 10 }, (_, index) => ({ name: `Player ${index}`, character: "" })),
    missed: [{ name: "Lee Carver", character: "Finch" }],
    idle: [],
  },
  own: {
    ...{ toDo: [], numbers: [], players: [], rest: [], modules: {} },
    text: { top: ["Fell in the river: 1"], end: ["Handed out: 4 oars"] },
  },
  npcs: [{ player: "Harper Dunn", npc: "Old Marta", minutes: 95 }],
  calls: { count: 0, usual: null, longest: null, by: [] },
  feedback: null,
  notes: "",
  ...over,
});

describe("the game report as text", () => {
  it("counts people and names none of them", () => {
    const text = reportText(report());
    expect(text).toBe(
      [
        "Millbrook Online, December 18 to 20",
        "",
        "Players: 10 came, 1 signed up and didn't",
        "Fell in the river: 1",
        "",
        "MODULES",
        "",
        "The Quiet Ferry (Friday 8:00 PM, 2 h 10 min, 1 of 6 played)",
        "No write-up yet.",
        "",
        "Handed out: 4 oars",
        "Time played as NPCs: 1 h 35 min",
      ].join("\n"),
    );
    for (const name of ["Jordan", "Dell", "Morgan", "Lee", "Finch", "Harper"]) {
      expect(text).not.toContain(name);
    }
  });

  it("says what staff wrote, and makes no claim about who came when that wasn't kept", () => {
    const text = reportText(
      report({
        players: null,
        modules: [module({ played: null, ending: "Pim is home", happened: "They got him back." })],
        notes: "Start later.",
      }),
    );
    expect(text).toContain("(Friday 8:00 PM, 2 h 10 min)\nHow it ended: Pim is home\nThey got him");
    expect(text).not.toMatch(/Players:|No write-up/u);
    expect(text.endsWith("NOTES FOR NEXT TIME\nStart later.")).toBe(true);
  });
});

describe("what is left to write", () => {
  it("asks for a write-up of what is over, not of what is still being played", () => {
    const modules = [
      module({ id: "a" }),
      module({ id: "b", minutes: null }),
      module({ id: "c", ending: "Pim is home" }),
      module({ id: "d", happened: "Rain." }),
    ];
    expect(unwritten(report({ modules })).map(({ id }) => id)).toEqual(["a"]);
  });

  it("words what it shows", () => {
    expect([lasted(59), lasted(60), lasted(130)]).toEqual(["59 min", "1 h", "2 h 10 min"]);
    expect(dates({ startsAt: "2026-10-30T18:00:00", endsAt: "2026-11-01T12:00:00" })).toBe(
      "October 30 to November 1",
    );
  });
});
