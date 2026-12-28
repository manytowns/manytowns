/**
 * What the weather sounds like: rain, wind and thunder, made out of noise as they play. Behind a
 * town's doors, and under a roof, the same weather is heard through the walls.
 */
import { lastStrike, type Showing, type Weather } from "../shared/weather";
import { SILENCE } from "../shared/spatial-audio";
import { worldSounds } from "./settings";
import { sound, soundPlace } from "./sound";

interface Heard {
  /** How loud, from 0 to 1. */
  readonly rain?: number;
  readonly wind?: number;
}
const HEARD: Partial<Record<Weather, Heard>> = {
  drizzle: { rain: 0.05 },
  rain: { rain: 0.13 },
  storm: { rain: 0.2, wind: 0.12 },
  snow: { wind: 0.025 },
  wind: { wind: 0.2 },
  ash: { wind: 0.04 },
  dust: { wind: 0.22 },
  embers: { wind: 0.05 },
};
const OUTSIDE = { cutoff: 20_000, loudness: 1 };
const THROUGH_WALLS = { cutoff: 420, loudness: 0.7 };
const THUNDER = 0.55;
const THUNDER_S = 5;
/** Later than this it would no longer seem to belong to the flash. */
const TOO_LATE_MS = 1500;
const FADE_S = 0.6;
const NOISE_S = 7;

function noise(): AudioBuffer {
  const buffer = sound.createBuffer(2, NOISE_S * sound.sampleRate, sound.sampleRate);
  for (const samples of [buffer.getChannelData(0), buffer.getChannelData(1)])
    for (let at = 0; at < samples.length; at++) samples[at] = Math.random() * 2 - 1;
  return buffer;
}

export function weatherSound() {
  let made: ReturnType<typeof make> | undefined;
  let struck = 0;

  function make() {
    const buffer = noise();
    const hiss = (filters: BiquadFilterOptions[]) => {
      const place = soundPlace();
      const source = new AudioBufferSourceNode(sound, { buffer, loop: true });
      const last = filters
        .map((one) => new BiquadFilterNode(sound, one))
        .reduce<AudioNode>((from, to) => from.connect(to), source);
      last.connect(place.input);
      source.start(0, Math.random() * NOISE_S);
      return { place, last };
    };
    const rain = hiss([
      { type: "highpass", frequency: 500, Q: 0 },
      { type: "lowpass", frequency: 5200, Q: 0 },
    ]);
    const wind = hiss([{ type: "bandpass", frequency: 340, Q: 0.9 }]);
    // Slow swells, in pitch, that never quite repeat.
    for (const [frequency, gain] of [
      [0.11, 130],
      [0.047, 90],
    ] as const) {
      const swell = new OscillatorNode(sound, { frequency });
      swell
        .connect(new GainNode(sound, { gain }))
        .connect((wind.last as BiquadFilterNode).frequency);
      swell.start();
    }
    return { buffer, rain: rain.place, wind: wind.place };
  }

  function thunder(buffer: AudioBuffer, loudness: number, isInside: boolean): void {
    const now = sound.currentTime;
    const place = soundPlace();
    const source = new AudioBufferSourceNode(sound, { buffer, loop: true });
    const low = new BiquadFilterNode(sound, { type: "lowpass", frequency: isInside ? 90 : 210 });
    low.frequency.setTargetAtTime(60, now + 0.3, 1.2);
    const roll = new GainNode(sound, { gain: 0 });
    // It comes in, rolls away, and rumbles once more.
    for (const [at, level] of [
      [0.12, 1],
      [0.9, 0.4],
      [1.5, 0.7],
      [2.6, 0.25],
      [THUNDER_S, 0],
    ] as const)
      roll.gain.linearRampToValueAtTime(level, now + at);
    source.connect(low).connect(roll).connect(place.input);
    place.jumpTo({ gain: loudness, cutoff: 20_000, pan: 0 });
    source.onended = () => place.remove();
    source.start(now, Math.random() * NOISE_S);
    source.stop(now + THUNDER_S);
  }

  return {
    /** Several times a second. */
    look(showing: Showing, isInside: boolean): void {
      if (sound.state !== "running") return;
      const isOn = worldSounds.get();
      const loud = { rain: 0, wind: 0 };
      for (const [kind, strength] of isOn ? showing : []) {
        loud.rain += (HEARD[kind]?.rain ?? 0) * strength;
        loud.wind += (HEARD[kind]?.wind ?? 0) * strength;
      }
      if (!made && !loud.rain && !loud.wind) return;
      made ??= make();
      const { cutoff, loudness } = isInside ? THROUGH_WALLS : OUTSIDE;
      for (const which of ["rain", "wind"] as const) {
        const gain = loud[which] * loudness;
        made[which].set(gain ? { gain, cutoff, pan: 0 } : SILENCE, FADE_S);
      }
      const storm = isOn ? (showing.find(([kind]) => kind === "storm")?.[1] ?? 0) : 0;
      const strike = storm ? lastStrike(Date.now()) : undefined;
      if (!strike || strike.at === struck) return;
      const late = Date.now() - strike.at - strike.thunder;
      if (late < 0) return;
      struck = strike.at;
      if (late < TOO_LATE_MS) thunder(made.buffer, THUNDER * storm * loudness, isInside);
    },
  };
}
