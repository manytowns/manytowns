/**
 * The strip in the chat panel that says which NPC a player is playing, or has been
 * assigned while a game is on, and opens it.
 *
 * What it says comes from the room's map script, which asks the api every half
 * minute (packages/wa-maps/client/chat-panel-script.ts) and leaves the answer in one
 * of this player's own variables.
 */
import { goToTurn, type NpcHere } from "./rp-npc.ts";
import { byId, postScreen, wa } from "./rp-screen.ts";

const NPC_STATE = "manytownsNpc";
const TOLD_MS = 60_000;

export function stripLine(here: NpcHere): string {
  if (here.playing) return `Playing ${here.playing.name}`;
  const [first, ...others] = here.assigned;
  if (here.isStaff || !here.isGameOn || !first) return "";
  return others.length > 0
    ? `Assigned NPCs: ${others.length + 1}. Open`
    : `Assigned NPC: ${first.name}. Open`;
}

async function start(strip: HTMLElement): Promise<void> {
  let here: NpcHere | undefined;
  let told: string | undefined;
  const say = (line: string) => {
    told = line;
    byId("rp-npc-told").textContent = line;
    byId("rp-npc-told").hidden = false;
    window.setTimeout(() => (byId("rp-npc-told").hidden = true), TOLD_MS);
  };
  const show = (now: NpcHere | undefined) => {
    if (!now) return;
    here = now;
    const line = stripLine(now);
    strip.hidden = !line;
    byId("rp-npc-open").textContent = line;
    byId("rp-npc-out").hidden = !now.playing;
    if (now.told && now.told !== told) say(now.told);
  };
  byId("rp-npc-open").addEventListener("click", () => {
    wa()?.ui?.modal?.openModal?.({
      title: "Play an NPC",
      src: new URL(`/chat/npc${here?.playing ? `#${here.playing.npc}` : ""}`, location.href).href,
      position: "left",
      allow: null,
      allowApi: true,
    });
  });
  const out = byId<HTMLButtonElement>("rp-npc-out");
  out.addEventListener("click", () => {
    if (here?.playingPlaced) {
      byId("rp-npc-open").click();
      return;
    }
    out.disabled = true;
    void postScreen<{ go: string }>("/chat/npc/out", {}).then((answer) => {
      if (answer.ok) return goToTurn(answer.body.go);
      out.disabled = false;
      say(answer.message);
    });
  });
  await wa()?.onInit?.();
  const state = wa()?.player?.state;
  state?.onVariableChange?.(NPC_STATE)?.subscribe?.(show);
  show(state?.loadVariable?.(NPC_STATE));
}

const strip = typeof document === "undefined" ? null : byId("rp-npc-strip");
if (strip) void start(strip);
