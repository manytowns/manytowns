/**
 * Where voices and the sounds of a room come together: one speaker, an echo while the listener stands
 * somewhere that has one, and a limiter, so that a crowd or a shout by somebody's ear never clips.
 */
import { CLEAR_CUTOFF_HZ, type MuffledMix, SILENCE } from "../shared/spatial-audio";
import type { Echo } from "../shared/sounds";

/** The limiter lets everything below this through as it is, in decibels. */
const LIMIT_DB = -6;
/** Browsers make a compressor louder again, by 0.6 of the 5.7 dB it takes off the loudest sound. */
const UNDO_MAKEUP = 10 ** ((-0.6 * 5.7) / 20);
const ECHO_FADE_S = 0.3;

export const sound = new AudioContext();
// Browsers keep quiet until the player has touched the page.
for (const touch of ["pointerdown", "keydown"]) {
  addEventListener(touch, () => void (sound.state === "running" || sound.resume()));
}

const entrance = new GainNode(sound);
const limiter = new DynamicsCompressorNode(sound, {
  threshold: LIMIT_DB,
  knee: 0,
  ratio: 20,
  attack: 0.003,
  release: 0.2,
});
entrance
  .connect(limiter)
  .connect(new GainNode(sound, { gain: UNDO_MAKEUP }))
  .connect(sound.destination);

/** How loud, how dull and from which side one sound is heard. Connect the sound to `input`. */
export function soundPlace() {
  const input = new GainNode(sound, { gain: SILENCE.gain });
  // Without a peak: its Q is in decibels.
  const filter = new BiquadFilterNode(sound, {
    type: "lowpass",
    frequency: CLEAR_CUTOFF_HZ,
    Q: -3,
  });
  const side = new StereoPannerNode(sound);
  input.connect(filter).connect(side).connect(entrance);
  return {
    input,
    side,
    /** Move towards this mix, most of the way within `seconds`. */
    set({ gain, cutoff, pan }: MuffledMix, seconds = 0.05): void {
      const now = sound.currentTime;
      input.gain.setTargetAtTime(gain, now, seconds);
      filter.frequency.setTargetAtTime(cutoff, now, seconds);
      side.pan.setTargetAtTime(pan, now, seconds);
    },
    jumpTo({ gain, cutoff, pan }: MuffledMix): void {
      input.gain.value = gain;
      filter.frequency.value = cutoff;
      side.pan.value = pan;
    },
    remove(): void {
      for (const node of [input, filter, side]) node.disconnect();
    },
  };
}
export type SoundPlace = ReturnType<typeof soundPlace>;

/** Noise that dies away, different in each ear, which is what many walls sound like. */
function ringOf({ seconds, cutoff }: Echo): AudioBuffer {
  const { sampleRate } = sound;
  const length = Math.ceil(seconds * sampleRate);
  const buffer = sound.createBuffer(2, length, sampleRate);
  const smooth = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
  for (const samples of [buffer.getChannelData(0), buffer.getChannelData(1)]) {
    let dulled = 0;
    for (let at = 0; at < length; at++) {
      const noise = Math.random() * 2 - 1;
      // 60 dB down at the end.
      dulled += smooth * (noise * 10 ** ((-3 * at) / length) - dulled);
      samples[at] = dulled;
    }
  }
  return buffer;
}

const rings = new Map<Echo, GainNode>();
let echoNow: Echo | undefined;
/** How the place the listener stands in rings, or nothing. */
export function setEcho(echo: Echo | undefined): void {
  if (echo === echoNow) return;
  echoNow = echo;
  if (echo && !rings.has(echo)) {
    const send = new GainNode(sound, { gain: 0 });
    entrance
      .connect(send)
      .connect(new ConvolverNode(sound, { buffer: ringOf(echo) }))
      .connect(limiter);
    rings.set(echo, send);
  }
  for (const [one, send] of rings) {
    send.gain.setTargetAtTime(one === echo ? one.loudness : 0, sound.currentTime, ECHO_FADE_S);
  }
}
