/** Which microphone, camera and speaker to use, picked under Settings and kept in this browser. */
import { sound } from "./sound";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const MICROPHONE = "manytownsMicrophone";
const CAMERA = "manytownsCamera";
const SPEAKER = "manytownsSpeaker";
const picked = (key: string) => localStorage.getItem(key) ?? "";

/** What to ask the browser for. Unplugged since, another one takes its place. */
const asked = (key: string): MediaTrackConstraints =>
  picked(key) ? { deviceId: { ideal: picked(key) } } : {};
export const microphoneAsked = () => asked(MICROPHONE);
export const cameraAsked = () => asked(CAMERA);

/** Not every browser lets a page pick, Safari among them. */
const speaker = sound as AudioContext & { setSinkId?(id: string): Promise<void> };
const useSpeaker = () =>
  speaker.setSinkId?.(picked(SPEAKER)).catch(() => {
    // Unplugged, or no longer allowed.
    localStorage.removeItem(SPEAKER);
    return speaker.setSinkId!("");
  });

export function deviceLists(
  microphoneChanged: () => void,
  cameraChanged: () => void,
): { look(): Promise<void> } {
  const lists = [
    { id: "microphone", key: MICROPHONE, kind: "audioinput", changed: microphoneChanged },
    { id: "camera", key: CAMERA, kind: "videoinput", changed: cameraChanged },
    { id: "speaker", key: SPEAKER, kind: "audiooutput", changed: useSpeaker },
  ] as const;
  for (const { id, key, changed } of lists) {
    const list = $<HTMLSelectElement>(id);
    list.onchange = () => {
      localStorage.setItem(key, list.value);
      void changed();
    };
  }
  if (picked(SPEAKER)) void useSpeaker();

  async function look(): Promise<void> {
    const all = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
    // Browsers keep the names back until the player has allowed a microphone.
    const known = all.filter(({ label, deviceId }) => label && deviceId !== "default");
    for (const { id, key, kind } of lists) {
      const list = $<HTMLSelectElement>(id);
      const mine = known.filter((one) => one.kind === kind);
      list.replaceChildren(
        new Option("What your browser uses", ""),
        ...mine.map(({ label, deviceId }) => new Option(label, deviceId)),
      );
      list.value = picked(key);
      if (list.selectedIndex < 0) list.value = "";
      list.parentElement!.hidden = !mine.length || (kind === "audiooutput" && !speaker.setSinkId);
    }
    $("devices-note").hidden = known.length > 0;
  }
  navigator.mediaDevices?.addEventListener("devicechange", () => void look());
  return { look };
}
