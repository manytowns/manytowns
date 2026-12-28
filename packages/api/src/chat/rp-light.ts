/**
 * The staff's time and lights screen (browser). It reads and writes shared variables of the room it
 * was opened in; the game client lights the room from them (rpgjs/src/shared/room-light.ts), and must
 * agree with the names and values here.
 */
import { byId as $, closeOnEscape, el, showScreenMessage, wa } from "./rp-screen.ts";

export const TOWN_CLOCK_VARIABLE = "townClock";
export const LIGHT_SWITCHES_VARIABLE = "lightSwitches";
export const REAL_TIME = "real";
/** The room is pitch dark. Only the RPG-JS version has it (rpgjs/src/shared/dark.ts). */
export const PITCH_DARK_VARIABLE = "pitchDark";
/** Kinds of light a room can have, as the switches name them. */
export const LIGHT_KINDS = { window: "Windows", lamp: "Lamps", fire: "Fires" } as const;
export type LightKind = keyof typeof LIGHT_KINDS;
export type LightPosition = "auto" | "on" | "off";

/** What staff picked. The other two are the server's word on what that comes to. */
export const TOWN_WEATHER_VARIABLE = "townWeather";
export const REAL_WEATHER_VARIABLE = "realWeather";
export const WEATHER_NOW_VARIABLE = "weatherNow";
export const REAL_WEATHER = "real";
/** The kinds staff can pick: the everyday ones, then the rare ones. */
export const SKIES = {
  clear: "Clear",
  overcast: "Overcast",
  drizzle: "Drizzle",
  rain: "Rain",
  storm: "Storm",
  snow: "Snow",
  fog: "Fog",
  wind: "Wind",
  dust: "Dust storm",
  ash: "Ash fall",
  embers: "Embers",
  greenfog: "Green fog",
  fireflies: "Fireflies",
} as const;
export type Sky = keyof typeof SKIES;

const TOWN_TIME_ZONE = "America/New_York";

/** 1230 -> "20:30", the way the town's clock variable holds an hour. */
export function clockValue(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** Minutes past midnight, or null while the town follows the real time. */
export function chosenMinutes(value: unknown): number | null {
  const match = typeof value === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** 1230 -> "8:30 PM" */
export function hourLabel(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  const minute = String(minutes % 60).padStart(2, "0");
  return `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
}

export function realMinutes(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TOWN_TIME_ZONE,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return read("hour") * 60 + read("minute");
}

export const pickedSky = (value: unknown): Sky | null =>
  typeof value === "string" && Object.hasOwn(SKIES, value) ? (value as Sky) : null;

/** Where the weather comes from, under its name. */
export function skySource(picked: Sky | null, real: unknown): string {
  if (picked) {
    const night = picked === "fireflies" ? " They only show after dark." : "";
    return `Held until somebody changes it.${night}`;
  }
  const { place, at } = (real || {}) as { place?: string; at?: string };
  if (!place) return "This town follows no real place, so it stays clear.";
  if (!at) return `No word from ${place} right now, so it stays clear.`;
  return `Real weather in ${place}, seen at ${hourLabel(realMinutes(new Date(at)))}`;
}

type Switches = Record<string, unknown>;
const switchesFrom = (value: unknown): Switches =>
  typeof value === "object" && value !== null ? { ...(value as Switches) } : {};

export function positionOf(value: unknown, kind: LightKind): LightPosition {
  const position = switchesFrom(value)[kind];
  return position === "on" || position === "off" ? position : "auto";
}

/** The switches with one kind changed; single lights a script has set stay. */
export function withPosition(value: unknown, kind: LightKind, position: LightPosition): Switches {
  const next = switchesFrom(value);
  if (position === "auto") delete next[kind];
  else next[kind] = position;
  return next;
}

function start(): void {
  const state = wa()!.state;
  const slider = $<HTMLInputElement>("slider");
  const radios = new Map<string, HTMLInputElement>();

  const showClock = (dragged?: number) => {
    const chosen = dragged ?? chosenMinutes(state.loadVariable(TOWN_CLOCK_VARIABLE));
    const minutes = chosen ?? realMinutes(new Date());
    $("hour").textContent = hourLabel(minutes);
    $("following").textContent = chosen === null ? "Real time, Eastern" : "Held at this hour";
    slider.setAttribute("aria-valuetext", hourLabel(minutes));
    if (dragged === undefined) slider.value = String(minutes);
    $<HTMLButtonElement>("real").disabled = chosen === null;
  };
  const showLights = () => {
    const switches = state.loadVariable(LIGHT_SWITCHES_VARIABLE);
    for (const kind of Object.keys(LIGHT_KINDS) as LightKind[]) {
      radios.get(`${kind}:${positionOf(switches, kind)}`)!.checked = true;
    }
  };
  const showWeather = () => {
    const picked = pickedSky(state.loadVariable(TOWN_WEATHER_VARIABLE));
    const now = picked ?? pickedSky(state.loadVariable(WEATHER_NOW_VARIABLE)) ?? "clear";
    $("sky").textContent = SKIES[now];
    $("sky-from").textContent = skySource(picked, state.loadVariable(REAL_WEATHER_VARIABLE));
    radios.get(`sky:${picked ?? REAL_WEATHER}`)!.checked = true;
  };
  const showDark = () => {
    $<HTMLInputElement>("pitch-dark").checked = state.loadVariable(PITCH_DARK_VARIABLE) === true;
  };
  const save = async (name: string, value: unknown) => {
    try {
      await state.saveVariable(name, value);
      $("problem").textContent = "";
    } catch (error) {
      console.error("Light: could not save", error);
      $("problem").textContent = "That did not save. Close this and open it again.";
    }
    if (name === TOWN_CLOCK_VARIABLE) showClock();
    else if (name === TOWN_WEATHER_VARIABLE) showWeather();
    else if (name === PITCH_DARK_VARIABLE) showDark();
    else showLights();
  };

  for (const [kind, label] of Object.entries(LIGHT_KINDS) as [LightKind, string][]) {
    const choices = el("div");
    for (const position of ["auto", "on", "off"] as const) {
      const radio = el("input");
      radio.type = "radio";
      radio.name = kind;
      radio.addEventListener("change", () => {
        const switches = state.loadVariable(LIGHT_SWITCHES_VARIABLE);
        void save(LIGHT_SWITCHES_VARIABLE, withPosition(switches, kind, position));
      });
      radios.set(`${kind}:${position}`, radio);
      const name = position[0]!.toUpperCase() + position.slice(1);
      choices.append(el("label", "", radio, el("span", "", name)));
    }
    $("kinds").append(el("fieldset", "kind", el("legend", "", label), choices));
  }
  // Most rooms of a module have no lamps of their own.
  const hasLamps = state.hasVariable(LIGHT_SWITCHES_VARIABLE);
  $("lamps").hidden = !hasLamps;
  if (hasLamps) {
    showLights();
    state.onVariableChange(LIGHT_SWITCHES_VARIABLE).subscribe(showLights);
  }
  if (state.hasVariable(PITCH_DARK_VARIABLE)) {
    $("darkness").hidden = false;
    showDark();
    const dark = $<HTMLInputElement>("pitch-dark");
    dark.addEventListener("change", () => void save(PITCH_DARK_VARIABLE, dark.checked));
    state.onVariableChange(PITCH_DARK_VARIABLE).subscribe(showDark);
  }

  // Only a town out of doors has a clock; a room inside is lit by its own lamps.
  if (state.hasVariable(TOWN_CLOCK_VARIABLE)) {
    $("clock").hidden = false;
    showClock();
    slider.addEventListener("input", () => showClock(Number(slider.value)));
    slider.addEventListener(
      "change",
      () => void save(TOWN_CLOCK_VARIABLE, clockValue(Number(slider.value))),
    );
    $("real").addEventListener("click", () => void save(TOWN_CLOCK_VARIABLE, REAL_TIME));
    state.onVariableChange(TOWN_CLOCK_VARIABLE).subscribe(() => showClock());
    window.setInterval(() => {
      if (document.activeElement !== slider) showClock();
    }, 20_000);
  }

  if (state.hasVariable(TOWN_WEATHER_VARIABLE)) {
    $("weather").hidden = false;
    $("title").textContent = "Time, weather and lights";
    const choices = { [REAL_WEATHER]: "Follow the real weather", ...SKIES };
    for (const [kind, label] of Object.entries(choices)) {
      const radio = el("input");
      radio.type = "radio";
      radio.name = "sky";
      radio.addEventListener("change", () => void save(TOWN_WEATHER_VARIABLE, kind));
      radios.set(`sky:${kind}`, radio);
      $("skies").append(el("label", "", radio, el("span", "", label)));
    }
    showWeather();
    for (const name of [TOWN_WEATHER_VARIABLE, REAL_WEATHER_VARIABLE, WEATHER_NOW_VARIABLE]) {
      state.onVariableChange(name).subscribe(showWeather);
    }
  }
  document.body.dataset.state = "ok";
}

if (typeof document !== "undefined" && document.getElementById("light")) {
  closeOnEscape();
  void (async () => {
    await wa()?.onInit?.();
    start();
  })().catch((error) => {
    console.error("Light: could not start", error);
    showScreenMessage(["Not available here", "This room's lights can't be changed."]);
  });
}
