import { deviceLists } from "./devices";
import {
  interactionPreference,
  onInteractionLayoutChange,
  setInteractionPreference,
  worldInteractionLayout,
} from "./interaction";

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
  const interaction = $<HTMLSelectElement>("interaction-layout");
  const showInteraction = () => {
    interaction.value = interactionPreference();
    interaction.options[0]!.textContent = `World default: ${worldInteractionLayout() === "thumb" ? "Thumb" : "Bottom"}`;
  };
  interaction.onchange = () => setInteractionPreference(interaction.value);
  onInteractionLayoutChange(showInteraction);
  showInteraction();
}

/** Somebody from another world has no account here, only a way back. */
export function forGuest(): void {
  $("characters-open").hidden = true;
  wayHome($<HTMLAnchorElement>("log-out"));
}
/** Somebody without an account has one character and no property, and can only start over. */
export function forVisitor(): void {
  document.body.classList.add("visiting");
  $("characters-open").hidden = true;
  startOver($<HTMLAnchorElement>("log-out"));
}
export function startOver(link: HTMLAnchorElement): void {
  link.href = "/try";
  link.textContent = "Start as somebody new";
}
export function wayHome(link: HTMLAnchorElement): void {
  link.href = "/log-out";
  link.textContent = "Go back to your own world";
}

/**
 * Nobody can be heard or seen in this world, so what turns a microphone or camera on is gone
 * (style.css), and so is what changes or blocks a voice.
 */
export function withoutVoice(): void {
  document.body.classList.add("voiceless");
}
export const hasVoice = (): boolean => !document.body.classList.contains("voiceless");
/** The button of every room's script that says how loud a player speaks (chat-panel-script.ts). */
export const LOUDNESS_BUTTON = "manytowns-voice";

/** The song the player hears, with thanks to whoever made it. */
export function showSong(thanks: string | undefined): void {
  $("song").hidden = !thanks;
  $("song").textContent = thanks ? `Playing now: ${thanks}` : "";
}
