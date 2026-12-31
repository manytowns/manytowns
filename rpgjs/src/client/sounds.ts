/**
 * The sounds of a room: its doors, and whatever burns, hums or plays in it. Each is heard from where
 * it is, past walls and through doors like a voice. Which there are is the live game's list.
 */
import {
  areaEcho,
  areaHum,
  type DoorNoise,
  type DoorSound,
  doorNoiseFile,
  FIRE,
  GENERATOR,
  type Hum,
  isRadioArea,
  RADIO,
} from "../shared/sounds";
import { hear, type MuffledMix, SILENCE } from "../shared/spatial-audio";
import { type Box, MIDDLE_ABOVE_FEET, type Point, TILE } from "../world/room";
import type { Hearing } from "./hearing";
import { radio } from "./radio";
import type { Burning } from "./room-light";
import { ambienceVolume, worldSounds } from "./settings";
import type { Soundscape } from "../shared/soundscape";
import { audibleFire } from "./soundscape-core";
import { setEcho, sound, type SoundPlace, soundPlace } from "./sound";

/** Doors are heard as far as somebody talking. */
const DOOR = { baseVolume: 0.55, nearRadius: 96, farRadius: 12 * TILE };
/** So many at once, the loudest ones; more only add mud. */
const MOST_HUMS = 4;
const FAINTEST = 0.004;
const FADE_S = 0.25;
/** An mp3 may begin with a moment of silence, so what repeats starts after it. */
const LOOP_START_S = 0.2;
/** Nobody hears one door more often than this, whoever asks for it. */
const SAME_NOISE_MS = 400;

const FILES = import.meta.glob<string>("../../assets/sounds/*.mp3", {
  eager: true,
  query: "?url",
  import: "default",
});
const urlOf = (file: string) =>
  Object.entries(FILES).find(([path]) => path.endsWith(`/${file}.mp3`))?.[1];

export interface NamedBox extends Box {
  name: string;
}
interface Here {
  /** The player's middle, once they are in the room. */
  me(): Point | undefined;
  /** Drawn by staff, or in the map file. */
  areas(): readonly NamedBox[];
  burning(): readonly Burning[];
  hearing: Hearing;
  token(): string;
  fire?(): Soundscape["fire"];
}
interface Playing {
  place: SoundPlace;
  source: AudioBufferSourceNode;
}

const recordings = new Map<string, Promise<AudioBuffer | undefined>>();
/** Loaded once for the page, the first time it is wanted. */
function recording(file: string): Promise<AudioBuffer | undefined> {
  const load = async () => {
    try {
      const answer = await fetch(urlOf(file)!);
      if (!answer.ok) throw new Error(`${file}: ${answer.status}`);
      return await sound.decodeAudioData(await answer.arrayBuffer());
    } catch (error) {
      console.warn("Could not load a sound of the room.", error);
      return undefined;
    }
  };
  const known = recordings.get(file) ?? load();
  recordings.set(file, known);
  return known;
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const holds = ({ x, y, width, height }: Box, at: Point) =>
  at.x >= x && at.x < x + width && at.y >= y && at.y < y + height;
/** A spot on the ground as if a figure stood on it, which is how hearing counts. */
const middleOver = ({ x, y }: Point): Point => ({ x, y: y - MIDDLE_ABOVE_FEET });

export function roomSounds(here: Here) {
  const humming = new Map<string, Playing | undefined>();
  const lastNoise = new Map<string, number>();
  const station = radio(here.token);

  /** `at` is on the ground. */
  function mixOf(at: Point, config: typeof DOOR): MuffledMix {
    const me = here.me();
    const from = middleOver(at);
    if (!me || Math.hypot(from.x - me.x, from.y - me.y) > config.farRadius) return SILENCE;
    return hear(me, from, here.hearing.wayFrom(me, from), {
      ...config,
      baseVolume: config.baseVolume * ambienceVolume.get(),
    });
  }
  const canPlay = () => worldSounds.get() && sound.state === "running";

  function start(buffer: AudioBuffer, loops = 0): Playing {
    const place = soundPlace();
    const source = new AudioBufferSourceNode(sound, {
      buffer,
      loop: loops > 0,
      loopStart: LOOP_START_S,
      loopEnd: LOOP_START_S + loops,
    });
    source.connect(place.input);
    // Two fires must not crackle together.
    source.start(0, loops > 0 ? LOOP_START_S + Math.random() * loops : 0);
    return { place, source };
  }

  /** As loud all over its area, fading from the edge. Walls that the area covers make no sound. */
  function mixOfPlace(place: Box, { volume, carries }: Pick<Hum, "volume" | "carries">) {
    const me = here.me();
    if (!me) return SILENCE;
    const feet = { x: me.x, y: me.y + MIDDLE_ABOVE_FEET };
    const edge = {
      x: clamp(feet.x, place.x, place.x + Math.max(place.width - 1, 0)),
      y: clamp(feet.y, place.y, place.y + Math.max(place.height - 1, 0)),
    };
    const middle = { x: place.x + place.width / 2, y: place.y + place.height / 2 };
    const steps = Math.ceil(Math.hypot(middle.x - edge.x, middle.y - edge.y) / TILE);
    let at = middle;
    for (let step = 0; step < steps; step++) {
      const next = {
        x: edge.x + ((middle.x - edge.x) * step) / steps,
        y: edge.y + ((middle.y - edge.y) * step) / steps,
      };
      if (here.hearing.isInWall(middleOver(next))) continue;
      at = next;
      break;
    }
    return mixOf(at, { baseVolume: volume, nearRadius: TILE, farRadius: TILE + carries * TILE });
  }

  function stop(key: string): void {
    const playing = humming.get(key);
    humming.delete(key);
    if (!playing) return;
    playing.place.set(SILENCE, FADE_S / 2);
    playing.source.onended = () => playing.place.remove();
    playing.source.stop(sound.currentTime + FADE_S * 3);
  }
  async function startHum(key: string, { file, loops }: Hum): Promise<void> {
    humming.set(key, undefined);
    const buffer = await recording(file);
    // It may have gone out, or the player away, while it loaded.
    if (buffer && humming.has(key) && !humming.get(key)) humming.set(key, start(buffer, loops));
  }

  return {
    /** One noise of a door, heard the way things stand as it starts. */
    async door(kind: DoorSound, noise: DoorNoise, { x, y, width, height }: Box): Promise<void> {
      const file = doorNoiseFile(kind, noise);
      const at = { x: x + width / 2, y: y + height / 2 };
      const key = `${file}:${at.x}:${at.y}`;
      const now = Date.now();
      if (!file || now - (lastNoise.get(key) ?? 0) < SAME_NOISE_MS) return;
      lastNoise.set(key, now);
      const mix = mixOf(at, DOOR);
      if (mix.gain < FAINTEST || !canPlay()) return;
      const buffer = await recording(file);
      if (!buffer) return;
      const { place, source } = start(buffer);
      place.jumpTo(mix);
      source.onended = () => place.remove();
    },
    look(): void {
      const me = here.me();
      if (!me || sound.state !== "running") return;
      const areas = here.areas();
      const feet = { x: me.x, y: me.y + MIDDLE_ABOVE_FEET };
      // Voices ring too, so this does not wait for the world's own sounds to be on.
      const ringing = areas.find((area) => areaEcho(area.name) && holds(area, feet));
      setEcho(ringing && areaEcho(ringing.name));

      const burning = here
        .burning()
        .filter((one) => one.kind !== "fire" || audibleFire(one, here.fire?.()))
        .map((one) => ({ ...one, width: 0, height: 0 }));
      // Every set plays the same, so only the loudest one is heard.
      const sets = [
        ...burning.filter(({ kind }) => kind === "radio"),
        ...areas.filter(({ name }) => isRadioArea(name)),
      ].map((set) => mixOfPlace(set, RADIO));
      station.look(sets.reduce((a, b) => (b.gain > a.gain ? b : a), SILENCE));

      const hums = [
        ...burning
          .filter(({ kind }) => kind !== "radio")
          .map((one) => ({ ...one, hum: one.kind === "fire" ? FIRE : GENERATOR })),
        ...areas.flatMap((area) => {
          const hum = areaHum(area.name);
          return hum ? [{ ...area, hum }] : [];
        }),
      ];
      const heard = (canPlay() ? hums : [])
        .map(({ hum, ...box }) => ({
          key: `${hum.file}:${box.x}:${box.y}`,
          hum,
          mix: mixOfPlace(box, hum),
        }))
        .filter(({ mix }) => mix.gain >= FAINTEST)
        .sort((a, b) => b.mix.gain - a.mix.gain)
        .slice(0, MOST_HUMS);
      for (const key of [...humming.keys()]) {
        if (!heard.some((one) => one.key === key)) stop(key);
      }
      for (const { key, hum, mix } of heard) {
        if (humming.has(key)) humming.get(key)?.place.set(mix, FADE_S);
        else void startHum(key, hum);
      }
    },
    /** Out of the room: what burned there stays there. */
    leave(): void {
      for (const key of [...humming.keys()]) stop(key);
      station.stop();
      setEcho(undefined);
    },
    /** For trying it out: what plays now and how loud. */
    levels: () => ({
      hums: Object.fromEntries(
        [...humming].map(([key, one]) => [key, one && +one.place.input.gain.value.toFixed(3)]),
      ),
      radio: station.playing(),
      doors: Object.fromEntries(lastNoise),
      state: sound.state,
    }),
  };
}
