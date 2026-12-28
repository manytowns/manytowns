/** Staff's plain list of who is here (whos-here.ts), for a game without a page of its own for it. */
import type { HereView } from "../whos-here.ts";
import { byId, closeOnEscape, el, fetchScreen, showScreenMessage } from "./rp-screen.ts";

const POLL_MS = 30_000;

/** The people here first, then who signed up and isn't. */
export const inOrder = ({ people }: HereView) => [
  ...people.filter(({ room }) => room !== null),
  ...people.filter(({ room }) => room === null),
];

async function load(): Promise<void> {
  const read = await fetchScreen<HereView>("/chat/game/here.json");
  if (read.state !== "ok") {
    if (document.body.dataset.state === "ok") return;
    showScreenMessage(
      read.state === "signed_out"
        ? ["This is for staff", "Reload the game if you should be signed in as staff."]
        : ["We couldn't read the list", "Try again in a minute."],
      read.state === "signed_out" ? undefined : () => void load(),
    );
    return;
  }
  const people = inOrder(read.body);
  if (people.length === 0) return showScreenMessage(["Nobody is here yet", "They show up here."]);
  const rows = people.map(({ name, character, playing, room }) =>
    el(
      "li",
      room ? "" : "dim",
      el("span", "", `${character} (${name})${playing ? `, playing ${playing}` : ""}`),
      el("span", "dim", room ?? "Signed up, not here"),
    ),
  );
  byId("who").replaceChildren(el("ul", "", ...rows));
  document.body.dataset.state = "ok";
}

if (typeof document !== "undefined" && document.getElementById("who")) {
  closeOnEscape();
  void load();
  setInterval(() => void load(), POLL_MS);
}
