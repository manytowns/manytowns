import { crc32, inflateRawSync } from "node:zlib";

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_ARCHIVE = 0x06054b50;
const STORED = 0;
const DEFLATED = 8;
/** The end mark, and the longest comment that may follow it. */
const END_BYTES = 22;
const LONGEST_COMMENT = 0xffff;

/** The most that map storage takes in one upload. */
export const MOST_UPLOAD_BYTES = 512 * 1024 * 1024;

/** The most that it unpacks from one. */
export const MOST_UNPACKED_BYTES = 1024 * 1024 * 1024;

export class BadZip extends Error {}

/**
 * Every file in a zip, folders aside. Refuses whatever it can't read whole: a map with half its
 * pictures is worse than no map. With `wanted`, only the files it says yes to.
 */
export function unzipFiles(
  zip: Buffer,
  mostBytes: number,
  wanted: (name: string) => boolean = () => true,
): Map<string, Buffer> {
  let end = zip.length - END_BYTES;
  const furthest = Math.max(0, end - LONGEST_COMMENT);
  while (end >= furthest && zip.readUInt32LE(end) !== END_OF_ARCHIVE) end -= 1;
  if (end < furthest || end < 0) throw new BadZip("That is not a zip file.");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  // The large format marks both with their highest number. No map of ours comes near it.
  if (count === 0xffff || at === 0xffffffff) throw new BadZip("That zip is too large.");

  const files = new Map<string, Buffer>();
  let left = mostBytes;
  try {
    for (let i = 0; i < count; i += 1) {
      if (zip.readUInt32LE(at) !== CENTRAL_HEADER) throw new BadZip("That zip is damaged.");
      const flags = zip.readUInt16LE(at + 8);
      const method = zip.readUInt16LE(at + 10);
      const sum = zip.readUInt32LE(at + 16);
      const packed = zip.readUInt32LE(at + 20);
      const size = zip.readUInt32LE(at + 24);
      const nameLength = zip.readUInt16LE(at + 28);
      const start = zip.readUInt32LE(at + 42);
      const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
      at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
      if (name.endsWith("/") || !wanted(name)) continue;
      if (flags & 1) throw new BadZip(`${name} is locked with a password.`);
      if (files.has(name)) throw new BadZip(`${name} is in that zip twice.`);
      left -= size;
      if (left < 0) throw new BadZip("The files in that zip are too large.");
      if (zip.readUInt32LE(start) !== LOCAL_HEADER) throw new BadZip("That zip is damaged.");
      const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
      const bytes = zip.subarray(from, from + packed);
      if (method !== STORED && method !== DEFLATED)
        throw new BadZip(`${name} is packed in a way this can't read.`);
      const file =
        method === STORED ? bytes : inflateRawSync(bytes, { maxOutputLength: Math.max(size, 1) });
      if (file.length !== size || crc32(file) !== sum) throw new BadZip(`${name} is damaged.`);
      files.set(name, file);
    }
  } catch (error) {
    if (error instanceof BadZip) throw error;
    throw new BadZip("That zip is damaged.", { cause: error });
  }
  return files;
}
