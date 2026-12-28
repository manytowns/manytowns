/** The chat panel's one pop-up: a name's menu, who was muted, who to write to, a report. */
import { byId, el } from "./rp-screen.ts";

export function openPopup(title: string, ...children: Node[]): void {
  const popup = byId<HTMLDialogElement>("rp-popup");
  byId("rp-popup-title").textContent = title;
  byId("rp-popup-body").replaceChildren(...children);
  byId("rp-popup-close").onclick = closePopup;
  // The dialog itself is only hit beside its contents.
  popup.onclick = (event) => {
    if (event.target === popup) closePopup();
  };
  if (!popup.open) popup.showModal();
}

export function closePopup(): void {
  byId<HTMLDialogElement>("rp-popup").close();
}

/** One thing to do, with a line on what it does where the name isn't enough. */
export function choice(label: string, act: () => void, note = ""): HTMLButtonElement {
  const button = el("button", "rp-choice", el("b", "", label));
  button.type = "button";
  if (note) button.append(el("span", "", note));
  button.addEventListener("click", act);
  return button;
}

/**
 * Ask for a reason and send it. `send` answers with what to say; when it didn't go
 * through, the words stay in the box.
 */
export function askWhy(
  title: string,
  label: string,
  button: string,
  send: (reason: string) => Promise<{ ok: boolean; message: string }>,
  ...before: Node[]
): void {
  const box = el("textarea");
  box.maxLength = 1000;
  box.rows = 4;
  box.required = true;
  const go = el("button", "", button);
  const state = el("p", "rp-popup-state");
  state.setAttribute("role", "alert");
  const form = el("form", "rp-why", ...before, el("label", "", label, box), go, state);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const reason = box.value.trim();
    if (!reason) return;
    go.disabled = true;
    void send(reason).then(({ ok, message }) => {
      go.disabled = false;
      if (!form.isConnected) return;
      if (ok) openPopup(title, el("p", "", message));
      else state.textContent = message;
    });
  });
  openPopup(title, form);
  box.focus();
}
