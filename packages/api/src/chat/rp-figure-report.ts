/** The server resolves the figure and its staff; the page supplies only a report. */
import { byId, closeOnEscape, postScreen } from "./rp-screen.ts";

if (typeof document !== "undefined" && document.getElementById("figure-report")) {
  const asked = new URLSearchParams(location.hash.slice(1));
  const figure = asked.get("id") ?? "";
  const target = asked.get("name") ?? "";
  byId("figure-name").textContent = target;
  const form = byId<HTMLFormElement>("figure-report");
  const submit = byId<HTMLButtonElement>("send-report");
  const state = byId("report-state");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    void postScreen<{ ok: boolean }>("/chat/conduct/report", {
      target,
      figure,
      category: byId<HTMLSelectElement>("category").value,
      body: byId<HTMLTextAreaElement>("reason").value.trim(),
    }).then((result) => {
      state.textContent = result.ok ? "Staff have your report." : result.message;
      if (result.ok) form.hidden = true;
      else submit.disabled = false;
    });
  });
  closeOnEscape();
}
