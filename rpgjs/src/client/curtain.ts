/** The dark between two rooms. It lies over the map, and under the buttons and pages around it. */

/** As long as it takes to close (style.css). A timer, for a tab behind another never gets there. */
const CLOSES_MS = 200;
/** How long a room may take to be drawn before it is shown as it is. */
const DRAWN_WITHIN_MS = 1500;

const wait = (ms: number) => new Promise<void>((go) => setTimeout(go, ms));

/** Resolves once `isDrawn` has held for two pictures in a row, or has taken too long. */
export async function whenDrawn(isDrawn: () => boolean): Promise<void> {
  let isLate = false;
  const looks = async () => {
    for (let seen = 0; seen < 2 && !isLate; seen = isDrawn() ? seen + 1 : 0)
      await new Promise(requestAnimationFrame);
  };
  await Promise.race([looks(), wait(DRAWN_WITHIN_MS)]);
  isLate = true;
}

export function roomCurtain(node: HTMLElement) {
  let times = 0;
  return {
    /** Resolves once nothing of the map can be seen. */
    close(): Promise<void> {
      times++;
      node.classList.add("closed");
      return wait(CLOSES_MS);
    },
    /** Once `ready`, unless it closed again before that. */
    async open(ready?: Promise<void>): Promise<void> {
      const mine = times;
      await ready;
      if (mine === times) node.classList.remove("closed");
    },
  };
}
