/** Staff direct a scene on the map; the server checks every order again. */
import type { Point } from "../world/room";
import { canDirectFigures } from "../shared/placed-figures.ts";
import { onMap, onScreen } from "./screen";
import {
  boxFigures,
  finishFigureGesture,
  mayDirectFigure,
  moveFigureGesture,
  pickFigure,
  figureSummary,
  type FigureGesture,
} from "./figure-selection.ts";
export interface DirectedFigure {
  id: string;
  name: string;
  isMine: boolean;
  revision: number;
  steppedInBy: string | null;
  isWalking: boolean;
  why: string | null;
}
export interface DirectRoom {
  pagesUrl: string;
  url: string;
  token: string;
  tags: string[];
  width: number;
  height: number;
}
export interface VisibleFigure {
  id: string;
  at: Point;
}
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
const field = (node: EventTarget | null) =>
  node instanceof Element && !!node.closest("input, textarea, select, [contenteditable]");
const isStaff = (room: DirectRoom | undefined) => !!room && canDirectFigures(room.tags);
const refusal = (body: any, otherwise: string): string =>
  [body?.message, body?.why, body?.error].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  ) ?? otherwise;
export function directFigures(game: {
  visible(): VisibleFigure[];
  hit(x: number, y: number): string | undefined;
  blocked(): boolean;
  hold(on: boolean): void;
  pan(by: Point): void;
  look(at: Point): void;
  back(): void;
  me(): Point | undefined;
  selected(ids: string[], notice?: string): void;
}) {
  const ground = document.getElementById("rpg")!;
  const bar = make("section");
  bar.id = "direct-figures";
  bar.hidden = true;
  bar.setAttribute("aria-label", "Direct figures");
  const count = make("span", "0 picked");
  const status = make("p");
  status.setAttribute("role", "status");
  const summary = make("p");
  summary.id = "direct-summary";
  summary.setAttribute("role", "status");
  const actions = make("div");
  actions.className = "direct-actions";
  const button = (text: string, act: (event: MouseEvent) => void) => {
    const node = make("button", text);
    node.type = "button";
    node.addEventListener("click", act);
    return node;
  };
  const move = button("Move", () => aimAt("walk"));
  const stop = button("Stop", () => void stopSelected());
  const face = button("Face here", () => aimAt("face"));
  const list = button("Back to list", () => end());
  const retry = button("Try again", () => void refresh());
  retry.hidden = true;
  const tools = make("details");
  tools.append(make("summary", "Say / view"));
  const view = make("div");
  view.className = "direct-actions";
  view.append(button("Find selected", findSelected), button("Back to me", game.back));
  const speak = make("form");
  const speakerLabel = make("label", "Speak as");
  const speaker = make("select");
  speaker.id = "direct-speaker";
  speakerLabel.append(speaker);
  const lineLabel = make("label", "Say a line");
  const line = make("input");
  const speechState = make("p");
  speechState.id = "direct-speech-state";
  speechState.setAttribute("role", "status");
  speechState.hidden = true;
  line.id = "direct-line";
  line.maxLength = 200;
  line.required = true;
  lineLabel.append(line);
  const say = make("button", "Say");
  say.type = "submit";
  speak.append(speakerLabel, lineLabel, speechState, say);
  tools.append(view, speak);
  actions.append(move, stop, face, list, retry);
  const top = make("div");
  top.className = "direct-heading";
  top.append(make("strong", "Direct figures"), count);
  const content = make("div");
  content.className = "direct-content";
  content.append(status, summary, tools);
  bar.append(top, actions, content);
  document.body.append(bar);
  const overlay = make("div");
  overlay.id = "direct-figure-marks";
  overlay.hidden = true;
  overlay.setAttribute("aria-hidden", "true");
  document.body.append(overlay);
  const rectangle = make("div");
  rectangle.id = "direct-selection-box";
  rectangle.hidden = true;
  document.body.append(rectangle);
  const goal = make("div");
  goal.id = "direct-destination";
  goal.hidden = true;
  overlay.append(goal);
  const rings = new Map<string, HTMLElement>();
  let room: DirectRoom | undefined;
  let roster: DirectedFigure[] = [],
    selected: string[] = [];
  let active = false,
    busy = false,
    failed = false,
    loaded = false,
    epoch = 0,
    entry = 0;
  let refreshing: Promise<boolean> | undefined;
  let readGeneration = 0,
    visit = 0,
    intent = 0;
  let stopping: { room: DirectRoom; visit: number; intent: number } | undefined;
  let pendingSay: { room: DirectRoom; visit: number } | undefined;
  let speechWarning = "";
  let restore: (() => void) | undefined;
  let gesture: FigureGesture | undefined;
  let space = false;
  let aim: "walk" | "face" | undefined;
  let cursor: Point | undefined;
  let destination: { at: Point; text: string; failed?: boolean } | undefined;
  let speakerKey = "";
  let discardClickUntil = 0;
  const pointers = new Set<number>();
  const cancelledPointers = new Set<number>();
  const picked = () => roster.filter(({ id }) => selected.includes(id));
  const canDirect = () =>
    loaded && !failed && picked().length > 0 && picked().every(mayDirectFigure);
  const tell = (text: string) => (status.textContent = text);
  const storageKey = () =>
    room && `manytowns-figure-selection:${new URL(room.pagesUrl).origin}:${room.url}`;
  function saveSelection(): void {
    const key = storageKey();
    if (key)
      try {
        sessionStorage.setItem(key, JSON.stringify(selected));
      } catch {
        /* Storage is optional. */
      }
  }
  function changed(force = false, reconcile = false): void {
    const available = new Set(roster.map(({ id }) => id));
    const next = reconcile ? selected.filter((id) => available.has(id)) : selected;
    const differs = selected.join() !== next.join();
    selected = next;
    if (differs) {
      aim = undefined;
      cursor = undefined;
      destination = undefined;
    }
    saveSelection();
    render();
    if (force || differs) game.selected([...selected]);
  }
  function select(ids: readonly string[]): void {
    const next = [
      ...new Set(ids.filter((id) => typeof id === "string" && id.startsWith("placed:"))),
    ];
    if (next.length !== selected.length || next.some((id) => !selected.includes(id))) {
      aim = undefined;
      cursor = undefined;
      destination = undefined;
    }
    selected = next;
    changed(true);
  }
  function render(): void {
    const figures = picked();
    count.textContent = `${selected.length} picked`;
    const sceneSummary = figureSummary(figures);
    if (summary.textContent !== sceneSummary) summary.textContent = sceneSummary;
    const allowed = canDirect();
    move.disabled = face.disabled = !allowed || busy || !!stopping;
    stop.disabled = !allowed || !!stopping;
    say.disabled = !allowed || busy || !!stopping || !!pendingSay;
    speechState.textContent = pendingSay ? "A line is being sent." : speechWarning;
    speechState.hidden = !speechState.textContent;
    retry.hidden = !failed;
    move.setAttribute("aria-pressed", String(aim === "walk"));
    face.setAttribute("aria-pressed", String(aim === "face"));
    const key = figures.map(({ id, name }) => `${id}:${name}`).join("|");
    if (key !== speakerKey) {
      speakerKey = key;
      const was = speaker.value;
      speaker.replaceChildren(...figures.map(({ id, name }) => new Option(name, id)));
      if (figures.length > 1) speaker.append(new Option(`All ${figures.length} picked`, "all"));
      if (figures.some(({ id }) => id === was)) speaker.value = was;
      else if (figures[0]) speaker.value = figures[0].id;
    }
    const named = figures.find(({ id }) => id === speaker.value);
    say.textContent =
      speaker.value === "all"
        ? `Say as all ${figures.length}`
        : `Say as ${named?.name ?? "figure"}`;
  }
  speaker.addEventListener("change", render);
  speak.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = line.value;
    if (!text.trim()) return;
    const ids = speaker.value === "all" ? [...selected] : [speaker.value];
    void order("say", { text: text.trim() }, ids).then((sent) => {
      if (sent && line.value === text) line.value = "";
    });
  });
  async function request(
    path: string,
    body?: unknown,
    now = room,
  ): Promise<{ ok: boolean; status: number; body: any }> {
    if (!now) throw new Error("The room changed.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), body === undefined ? 5000 : 10000);
    try {
      const response = await fetch(new URL(`/chat/npc${path}`, now.pagesUrl), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "X-Room-Token": now.token,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
      return { ok: response.ok, status: response.status, body: await response.json() };
    } finally {
      clearTimeout(timer);
    }
  }
  function clearSpeech(): void {
    pendingSay = undefined;
    speechWarning = "";
    line.value = "";
    speaker.replaceChildren();
    speakerKey = "";
  }
  function invalidateReads(): void {
    readGeneration++;
    refreshing = undefined;
  }
  function loseAccess(notice = "You can no longer direct figures here. Check the list."): void {
    end();
    clearSpeech();
    loaded = false;
    failed = true;
    roster = [];
    render();
    game.selected([...selected], notice);
  }
  function refresh(fresh = false): Promise<boolean> {
    if (fresh) invalidateReads();
    if (refreshing) return refreshing;
    if (!isStaff(room)) return Promise.resolve(false);
    const before = readGeneration,
      currentVisit = visit,
      now = room,
      currentEpoch = epoch;
    const current = () =>
      before === readGeneration && currentVisit === visit && now === room && currentEpoch === epoch;
    const pending = (async () => {
      try {
        const answer = await request("/figures.json", undefined, now);
        if (!current()) return false;
        if (answer.status === 401 || answer.status === 403) {
          loseAccess();
          return false;
        }
        if (!answer.ok || !Array.isArray(answer.body.figures))
          throw new Error("The figures did not load.");
        roster = answer.body.figures;
        loaded = true;
        failed = false;
        changed(false, active);
        if (active && !roster.length) tell("No figures here. Go back to the list to add figures.");
        else if (active && picked().some((figure) => !mayDirectFigure(figure)))
          tell("Go back to the list to take over a picked figure before directing it.");
        return true;
      } catch {
        if (!current()) return false;
        failed = true;
        tell("The figures did not load. Try again before sending orders.");
        render();
        return false;
      }
    })();
    refreshing = pending;
    const settled = () => {
      if (refreshing === pending) refreshing = undefined;
    };
    void pending.then(settled, settled);
    return pending;
  }
  async function order(
    doWhat: string,
    extra: Record<string, unknown> = {},
    ids = [...selected],
  ): Promise<boolean> {
    if (busy || stopping || !active || !room || !ids.length || (doWhat === "say" && pendingSay))
      return false;
    busy = true;
    aim = undefined;
    const before = epoch,
      currentIntent = ++intent,
      now = room,
      currentVisit = visit;
    const inRoom = () => now === room && currentVisit === visit;
    const speech = doWhat === "say" ? { room: now, visit: currentVisit } : undefined;
    const current = () =>
      before === epoch && currentIntent === intent && now === room && currentVisit === visit;
    render();
    tell(doWhat === "say" ? "Sending line…" : "Sending order…");
    let sent = false;
    try {
      if (!(await refresh(true)) || !current()) return false;
      const figures = roster.filter(({ id }) => ids.includes(id));
      if (figures.length !== ids.length || !figures.every(mayDirectFigure)) {
        tell("The picked figures changed. Check the list before directing them.");
        return false;
      }
      if (speech) {
        pendingSay = speech;
        speechWarning = "";
        render();
      }
      const answer = await request(
        "/figures",
        {
          do: doWhat,
          ids,
          revisions: Object.fromEntries(figures.map(({ id, revision }) => [id, revision])),
          ...extra,
        },
        now,
      );
      if (!inRoom()) return false;
      if (answer.status === 401 || answer.status === 403) {
        loseAccess();
        return false;
      }
      if (answer.status >= 500) throw new Error("Order not confirmed.");
      sent = answer.ok;
      if (speech) {
        speechWarning = sent
          ? current()
            ? ""
            : "Line sent."
          : refusal(answer.body, "The line was refused.");
        if (!current()) {
          if (!active)
            game.selected([...selected], sent ? "The earlier line was sent." : speechWarning);
          return sent;
        }
      } else if (!current()) return false;
      if (destination && (doWhat === "walk" || doWhat === "face")) {
        destination.text = sent ? (doWhat === "face" ? "Face here" : "Here") : "Order refused";
        destination.failed = !sent;
      }
      const refreshed = await refresh(true);
      if (!current()) {
        if (speech && inRoom()) {
          if (!active)
            game.selected([...selected], sent ? "The earlier line was sent." : speechWarning);
          return sent;
        }
        return false;
      }
      if (refreshed)
        tell(
          sent
            ? doWhat === "say"
              ? "Line sent."
              : doWhat === "walk"
                ? "Move sent."
                : (answer.body.done ?? "Order sent.")
            : refusal(answer.body, "That order was refused."),
        );
    } catch {
      if (speech && pendingSay === speech && inRoom()) {
        speechWarning = "We could not confirm the line. Check before sending it again.";
        if (!active) game.selected([...selected], speechWarning);
        if (!current()) return false;
      }
      if (!current()) return false;
      if (destination && (doWhat === "walk" || doWhat === "face")) {
        destination.text = "Check figures";
        destination.failed = true;
      }
      await refresh(true);
      if (!current()) return false;
      tell(
        doWhat === "say"
          ? "We could not confirm the line. Check before sending it again."
          : "We could not confirm that order. Check the figures.",
      );
    } finally {
      if (speech && pendingSay === speech) {
        pendingSay = undefined;
        render();
      }
      if (current()) {
        busy = false;
        changed(true);
        if (document.activeElement === ground && (doWhat === "face" || doWhat === "walk"))
          (doWhat === "face" ? face : move).focus();
      }
    }
    return sent;
  }
  /** Stop survives closing this UI and does not wait for an earlier order's reply. */
  async function stopSelected(): Promise<boolean> {
    if (stopping || !active || !room || !selected.length) return false;
    const ids = [...selected];
    const names = roster.filter(({ id }) => ids.includes(id)).map(({ name }) => name);
    const job = { room, visit, intent: ++intent };
    stopping = job;
    busy = false;
    aim = undefined;
    invalidateReads();
    render();
    tell("Stopping…");
    const current = () => room === job.room && visit === job.visit;
    const latest = () => current() && intent === job.intent;
    const report = (text: string) => {
      if (!latest()) return;
      tell(text);
      game.selected([...selected], text);
    };
    let posted = false,
      sent = false;
    try {
      const fresh = await request("/figures.json", undefined, job.room);
      if (!current()) return false;
      if (fresh.status === 401 || fresh.status === 403) {
        loseAccess("Stop was not sent. You can no longer direct figures here.");
        return false;
      }
      if (!fresh.ok || !Array.isArray(fresh.body.figures)) {
        failed = true;
        report("Stop was not sent. The figures did not load. Check the list.");
        return false;
      }
      const figures = (fresh.body.figures as DirectedFigure[]).filter(({ id }) => ids.includes(id));
      if (figures.length !== ids.length || !figures.every(mayDirectFigure)) {
        report("Stop was not sent. The picked figures changed. Check the list.");
        return false;
      }
      posted = true;
      const answer = await request(
        "/figures",
        {
          do: "stop",
          ids,
          revisions: Object.fromEntries(figures.map(({ id, revision }) => [id, revision])),
        },
        job.room,
      );
      if (!current()) return false;
      if (answer.status === 401 || answer.status === 403) {
        loseAccess("Stop was refused. You can no longer direct figures here.");
        return false;
      }
      if (answer.status >= 500) throw new Error("Stop not confirmed.");
      sent = answer.ok;
      if (latest()) {
        await refresh(true);
        report(
          sent
            ? names.length === 1
              ? `Stopped ${names[0]}.`
              : `Stopped the ${ids.length} figures picked on the map.`
            : refusal(answer.body, "Stop was refused. Check the list."),
        );
      }
    } catch {
      if (!current()) return false;
      if (latest()) {
        await refresh(true);
        report(
          posted
            ? "We could not confirm Stop. Check the figures before trying again."
            : "Stop was not sent. The figures did not load. Check the list.",
        );
      }
    } finally {
      if (stopping === job) {
        stopping = undefined;
        render();
      }
    }
    return sent;
  }
  function screenFigures() {
    const visible = new Map(game.visible().map((one) => [one.id, one.at]));
    return roster.flatMap((figure) => {
      const at = visible.get(figure.id);
      const spot = at && onScreen(at);
      return spot ? [{ ...figure, ...spot, at }] : [];
    });
  }
  function findSelected(): void {
    const figures = screenFigures().filter(({ id }) => selected.includes(id));
    if (!figures.length) {
      tell("The picked figures are not visible here.");
      return;
    }
    game.look({
      x: figures.reduce((sum, one) => sum + one.at.x, 0) / figures.length,
      y: figures.reduce((sum, one) => sum + one.at.y, 0) / figures.length,
    });
  }
  function aimAt(what: "walk" | "face"): void {
    if (!canDirect() || busy || stopping) return;
    aim = what;
    const at = screenFigures().find(({ id }) => selected.includes(id))?.at ?? game.me();
    cursor = at ? { x: at.x, y: at.y - 16 } : { x: 32, y: 32 };
    tell(
      what === "face"
        ? "Choose where they face. Arrows move the spot; Enter chooses."
        : "Choose where they go. Arrows move the spot; Enter chooses.",
    );
    render();
    ground.tabIndex = -1;
    ground.focus();
  }
  function sendAt(at: Point, what = aim ?? "walk"): void {
    if (!room || !canDirect() || busy || stopping) return;
    if (at.x < 0 || at.y + 16 < 0 || at.x >= room.width || at.y + 16 >= room.height) {
      tell("Choose a spot inside this room.");
      return;
    }
    destination = { at, text: "Sending…" };
    void order(what, { at });
  }
  function cancelGesture(): void {
    const current = gesture;
    gesture = undefined;
    if (current) {
      cancelledPointers.add(current.id);
      if (ground.hasPointerCapture?.(current.id)) ground.releasePointerCapture(current.id);
      discardClickUntil = performance.now() + 500;
    }
    rectangle.hidden = true;
    space = false;
  }
  function end(): void {
    const wasDirecting = active;
    entry++;
    epoch++;
    invalidateReads();
    busy = false;
    active = false;
    aim = undefined;
    destination = undefined;
    cursor = undefined;
    cancelGesture();
    pointers.clear();
    bar.hidden = overlay.hidden = true;
    for (const ring of rings.values()) ring.remove();
    rings.clear();
    document.body.classList.remove("directing-figures");
    game.hold(false);
    ground.style.touchAction = "";
    if (wasDirecting) game.back();
    const back = restore;
    restore = undefined;
    back?.();
  }
  const consume = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  ground.addEventListener(
    "pointerdown",
    (event) => {
      cancelledPointers.delete(event.pointerId);
      if (!active || game.blocked()) return;
      ground.tabIndex = -1;
      ground.focus({ preventScroll: true });
      pointers.add(event.pointerId);
      if (pointers.size > 1) {
        cancelGesture();
        consume(event);
        return;
      }
      if (gesture || (event.pointerType === "mouse" && ![0, 1, 2].includes(event.button))) {
        consume(event);
        return;
      }
      const at = { x: event.clientX, y: event.clientY };
      gesture = {
        id: event.pointerId,
        pointer: event.pointerType,
        button: event.button,
        from: at,
        last: at,
        pan: event.button === 1 || space || event.pointerType !== "mouse",
        far: false,
        add: event.shiftKey,
      };
      ground.setPointerCapture?.(event.pointerId);
      consume(event);
    },
    true,
  );
  addEventListener(
    "pointermove",
    (event) => {
      if (!active || gesture?.id !== event.pointerId) return;
      const last = gesture.last;
      moveFigureGesture(gesture, { x: event.clientX, y: event.clientY });
      if (gesture.far) {
        if (gesture.pan) {
          const scale = onScreen({ x: 0, y: 0 })?.scale ?? 1;
          game.pan({ x: (last.x - event.clientX) / scale, y: (last.y - event.clientY) / scale });
        } else if (gesture.button === 0) {
          rectangle.hidden = false;
          rectangle.style.left = `${Math.min(gesture.from.x, event.clientX)}px`;
          rectangle.style.top = `${Math.min(gesture.from.y, event.clientY)}px`;
          rectangle.style.width = `${Math.abs(gesture.from.x - event.clientX)}px`;
          rectangle.style.height = `${Math.abs(gesture.from.y - event.clientY)}px`;
        }
      }
      consume(event);
    },
    true,
  );
  addEventListener(
    "pointerup",
    (event) => {
      pointers.delete(event.pointerId);
      if (cancelledPointers.delete(event.pointerId)) {
        discardClickUntil = performance.now() + 500;
        consume(event);
        return;
      }
      if (!active || gesture?.id !== event.pointerId) return;
      const done = gesture;
      moveFigureGesture(done, { x: event.clientX, y: event.clientY });
      gesture = undefined;
      rectangle.hidden = true;
      ground.releasePointerCapture?.(event.pointerId);
      consume(event);
      if (
        game.blocked() ||
        document.elementFromPoint(event.clientX, event.clientY)?.closest("#direct-figures")
      )
        return;
      const action = finishFigureGesture(done);
      if (action === "pan") return;
      if (action === "box") {
        if (done.button !== 0) return;
        const ids = boxFigures(screenFigures(), done.from, done.last);
        select(done.add ? [...selected, ...ids] : ids);
        return;
      }
      if (done.pan && done.pointer === "mouse") return;
      const hit = game.hit(event.clientX, event.clientY);
      const figure = roster.find(({ id }) => id === hit);
      if (!aim && done.button === 0 && figure) {
        if (mayDirectFigure(figure))
          select(pickFigure(selected, figure.id, done.add || done.pointer !== "mouse"));
        else tell("Use the list to take over this figure.");
        return;
      }
      if (done.pointer !== "mouse" && !aim) {
        tell("Pick figures, then choose Move or Face here.");
        return;
      }
      const at = onMap(event.clientX, event.clientY);
      if (at) sendAt({ x: at.x, y: at.y - 16 });
    },
    true,
  );
  addEventListener(
    "pointercancel",
    (event) => {
      pointers.delete(event.pointerId);
      if (gesture?.id === event.pointerId) {
        cancelGesture();
        if (active) consume(event);
      }
    },
    true,
  );
  ground.addEventListener("lostpointercapture", (event) => {
    if (gesture?.id === event.pointerId) cancelGesture();
  });
  for (const type of ["click", "contextmenu", "dblclick"] as const)
    ground.addEventListener(
      type,
      (event) => {
        if (active || performance.now() < discardClickUntil) consume(event);
      },
      true,
    );
  addEventListener("blur", () => {
    cancelGesture();
    pointers.clear();
  });
  addEventListener(
    "keydown",
    (event) => {
      if (!active || field(event.target) || game.blocked()) return;
      const onButton =
        event.target instanceof Element && !!event.target.closest("button, summary, a");
      if (event.key === "Escape") {
        if (gesture || aim) {
          const action = aim === "face" ? face : aim === "walk" ? move : undefined;
          cancelGesture();
          aim = undefined;
          tell("Cancelled.");
          render();
          action?.focus();
        } else end();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a")
        select(
          screenFigures()
            .filter(({ x, y }) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)
            .filter(mayDirectFigure)
            .map(({ id }) => id),
        );
      else if (event.key === " " && !onButton) space = true;
      else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
        const x = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        const y = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (aim && cursor) cursor = { x: cursor.x + x * 8, y: cursor.y + y * 8 };
        else game.pan({ x: x * 48, y: y * 48 });
      } else if (event.key === "Enter" && aim && cursor && !onButton) sendAt(cursor);
      else return;
      consume(event);
    },
    true,
  );
  addEventListener("keyup", (event) => {
    if (event.key === " ") space = false;
  });
  function paint(): void {
    requestAnimationFrame(paint);
    if (!active) return;
    if (game.blocked() || !isStaff(room)) {
      end();
      return;
    }
    const seen = new Set<string>();
    for (const figure of screenFigures()) {
      if (!selected.includes(figure.id)) continue;
      seen.add(figure.id);
      let ring = rings.get(figure.id);
      if (!ring) {
        ring = make("div");
        ring.className = "direct-figure-ring";
        ring.dataset.figure = figure.id;
        ring.append(make("span"));
        overlay.append(ring);
        rings.set(figure.id, ring);
      }
      ring.hidden = false;
      ring.style.left = `${figure.x}px`;
      ring.style.top = `${figure.y}px`;
      ring.style.width = `${40 * figure.scale}px`;
      ring.style.height = `${20 * figure.scale}px`;
      ring.classList.toggle("blocked", !!figure.why);
      ring.querySelector("span")!.textContent = figure.why
        ? "Stopped"
        : figure.isWalking
          ? "Walking"
          : "";
    }
    for (const [id, ring] of rings)
      if (!seen.has(id)) {
        ring.remove();
        rings.delete(id);
      }
    const target =
      aim && cursor
        ? { at: cursor, text: aim === "face" ? "Face here" : "Move here" }
        : destination;
    const spot = target && onScreen({ x: target.at.x, y: target.at.y + 16 });
    goal.hidden = !spot;
    if (target && spot) {
      goal.style.left = `${spot.x}px`;
      goal.style.top = `${spot.y}px`;
      goal.textContent = target.text;
      goal.classList.toggle("blocked", !!("failed" in target && target.failed));
    }
  }
  paint();
  setInterval(() => {
    if (active && !busy && !stopping) void refresh();
  }, 1500);
  return {
    async start(ids?: string[], back?: () => void): Promise<boolean> {
      if (active) {
        if (ids) select(ids);
        return true;
      }
      if (stopping) {
        back?.();
        game.selected(
          [...selected],
          "Stop is still being sent. Check the figures before directing again.",
        );
        return false;
      }
      if (restore) end();
      const ticket = ++entry;
      restore = back;
      if (!isStaff(room) || !(await refresh(true)) || ticket !== entry || !isStaff(room)) {
        if (ticket === entry) end();
        return false;
      }
      if (ids) select(ids);
      active = true;
      changed(true, true);
      bar.hidden = overlay.hidden = false;
      document.body.classList.add("directing-figures");
      game.hold(true);
      ground.style.touchAction = "none";
      tell(
        !roster.length
          ? "No figures here. Go back to the list to add figures."
          : picked().some((figure) => !mayDirectFigure(figure))
            ? "Go back to the list to take over a figure before directing it."
            : "Tap each figure or drag a box with the mouse. Drag with a finger to pan.",
      );
      render();
      (move.disabled ? list : move).focus();
      return true;
    },
    end,
    select,
    selected: () => [...selected],
    active: () => active,
    enter(now: DirectRoom): void {
      end();
      visit++;
      stopping = undefined;
      clearSpeech();
      room = now;
      roster = [];
      selected = [];
      loaded = failed = busy = false;
      refreshing = undefined;
      const key = storageKey();
      if (key && isStaff(room)) {
        try {
          const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
          if (Array.isArray(ids))
            selected = ids.filter((id) => typeof id === "string" && id.startsWith("placed:"));
        } catch {
          /* A stale selection is harmless. */
        }
      } else if (key) {
        try {
          sessionStorage.removeItem(key);
        } catch {
          /* Storage is optional. */
        }
      }
      if (isStaff(room)) void refresh();
    },
    leave(): void {
      end();
      visit++;
      stopping = undefined;
      clearSpeech();
      room = undefined;
      roster = [];
      selected = [];
      loaded = false;
      destination = undefined;
    },
  };
}
