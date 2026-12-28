/**
 * The radio: one station, heard from the nearest set that is switched on. What is on comes from our
 * own server (packages/api/src/radio.ts), the same for everybody, so two people beside one set hear
 * the same word at the same moment.
 */
import { isStatic, playOnRadio, type Static } from "../shared/radio-sound";
import { type MuffledMix, SILENCE } from "../shared/spatial-audio";
import { radioOn, showSong } from "./settings";
import { sound, type SoundPlace, soundPlace } from "./sound";

const FROM = "/editor-assets/radio";
/** How soon a set follows when staff take the station off the air. */
const ASK_EVERY_MS = 30_000;
const ASK_AT_MOST_MS = 5_000;
/** A clip is loaded this long before it begins. */
const LOAD_AHEAD_MS = 20_000;
/** Longer than one look, so that no clip loses its first word. */
const START_AHEAD_MS = 1_500;
const FAINTEST = 0.004;
const FADE_S = 0.25;

interface OnAir {
  readonly id: string;
  /** By the clock of performance.now(). */
  readonly startsAt: number;
  readonly endsAt: number;
  readonly thanks: string | undefined;
}

function readOnAir(playing: unknown, now: number): OnAir[] {
  if (!Array.isArray(playing)) throw new Error("not a radio programme");
  return playing.map((one: Record<string, unknown>) => {
    const startsAt = now + Number(one.startsIn);
    const endsAt = startsAt + Number(one.seconds) * 1000;
    if (!Number.isFinite(endsAt)) throw new Error("not a radio programme");
    return {
      id: String(one.id),
      startsAt,
      endsAt,
      thanks: one.credit ? String(one.credit) : undefined,
    };
  });
}

export function radio(token: () => string) {
  let onAir: readonly OnAir[] = [];
  const clips = new Map<string, AudioBuffer | "loading" | "failed">();
  let playing:
    { clip: OnAir; sound: ReturnType<typeof playOnRadio>; place: SoundPlace } | undefined;
  let askAt = 0;
  let amount: Static = "some";

  async function request(path: string): Promise<Response> {
    const answer = await fetch(FROM + path, { headers: { "x-room-token": token() } });
    if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
    return answer;
  }

  async function ask(): Promise<void> {
    const answer = await request(".json");
    const now = performance.now();
    const said = (await answer.json()) as { playing?: unknown; static?: unknown };
    onAir = readOnAir(said.playing, now);
    if (isStatic(said.static)) amount = said.static;
    const last = onAir.at(-1);
    if (last) askAt = Math.max(now + ASK_AT_MOST_MS, Math.min(askAt, last.endsAt));
    for (const id of [...clips.keys()]) if (!onAir.some((clip) => clip.id === id)) clips.delete(id);
  }

  async function load(id: string): Promise<void> {
    clips.set(id, "loading");
    let clip: AudioBuffer | "failed" = "failed";
    try {
      clip = await sound.decodeAudioData(await (await request(`/${id}`)).arrayBuffer());
    } catch (error) {
      console.warn("The radio could not load a clip.", error);
    }
    if (clips.has(id)) clips.set(id, clip);
  }

  function play(clip: OnAir, now: number): void {
    const buffer = clips.get(clip.id);
    const from = (now - clip.startsAt) / 1000;
    if (!(buffer instanceof AudioBuffer) || from >= buffer.duration) return;
    const place = soundPlace();
    const started = playOnRadio(place.input, buffer, {
      from: Math.max(0, from),
      delay: Math.max(0, -from),
      amount,
    });
    const mine = { clip, sound: started, place };
    playing = mine;
    showSong(clip.thanks);
    started.ended(() => {
      place.remove();
      if (playing !== mine) return;
      playing = undefined;
      showSong(undefined);
    });
  }

  function stop(): void {
    if (!playing) return;
    playing.place.set(SILENCE, FADE_S / 2);
    playing.sound.stop(sound.currentTime + FADE_S * 3);
    playing = undefined;
    showSong(undefined);
  }

  return {
    stop,
    /** Several times a second, with how the nearest set is heard. */
    look(mix: MuffledMix): void {
      if (mix.gain < FAINTEST || !radioOn.get()) return stop();
      const now = performance.now();
      if (now >= askAt) {
        askAt = now + ASK_EVERY_MS;
        ask().catch((error: unknown) => console.warn("The radio got no answer.", error));
      }
      const clip = onAir.find(({ endsAt }) => endsAt > now);
      // What the answer no longer has was taken off the air; the last word may still finish.
      if (playing && playing.clip.id !== clip?.id && playing.clip.endsAt > now + 1000) stop();
      for (const { id, startsAt } of onAir) {
        if (startsAt - now < LOAD_AHEAD_MS && !clips.has(id)) void load(id);
      }
      if (clip && clip.startsAt - now < START_AHEAD_MS && !playing) play(clip, now);
      playing?.place.set(mix, FADE_S);
    },
    /** For trying it out. */
    playing: () => playing?.clip.id,
  };
}
