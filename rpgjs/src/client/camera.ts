import { cameraAsked } from "./devices";
import { VOICE_LOST } from "./people";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** It is shown no larger than a stamp, to everybody near at once. */
const SMALL = { width: { ideal: 320 }, height: { ideal: 180 }, frameRate: { max: 15 } };

/**
 * The player's own camera. It starts under Settings and is off until then, also after a reload.
 * While it is on they see themselves over their figure, with a button among the others to stop.
 */
export function cameraSwitch(
  film: (video: MediaStreamTrack | undefined) => Promise<void>,
  tell: (title: string, text: string) => void,
  isLost: () => boolean,
) {
  const box = $<HTMLInputElement>("camera-on");
  const stop = $<HTMLButtonElement>("camera-stop");
  let video: MediaStreamTrack | undefined;

  async function turn(on: boolean): Promise<void> {
    video?.stop();
    video = undefined;
    if (on) {
      const asked = { video: { ...SMALL, ...cameraAsked() } };
      video = (await navigator.mediaDevices.getUserMedia(asked)).getVideoTracks()[0]!;
      // Unplugged.
      video.onended = () => void turn(false);
    }
    box.checked = on;
    stop.hidden = !on;
    await film(video);
  }
  async function tryTo(on: boolean): Promise<void> {
    box.disabled = true;
    try {
      await turn(on);
    } catch {
      await turn(false);
      tell(
        "We can't use your camera",
        "Allow it for this site in your browser, then try again. You can play without it.",
      );
    }
    box.disabled = false;
  }
  box.onchange = () => {
    if (!box.checked || !isLost()) return void tryTo(box.checked);
    box.checked = false;
    tell(VOICE_LOST.title, VOICE_LOST.text);
  };
  stop.onclick = () => void tryTo(false);
  /** They picked another one under Settings. */
  return { again: () => void (video && tryTo(true)) };
}
