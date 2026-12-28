import { describe, expect, it } from "vitest";
import { RadioPackError, readPack, type Clip, type ClipKind } from "../src/radio.ts";
import { blockAt, playingAt, type Schedule } from "../src/radio-schedule.ts";

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(200)]).toString("base64");
const clip = { kind: "news", title: "Road report", seconds: 20, mp3: MP3 };
const pack = (...clips: object[]) => ({ format: "manytowns-radio@1", station: "Test FM", clips });

describe("a radio programme file", () => {
  it("is read clip by clip", () => {
    const song = { ...clip, kind: "song", license: "CC BY 4.0", credit: "A Band" };
    const { station, clips } = readPack(pack({ ...clip, until: "2027-01-01T00:00:00Z" }, song));
    expect(station).toBe("Test FM");
    expect(clips.map(({ kind, credit }) => [kind, credit])).toEqual([
      ["news", null],
      ["song", "A Band"],
    ]);
    expect(clips[0]!.until).toEqual(new Date("2027-01-01T00:00:00Z"));
  });

  it("brings its blocks", () => {
    const evening = { name: "Evening", from: "21:00", to: "01:00", styles: ["jazz"] };
    const read = readPack({
      ...pack(
        { ...clip, kind: "opening", block: "Friday" },
        { ...clip, kind: "song", license: "CC0", credit: "A", style: "jazz" },
      ),
      zone: "America/New_York",
      blocks: [{ ...evening, name: "Friday", days: ["sat", "fri"] }, evening],
    });
    expect(read.zone).toBe("America/New_York");
    expect(read.blocks.map(({ days }) => days)).toEqual([
      [5, 6],
      [0, 1, 2, 3, 4, 5, 6],
    ]);
    expect(read.clips).toMatchObject([
      { block: "Friday", style: null },
      { block: null, style: "jazz" },
    ]);
  });

  const block = { name: "Evening", from: "21:00", to: "01:00", styles: ["jazz"] };
  it.each([
    ["hours that are none", { ...block, to: "24:00" }, "hours"],
    ["a day that is none", { ...block, days: ["fri", "someday"] }, "days"],
    ["no days", { ...block, days: [] }, "days"],
    ["no music", { ...block, styles: [] }, "what music"],
    ["no name", { ...block, name: "" }, "number 1 has no name"],
  ])("is refused with a block with %s", (_what, one, why) => {
    const blocks = [one];
    expect(() => readPack({ ...pack(clip), zone: "UTC", blocks })).toThrow(RadioPackError);
    expect(() => readPack({ ...pack(clip), zone: "UTC", blocks })).toThrow(why);
  });

  it("is refused with two blocks of one name, no time zone, or an opening for no block", () => {
    const zone = "UTC";
    expect(() => readPack({ ...pack(clip), zone, blocks: [block, block] })).toThrow("Two blocks");
    expect(() => readPack({ ...pack(clip), blocks: [block] })).toThrow("time zone");
    expect(() => readPack({ ...pack(clip), zone: "Mars", blocks: [block] })).toThrow("time zone");
    const lost = { ...clip, kind: "opening", block: "Morning" };
    expect(() => readPack({ ...pack(lost), zone, blocks: [block] })).toThrow("opens a block");
  });

  it.each([
    ["another file", { hello: 1 }, "not a radio program"],
    ["nothing", null, "not a radio program"],
    ["no clips", pack(), "empty"],
    [
      "a song without a licence",
      pack({ ...clip, kind: "song", credit: "A" }),
      "free to use online",
    ],
    [
      "a song without a credit",
      pack({ ...clip, kind: "song", license: "A" }),
      "free to use online",
    ],
    ["an odd kind", pack({ ...clip, kind: "constructor" }), "a kind"],
    ["no length", pack({ ...clip, seconds: "20" }), "no length"],
    ["another sound file", pack({ ...clip, mp3: "UklGRg==" }), "not an mp3"],
    ["a bad date", pack({ ...clip, until: "soon" }), "end date"],
  ])("is refused with %s", (_what, value, why) => {
    expect(() => readPack(value)).toThrow(RadioPackError);
    expect(() => readPack(value)).toThrow(why);
  });
});

describe("what is on", () => {
  const make = (id: string, kind: ClipKind = "news", seconds = 20, until: Date | null = null) =>
    ({
      id,
      kind,
      title: id,
      seconds,
      until,
      credit: null,
      license: null,
      style: null,
      block: null,
    }) satisfies Clip;
  const ALWAYS: Schedule = { zone: "UTC", blocks: [] };
  const NOW = Date.UTC(2026, 11, 25, 12);

  /** Everything that starts within so many hours, in order. */
  function listen(clips: Clip[], hours = 6) {
    const heard: { id: string; at: number; seconds: number }[] = [];
    for (let now = NOW; now < NOW + hours * 3_600_000; now += 5_000) {
      for (const { id, startsIn, seconds } of playingAt(clips, ALWAYS, now)) {
        const at = now + startsIn;
        if (at > (heard.at(-1)?.at ?? -Infinity)) heard.push({ id, at, seconds });
      }
    }
    return heard;
  }

  it("is the same whatever order the list is in", () => {
    const clips = ["a", "b", "c", "d"].map((id) => make(id));
    expect(playingAt([...clips].reverse(), ALWAYS, NOW)).toEqual(playingAt(clips, ALWAYS, NOW));
  });

  it("goes on without a gap or an overlap, and leaves quiet between clips", () => {
    const heard = listen(["a", "b", "c", "d", "e"].map((id, at) => make(id, "news", 10 + at * 7)));
    expect(heard.length).toBeGreaterThan(300);
    for (const [at, { at: starts }] of heard.entries()) {
      const before = heard[at - 1];
      if (before) expect(starts - before.at).toBeCloseTo((before.seconds + 40) * 1000);
    }
  });

  it("plays everything as often, in changing order, and nothing twice running", () => {
    const heard = listen(["a", "b", "c", "d", "e"].map((id) => make(id))).map(({ id }) => id);
    expect(heard.some((id, at) => id === heard[at + 1])).toBe(false);
    const times = ["a", "b", "c", "d", "e"].map((one) => heard.filter((id) => id === one).length);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(2);
    expect(new Set(heard.join("").match(/.{5}/gu)).size).toBeGreaterThan(20);
  });

  it("spreads songs among the talk, with little quiet", () => {
    const songs = ["x", "y", "z"].map((id) => make(id, "song", 180));
    const heard = listen([...songs, ...["a", "b", "c"].map((id) => make(id))], 3);
    const isSong = heard.map(({ id }) => id > "m");
    expect(isSong.some((song, at) => song && isSong[at + 1] && isSong[at + 2])).toBe(false);
    expect(heard[1]!.at - heard[0]!.at).toBeCloseTo((heard[0]!.seconds + 4) * 1000);
  });

  it("brings the talk round again when there are many more songs", () => {
    const songs = Array.from({ length: 60 }, (_, at) => make(`x${at}`, "song", 180));
    const heard = listen([...songs, make("a"), make("b"), make("c")], 12).map(({ id }) => id);
    expect(heard.join().replace(/x\d+/gu, "x")).not.toContain("x,x,x,x,x");
    expect(heard.some((id, at) => id === heard[at + 1])).toBe(false);
    const times = songs.map((song) => heard.filter((id) => id === song.id).length);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(2);
  });

  it("leaves out what has ended, and may be nothing", () => {
    const over = make("a", "news", 20, new Date(NOW - 1));
    expect(playingAt([over], ALWAYS, NOW)).toEqual([]);
    expect(playingAt([over, make("b")], ALWAYS, NOW).map(({ id }) => id)).toEqual(["b", "b"]);
  });

  describe("with blocks", () => {
    const EVERY = [0, 1, 2, 3, 4, 5, 6];
    const block = (name: string, from: string, to: string, days = EVERY) => ({
      name,
      days,
      from,
      to,
      styles: [name],
    });
    const songs = (style: string, many: number) =>
      Array.from({ length: many }, (_, at) => ({
        ...make(`${style}-${at}`, "song", 120 + ((at * 37) % 100)),
        style,
      }));
    const talk = Array.from({ length: 24 }, (_, at) => make(`talk-${at}`, "news", 15 + at * 2));
    const opening = (name: string, at: number) => ({
      ...make(`open-${name}-${at}`, "opening", 12),
      block: name,
    });
    const LATE = block("late", "21:00", "01:00");
    const FOLK = block("folk", "22:00", "23:00", [5]);
    // The first one wins, so on Fridays folk interrupts the late show.
    const schedule: Schedule = { zone: "America/New_York", blocks: [FOLK, LATE] };
    const clips: Clip[] = [
      ...songs("late", 40),
      ...songs("folk", 30),
      ...songs("other", 50),
      ...talk,
      opening("late", 0),
      opening("late", 1),
      opening("folk", 0),
    ];

    /** From an hour on a day in New York, in winter, everything that starts. */
    function heardFrom(day: number, hour: number, hours: number, all = clips, on = schedule) {
      const start = Date.UTC(2026, 11, day, hour + 5);
      const heard: { id: string; kind: string; at: number; ends: number }[] = [];
      for (let now = start; now < start + hours * 3_600_000; now += 60_000) {
        for (const { id, kind, startsIn, seconds } of playingAt(all, on, now)) {
          const at = Math.round((now + startsIn - start) / 1000) / 3600 + hour;
          if (at > (heard.at(-1)?.at ?? hour - 1)) {
            heard.push({ id, kind, at, ends: at + seconds / 3600 });
          }
        }
      }
      return heard.filter(({ at }) => at < hour + hours);
    }
    const songsOf = (heard: { id: string; kind: string }[]) =>
      heard.filter(({ kind }) => kind === "song").map(({ id }) => id);

    it("starts and ends each block on time, with its own music", () => {
      // December 25, 2026 is a Friday.
      const heard = heardFrom(25, 20, 6);
      for (const { id, kind, at, ends } of heard) {
        const on = at < 21 || at >= 25 ? null : at >= 22 && at < 23 ? "folk" : "late";
        if (kind === "song" && on) expect(id).toContain(on);
        for (const edge of [21, 22, 23, 25]) expect(at < edge && ends > edge + 1e-6).toBe(false);
      }
      // Never long without anything.
      for (const [i, { at }] of heard.entries()) {
        if (i > 0) expect((at - heard[i - 1]!.ends) * 3600).toBeLessThan(45);
      }
    });

    it("opens a block once, not again after another one interrupts it", () => {
      const open = heardFrom(25, 20, 6).filter(({ kind }) => kind === "opening");
      expect(open.map(({ id }) => id.replace(/-\d$/u, ""))).toEqual(["open-late", "open-folk"]);
      expect(open.map(({ at }) => Math.round(at * 3600) / 3600)).toEqual([21, 22]);
      const days = [21, 22, 23, 24].map((day) => heardFrom(day, 21, 1)[0]!.id);
      expect(new Set(days)).toEqual(new Set(["open-late-0", "open-late-1"]));
    });

    it("goes on through a block's songs from one day to the next", () => {
      const first = Array.from({ length: 7 }, (_, at) => songsOf(heardFrom(14 + at, 21, 1))[0]);
      expect(new Set(first).size).toBeGreaterThan(5);
      // A block shorter than its list goes on where it stopped: nearly all 30 in two weeks.
      const weekly = [11, 18].flatMap((day) => songsOf(heardFrom(day, 22, 1)));
      expect(new Set(weekly).size).toBeGreaterThan(27);
      const week = Array.from({ length: 14 }, (_, at) => songsOf(heardFrom(7 + at, 21, 4))).flat();
      const times = songs("late", 40).map(({ id }) => week.filter((one) => one === id).length);
      expect(Math.min(...times)).toBeGreaterThan((week.length / 40) * 0.6);
      expect(Math.max(...times)).toBeLessThan((week.length / 40) * 1.4);
    });

    it("keeps the talk at its usual rate, and doesn't repeat it from block to block", () => {
      const heard = heardFrom(25, 18, 8);
      const kinds = heard.map(({ kind }) => (kind === "song" ? "s" : "t")).join("");
      // Three songs in a row, and up to two more where one block meets the next.
      expect(kinds).not.toContain("ssssss");
      expect(kinds.split("ssss").length).toBeLessThan(6);
      const said = heard.filter(({ kind }) => kind === "news").map(({ id }) => id);
      expect(said.length).toBeGreaterThan(25);
      expect(said.filter((id, at) => said.slice(at + 1, at + 4).includes(id))).toEqual([]);
    });

    it("plays every song in a block with none of its own", () => {
      const heard = heardFrom(
        22,
        21,
        4,
        clips.filter(({ style }) => style !== "late"),
      );
      expect(songsOf(heard).some((id) => id.startsWith("folk"))).toBe(true);
      expect(songsOf(heard).some((id) => id.startsWith("other"))).toBe(true);
    });

    it("goes by the station's clock, also in summer and past midnight", () => {
      const onAir = (at: string) => blockAt(schedule, Date.parse(at));
      expect(onAir("2026-12-23T01:30:00Z")).toBeNull();
      expect(onAir("2026-12-23T02:30:00Z")).toEqual({ name: "late", until: 60 });
      expect(onAir("2026-07-23T01:30:00Z")).toEqual({ name: "late", until: 60 });
      expect(onAir("2026-12-26T03:30:00Z")).toEqual({ name: "folk", until: 23 * 60 });
      expect(onAir("2026-12-26T05:30:00Z")).toEqual({ name: "late", until: 60 });
      expect(onAir("2026-12-26T06:00:00Z")).toBeNull();
    });

    it("has a block that lasts a day around, and one too short for anything", () => {
      const blocks = [block("folk", "06:00", "06:01"), block("late", "06:00", "06:00")];
      const heard = heardFrom(22, 5, 3, clips.slice(0, 70), { zone: "America/New_York", blocks });
      expect(songsOf(heard).every((id) => id.startsWith("late"))).toBe(true);
      expect(heard.find(({ at }) => at >= 6)!.at).toBeCloseTo(6 + 1 / 60);
    });
  });
});
