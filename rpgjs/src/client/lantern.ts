/** A light anybody can carry, offered where it is pitch dark. It costs nothing and changes no roll. */
export function lanternButton(send: (isLit: boolean) => void) {
  const button = document.getElementById("lantern")!;
  let isLit = false;
  let isOffered = false;
  const label = button.querySelector("span")!;
  const show = () => {
    button.hidden = !isOffered;
    button.setAttribute("aria-pressed", String(isLit));
    button.title = isLit ? "Put your lantern out" : "Light a lantern";
    button.setAttribute("aria-label", button.title);
    // In words until they have one: nobody looks for a button they didn't know of.
    label.textContent = isLit ? "" : button.title;
  };
  button.onclick = ({ detail }) => {
    // A mouse or finger gives the keys back to the game, or Space would press it again.
    if (detail > 0) button.blur();
    isLit = !isLit;
    send(isLit);
    show();
  };
  return {
    isLit: () => isLit && isOffered,
    /** Often. `isDark`: it is pitch dark where they are. */
    look(isDark: boolean): void {
      if (isDark === isOffered) return;
      isOffered = isDark;
      // Everybody there has to hear of a light that was already burning.
      if (isDark && isLit) send(true);
      show();
      // It may stand on a small page there.
      dispatchEvent(new Event("resize"));
    },
    /** Whoever hides puts it out. Lighting it again gives them away. */
    putOut(): void {
      if (!isLit) return;
      isLit = false;
      send(false);
      show();
    },
    /** In the next room nobody knows of it yet. */
    leave(): void {
      isOffered = false;
    },
  };
}
