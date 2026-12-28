/**
 * What an old radio does to a sound: a small tinny speaker, a tired amplifier, and static
 * that swells as the signal fades. How much static there is, staff set for the station.
 */

export type Static = "clear" | "some" | "heavy";

interface Reception {
  /** How hard the amplifier is pushed. */
  readonly drive: number;
  /** The highest tone that comes through, in Hz. */
  readonly highest: number;
  readonly hiss: number;
  /** How far the signal fades, from 0 to 1. */
  readonly fades: number;
  /** Takes off what the filters and the amplifier add, so that each is as loud. */
  readonly level: number;
}

const RECEPTION: Readonly<Record<Static, Reception>> = {
  clear: { drive: 2.5, highest: 3_200, hiss: 0.04, fades: 0.1, level: 0.3 },
  some: { drive: 3.5, highest: 2_800, hiss: 0.17, fades: 0.35, level: 0.235 },
  heavy: { drive: 5, highest: 2_400, hiss: 0.38, fades: 0.55, level: 0.2 },
};
export const isStatic = (value: unknown): value is Static =>
  typeof value === "string" && Object.hasOwn(RECEPTION, value);

const LOWEST = 400;
/** Where a small speaker rings, in Hz. */
const RINGS_AT = 1_500;
/** Two slow waves that never line up, so that the fading does not sound like a machine. */
const FADES_HZ = [0.04, 0.07];
/** The static repeats after this, in seconds. */
const LOOP_S = 11;
/** How long the static takes to rise, and to die away after the last word. */
const SWELL_S = 1.5;

/** An even hiss. Crackles in it were tried: they sound like plastic being crumpled. */
function staticNoise(context: BaseAudioContext, hiss: number): AudioBuffer {
  const { sampleRate } = context;
  const buffer = new AudioBuffer({ length: LOOP_S * sampleRate, sampleRate });
  const samples = buffer.getChannelData(0);
  for (let at = 0; at < samples.length; at += 1) samples[at] = (Math.random() * 2 - 1) * hiss;
  return buffer;
}

const tired = (drive: number): Float32Array<ArrayBuffer> =>
  Float32Array.from({ length: 1025 }, (_, at) => {
    const x = at / 512 - 1;
    // Uneven, so that it rasps.
    return (Math.tanh(drive * (x + 0.08)) - Math.tanh(drive * 0.08)) / Math.tanh(drive);
  });

/** Plays a clip from `from` seconds in, `delay` seconds from now, into `exit`. */
export function playOnRadio(
  exit: AudioNode,
  buffer: AudioBuffer,
  { from, delay, amount }: { from: number; delay: number; amount: Static },
): { ended: (done: () => void) => void; stop: (at: number) => void } {
  const { context } = exit;
  const reception = RECEPTION[amount];
  const filter = (options: BiquadFilterOptions) => new BiquadFilterNode(context, options);
  const starts = context.currentTime + delay;
  const ends = starts + buffer.duration - from + SWELL_S;

  const voice = new AudioBufferSourceNode(context, { buffer });
  const signal = new GainNode(context, { gain: 1 - reception.fades / 2 });
  const noise = new AudioBufferSourceNode(context, {
    buffer: staticNoise(context, reception.hiss),
    loop: true,
  });
  const between = new GainNode(context, { gain: 1 });
  const speaker = filter({ type: "highpass", frequency: LOWEST });
  voice
    .connect(filter({ type: "highpass", frequency: LOWEST }))
    .connect(new WaveShaperNode(context, { curve: tired(reception.drive), oversample: "2x" }))
    .connect(signal)
    .connect(speaker);
  const swell = new GainNode(context, { gain: 0 });
  swell.gain.setValueAtTime(0, context.currentTime);
  swell.gain.linearRampToValueAtTime(1, context.currentTime + SWELL_S);
  swell.gain.setValueAtTime(1, Math.max(context.currentTime + SWELL_S, ends - SWELL_S));
  swell.gain.linearRampToValueAtTime(0, ends);
  noise.connect(between).connect(swell).connect(speaker);
  speaker
    .connect(filter({ type: "peaking", frequency: RINGS_AT, gain: 8, Q: 1.2 }))
    .connect(filter({ type: "lowpass", frequency: reception.highest }))
    .connect(filter({ type: "lowpass", frequency: reception.highest }))
    .connect(new GainNode(context, { gain: reception.level }))
    .connect(exit);

  const waves = FADES_HZ.map((frequency) => {
    // Each clip begins somewhere else in the fading.
    const turn = Math.random() * 2 * Math.PI;
    const periodicWave = new PeriodicWave(context, {
      real: [0, Math.cos(turn)],
      imag: [0, Math.sin(turn)],
    });
    return new OscillatorNode(context, { frequency, periodicWave });
  });
  for (const wave of waves) {
    wave.connect(new GainNode(context, { gain: reception.fades / 4 })).connect(signal.gain);
    wave.connect(new GainNode(context, { gain: -reception.fades / 2 })).connect(between.gain);
    wave.start();
    wave.stop(ends);
  }
  voice.start(starts, from);
  noise.start(0, Math.random() * LOOP_S);
  noise.stop(ends);
  return {
    ended: (done) => noise.addEventListener("ended", done, { once: true }),
    stop: (at) => {
      for (const one of [voice, noise, ...waves]) one.stop(at);
    },
  };
}
