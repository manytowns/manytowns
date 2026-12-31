/** A game's room beds and occasional sounds, on the same output and mute as the town. */
import { parseSoundscape } from "../shared/soundscape";
import { soundscapeAreaPoint } from "../shared/soundscape-area";
import { hear, SILENCE } from "../shared/spatial-audio";
import { MIDDLE_ABOVE_FEET, TILE, type Point } from "../world/room";
import type { Hearing } from "./hearing";
import { ambienceVolume, musicVolume, worldSounds } from "./settings";
import { sound, soundPlace } from "./sound";
import {
  soundscapeController,
  storedSoundscapeEvents,
  type SoundscapeTrack,
  type SoundscapeVoice,
} from "./soundscape-core";

const ASSET_BYTES = 12 * 1024 * 1024;
const BUFFER_BYTES = 32 * 1024 * 1024;
const CACHE_BYTES = 64 * 1024 * 1024;
const CACHE_ENTRIES = 16;

/** Do not let an erroneous game route buffer an unbounded body in the player. */
async function bytesOf(response: Response, limit: number): Promise<ArrayBuffer> {
  if (!response.ok || Number(response.headers.get("content-length")) > limit || !response.body) {
    throw new Error("Sound unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Sound too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all.buffer;
}

export function gameSoundscapes(here: {
  me(): Point | undefined;
  hearing: Hearing;
  ducked(): boolean;
}) {
  const cached = new Map<string, AudioBuffer>();
  let cachedBytes = 0;
  let refreshAfterMs: number | undefined;

  function keep(url: string, buffer: AudioBuffer): void {
    const size = buffer.length * buffer.numberOfChannels * 4;
    if (size > BUFFER_BYTES || buffer.duration > 180) throw new Error("Sound too long");
    const previous = cached.get(url);
    if (previous) {
      cachedBytes -= previous.length * previous.numberOfChannels * 4;
      cached.delete(url);
    }
    while (cached.size && (cached.size >= CACHE_ENTRIES || cachedBytes + size > CACHE_BYTES)) {
      const oldest = cached.keys().next().value!;
      const removed = cached.get(oldest)!;
      cachedBytes -= removed.length * removed.numberOfChannels * 4;
      cached.delete(oldest);
    }
    cached.set(url, buffer);
    cachedBytes += size;
  }

  async function load(url: string, signal: AbortSignal): Promise<AudioBuffer | null> {
    const known = cached.get(url);
    if (known) return known;
    const response = await fetch(url, { signal, credentials: "omit", redirect: "error" });
    const bytes = await bytesOf(response, ASSET_BYTES);
    if (signal.aborted) return null;
    const buffer = await sound.decodeAudioData(bytes);
    if (signal.aborted) return null;
    keep(url, buffer);
    return buffer;
  }

  function placement(track: SoundscapeTrack, gain: number) {
    const me = here.me();
    const at = track.area ?? track.at;
    if (!at) return { gain, pan: 0, cutoff: 20_000 };
    if (!me) return SILENCE;
    const feet = track.area
      ? soundscapeAreaPoint(
          track.area,
          { x: me.x, y: me.y + MIDDLE_ABOVE_FEET },
          (point) => here.hearing.isInWall({ x: point.x, y: point.y - MIDDLE_ABOVE_FEET }),
          TILE,
        )
      : at;
    if (!feet) return SILENCE;
    const from = { x: feet.x, y: feet.y - MIDDLE_ABOVE_FEET };
    return hear(me, from, here.hearing.wayFrom(me, from), {
      baseVolume: gain,
      nearRadius: at.nearRadius,
      farRadius: at.farRadius,
    });
  }

  function start(buffer: AudioBuffer, track: SoundscapeTrack, loops: boolean): SoundscapeVoice {
    const place = soundPlace();
    const start = "loopStart" in track ? (track.loopStart ?? 0) : 0;
    const end = "loopEnd" in track ? (track.loopEnd ?? buffer.duration) : buffer.duration;
    if (start >= buffer.duration || end > buffer.duration + 0.1 || end <= start) {
      place.remove();
      throw new Error("Invalid sound loop");
    }
    const source = new AudioBufferSourceNode(sound, {
      buffer,
      loop: loops,
      loopStart: start,
      loopEnd: Math.min(end, buffer.duration),
    });
    let ended = false;
    let stopping = false;
    source.connect(place.input);
    source.onended = () => {
      ended = true;
      place.remove();
      source.disconnect();
    };
    source.start();
    return {
      update(next, gain, seconds): void {
        if (stopping || ended) return;
        place.set(placement(next, gain), seconds);
      },
      stop(seconds): void {
        if (stopping || ended) return;
        stopping = true;
        place.set(SILENCE, seconds);
        source.stop(sound.currentTime + seconds * 4);
      },
      done: () => ended,
    };
  }

  const controller = soundscapeController({
    async read(room, signal) {
      const response = await fetch(new URL("/chat/soundscape.json", room.pagesUrl), {
        headers: { "x-room-token": room.token },
        signal,
        credentials: "omit",
        redirect: "error",
      });
      const bytes = await bytesOf(response, 64 * 1024);
      const body = JSON.parse(new TextDecoder().decode(bytes)) as {
        soundscape?: unknown;
        refreshAfterMs?: unknown;
      };
      if (!signal.aborted) refreshAfterMs = body.refreshAfterMs === 5000 ? 5000 : undefined;
      return parseSoundscape(body.soundscape);
    },
    output: {
      load,
      start,
      ready: () => sound.state === "running",
      audible: (track) => placement(track, 1).gain > 0,
    },
    levels: () => ({
      enabled: worldSounds.get(),
      music: musicVolume.get(),
      ambience: ambienceVolume.get(),
      ducked: here.ducked(),
    }),
    now: () => Date.now(),
    random: () => Math.random(),
    events: storedSoundscapeEvents(() => sessionStorage),
    refreshAfterMs: () => refreshAfterMs,
  });
  return controller;
}
