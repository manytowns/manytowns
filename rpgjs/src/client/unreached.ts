/**
 * Our own pages say hello to the game as they open. One that didn't is a white box, because the
 * connection was gone just then. It is fetched again once there is an answer.
 */
const HELLO_MS = 500;
const WAITS_MS = [2000, 3000, 5000, 8000];

/** `show` is told when the page can't be had, and again right before it is tried once more. */
export function untilReached(
  frame: HTMLIFrameElement,
  show: (isOut: boolean, again?: () => void) => void,
): void {
  let isHeard = false;
  let isTrying = false;
  /** One that answers and says nothing is left alone after a second try: it may be meant so. */
  let isTriedAgain = false;

  const hear = ({ source, data }: MessageEvent) => {
    if (frame.contentWindow && source === frame.contentWindow && data?.manytowns === true)
      isHeard = true;
  };
  addEventListener("message", hear);
  const isGone = () => {
    if (frame.isConnected) return false;
    removeEventListener("message", hear);
    return true;
  };
  const answers = () =>
    fetch(frame.src, { method: "HEAD", mode: "no-cors", cache: "no-store" }).then(
      () => true,
      () => false,
    );

  async function tryAgain(): Promise<void> {
    let isOut = false;
    for (let go = 0; !(await answers()); go++) {
      if (isGone()) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, WAITS_MS[go] ?? WAITS_MS.at(-1));
      addEventListener("online", () => resolve(), { once: true });
      show((isOut = true), resolve);
      await promise;
      clearTimeout(timer);
      if (isGone()) return;
    }
    if (isGone() || isHeard) return;
    if (!isOut && isTriedAgain) return;
    isTriedAgain = !isOut;
    if (isOut) show(false);
    // Not by `src`, which would add a step for the browser's Back to go over.
    frame.contentWindow?.location.replace(frame.src);
  }
  frame.addEventListener("load", async () => {
    await new Promise((go) => setTimeout(go, HELLO_MS));
    if (isHeard || isTrying || isGone()) return;
    isTrying = true;
    await tryAgain();
    isTrying = false;
  });
}
