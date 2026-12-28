/**
 * The staff's screen for the stage in the room they stand in (browser), and the rules it
 * shares with the chat panel. Who may speak is a game shared variable that only
 * staff may write. Names and rules must agree with packages/wa-maps/src/stage.ts.
 */
import { byId as $, closeOnEscape, el, showScreenMessage, wa } from "./rp-screen.ts";

export const STAGE_CROWD_AREA = "stage-crowd";
export const STAGE_RULES_VARIABLE = "stageRules";
export const STAGE_LIVE_VARIABLE = "stageLive";
export const STAGE_LIMIT_MS = 3 * 60 * 60_000;

interface Called {
  uuid: string;
  name: string;
}
export interface StageRules {
  at: number;
  called: Called[];
}

/** Who staff called up, or null while anybody may speak. */
export function limitIn(rules: unknown, now: number): StageRules | null {
  const { at, called } = (rules ?? {}) as Partial<StageRules>;
  if (typeof at !== "number" || !Array.isArray(called) || now - at >= STAGE_LIMIT_MS) return null;
  return { at, called };
}

const standing = (live: unknown): [uuid: string, id: unknown][] =>
  typeof live === "object" && live !== null ? Object.entries(live) : [];

/** Whether the player the game knows by this id is being heard from the stage. */
export function isOnStage(
  { live, rules }: { live: unknown; rules: unknown },
  playerId: number | undefined,
  now: number,
): boolean {
  const uuid = standing(live).find(([, id]) => playerId !== undefined && id === playerId)?.[0];
  if (uuid === undefined) return false;
  const limit = limitIn(rules, now);
  return !limit || limit.called.some((called) => called.uuid === uuid);
}

export function stageOf(api: { state?: { loadVariable?: (name: string) => unknown } }) {
  const read = (name: string) => api.state?.loadVariable?.(name);
  return { live: read(STAGE_LIVE_VARIABLE), rules: read(STAGE_RULES_VARIABLE) };
}

export interface Person extends Called {
  x: number;
  y: number;
  up: boolean;
}

/** Everybody the search finds: called up first, then on stage, then the nearest. */
export function peopleToCall(
  people: Person[],
  called: readonly Called[],
  me: { x: number; y: number },
  find: string,
): Person[] {
  const isCalled = ({ uuid }: Called) => called.some((one) => one.uuid === uuid);
  const away = ({ x, y }: Person) => Math.hypot(x - me.x, y - me.y);
  // Somebody called up who has walked off is still on the list.
  const gone = called
    .filter(({ uuid }) => people.every((person) => person.uuid !== uuid))
    .map((one) => ({ ...one, x: me.x, y: me.y, up: false }));
  return [...people, ...gone]
    .filter(({ name }) => name.toLowerCase().includes(find.trim().toLowerCase()))
    .sort(
      (a, b) =>
        Number(isCalled(b)) - Number(isCalled(a)) ||
        Number(b.up) - Number(a.up) ||
        away(a) - away(b),
    );
}

async function start(): Promise<void> {
  const api = wa()!;
  const find = $<HTMLInputElement>("find");
  await api.players.configureTracking({ players: true, movement: true });
  let me = await api.player.getPosition();

  const people = (): Person[] => {
    const up = new Set(standing(stageOf(api).live).map(([uuid]) => uuid));
    const others = [...api.players.list()] as {
      uuid: string;
      name: string;
      position: { x: number; y: number };
    }[];
    return [{ uuid: api.player.uuid, name: api.player.name, position: me }, ...others].map(
      ({ uuid, name, position }) => ({ uuid, name, ...position, up: up.has(uuid) }),
    );
  };
  const limit = () => limitIn(stageOf(api).rules, Date.now());

  const draw = () => {
    const now = limit();
    $<HTMLInputElement>(now ? "called" : "anybody").checked = true;
    $("who").hidden = !now;
    $("note").textContent = !now
      ? "Whoever stands on the stage is heard by everybody around it."
      : now.called.length > 0
        ? "Only the people picked here are heard. It opens to anybody again after three hours."
        : "Nobody is heard from the stage now. Pick who speaks, or open it to anybody.";
    if (!now) return;
    const focused = document.activeElement?.id;
    const found = peopleToCall(people(), now.called, me, find.value);
    $("people").replaceChildren(
      ...found.map((person) => {
        const box = el("input");
        box.type = "checkbox";
        box.id = `p-${person.uuid}`;
        box.checked = now.called.some(({ uuid }) => uuid === person.uuid);
        box.addEventListener("change", () => {
          const rest = (limit()?.called ?? []).filter(({ uuid }) => uuid !== person.uuid);
          const { uuid, name } = person;
          void save(box.checked ? [...rest, { uuid, name }] : rest);
        });
        const you = person.uuid === api.player.uuid ? " (you)" : "";
        const where = person.up ? el("span", "dim", "on the stage") : "";
        return el("label", "", box, el("span", "name", person.name + you), where);
      }),
    );
    $("nobody").hidden = found.length > 0;
    if (focused?.startsWith("p-")) document.getElementById(focused)?.focus();
  };

  const save = async (called: Called[] | null) => {
    try {
      const at = Date.now();
      await api.state.saveVariable(STAGE_RULES_VARIABLE, called ? { at, called } : "");
      $("problem").textContent = "";
    } catch (error) {
      console.error("Stage: could not save", error);
      $("problem").textContent = "That did not save. Close this and open it again.";
    }
    draw();
  };

  $("anybody").addEventListener("change", () => void save(null));
  // Whoever is speaking when staff take over keeps speaking.
  $("called").addEventListener("change", () => {
    const up = people().filter((person) => person.up);
    void save(up.map(({ uuid, name }) => ({ uuid, name })));
  });
  $("quiet").addEventListener("click", () => void save([]));
  find.addEventListener("input", draw);
  for (const name of [STAGE_RULES_VARIABLE, STAGE_LIVE_VARIABLE]) {
    api.state.onVariableChange(name).subscribe(draw);
  }
  api.players.onPlayerEnters.subscribe(draw);
  api.players.onPlayerLeaves.subscribe(draw);
  // Not on every step somebody takes: the list would move under the pointer.
  window.setInterval(async () => {
    me = await api.player.getPosition();
    if (!$("people").matches(":hover, :focus-within")) draw();
  }, 5000);
  draw();
  document.body.dataset.state = "ok";
}

if (typeof document !== "undefined" && document.getElementById("stage")) {
  closeOnEscape();
  void (async () => {
    await wa()?.onInit?.();
    await start();
  })().catch((error) => {
    console.error("Stage: could not start", error);
    showScreenMessage(["Not available here", "This room has no stage you can run."]);
  });
}
