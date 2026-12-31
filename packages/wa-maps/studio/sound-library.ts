import type { PlanRect } from "../src/plan/map-plan.ts";
import type { PlanSound, SoundRecording } from "../src/plan/sounds.ts";

/** Only the media surface preview needs, also usable in the Node test runner. */
interface PreviewAudio {
  volume: number;
  src: string;
  loop: boolean;
  currentTime: number;
  duration: number;
  addEventListener(type: string, listener: () => void): void;
  play(): Promise<void>;
  pause(): void;
  removeAttribute(name: string): void;
  load(): void;
}

/** The recording's intended level, with the room's trim applied once. */
export const previewGain = (recording: SoundRecording, trim: number): number =>
  Math.min(1, Math.max(0, recording.volume * trim));

/** A click places a point; dragging places a rectangle in the same tile coordinates as fields. */
export function placeLibrarySound(source: PlanSound, rect: PlanRect): PlanSound {
  const { x: _x, y: _y, w: _w, h: _h, ...rest } = source;
  return {
    ...rest,
    placement: rect.w === 1 && rect.h === 1 ? "point" : "area",
    x: rect.x,
    y: rect.y,
    ...(rect.w === 1 && rect.h === 1 ? {} : { w: rect.w, h: rect.h }),
    nearRadius: source.nearRadius ?? 1,
    farRadius: source.farRadius ?? 12,
  };
}

/** One bounded preview at a time. No loudness normalization is applied. */
export function soundPreview(
  makeAudio: () => PreviewAudio = () => {
    const Audio = (globalThis as unknown as { Audio: new () => PreviewAudio }).Audio;
    return new Audio();
  },
) {
  let playing: PreviewAudio | undefined;
  let generation = 0;
  function stop(): void {
    generation++;
    if (!playing) return;
    playing.pause();
    playing.removeAttribute("src");
    playing.load();
    playing = undefined;
  }
  async function play(
    recording: SoundRecording,
    trim: number,
    loop: boolean,
    failed: () => void = () => {},
  ): Promise<void> {
    stop();
    const own = generation;
    const audio = makeAudio();
    playing = audio;
    audio.volume = previewGain(recording, trim);
    audio.src = recording.url;
    const begin = loop ? (recording.loopStart ?? 0) : 0;
    audio.loop = loop && begin === 0 && recording.loopEnd === undefined;
    audio.addEventListener("loadedmetadata", () => {
      if (own !== generation) return;
      const end = loop ? (recording.loopEnd ?? audio.duration) : audio.duration;
      if (begin >= audio.duration || end > audio.duration + 0.1 || end <= begin) {
        stop();
        failed();
        return;
      }
      audio.currentTime = begin;
    });
    audio.addEventListener("error", () => {
      if (own !== generation) return;
      stop();
      failed();
    });
    if (loop && !audio.loop) {
      audio.addEventListener("timeupdate", () => {
        if (own === generation && audio.currentTime >= (recording.loopEnd ?? audio.duration)) {
          audio.currentTime = begin;
        }
      });
      audio.addEventListener("ended", () => {
        if (own !== generation) return;
        audio.currentTime = begin;
        void audio.play().catch(() => {
          if (own !== generation) return;
          stop();
          failed();
        });
      });
    }
    try {
      await audio.play();
    } catch (error) {
      if (own !== generation) return;
      stop();
      throw error;
    }
  }
  return { play, stop };
}
