import { look } from "./look";
import { camerasShown } from "./screen";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const SIZE = { width: 340, height: 260 };
const EVERY_MS = 500;
/** Its page is another one, so the colors of the game go in by value. */
const styleSheet = () => `
  :root { color-scheme: dark; font: 14px/1.4 ${look("font-body")}; }
  * { box-sizing: border-box; margin: 0; }
  body { height: 100vh; display: flex; flex-direction: column; gap: 6px; padding: 6px;
    background: ${look("ground")}; color: ${look("ink")}; }
  main { flex: 1; min-height: 0; overflow-y: auto; display: grid; gap: 6px; align-content: center;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }
  figure { position: relative; min-width: 0; border: 2px solid ${look("edge")}; border-radius: 6px;
    overflow: hidden; aspect-ratio: 16 / 9; }
  figure.talking { border-color: ${look("accent")}; }
  video { display: block; width: 100%; height: 100%; object-fit: cover; }
  .mine video { scale: -1 1; }
  figcaption { position: absolute; left: 4px; bottom: 4px; max-width: calc(100% - 8px);
    padding: 0 6px; border-radius: 4px; background: color-mix(in srgb, ${look("label")} 80%, transparent);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  p { text-align: center; }
  button { min-height: 44px; border: 1px solid ${look("edge")}; border-radius: 6px; font: inherit;
    background: ${look("panel")}; color: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: ${look("picked")}; color: ${look("on-picked")}; }
  button:focus-visible { outline: 3px solid ${look("ink")}; outline-offset: -4px; }
`;

interface FloatingWindows {
  requestWindow(size: { width: number; height: number }): Promise<Window>;
}
interface Tile {
  box: HTMLElement;
  video: HTMLVideoElement;
  name: HTMLElement;
}

/**
 * The cameras over the figures again, in a small window that stays on top while the player looks at
 * something else, with their microphone's button. It opens from the bar once somebody near has a
 * camera on, or by itself where the browser does that for a page in a call, and goes when they come
 * back to the game. Firefox, Safari and phones may have no such windows: no button there.
 */
export function floatingCameras(): void {
  const maker = (window as { documentPictureInPicture?: FloatingWindows }).documentPictureInPicture;
  if (!maker) return;
  const opener = $<HTMLButtonElement>("cameras-float");
  const microphone = $<HTMLButtonElement>("mic");
  let small: Window | undefined;
  let isOpening = false;
  let draw = () => {};

  const close = () => small?.close();
  async function open(): Promise<void> {
    if (small || isOpening) return;
    isOpening = true;
    try {
      const made = await maker!.requestWindow(SIZE);
      fill(made);
      small = made;
      made.addEventListener("pagehide", () => {
        small = undefined;
        draw = () => {};
        look();
      });
      look();
    } catch {
      // Not from a press, or the player doesn't allow it: the game goes on without.
    } finally {
      isOpening = false;
    }
  }

  function fill({ document: page }: Window): void {
    page.title = "Cameras near you";
    page.documentElement.lang = "en";
    const style = page.createElement("style");
    style.textContent = styleSheet();
    page.head.append(style);
    const [list, none, speak] = [
      page.createElement("main"),
      page.createElement("p"),
      page.createElement("button"),
    ];
    none.textContent = "Nobody near you has a camera on.";
    speak.onclick = () => microphone.click();
    page.body.append(list, speak);

    const tiles = new Map<string, Tile>();
    const tileOf = (id: string): Tile => {
      const known = tiles.get(id);
      if (known) return known;
      const [box, video, name] = [
        page.createElement("figure"),
        page.createElement("video"),
        page.createElement("figcaption"),
      ];
      Object.assign(video, { muted: true, playsInline: true, autoplay: true });
      box.append(video, name);
      const tile = { box, video, name };
      tiles.set(id, tile);
      return tile;
    };
    draw = () => {
      const shown = camerasShown().sort((a, b) => Number(a.isMine) - Number(b.isMine));
      for (const [id, { box }] of tiles) {
        if (shown.some((one) => one.id === id)) continue;
        box.remove();
        tiles.delete(id);
      }
      for (const { id, name: called, film, isMine, isTalking } of shown) {
        const { box, video, name } = tileOf(id);
        if (video.srcObject !== film) video.srcObject = film;
        name.textContent = isMine ? "You" : called;
        box.classList.toggle("mine", isMine);
        box.classList.toggle("talking", isTalking);
        if (!box.isConnected) list.append(box);
      }
      if (shown.length > 0) none.remove();
      else if (!none.isConnected) list.append(none);
      speak.setAttribute("aria-pressed", microphone.getAttribute("aria-pressed") ?? "false");
      speak.textContent = microphone.title;
      speak.disabled = microphone.disabled;
    };
  }

  let mayOpenItself = false;
  function look(): void {
    const isAnybody = camerasShown().some(({ isMine }) => !isMine);
    opener.hidden = !small && !isAnybody;
    opener.setAttribute("aria-pressed", String(!!small));
    opener.title = small
      ? "Close the small window with cameras"
      : "Keep the cameras in a small window";
    opener.setAttribute("aria-label", opener.title);
    draw();
    if (mayOpenItself === isAnybody) return;
    mayOpenItself = isAnybody;
    try {
      const name = "enterpictureinpicture" as MediaSessionAction;
      navigator.mediaSession.setActionHandler(name, isAnybody ? () => void open() : null);
    } catch {
      // This browser doesn't open it by itself.
    }
  }

  opener.onclick = () => (small ? close() : void open());
  document.addEventListener("visibilitychange", () => document.hidden || close());
  setInterval(look, EVERY_MS);
}
