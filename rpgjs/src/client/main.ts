import "../style.css";
import { comeBack, ticketLeft } from "./again";
import { askIn, play, Refused } from "./game";
import { startOver, wayHome } from "./settings";

// The game before this one had a helper that may still sit in the browser.
void navigator.serviceWorker
  ?.getRegistrations()
  .then((all) => all.forEach((one) => void one.unregister()));

/** Longer than the slowest of the ways it opens (style.css). */
const OPEN_MS = 3500;
const cover = document.getElementById("cover")!;
let isStopped = false;
function stop(title: string, text: string, again: string) {
  isStopped = true;
  const heading = document.getElementById("cover-title")!;
  heading.textContent = title;
  heading.className = "";
  document.getElementById("cover-text")!.textContent = text;
  const button = document.getElementById("cover-again") as HTMLButtonElement;
  button.textContent = again;
  button.hidden = false;
  button.onclick = () => location.reload();
  document.getElementById("cover-home")!.hidden = false;
  // A message or the settings would lie on top of it and take every press.
  for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
  cover.className = "";
  cover.hidden = false;
}

try {
  const entrance = await askIn(location.pathname + location.hash, { left: ticketLeft() });
  if (entrance) {
    let isRemoved = false;
    await play(entrance, (room, at, removed) => {
      if (isRemoved) return;
      if (removed) {
        isRemoved = true;
        return stop("You were removed from the room", removed, "Come back in");
      }
      const isTrying = comeBack(room, at);
      stop(
        "You lost the connection",
        isTrying
          ? "Your character is safe. The game brings you back as soon as it answers."
          : "Your character is safe. Come back in when you are ready.",
        isTrying ? "Try now" : "Come back in",
      );
    });
    // The picture comes up out of the dark, slowly for somebody who wakes up here.
    if (!isStopped) cover.classList.add(entrance.wakesUp ? "wakes" : "opens");
    const isOpen = () => {
      if (isStopped) return;
      cover.hidden = true;
      cover.className = "";
    };
    cover.addEventListener("animationend", isOpen, { once: true });
    // Without the animation, or in a tab behind another.
    setTimeout(isOpen, OPEN_MS);
  }
} catch (error) {
  if (error instanceof Refused) {
    stop(error.title, error.message, "Try again");
    const home = document.getElementById("cover-home") as HTMLAnchorElement;
    if (error.who.isGuest) wayHome(home);
    if (error.who.isVisitor) startOver(home);
    // Their character is gone, so trying again leads nowhere.
    if (error.who.isOver) document.getElementById("cover-again")!.hidden = true;
  } else {
    console.error(error);
    stop("The game didn't answer", "Try again in a moment.", "Try again");
  }
}
