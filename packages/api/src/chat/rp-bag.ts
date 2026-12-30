/** The empty bag page has no inventory to load. */
import { closeOnEscape } from "./rp-screen.ts";

if (typeof document !== "undefined") {
  closeOnEscape();
  document.body.dataset.state = "ok";
}
