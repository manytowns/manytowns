/** For small pages the room script opens over the game, hidden: they show and size themselves. */
import { wa } from "./rp-screen.ts";

export interface FrameSize {
  width: string;
  height: string;
}

interface Frame {
  url: string;
  visible: boolean;
  size: FrameSize;
}

/** Sets this page's own frame to a size, or hides it with null. */
export function ownFrame(): (size: FrameSize | null) => Promise<void> {
  // The game gives the page no handle on its own frame, so find it by address.
  let frame: Promise<Frame | undefined> | undefined;
  let fitted = "";
  return async (size) => {
    frame ??= wa()
      ?.onInit?.()
      .then(() => wa()!.ui.website.getAll())
      .then((all: Frame[]) => all.find(({ url }) => url === location.href));
    const own = await frame;
    if (!own) return;
    const next = size ? `${size.width} ${size.height}` : "";
    if (next === fitted) return;
    fitted = next;
    if (size) {
      // One at a time: older games make the width the height of a whole size.
      own.size.width = size.width;
      own.size.height = size.height;
    }
    own.visible = size !== null;
  };
}

/** The time it takes in the books, and here when that is less. */
export const wait = (minutes: number, pace: number, word = "min"): string =>
  pace > 1
    ? `${minutes} ${word} (${Math.round((minutes * 60) / pace)} s here)`
    : `${minutes} ${word}`;

/** `m:ss`. */
export function countdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
