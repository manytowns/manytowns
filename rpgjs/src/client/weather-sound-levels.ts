/** Rain can be replaced by a game bed without taking wind or thunder away. */
import type { Showing, Weather } from "../shared/weather.ts";

const HEARD: Partial<Record<Weather, { rain?: number; wind?: number }>> = {
  drizzle: { rain: 0.05 },
  rain: { rain: 0.13 },
  storm: { rain: 0.2, wind: 0.12 },
  snow: { wind: 0.025 },
  wind: { wind: 0.2 },
  ash: { wind: 0.04 },
  dust: { wind: 0.22 },
  embers: { wind: 0.05 },
};

export function weatherSoundLevels(showing: Showing, suppressRain = false) {
  const loud = { rain: 0, wind: 0, storm: 0 };
  for (const [kind, strength] of showing) {
    if (!suppressRain) loud.rain += (HEARD[kind]?.rain ?? 0) * strength;
    loud.wind += (HEARD[kind]?.wind ?? 0) * strength;
  }
  loud.storm = showing.find(([kind]) => kind === "storm")?.[1] ?? 0;
  return loud;
}

/** Keep each active roll's original gain so changing a slider never scales it twice. */
export function activeThunder() {
  const rolls = new Map<(gain: number) => void, number>();
  let level = 1;
  return {
    add(baseGain: number, apply: (gain: number) => void): () => void {
      rolls.set(apply, baseGain);
      apply(baseGain * level);
      return () => {
        rolls.delete(apply);
      };
    },
    look(enabled: boolean, volume: number): void {
      level = enabled ? volume : 0;
      for (const [apply, baseGain] of rolls) apply(baseGain * level);
    },
  };
}
