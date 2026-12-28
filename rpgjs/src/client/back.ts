/**
 * The browser's own Back, which on a phone is a button or a swipe: it closes what lies over the map
 * before it goes anywhere. While something is open the page has one more step in its history, to
 * take back.
 */
export interface Layer {
  /** What shows that it opens or shuts, by `hidden`, `open` or a class. */
  watched: HTMLElement;
  isOpen(): boolean;
  close(): void;
}

/** The step is behind us within this, or something else took it. */
const STEPS_BACK_MS = 1000;

/** `layers` has the topmost first. `leave` is what Back does with nothing open. */
export function backButton(layers: Layer[], leave: () => void) {
  /** We stand on the step of ours. After a reload that step is still there. */
  let isOnStep = history.state?.isOver === true;
  /** We go back by ourselves, and aren't there yet. */
  let going: number | undefined;
  let next: string | undefined;

  function look(): void {
    if (going !== undefined) return;
    const isOver = layers.some((layer) => layer.isOpen());
    if (isOver === isOnStep) return;
    if (isOver) {
      history.pushState({ isOver: true }, "");
      isOnStep = true;
      return;
    }
    isOnStep = false;
    going = window.setTimeout(there, STEPS_BACK_MS);
    history.back();
  }
  function there(): void {
    clearTimeout(going);
    going = undefined;
    // A page in a frame can have taken steps of its own, and the browser goes back over those first.
    isOnStep = history.state?.isOver === true;
    if (next !== undefined) {
      if (isOnStep) history.replaceState(null, "", next);
      else history.pushState(null, "", next);
      isOnStep = false;
    }
    next = undefined;
    look();
  }
  addEventListener("popstate", () => {
    if (going !== undefined) return there();
    if (!isOnStep) return leave();
    isOnStep = false;
    layers.find((layer) => layer.isOpen())?.close();
    look();
  });
  // Once for all that changes together, as when one page makes way for another.
  const watcher = new MutationObserver(look);
  for (const { watched } of layers) {
    watcher.observe(watched, { attributes: true, attributeFilter: ["hidden", "open", "class"] });
  }
  addEventListener("resize", look);
  look();

  return {
    /** They are in another room now, at this address. */
    moved(url: string): void {
      if (going !== undefined) next = url;
      else if (isOnStep) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
      isOnStep = false;
    },
  };
}
