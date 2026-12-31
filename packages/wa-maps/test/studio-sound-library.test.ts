import { describe, expect, it } from "vitest";
import { parsePlanSounds, type PlanSound, type SoundRecording } from "../src/plan/sounds.ts";
import { placeLibrarySound, previewGain, soundPreview } from "../studio/sound-library.ts";

const roomTone: SoundRecording = {
  id: "room-tone",
  label: "Room tone",
  description: "Quiet air.",
  url: "/chat/audio/room-tone.123.mp3",
  channel: "ambience",
  volume: 0.06,
  modes: ["loop"],
  credits: "CC0 recording.",
};
const source: PlanSound = {
  id: "source-1",
  recordingId: roomTone.id,
  enabled: true,
  mode: "loop",
  trim: 1,
  placement: "room",
};

class PreviewAudio extends EventTarget {
  volume = 1;
  src = "";
  loop = false;
  currentTime = 0;
  duration = 30;
  paused = false;
  unloaded = false;
  plays = 0;
  playResult = Promise.resolve();
  play() {
    this.plays++;
    return this.playResult;
  }
  pause() {
    this.paused = true;
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  load() {
    this.unloaded = true;
  }
}

describe("studio sound authoring", () => {
  it("places keyboard-sized areas and click sources through the same validated plan shape", () => {
    const area = placeLibrarySound(source, { x: 3, y: 4, w: 5, h: 2 });
    expect(area).toMatchObject({
      placement: "area",
      x: 3,
      y: 4,
      w: 5,
      h: 2,
      nearRadius: 1,
      farRadius: 12,
    });
    expect(parsePlanSounds([area], 20, 20)).toEqual([area]);
    const point = placeLibrarySound(area, { x: 8, y: 9, w: 1, h: 1 });
    expect(point).toMatchObject({ placement: "point", x: 8, y: 9 });
    expect(point).not.toHaveProperty("w");
    expect(point).not.toHaveProperty("h");
    expect(parsePlanSounds([point], 20, 20)).toEqual([point]);
  });

  it("keeps quiet room tone below music and applies the room trim once", async () => {
    const audios: PreviewAudio[] = [];
    const preview = soundPreview(() => {
      const audio = new PreviewAudio();
      audios.push(audio);
      return audio;
    });
    await preview.play(roomTone, 0.5, true);
    expect(audios[0]!.volume).toBe(0.03);
    await preview.play({ ...roomTone, id: "music", channel: "music", volume: 0.6 }, 1, false);
    expect(audios[1]!.volume).toBe(0.6);
    expect(audios[0]).toMatchObject({ paused: true, unloaded: true, src: "" });
    preview.stop();
    expect(audios[1]).toMatchObject({ paused: true, unloaded: true, src: "" });
    expect(previewGain({ ...roomTone, volume: 0.8 }, 2)).toBe(1);
  });

  it("previews the approved loop bounds and releases a failed preview", async () => {
    const audio = new PreviewAudio();
    const preview = soundPreview(() => audio);
    await preview.play({ ...roomTone, loopStart: 3, loopEnd: 9 }, 1, true);
    audio.dispatchEvent(new Event("loadedmetadata"));
    expect(audio.currentTime).toBe(3);
    audio.currentTime = 10;
    audio.dispatchEvent(new Event("timeupdate"));
    expect(audio.currentTime).toBe(3);
    audio.playResult = Promise.reject(new Error("unavailable"));
    await expect(preview.play(roomTone, 1, false)).rejects.toThrow("unavailable");
    expect(audio).toMatchObject({ paused: true, unloaded: true, src: "" });
  });

  it("stops an invalid loop or a recording that fails after playback starts", async () => {
    const audio = new PreviewAudio();
    const preview = soundPreview(() => audio);
    let failures = 0;
    const failed = () => {
      failures++;
    };
    await preview.play({ ...roomTone, loopEnd: 40 }, 1, true, failed);
    audio.dispatchEvent(new Event("loadedmetadata"));
    expect(failures).toBe(1);
    expect(audio.src).toBe("");
    await preview.play(roomTone, 1, true, failed);
    audio.dispatchEvent(new Event("error"));
    expect(failures).toBe(2);
    expect(audio.src).toBe("");
  });

  it("starts one-shots from zero while loops return to their approved start", async () => {
    const audio = new PreviewAudio();
    const preview = soundPreview(() => audio);
    await preview.play({ ...roomTone, loopStart: 3, loopEnd: 9 }, 1, false);
    audio.dispatchEvent(new Event("loadedmetadata"));
    expect(audio.currentTime).toBe(0);
    expect(audio.loop).toBe(false);
    audio.currentTime = 10;
    audio.dispatchEvent(new Event("timeupdate"));
    expect(audio.currentTime).toBe(10);
    await preview.play({ ...roomTone, loopStart: 3 }, 1, true);
    audio.dispatchEvent(new Event("loadedmetadata"));
    expect(audio.currentTime).toBe(3);
    audio.currentTime = 30;
    const before = audio.plays;
    audio.dispatchEvent(new Event("ended"));
    expect(audio.currentTime).toBe(3);
    expect(audio.plays).toBe(before + 1);
  });
});
