import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";

/** What is being put in place, on the same disk so that it can be moved in one go. */
const STAGING = ".staging";
/** The map storage before this one kept a list of its rooms here. A folder from then still has it. */
const OLD_LIST = "__cache.json";

/**
 * A path inside the store, or null. Letters, digits, dots, dashes and underscores: every name we
 * make is like that, and nothing else can be confused with another file. The artists' credits keep
 * the folder names they came with, so a name may hold a space or an ampersand in its middle.
 */
export function storePath(value: string): string | null {
  const parts = value.split("/");
  const isFine =
    value.length <= 1024 &&
    parts.every((part) => /^[\w-](?:[\w.& -]{0,253}[\w.-])?$/u.test(part) && part !== OLD_LIST);
  return isFine ? value : null;
}

/** The map files on disk. One program owns the folder. */
export class MapFiles {
  constructor(private readonly root: string) {}

  /**
   * Finish what a crash left between two moves: the new folder is whole by then, so it goes in.
   * Anything not that far is thrown away.
   */
  async open(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const staging = join(this.root, STAGING);
    for (const name of await readdir(staging).catch(() => [])) {
      const job = join(staging, name);
      const target = await readFile(join(job, "target"), "utf8").catch(() => null);
      const isHalfway = existsSync(join(job, "old")) && existsSync(join(job, "new"));
      if (target && isHalfway && !existsSync(join(this.root, target)))
        await rename(join(job, "new"), join(this.root, target));
      await rm(job, { recursive: true, force: true });
    }
  }

  at(path: string): string {
    return join(this.root, path);
  }

  async read(path: string): Promise<Buffer | null> {
    try {
      return await readFile(this.at(path));
    } catch (error) {
      if (["ENOENT", "EISDIR", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
        return null;
      throw error;
    }
  }

  /** Every file under a folder, as paths from the store's root, in one order everywhere. */
  async list(folder: string): Promise<string[]> {
    const found: string[] = [];
    const look = async (inside: string): Promise<void> => {
      const entries = await readdir(this.at(inside), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const path = posix.join(inside, entry.name);
        if (entry.name === STAGING || entry.name === OLD_LIST) continue;
        if (entry.isDirectory()) await look(path);
        else if (entry.isFile()) found.push(path);
      }
    };
    await look(folder);
    return found.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  }

  async isFile(path: string): Promise<boolean> {
    return stat(this.at(path)).then(
      (found) => found.isFile(),
      () => false,
    );
  }

  /** The whole file or the old one, never a part, also if the power goes. */
  async write(path: string, bytes: Uint8Array): Promise<void> {
    const job = await this.stage();
    try {
      await writeToDisk(join(job, "file"), bytes);
      await mkdir(dirname(this.at(path)), { recursive: true });
      await rename(join(job, "file"), this.at(path));
    } finally {
      await rm(job, { recursive: true, force: true });
    }
  }

  /** Put these files in a folder's place, with nothing left of what it held. */
  async replaceFolder(folder: string, files: ReadonlyMap<string, Uint8Array>): Promise<void> {
    const job = await this.stage();
    try {
      const folders = new Set([...files.keys()].map((path) => dirname(join(job, "new", path))));
      for (const inside of folders) await mkdir(inside, { recursive: true });
      await writeAllToDisk([...files].map(([path, bytes]) => [join(job, "new", path), bytes]));
      await writeToDisk(join(job, "target"), Buffer.from(folder));
      const target = this.at(folder);
      await mkdir(dirname(target), { recursive: true });
      const hadOne = existsSync(target);
      if (hadOne) await rename(target, join(job, "old"));
      try {
        await rename(join(job, "new"), target);
      } catch (error) {
        if (hadOne) await rename(join(job, "old"), target);
        throw error;
      }
    } finally {
      // Only a stopped program leaves this behind, and `open` sorts that out.
      await rm(job, { recursive: true, force: true });
    }
  }

  async removeFolder(folder: string): Promise<void> {
    if (!existsSync(this.at(folder))) return;
    const job = await this.stage();
    try {
      await rename(this.at(folder), join(job, "old"));
    } finally {
      await rm(job, { recursive: true, force: true });
    }
  }

  private async stage(): Promise<string> {
    const job = this.at(posix.join(STAGING, randomUUID()));
    await mkdir(job, { recursive: true });
    return job;
  }
}

/** A disk is waited for once for many files, instead of once for each. */
const WRITES_AT_ONCE = 32;

/** Stops at the first that fails, once those under way are done, so that nothing is written later. */
async function writeAllToDisk(files: readonly (readonly [string, Uint8Array])[]): Promise<void> {
  const left = files.values();
  let failed = false;
  const writer = async () => {
    for (const [file, bytes] of left) {
      if (failed) return;
      await writeToDisk(file, bytes).catch((error: unknown) => {
        failed = true;
        throw error;
      });
    }
  };
  const done = await Promise.allSettled(Array.from({ length: WRITES_AT_ONCE }, writer));
  const broken = done.find((one) => one.status === "rejected");
  if (broken) throw broken.reason;
}

async function writeToDisk(file: string, bytes: Uint8Array): Promise<void> {
  await writeFile(file, bytes);
  const handle = await open(file, "r+");
  await handle.sync().finally(() => handle.close());
}
