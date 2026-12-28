import { readFileSync, renameSync, writeFileSync } from "node:fs";

const SAVE_AFTER_MS = 500;

type Kept = Record<string, Record<string, unknown>>;

/** What rooms remember when the server stops, such as lights staff put out. One file for all of them. */
export function keepIn(file: string) {
  let kept: Kept = {};
  try {
    kept = JSON.parse(readFileSync(file, "utf8")) as Kept;
  } catch (error) {
    // The first start. A file that can't be read is not written over without a word.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let timer: NodeJS.Timeout | undefined;
  function save(): void {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    // Never half a file, whatever happens in the middle.
    writeFileSync(`${file}.new`, JSON.stringify(kept));
    renameSync(`${file}.new`, file);
  }
  return {
    of: (room: string): Readonly<Record<string, unknown>> => kept[room] ?? {},
    put(room: string, name: string, value: unknown): void {
      (kept[room] ??= {})[name] = value;
      timer ??= setTimeout(() => {
        try {
          save();
        } catch (error) {
          console.error("What the rooms remember could not be saved", error);
        }
      }, SAVE_AFTER_MS);
    },
    save,
  };
}
export type Keep = ReturnType<typeof keepIn>;
