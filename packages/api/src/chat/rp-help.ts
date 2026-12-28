/** The Help page of a game that adds nothing to it. */
import { startGuide } from "./rp-guide.ts";

if (typeof document !== "undefined" && document.getElementById("guide")) startGuide();
