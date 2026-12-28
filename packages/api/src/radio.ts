/**
 * The radio in the game: one station, heard from every radio set in every room, and the
 * same thing at the same moment for everybody.
 *
 * Staff load a programme, a file the station's own software writes. There is no timer: what is on follows from the clock and the
 * list of clips, so whoever asks gets the same answer: src/radio-schedule.ts.
 */
import {
  asc,
  eq,
  isNotNull,
  isNull,
  ne,
  or,
  schema,
  sql,
  type Db,
  type RadioBlock,
} from "@manytowns/db";

export const PACK_FORMAT = "manytowns-radio@1";
export const CLIP_KINDS = {
  news: "News",
  ad: "Ad",
  psa: "Notice",
  id: "Station name",
  song: "Song",
  opening: "Opening",
};
export type ClipKind = keyof typeof CLIP_KINDS;

const MOST_CLIPS = 500;
const MOST_BLOCKS = 50;
const MOST_SECONDS = 900;
const MOST_CLIP_BYTES = 8 * 1024 * 1024;
/** The browser reads the file whole, and can't hold much more than this. */
export const MAX_PACK_MB = 400;
/** The Radio page sends a programme in pieces of about this size, in characters. */
export const PIECE_SIZE = 12 * 1024 * 1024;
/** A piece can go over by its last clip. */
export const MAX_PIECE_BYTES = PIECE_SIZE + 2 * MOST_CLIP_BYTES;

export class RadioPackError extends Error {}

export interface PackClip {
  kind: ClipKind;
  title: string;
  seconds: number;
  license: string | null;
  credit: string | null;
  style: string | null;
  block: string | null;
  until: Date | null;
  audio: Buffer;
}

export interface RadioPack {
  station: string;
  zone: string;
  blocks: RadioBlock[];
  clips: PackClip[];
}

const line = (value: unknown, longest: number): string | null => {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/gu, " ").trim();
  return text && text.length <= longest ? text : null;
};

/** An ID3 tag, or the first frame of an mp3. */
const isMp3 = (audio: Buffer): boolean =>
  audio.length > 128 &&
  (audio.subarray(0, 3).toString("latin1") === "ID3" ||
    (audio[0] === 0xff && (audio[1]! & 0xe6) === 0xe2));

function readClip(value: unknown, at: number, blocks: readonly RadioBlock[]): PackClip {
  const clip = (value ?? {}) as Record<string, unknown>;
  const title = line(clip.title, 200);
  const refuse = (why: string) =>
    new RadioPackError(`${title ? `"${title}"` : `Clip ${at + 1}`} ${why} Nothing was changed.`);
  if (!title) throw refuse("has no title.");
  if (typeof clip.kind !== "string" || !Object.hasOwn(CLIP_KINDS, clip.kind)) {
    throw refuse("is of a kind the game does not play.");
  }
  const kind = clip.kind as ClipKind;
  const license = line(clip.license, 200);
  const credit = line(clip.credit, 500);
  if (kind === "song" && !(license && credit)) {
    throw refuse(
      "is a song with no license or no credit. Only music that is free to use online can play here.",
    );
  }
  const style = kind === "song" ? line(clip.style, 60) : null;
  const block = kind === "opening" ? line(clip.block, 60) : null;
  if (kind === "opening" && !blocks.some(({ name }) => name === block)) {
    throw refuse("opens a block that is not in the program.");
  }
  const { seconds } = clip;
  if (typeof seconds !== "number" || !(seconds > 0 && seconds <= MOST_SECONDS)) {
    throw refuse("has no length, or is longer than 15 minutes.");
  }
  const until = clip.until == null ? null : new Date(String(clip.until));
  if (until && Number.isNaN(until.getTime())) throw refuse("has an end date that can't be read.");
  const audio = Buffer.from(typeof clip.mp3 === "string" ? clip.mp3 : "", "base64");
  if (!isMp3(audio)) throw refuse("is not an mp3.");
  if (audio.length > MOST_CLIP_BYTES) throw refuse("is too big.");
  return { kind, title, seconds, license, credit, style, block, until, audio };
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const HOUR = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

function readBlock(value: unknown, at: number): RadioBlock {
  const block = (value ?? {}) as Record<string, unknown>;
  const name = line(block.name, 60);
  const refuse = (why: string) =>
    new RadioPackError(
      `The block ${name ? `"${name}"` : `number ${at + 1}`} ${why} Nothing was changed.`,
    );
  if (!name) throw refuse("has no name.");
  const { from, to } = block;
  if (typeof from !== "string" || typeof to !== "string" || !HOUR.test(from) || !HOUR.test(to)) {
    throw refuse("has hours that can't be read.");
  }
  const said = block.days ?? DAYS;
  const days = Array.isArray(said)
    ? [...new Set(said.map((day) => DAYS.indexOf(String(day))))]
    : [];
  if (days.length === 0 || days.includes(-1)) throw refuse("has days that can't be read.");
  const styles = Array.isArray(block.styles) ? block.styles.map((style) => line(style, 60)) : [];
  if (styles.length === 0 || styles.length > 50 || styles.includes(null)) {
    throw refuse("does not say what music it plays.");
  }
  return { name, days: days.sort(), from, to, styles: styles as string[] };
}

function readBlocks({ zone, blocks }: Record<string, unknown>): {
  zone: string;
  blocks: RadioBlock[];
} {
  if (blocks == null) return { zone: "UTC", blocks: [] };
  if (!Array.isArray(blocks) || blocks.length > MOST_BLOCKS) {
    throw new RadioPackError(`That program has more than ${MOST_BLOCKS} blocks.`);
  }
  const read = blocks.map(readBlock);
  const twice = read.find(({ name }, at) => read.findIndex((one) => one.name === name) !== at);
  if (twice)
    throw new RadioPackError(`Two blocks are called "${twice.name}". Nothing was changed.`);
  try {
    if (typeof zone !== "string") throw new RangeError();
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return { zone, blocks: read };
  } catch {
    throw new RadioPackError("That program does not say which time zone its hours are in.");
  }
}

export function readPack(value: unknown): RadioPack {
  const pack = (value ?? {}) as Record<string, unknown>;
  if (pack.format !== PACK_FORMAT) {
    throw new RadioPackError("That is not a radio program. Pick the file the station made.");
  }
  const station = line(pack.station, 100);
  if (!station || !Array.isArray(pack.clips) || pack.clips.length === 0) {
    throw new RadioPackError("That program is empty.");
  }
  if (pack.clips.length > MOST_CLIPS) {
    throw new RadioPackError(`That program has more than ${MOST_CLIPS} clips.`);
  }
  const { zone, blocks } = readBlocks(pack);
  const clips = pack.clips.map((clip, at) => readClip(clip, at, blocks));
  return { station, zone, blocks, clips };
}

/** One piece of a programme: which load it belongs to and how far that load is. */
export interface PackPiece {
  load: string;
  /** How many clips of this load were sent before these. */
  sent: number;
  /** How many clips the whole programme has. */
  total: number;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export function readPiece(value: unknown, clips: number): PackPiece {
  const { load, sent, total } = (value ?? {}) as Record<string, unknown>;
  const isCount = (count: unknown): count is number =>
    Number.isInteger(count) && Number(count) >= 0;
  if (typeof load !== "string" || !UUID.test(load) || !isCount(sent) || !isCount(total)) {
    throw new RadioPackError("That program could not be read. Reload this page and try again.");
  }
  if (total > MOST_CLIPS) {
    throw new RadioPackError(`That program has more than ${MOST_CLIPS} clips.`);
  }
  if (sent + clips > total) {
    throw new RadioPackError("That program could not be read. Reload this page and try again.");
  }
  return { load, sent, total };
}

/**
 * A programme comes in pieces, because it is bigger than one request may be. The clips wait
 * until the last piece is in, and then they take the place of what was there before.
 */
export async function loadPack(
  db: Db,
  { station, zone, blocks, clips }: RadioPack,
  { load, sent, total }: PackPiece,
): Promise<void> {
  const { waitingFor } = schema.radioClips;
  const isOurs = eq(waitingFor, load);
  await db.transaction(async (tx) => {
    // Two people loading one at the same moment take turns.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('radio load'))`);
    if (sent === 0) await tx.delete(schema.radioClips).where(isNotNull(waitingFor));
    if ((await tx.$count(schema.radioClips, isOurs)) !== sent) {
      throw new RadioPackError(
        "Somebody else loaded a program at the same time. Look at what is here now, then try again.",
      );
    }
    // One by one: together they can be bigger than one message to the database may be.
    for (const clip of clips) {
      await tx.insert(schema.radioClips).values({ ...clip, waitingFor: load });
    }
    if (sent + clips.length < total) return;
    await tx
      .insert(schema.radioStation)
      .values({ id: 1, name: station, zone, blocks })
      .onConflictDoUpdate({
        target: schema.radioStation.id,
        set: { name: station, zone, blocks, updatedAt: new Date() },
      });
    await tx.delete(schema.radioClips).where(or(isNull(waitingFor), ne(waitingFor, load)));
    await tx.update(schema.radioClips).set({ waitingFor: null }).where(isOurs);
  });
}

export async function setOnAir(db: Db, onAir: boolean): Promise<void> {
  await db.update(schema.radioStation).set({ onAir, updatedAt: new Date() });
}

/** How bad the reception is, on the staff page. */
export const STATIC = { clear: "Clear", some: "Some static", heavy: "Heavy static" } as const;
export type Static = keyof typeof STATIC;

export async function setStatic(db: Db, amount: Static): Promise<void> {
  await db.update(schema.radioStation).set({ static: amount, updatedAt: new Date() });
}

export async function removeClip(db: Db, id: string): Promise<boolean> {
  const removed = await db
    .delete(schema.radioClips)
    .where(eq(schema.radioClips.id, id))
    .returning({ id: schema.radioClips.id });
  return removed.length > 0;
}

export async function clipAudio(db: Db, id: string): Promise<Buffer | null> {
  const [clip] = await db
    .select({ audio: schema.radioClips.audio })
    .from(schema.radioClips)
    .where(eq(schema.radioClips.id, id));
  return clip?.audio ?? null;
}

/** Everything but the sound itself. */
const { id, kind, title, seconds, license, credit, style, block, until } = schema.radioClips;
const CLIP = { id, kind, title, seconds, license, credit, style, block, until };

export type Clip = Omit<PackClip, "audio"> & { id: string };

export async function loadProgramme(
  db: Db,
): Promise<(typeof schema.radioStation.$inferSelect & { clips: Clip[] }) | null> {
  const [[station], clips] = await Promise.all([
    db.select().from(schema.radioStation),
    db
      .select(CLIP)
      .from(schema.radioClips)
      .where(isNull(schema.radioClips.waitingFor))
      .orderBy(asc(kind), asc(title), asc(id)),
  ]);
  return station ? { ...station, clips } : null;
}
