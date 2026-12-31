import { hearSource, hearWind, WORLD, type Point } from "./about-voice-world.ts";

export type VoiceId = "hall" | "reader" | "friend" | "volunteer-left" | "volunteer-right";
export interface SpokenLine {
  speaker: VoiceId;
  who: string;
  start: number;
  end: number;
  text: string;
}
export interface VoiceDemoConfig {
  duration: number;
  voices: { id: VoiceId; url: string; at: Point }[];
  lines: SpokenLine[];
  doors: { open: string; close: string };
  ambience: {
    id: "fire" | "wind";
    url: string;
    volume: number;
    loopStart?: number;
    loopEnd?: number;
  }[];
}
interface Scene {
  at(): Point;
  closed(): boolean;
  listening(): boolean;
}
interface Hooks {
  state(value: "idle" | "loading" | "playing"): void;
  status(words: string): void;
  captions(lines: SpokenLine[]): void;
  speaking(ids: VoiceId[]): void;
}
export interface AudioEnvironment {
  AudioContext?: new () => AudioContext;
  fetch: typeof fetch;
  hidden(): boolean;
}
interface Track {
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  pan: StereoPannerNode;
  analyser?: AnalyserNode;
  wave?: Float32Array<ArrayBuffer>;
  lastSpoke: number;
}
type Mix = { gain: number; cutoff: number; pan: number };

/** Voices keep one clock; backgrounds loop separately and door effects play once. */
export class VoiceDemoAudio {
  private context?: AudioContext;
  private voices: Track[] = [];
  private backgrounds = new Map<string, Track>();
  private buffers?: AudioBuffer[];
  private cache = new Map<string, Promise<AudioBuffer>>();
  private controller?: AbortController;
  private generation = 0;
  private effectGeneration = 0;
  private effect?: Track;
  private started = 0;
  private timer?: ReturnType<typeof setInterval>;
  private loadingTimer?: ReturnType<typeof setTimeout>;
  private current: "idle" | "loading" | "playing" = "idle";
  private ambienceOn = true;
  private unavailable = new Set<string>();
  constructor(
    private config: VoiceDemoConfig,
    private scene: Scene,
    private hooks: Hooks,
    private env: AudioEnvironment,
  ) {}
  get state() {
    return this.current;
  }
  get available() {
    return !!this.env.AudioContext;
  }
  private stateAs(value: typeof this.current) {
    this.current = value;
    this.hooks.state(value);
  }
  private reportPlaying() {
    this.hooks.status(
      this.unavailable.has("door")
        ? "The door sound could not play. The conversations are still playing."
        : this.ambienceOn && this.unavailable.size
          ? "A background sound could not play. The conversations are still playing."
          : "Sound is looping. Walk around to listen.",
    );
  }
  private makeTrack(
    buffer: AudioBuffer,
    loop: boolean,
    start = 0,
    end = buffer.duration,
    analyse = false,
  ): Track {
    const context = this.context!,
      source = context.createBufferSource();
    let filter: BiquadFilterNode | undefined,
      gain: GainNode | undefined,
      pan: StereoPannerNode | undefined,
      analyser: AnalyserNode | undefined;
    try {
      filter = context.createBiquadFilter();
      gain = context.createGain();
      pan = context.createStereoPanner();
      if (analyse) {
        analyser = context.createAnalyser();
        analyser.fftSize = 512;
      }
      source.buffer = buffer;
      source.loop = loop;
      source.loopStart = start;
      source.loopEnd = end;
      filter.type = "lowpass";
      if (analyser) source.connect(analyser).connect(filter);
      else source.connect(filter);
      filter.connect(gain).connect(pan).connect(context.destination);
      return {
        source,
        filter,
        gain,
        pan,
        analyser,
        wave: analyser ? new Float32Array(analyser.fftSize) : undefined,
        lastSpoke: -Infinity,
      };
    } catch (error) {
      try {
        source.stop();
      } catch {}
      for (const node of [source, analyser, filter, gain, pan]) node?.disconnect();
      throw error;
    }
  }
  private dispose(track: Track) {
    try {
      track.source.stop();
    } catch {}
    for (const node of [track.source, track.analyser, track.filter, track.gain, track.pan])
      node?.disconnect();
  }
  private apply(track: Track, heard: Mix, immediate = false) {
    const now = this.context!.currentTime;
    for (const [parameter, value] of [
      [track.gain.gain, heard.gain],
      [track.filter.frequency, heard.cutoff],
      [track.pan.pan, heard.pan],
    ] as const) {
      if (immediate) parameter.setValueAtTime(value, now);
      else parameter.setTargetAtTime(value, now, 0.035);
    }
  }
  private load(url: string) {
    let known = this.cache.get(url);
    if (!known) {
      const pending = this.env
        .fetch(url, { credentials: "omit" })
        .then(async (response) => {
          if (!response.ok) throw new Error("Recording unavailable");
          return this.context!.decodeAudioData(await response.arrayBuffer());
        })
        .catch((error) => {
          if (this.cache.get(url) === pending) this.cache.delete(url);
          throw error;
        });
      this.cache.set(url, pending);
      known = pending;
    }
    return known;
  }
  private backgroundMix(id: "fire" | "wind", volume: number): Mix {
    if (!this.ambienceOn) return { gain: 0, pan: 0, cutoff: 20_000 };
    const at = this.scene.at(),
      closed = this.scene.closed(),
      listening = this.scene.listening();
    return id === "wind"
      ? hearWind(at, closed, listening, volume)
      : hearSource(at, WORLD.fire.at, closed, listening, {
          baseVolume: volume,
          nearRadius: 64,
          farRadius: 400,
        });
  }
  mix(immediate = false) {
    const at = this.scene.at(),
      closed = this.scene.closed(),
      listening = this.scene.listening();
    this.voices.forEach((track, i) =>
      this.apply(track, hearSource(at, this.config.voices[i]!.at, closed, listening), immediate),
    );
    if (this.effect)
      this.apply(
        this.effect,
        hearSource(at, WORLD.door.at, false, false, {
          baseVolume: 0.55,
          nearRadius: 96,
          farRadius: 384,
        }),
        immediate,
      );
    for (const recording of this.config.ambience) {
      const track = this.backgrounds.get(recording.id);
      if (track) this.apply(track, this.backgroundMix(recording.id, recording.volume), immediate);
    }
  }
  private tick = () => {
    if (this.current !== "playing") return;
    const context = this.context!,
      time = Math.max(0, context.currentTime - this.started) % this.config.duration;
    this.hooks.captions(this.config.lines.filter((line) => time >= line.start && time < line.end));
    const active: VoiceId[] = [];
    this.voices.forEach((track, i) => {
      track.analyser!.getFloatTimeDomainData(track.wave!);
      const rms = Math.sqrt(
        track.wave!.reduce((sum, value) => sum + value * value, 0) / track.wave!.length,
      );
      if (rms > 0.006) track.lastSpoke = context.currentTime;
      if (context.currentTime - track.lastSpoke < 0.18) active.push(this.config.voices[i]!.id);
    });
    this.hooks.speaking(active);
  };
  private async backgroundsAsNeeded() {
    const attempt = this.generation;
    if (this.current !== "playing" || !this.ambienceOn) return;
    await Promise.all(
      this.config.ambience.map(async (recording) => {
        if (this.backgrounds.has(recording.id)) return;
        try {
          const buffer = await this.load(recording.url);
          if (
            attempt !== this.generation ||
            this.current !== "playing" ||
            !this.ambienceOn ||
            this.backgrounds.has(recording.id)
          )
            return;
          const start = recording.loopStart ?? 0,
            end = recording.loopEnd ?? buffer.duration;
          if (start < 0 || end > buffer.duration + 0.001 || end - start < 0.2)
            throw new Error("Invalid background loop");
          const track = this.makeTrack(buffer, true, start, Math.min(end, buffer.duration));
          this.backgrounds.set(recording.id, track);
          try {
            this.apply(track, this.backgroundMix(recording.id, recording.volume), true);
            track.source.start();
            this.unavailable.delete(recording.id);
            this.reportPlaying();
          } catch (error) {
            this.backgrounds.delete(recording.id);
            this.dispose(track);
            throw error;
          }
        } catch {
          if (attempt === this.generation && this.current === "playing") {
            this.unavailable.add(recording.id);
            this.reportPlaying();
          }
        }
      }),
    );
  }
  ambience(enabled: boolean) {
    this.ambienceOn = enabled;
    this.mix();
    if (this.current === "playing") this.reportPlaying();
    void this.backgroundsAsNeeded();
  }
  async start() {
    if (this.current !== "idle") {
      this.stop();
      return;
    }
    if (!this.env.AudioContext) {
      this.hooks.status("Sound is unavailable here. You can still explore the scene.");
      return;
    }
    const attempt = ++this.generation,
      request = new AbortController();
    this.controller = request;
    this.unavailable.clear();
    this.stateAs("loading");
    this.hooks.status("Loading sound…");
    let rejectCancelled!: (error: Error) => void;
    const cancelled = new Promise<never>((_, reject) => {
      rejectCancelled = reject;
    });
    const aborted = () => rejectCancelled(new Error("Stopped"));
    request.signal.addEventListener("abort", aborted, { once: true });
    this.loadingTimer = setTimeout(() => request.abort(), 15_000);
    try {
      this.context ??= new this.env.AudioContext();
      const context = this.context;
      const loading = this.buffers
        ? Promise.resolve(this.buffers)
        : Promise.all(
            this.config.voices.map(async (recording) => {
              const response = await this.env.fetch(recording.url, {
                signal: request.signal,
                credentials: "omit",
              });
              if (!response.ok) throw new Error("Recording unavailable");
              return context.decodeAudioData(await response.arrayBuffer());
            }),
          );
      const [, ready] = await Promise.race([Promise.all([context.resume(), loading]), cancelled]);
      if (attempt !== this.generation) return;
      // Sound cards at 44,100 a second round a recording to a hair under its length.
      if (ready.some((buffer) => buffer.duration < this.config.duration - 0.05))
        throw new Error("Incomplete recording");
      this.buffers = ready;
      for (const buffer of ready)
        this.voices.push(this.makeTrack(buffer, true, 0, this.config.duration, true));
      this.mix(true);
      this.started = context.currentTime + 0.04;
      this.voices.forEach((track) => track.source.start(this.started));
      this.stateAs("playing");
      this.reportPlaying();
      this.tick();
      this.timer = setInterval(this.tick, 100);
      void this.backgroundsAsNeeded();
    } catch {
      if (attempt === this.generation)
        this.stop("Sound could not play. Try again, or read the scene below.");
    } finally {
      request.signal.removeEventListener("abort", aborted);
      if (attempt === this.generation) {
        clearTimeout(this.loadingTimer);
        this.controller = undefined;
      }
    }
  }
  private stopEffect() {
    this.effectGeneration++;
    const previous = this.effect;
    this.effect = undefined;
    if (previous) this.dispose(previous);
  }
  async door(kind: "open" | "close") {
    if (this.current !== "playing") return;
    this.stopEffect();
    const attempt = this.effectGeneration,
      context = this.context!,
      requestedAt = context.currentTime;
    try {
      const [, buffer] = await Promise.all([context.resume(), this.load(this.config.doors[kind])]);
      if (
        attempt !== this.effectGeneration ||
        this.current !== "playing" ||
        this.env.hidden() ||
        context.currentTime - requestedAt > 2
      )
        return;
      const track = this.makeTrack(buffer, false);
      try {
        this.apply(
          track,
          hearSource(this.scene.at(), WORLD.door.at, false, false, {
            baseVolume: 0.55,
            nearRadius: 96,
            farRadius: 384,
          }),
          true,
        );
        track.source.onended = () => {
          if (this.effect !== track) return;
          this.effect = undefined;
          for (const node of [track.source, track.filter, track.gain, track.pan]) node.disconnect();
        };
        this.effect = track;
        track.source.start();
        this.unavailable.delete("door");
        this.reportPlaying();
      } catch (error) {
        if (this.effect === track) this.effect = undefined;
        this.dispose(track);
        throw error;
      }
    } catch {
      if (attempt === this.effectGeneration && this.current === "playing") {
        this.unavailable.add("door");
        this.reportPlaying();
      }
    }
  }
  stop(words = "Sound off.") {
    this.generation++;
    this.stateAs("idle");
    this.controller?.abort();
    this.controller = undefined;
    clearTimeout(this.loadingTimer);
    clearInterval(this.timer);
    this.stopEffect();
    this.voices.splice(0).forEach((track) => this.dispose(track));
    for (const track of this.backgrounds.values()) this.dispose(track);
    this.backgrounds.clear();
    this.hooks.speaking([]);
    this.hooks.captions([]);
    this.hooks.status(words);
  }
}
