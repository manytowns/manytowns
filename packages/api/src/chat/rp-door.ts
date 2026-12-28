/**
 * The keys in a player's bag (browser). Doors themselves speak through the room
 * script's prompts (wa-maps client/chat-panel-script.ts).
 */
import { byId as $, closeOnEscape, el, roomTokenHeader, somebody } from "./rp-screen.ts";

/** A door this character has a key to. */
export interface HeldDoor {
  id: string;
  name: string;
  /** The room it stands in, when that room is registered. */
  room: string | null;
  owner: boolean;
  /** Who else has a key, by the names they were given it under. Filled for owners only. */
  keys: string[];
}

export type DoorState = "open" | "locked" | "unsure";
export interface DoorReply {
  state?: DoorState;
  url?: string;
  doors?: HeldDoor[];
  /** The others in the room, by the names they are seen under. */
  here?: string[];
  message?: string;
  /** At a locked door: the player could show forged papers. */
  papers?: boolean;
}

/** Read a door route, or post to it. Null when the answer never came. */
async function ask(path: string, body?: object): Promise<DoorReply | null> {
  try {
    const response = await fetch(`/chat/doors/${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        ...(await roomTokenHeader()),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const reply = (await response.json()) as DoorReply;
    return response.ok || reply.message ? reply : null;
  } catch {
    return null;
  }
}

const METALS = ["brass", "iron", "rust"];
/** Always the same one for a door, so that a key is known by its look. */
const metalOf = (door: string) => METALS[parseInt(door.slice(0, 4), 16) % METALS.length]!;

async function startKeys(): Promise<void> {
  const list = $("keys");
  const say = $("say");
  let here: string[] = [];

  const change = async (path: string, body: object) => {
    const reply = await ask(path, body);
    say.textContent = reply?.message ?? (reply ? "" : "That didn't go through. Try again.");
    if (reply?.doors) show(reply.doors);
  };

  function owned(door: HeldDoor): HTMLElement[] {
    const without = here.filter((name) => !door.keys.includes(name));
    const holders = door.keys.map((holder) => {
      const back = el("button", "", "Take back");
      back.type = "button";
      back.setAttribute("aria-label", `Take back ${holder}'s key`);
      back.addEventListener("click", () => void change("take", { door: door.id, name: holder }));
      return el("li", "", el("span", "", holder), back);
    });
    return [
      el("p", "dim", holders.length ? "Has a key:" : "Nobody else has a key."),
      ...(holders.length ? [el("ul", "", ...holders)] : []),
      without.length
        ? somebody(
            "Give a key",
            without,
            (target) => void change("give", { door: door.id, target }),
          )
        : el("p", "dim", "To give somebody a key, press them wherever you meet."),
    ];
  }

  function show(doors: HeldDoor[]): void {
    list.replaceChildren(
      ...(doors.length
        ? doors.map((door) =>
            el(
              "section",
              `key k-${metalOf(door.id)}`,
              el("i"),
              el(
                "div",
                "tag",
                el("h2", "", door.name),
                el(
                  "p",
                  "dim",
                  [door.room, door.owner ? "You own this door." : "You carry a key."]
                    .filter(Boolean)
                    .join(". "),
                ),
                ...(door.owner ? owned(door) : []),
              ),
            ),
          )
        : [
            el(
              "p",
              "dim",
              "No keys. The key to a home or shop of yours, and any you are given, hang here.",
            ),
          ]),
    );
  }

  const reply = await ask("keys.json");
  here = reply?.here ?? [];
  if (reply?.doors) show(reply.doors);
  else say.textContent = "Your keys couldn't be read. Close this and open it again.";
  document.body.dataset.state = "ok";
}

if (typeof document !== "undefined" && document.getElementById("held-keys")) {
  void startKeys();
  closeOnEscape();
}
