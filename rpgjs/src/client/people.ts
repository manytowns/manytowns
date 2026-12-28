/** What a player can do with another one's figure, and with their own microphone. */
import type { Person } from "./scripts";
import { hasVoice } from "./settings";

const $ = (id: string) => document.getElementById(id)!;

const BLOCKED = "manytowns-blocked";
const blocked = new Set<string>(JSON.parse(localStorage.getItem(BLOCKED) ?? "[]"));
/** They can't hear each other. It is kept in this browser and nobody is told. */
export const isBlocked = (uuid: string): boolean => blocked.has(uuid);
function block(uuid: string, on: boolean): void {
  if (on) blocked.add(uuid);
  else blocked.delete(uuid);
  localStorage.setItem(BLOCKED, JSON.stringify([...blocked]));
}

const NPC = "npc:";
/** As our own server knows them. */
export const accountOf = (uuid: string): string =>
  uuid.startsWith(NPC) ? uuid.slice(NPC.length) : uuid;

interface Choice {
  label: string;
  act: () => void;
}

export function personMenu() {
  const box = $("person");
  let about = "";
  let pressed = new DOMPoint();
  const close = () => {
    about = "";
    box.hidden = true;
  };
  function row(label: string, press: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = press;
    return button;
  }
  const last = (label: string, act: () => void) =>
    row(label, () => {
      close();
      act();
    });
  /** Beside where they were pressed, and whole on the screen. */
  function lay(): void {
    const { width, height } = box.parentElement!.getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(pressed.x, width - box.offsetWidth - 8))}px`;
    box.style.top = `${Math.max(8, Math.min(pressed.y, height - box.offsetHeight - 120))}px`;
  }
  /** On top of the others. They come one by one, so what is there stays above the screen's edge. */
  function add(button: HTMLElement): void {
    $("person-actions").prepend(button);
    lay();
  }
  /** The menu itself, or in its place the list one of its rows opens. */
  function show(title: string, choices?: Choice[]): void {
    $("person-name").textContent = title;
    $("person-actions").hidden = !!choices;
    $("person-choices").hidden = !choices;
    $("person-choices").replaceChildren(
      ...(choices ?? []).map(({ label, act }) => last(label, act)),
    );
    lay();
  }
  $("person-close").onclick = close;
  addEventListener("keydown", ({ key }) => key === "Escape" && close());
  addEventListener("pointerdown", ({ target }) => !box.contains(target as Node) && close(), true);
  return {
    close,
    /** Whoever left can't be done anything with. */
    left: (id: string) => id === about && close(),
    /** `at` is where on the screen they were pressed. */
    open({ id, uuid, name, isNpc }: Pick<Person, "id" | "uuid" | "name" | "isNpc">, at: DOMPoint) {
      about = id;
      pressed = at;
      $("person-actions").replaceChildren();
      const on = !isBlocked(uuid);
      if (!isNpc && hasVoice())
        add(last(on ? "Block their voice" : "Unblock their voice", () => block(uuid, on)));
      box.hidden = false;
      show(name);
    },
    /** Something a script or page offers for whoever the menu is about. */
    offer(id: string, label: string, act: () => void): void {
      if (id === about) add(last(label, act));
    },
    /** One row for things of a kind. Pressed, it makes way for them, under this title. */
    offerChoices(id: string, label: string, title: string, choices: Choice[]): void {
      if (id !== about) return;
      const name = $("person-name").textContent!;
      const button = row(label, () => {
        show(title, choices);
        const back = row("Back", () => {
          show(name);
          button.focus();
        });
        $("person-choices").append(back);
        lay();
        $("person-choices").querySelector("button")!.focus();
      });
      button.className = "more";
      add(button);
    },
  };
}

/** Read by whoever turns their microphone or camera on while the voice server doesn't answer. */
export const VOICE_LOST = {
  title: "Voice isn't working right now",
  text: "Nobody can hear or see you at the moment. We keep trying, so try again in a minute.",
  /** For somebody who had theirs on. It stays on. */
  went: "Nobody can hear or see you at the moment. What you turned on stays on, and works again by itself.",
} as const;

/** Off until they turn it on, also after a reload, so nobody is heard without knowing it. */
export function microphone(
  speak: (on: boolean) => Promise<void>,
  tell: (title: string, text: string) => void,
  isLost: () => boolean,
) {
  const button = $("mic") as HTMLButtonElement;
  let isOn = false;
  /** Staff turned it off. They can turn it on again. */
  const mute = async () => {
    if (!isOn) return;
    isOn = false;
    await speak(false);
    show();
    tell("Staff turned your microphone off", "Turn it on again when you want to talk.");
  };
  const show = () => {
    button.setAttribute("aria-pressed", String(isOn));
    if (isLost())
      button.title = isOn ? `${VOICE_LOST.title}. Turn your microphone off` : VOICE_LOST.title;
    else button.title = isOn ? "Your microphone is on. Turn it off" : "Turn your microphone on";
    button.setAttribute("aria-label", button.title);
  };
  button.onclick = async () => {
    if (!isOn && isLost()) return tell(VOICE_LOST.title, VOICE_LOST.text);
    button.disabled = true;
    try {
      await speak(!isOn);
      isOn = !isOn;
    } catch {
      isOn = false;
      tell(
        "We can't use your microphone",
        "Allow it for this site in your browser, then press the button again. You can hear others without it.",
      );
    }
    button.disabled = false;
    show();
  };
  show();
  /** They picked another one under Settings. */
  const again = () => void (isOn && speak(true).catch(mute));
  return { mute, again, show };
}
