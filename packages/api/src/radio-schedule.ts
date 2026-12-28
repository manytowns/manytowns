/**
 * What the radio plays at a moment. Nothing is stored or counted: it follows from the clock,
 * the clips and the blocks, so everybody who asks gets the same answer.
 *
 * Time is cut into stretches: the hours of a block, or what is left of a day between blocks.
 * A stretch is worked out from its own beginning, so it starts and ends on time. Where it
 * begins in the list of songs follows from how often its block has been on before, so a
 * block goes on through its songs and doesn't start with the same ones every day.
 *
 * All of it is in the station's own time, as its clocks show it. When summer time begins or
 * ends the radio jumps an hour with them.
 */
import type { RadioBlock } from "@manytowns/db";
import type { Clip, ClipKind } from "./radio.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Quiet between two clips, so that people can hear themselves think. Songs fill it. */
const QUIET = 40_000;
const QUIET_WITH_SONGS = 4_000;
/** With more songs than this for each piece of talk, the talk comes round again sooner. */
const SONGS_IN_A_ROW = 3;
/**
 * How many clips fit in a stretch is a guess from their average length. Guessing a little too
 * many skips a few clips now and then; too few would play the last ones again right away.
 */
const GUESS = 0.95;
/** So many pieces of talk apart, nobody minds hearing one again. */
const NEAR = 5;
/** The part of the list a daily block moves on by. It takes a long time to come out even. */
const FURTHER = 0.382;

export interface Schedule {
  zone: string;
  blocks: readonly RadioBlock[];
}

export interface Playing {
  id: string;
  kind: ClipKind;
  title: string;
  credit: string | null;
  license: string | null;
  seconds: number;
  /** Milliseconds from now; less than nothing once it has begun. */
  startsIn: number;
}

/** What the station's clock shows, as if that were UTC. */
function clockIn(timeZone: string, now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(now);
  const part = (name: string) => Number(parts.find(({ type }) => type === name)?.value);
  return (
    Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute")) +
    (now % MINUTE)
  );
}

const minutes = (hour: string) => Number(hour.slice(0, 2)) * 60 + Number(hour.slice(3));

/** One time a block is on. */
interface Showing {
  from: number;
  to: number;
  /** How many times the block was on before. */
  before: number;
}

/** When a block that starts on this day is on. Days count from January 1, 1970, a Thursday. */
function showing(block: RadioBlock, day: number): Showing | null {
  const weekday = (day + 4) % 7;
  if (!block.days.includes(weekday)) return null;
  const [from, to] = [minutes(block.from), minutes(block.to)];
  return {
    from: day * DAY + from * MINUTE,
    to: (day + (to <= from ? 1 : 0)) * DAY + to * MINUTE,
    before:
      Math.floor((day + 4) / 7) * block.days.length + block.days.filter((d) => d < weekday).length,
  };
}

interface Stretch {
  /** None at hours no block covers. */
  block: RadioBlock | null;
  /** The whole showing; for hours without a block, the whole day. */
  whole: Showing;
  from: number;
  to: number;
}

/** The stretch that has this moment. A block earlier in the list goes before a later one. */
function stretchAt(blocks: readonly RadioBlock[], at: number): Stretch {
  const day = Math.floor(at / DAY);
  let block: RadioBlock | null = null;
  let whole: Showing = { from: day * DAY, to: (day + 1) * DAY, before: day };
  const first = [];
  for (const one of blocks) {
    const on = [day - 1, day]
      .map((d) => showing(one, d))
      .find((times) => times && times.from <= at && at < times.to);
    if (on) {
      [block, whole] = [one, on];
      break;
    }
    first.push(...[day - 2, day - 1, day, day + 1].map((d) => showing(one, d)));
  }
  let { from, to } = whole;
  for (const other of first) {
    if (!other) continue;
    if (other.to <= at) from = Math.max(from, other.to);
    else to = Math.min(to, other.from);
  }
  return { block, whole, from, to };
}

/** The block on the air now, and the minute after midnight it ends. */
export function blockAt(
  { zone, blocks }: Schedule,
  now: number,
): { name: string; until: number } | null {
  const { block, to } = stretchAt(blocks, clockIn(zone, now));
  return block && { name: block.name, until: (to % DAY) / MINUTE };
}

/** The songs a block picks from: its own kinds of music, or everything if there are none. */
export function songsFor<T extends Pick<Clip, "kind" | "style">>(
  clips: readonly T[],
  block: RadioBlock | null,
): T[] {
  const songs = clips.filter(({ kind }) => kind === "song");
  const own = songs.filter(({ style }) => style && block?.styles.includes(style));
  return own.length > 0 ? own : songs;
}

/** Numbers from 0 to 1 that look random and are the same for everybody (mulberry32). */
function dice(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

function shuffle<T>(some: readonly T[], seed: number): T[] {
  const roll = dice(seed);
  return some
    .map((one) => ({ one, at: roll() }))
    .sort((a, b) => a.at - b.at)
    .map(({ one }) => one);
}

/**
 * A list that never ends. Each round has everything once in a new order, but always the same
 * half first, so that nothing comes back before about half of the others were on.
 */
function endless<T>(some: readonly T[]): (at: number) => T | undefined {
  const mixed = shuffle(some, some.length);
  const half = Math.ceil(some.length / 2);
  let [known, order]: [number, T[]] = [-1, []];
  return (at) => {
    if (at < 0) return undefined;
    const round = Math.floor(at / some.length);
    if (round !== known && some.length > 0) {
      known = round;
      order = [
        ...shuffle(mixed.slice(0, half), 2 * round),
        ...shuffle(mixed.slice(half), 2 * round + 1),
      ];
    }
    return order[at % some.length];
  };
}

const average = (clips: readonly Clip[]): number =>
  clips.reduce((sum, { seconds }) => sum + seconds * 1000, 0) / (clips.length || 1);

/** Everything a stretch plays, in order. */
function* play(
  clips: readonly Clip[],
  blocks: readonly RadioBlock[],
  { block, whole, from, to }: Stretch,
): Generator<{ clip: Clip; at: number }> {
  const songs = songsFor(clips, block);
  const talk = clips.filter(({ kind }) => kind !== "song" && kind !== "opening");
  const quiet = songs.length > 0 ? QUIET_WITH_SONGS : QUIET;
  // As much talk in every block, however many songs the block has.
  const songsATalk = talk.length
    ? Math.min(SONGS_IN_A_ROW, songsFor(clips, null).length / talk.length)
    : Infinity;
  const aTalk = average(talk) + quiet;
  const aSong = average(songs) + quiet + aTalk / songsATalk;
  // The talk goes on from block to block, so one pace has to do for all of them: the fastest.
  const pace = Math.min(
    ...[null, ...blocks].map((one) => aTalk + songsATalk * (average(songsFor(clips, one)) + quiet)),
  );
  const songOn = endless(songs);
  const talkOn = endless(talk);
  // A block that gets through all its songs each time begins well into the list the next time.
  const many = (whole.to - whole.from) / (aSong * GUESS);
  const ahead =
    many < songs.length ? many : (Math.ceil(many / songs.length) + FURTHER) * songs.length;
  const firstSong = Math.ceil(whole.before * ahead + (from - whole.from) / (aSong * GUESS));
  const firstTalk = Math.ceil(from / (pace * GUESS));

  let at = from;
  const fits = (clip: Clip) => at + clip.seconds * 1000 <= to;
  const openings = clips.filter(
    ({ kind, block: name }) => kind === "opening" && name === block?.name,
  );
  const opening = openings[whole.before % openings.length];
  if (opening && from === whole.from && fits(opening)) {
    yield { clip: opening, at };
    at += opening.seconds * 1000 + quiet;
  }
  let [sung, said] = [0, 0];
  const late = new Set<Clip>();
  while (at < to) {
    const talks = songs.length === 0 || (said + 0.5) * songsATalk <= sung;
    let clip = talks ? talkOn(firstTalk + said) : songOn(firstSong + sung);
    if (!clip) return;
    if (late.size > 0 || !fits(clip)) {
      // The end is near: whatever still fits, and nothing twice. Talk that was just on, or is
      // about to be on in the next stretch, only if there is nothing else.
      const near = new Set(
        Array.from({ length: 2 * NEAR }, (_, i) => talkOn(firstTalk + said - NEAR + i)),
      );
      const rest = [
        ...songs.map((_, i) => songOn(firstSong + sung + i)),
        ...talk.filter((one) => !near.has(one)),
        ...near,
      ];
      clip = rest.find((one) => one && !late.has(one) && fits(one));
      if (!clip) return;
      late.add(clip);
    } else if (talks) said += 1;
    else sung += 1;
    yield { clip, at };
    at += clip.seconds * 1000 + quiet;
  }
}

/** What is on now, if anything is, and what comes after it. */
export function playingAt(
  all: readonly Clip[],
  { zone, blocks }: Schedule,
  now: number,
): Playing[] {
  // By id: the order a list came in must not change what is on.
  const clips = all
    .filter(({ until }) => !until || until.getTime() > now)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const clock = clockIn(zone, now);
  const found: Playing[] = [];
  for (let from = clock; found.length < 2 && from < clock + DAY;) {
    const stretch = stretchAt(blocks, from);
    for (const { clip, at } of play(clips, blocks, stretch)) {
      const { id, kind, title, credit, license, seconds } = clip;
      if (at + seconds * 1000 <= clock) continue;
      found.push({ id, kind, title, credit, license, seconds, startsIn: at - clock });
      if (found.length === 2) break;
    }
    from = stretch.to;
  }
  return found;
}
