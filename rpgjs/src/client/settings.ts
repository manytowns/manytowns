import { deviceLists } from "./devices";

/** What a player hears, and how much moves on their screen, is theirs to pick. Kept in the browser. */
const kept = (key: string) => {
  let isOn = localStorage.getItem(key) !== "false";
  return {
    get: () => isOn,
    set(on: boolean) {
      isOn = on;
      localStorage.setItem(key, String(on));
    },
  };
};
export const worldSounds = kept("manytownsWorldSounds");
export const radioOn = kept("manytownsRadio");
export const weatherShown = kept("manytownsWeather");

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function settingsScreen(
  microphoneChanged: () => void,
  cameraChanged: () => void,
  pagesUrl: () => string,
): void {
  const screen = $<HTMLDialogElement>("settings");
  const devices = deviceLists(microphoneChanged, cameraChanged);
  $("settings-open").onclick = () => {
    void devices.look();
    $<HTMLAnchorElement>("credits").href = `${pagesUrl()}/chat/credits`;
    screen.showModal();
  };
  $("characters-open").onclick = () => location.assign(`${pagesUrl()}/characters`);
  // A press beside it closes it, as with the other screens.
  screen.onclick = ({ target }) => {
    if (target === screen) screen.close();
  };
  // The arrow keys must not walk the figure behind it.
  screen.onkeydown = (event) => event.stopPropagation();
  for (const [id, setting] of [
    ["hear-world", worldSounds],
    ["hear-radio", radioOn],
    ["see-weather", weatherShown],
  ] as const) {
    const box = $<HTMLInputElement>(id);
    box.checked = setting.get();
    box.onchange = () => setting.set(box.checked);
  }
}

/** Somebody from another world has no account here, only a way back. */
export function forGuest(): void {
  $("characters-open").hidden = true;
  wayHome($<HTMLAnchorElement>("log-out"));
}
export function wayHome(link: HTMLAnchorElement): void {
  link.href = "/log-out";
  link.textContent = "Go back to your own world";
}

/** The song the player hears, with thanks to whoever made it. */
export function showSong(thanks: string | undefined): void {
  $("song").hidden = !thanks;
  $("song").textContent = thanks ? `Playing now: ${thanks}` : "";
}
