import { gameBar } from "./bar";
import { freeOf, rightOf } from "./framing";
import { actionAndNote, isHeldBack, type Offer, ownerOf, type Turn } from "./offers";
import { bottomBesideStick, offerPress, type Insets } from "./interaction-layout";
import {
  interactionLayout,
  measureMobileControls,
  mobileControls,
  onInteractionLayoutChange,
} from "./interaction";
import { hasVoice, LOUDNESS_BUTTON } from "./settings";
import { onScreen } from "./screen";
import { untilReached } from "./unreached";
import type { Point } from "../world/room";

/** Everything over the map that map scripts and pages can put there. */
const $ = (id: string) => document.getElementById(id)!;

export interface Button {
  id: string;
  label?: string;
  imageSrc?: string;
  toolTip?: string;
  bgColor?: string;
  textColor?: string;
  /** How many things wait there. */
  count?: number;
}
export interface Place {
  position?: { vertical?: string; horizontal?: string };
  size?: { width?: string; height?: string };
  margin?: { top?: string; bottom?: string; left?: string; right?: string };
}
export interface PageOptions extends Place {
  url: string;
  visible?: boolean;
  allowApi?: boolean;
  allow?: string | null;
}
export interface MapPage {
  name: string;
  url: string;
  position: { x: number; y: number; width: number; height: number };
  visible?: boolean;
  allowApi?: boolean;
  scale?: number;
}
/** Told about each page that may talk to the game, and again when it goes. */
export interface Frames {
  add(frame: HTMLIFrameElement, origin: string): void;
  drop(frame: HTMLIFrameElement): void;
}

const ALONG: Record<string, string> = { left: "flex-start", middle: "center", right: "flex-end" };
const DOWN: Record<string, string> = { top: "flex-start", middle: "center", bottom: "flex-end" };

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function drawn(path: string): SVGSVGElement {
  const [svg, line] = ["svg", "path"].map((tag) =>
    document.createElementNS("http://www.w3.org/2000/svg", tag),
  ) as [SVGSVGElement, SVGPathElement];
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.ariaHidden = "true";
  line.setAttribute("d", path);
  svg.append(line);
  return svg;
}

const ENVELOPE = "M3 6h18v12H3zM3 7l9 7 9-7";

export function gameScreen(
  frames: Frames,
  /** Something lies over the map now. */
  covered: () => void,
  me: () => Point,
) {
  const touchInput = matchMedia("(pointer: coarse), (hover: none)");
  /** In place of a page that couldn't be fetched. The small ones in the corners just stay away. */
  function sayUnreached(frame: HTMLIFrameElement, isOut: boolean, again?: () => void) {
    frame.classList.toggle("unreached", isOut);
    const box = frame.parentElement!;
    if (!box.matches("#modal-page, #side-page")) return;
    box.querySelector(".no-page")?.remove();
    if (!isOut) return;
    const note = make("div", "no-page");
    const now = make("button", "", "Try now");
    now.onclick = () => again?.();
    note.role = "status";
    note.append(
      make("h2", "", "This page didn't load"),
      make("p", "", "The connection dropped. The page opens by itself once it is back."),
      now,
    );
    box.append(note);
  }

  function page(url: string, title: string, allowApi = false, allow: string | null = "") {
    const frame = make("iframe");
    frame.title = title;
    frame.allow = allow ?? "";
    if (allowApi) {
      frames.add(frame, new URL(url, location.href).origin);
      untilReached(frame, (isOut, again) => sayUnreached(frame, isOut, again));
    }
    frame.src = url;
    return frame;
  }
  const drop = (from: Element) => {
    for (const frame of from.querySelectorAll("iframe")) frames.drop(frame);
    from.replaceChildren();
  };

  // The bar with the game's screens
  const bar = gameBar();
  const buttons = new Map<string, HTMLButtonElement>();
  /** What waits behind a button, for the page that covers it on a phone. */
  const waiting = new Map<string, number>();
  function removeButton(id: string) {
    buttons.delete(id);
    waiting.delete(id);
    bar.remove(id);
  }
  const badge = (count: number) => make("b", "dot", count > 9 ? "9+" : String(count));

  // One screen at a time
  const modal = $("modal") as HTMLDialogElement;
  let modalClosed = () => {};
  let modalAside: HTMLIFrameElement | null = null;
  const mapRestores = new Set<() => void>();
  const closeModal = () => {
    if (!modal.open && !modalAside) return;
    modalAside = null;
    if (modal.open) modal.close();
    drop($("modal-page"));
    modalClosed();
  };
  modal.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeModal();
  });
  modal.addEventListener("click", ({ target }) => target === modal && closeModal());
  $("modal-close").onclick = closeModal;

  // The one line at the top
  const banner = $("banner");
  let bannerTimer = 0;
  const closeBanner = () => {
    clearTimeout(bannerTimer);
    banner.hidden = true;
  };
  $("banner-close").onclick = closeBanner;

  // Small pages in the corners
  const sites = new Map<
    string,
    { box: HTMLElement; frame: HTMLIFrameElement; options: PageOptions }
  >();
  let made = 0;
  let topmost = 0;
  const ABOVE = 100_000;
  function place(box: HTMLElement, { position, size, margin }: Place) {
    box.style.justifyContent = ALONG[position?.horizontal ?? "middle"] ?? "center";
    box.style.alignItems = DOWN[position?.vertical ?? "middle"] ?? "center";
    const inner = box.firstElementChild as HTMLElement;
    inner.style.width = size?.width ?? "50%";
    inner.style.height = size?.height ?? "50%";
    for (const side of ["top", "bottom", "left", "right"] as const) {
      inner.style.setProperty(`margin-${side}`, margin?.[side] ?? "0");
    }
  }

  /** In a narrow window two of them can meet. The one that just opened is wanted now, and none of
      them may cover part of one that fills the game, like a chase. */
  function raise(box: HTMLElement, frame: HTMLElement) {
    const isWhole =
      frame.offsetHeight > box.offsetHeight / 2 && frame.offsetWidth === box.offsetWidth;
    box.style.zIndex = `${++topmost + (isWhole ? ABOVE : 0)}`;
  }

  /** Small pages that belong in the same corner stand on one another, the oldest nearest to it. */
  const BETWEEN_PX = 8;
  function stack(): void {
    const reached = new Map<string, number>();
    for (const { box, frame, options } of sites.values()) {
      const [down, along] = [options.position?.vertical, options.position?.horizontal];
      if (box.hidden || (down !== "top" && down !== "bottom")) continue;
      const margin = `margin-${down}`;
      frame.style.setProperty(margin, options.margin?.[down] ?? "0");
      const height = frame.offsetHeight;
      // One with nothing to show is a line high.
      if (height < BETWEEN_PX) continue;
      const corner = `${down} ${along ?? "middle"}`;
      const from = Math.max(
        reached.get(corner) ?? 0,
        parseFloat(getComputedStyle(frame).getPropertyValue(margin)) || 0,
      );
      // With no room left it lies on top, as the one that opened last.
      if (from + height > box.offsetHeight) continue;
      frame.style.setProperty(margin, `${from}px`);
      reached.set(corner, from + height + BETWEEN_PX);
    }
  }

  /** The buttons at the top move over for a tall page at the left, such as the Guide's in a fight. */
  const LEAST_LEFT_PX = 300;
  function makeRoom() {
    stack();
    const stage = $("stage");
    const taken = [...sites.values()]
      .filter(({ box, frame }) => !box.hidden && frame.offsetHeight > box.offsetHeight / 2)
      .filter(({ frame }) => frame.offsetLeft < LEAST_LEFT_PX / 2)
      .map(({ frame }) => frame.offsetLeft + frame.offsetWidth)
      .filter((right) => stage.offsetWidth - right >= LEAST_LEFT_PX);
    stage.style.setProperty("--taken", `${Math.max(0, ...taken)}px`);
    cover();
    stepAside();
    partSmall();
    bar.arrange();
  }

  /** On a phone the Guide's page fills the screen, and everything else waits behind it. */
  let covering: HTMLIFrameElement | undefined;
  function cover() {
    const { offsetWidth, offsetHeight } = $("stage");
    const found = [...sites.values()].find(
      ({ box, frame, options }) =>
        !box.hidden &&
        options.position?.vertical === "top" &&
        frame.offsetWidth >= offsetWidth &&
        frame.offsetHeight >= offsetHeight,
    );
    if (found && !covering) covered();
    covering = found?.frame;
    $("stage").classList.toggle("covered", !!found);
    for (const { box } of sites.values()) box.classList.toggle("covers", box === found?.box);
    tellWaiting();
  }
  function tellWaiting() {
    const count = [...waiting.values()].reduce((sum, one) => sum + one, 0);
    covering?.contentWindow?.postMessage({ type: "manytowns-waiting", count }, originOf(covering));
  }
  const originOf = ({ src }: HTMLIFrameElement) => new URL(src, location.href).origin;

  /** On a phone, small pages and buttons that would lie on each other step aside. */
  const GAP_PX = 8;
  const sideOpen = $("side-open");
  const interactions = $("interactions");
  function partSmall() {
    const small = [...sites.values()]
      .filter(({ box, frame }) => !box.hidden && frame.offsetHeight <= box.offsetHeight / 2)
      .map(({ frame, options }) => ({ frame, at: options.position?.horizontal }));
    for (const { frame } of small) frame.style.translate = "";
    for (const { frame } of small.filter(({ at }) => at === "middle")) {
      const own = frame.getBoundingClientRect();
      const over = small
        .filter(({ at }) => at === "left")
        .map((other) => other.frame.getBoundingClientRect())
        .filter((other) => meet(own, other));
      const step = Math.max(0, ...over.map((other) => other.right + GAP_PX - own.left));
      if (own.right + step <= innerWidth) frame.style.translate = `${step}px 0`;
      // With no room beside it, what is going on goes over the bars, whichever opened last.
      else if (over.every(({ width }) => width < own.width))
        frame.parentElement!.style.zIndex = `${++topmost}`;
    }
    const lantern = $("lantern");
    lantern.style.top = "";
    const own = lantern.getBoundingClientRect();
    const under = small
      .map(({ frame }) => frame.getBoundingClientRect())
      .filter((other) => meet(own, other))
      .map(({ bottom }) => bottom + GAP_PX - $("stage").getBoundingClientRect().top);
    if (under.length > 0) lantern.style.top = `${Math.max(...under)}px`;
    clearPrompt();
  }
  /** While a home is furnished on a small screen, the small pages would lie over it. */
  let isFurnishing = false;
  const isNarrow = matchMedia("(max-width: 800px), (max-height: 500px)");
  function stepAside() {
    const isAside = isFurnishing && isNarrow.matches;
    $("stage").classList.toggle("furnishing", isAside);
    for (const { box, frame } of sites.values())
      box.classList.toggle("aside", isAside && frame.offsetHeight <= box.offsetHeight / 2);
  }
  function clearPrompt() {
    liftPrompt();
    clearNotices();
  }
  /** A page that grew, such as a picked lock's, would hide what can be done next. */
  function liftPrompt() {
    const line = interactions;
    line.style.bottom = "";
    const stage = $("stage");
    const touch = touchInput.matches;
    const stageBox = stage.getBoundingClientRect();
    stage.classList.toggle("touch-controls", touch);
    stage.classList.toggle(
      "interaction-beside",
      bottomBesideStick(stageBox, touch, interactionLayout()),
    );
    line.dataset.layout = interactionLayout();
    for (const { frame } of sites.values()) {
      frame.style.removeProperty("--interaction-lift");
      frame.style.removeProperty("--interaction-shift");
      frame.style.maxHeight = "";
      frame.style.maxWidth = "";
    }
    const safe = getComputedStyle($("interaction-safe-area"));
    const pixels = (value: string) => parseFloat(value) || 0;
    const insets = {
      top: pixels(safe.paddingTop),
      right: pixels(safe.paddingRight),
      bottom: pixels(safe.paddingBottom),
      left: pixels(safe.paddingLeft),
    };
    measureMobileControls({
      stage: stageBox,
      safe: insets,
      touch,
      layout: interactionLayout(),
    });
    if (touch) {
      clearTouchControls(insets);
      return;
    }
    if (line.hidden) return;
    const { bottom } = $("stage").getBoundingClientRect();
    const pages = [...sites.values()]
      .filter(({ box, frame }) => !box.hidden && frame.offsetHeight >= BETWEEN_PX)
      .map(({ frame }) => frame.getBoundingClientRect())
      .sort((a, b) => b.bottom - a.bottom);
    for (const page of pages) {
      const isTall = page.height > innerHeight / 2;
      if (isTall || !meet(line.getBoundingClientRect(), page)) continue;
      line.style.bottom = `${bottom - page.top + GAP_PX}px`;
    }
  }
  /** The action stays at the foot. Small game pages make room for it and the stick. */
  function clearTouchControls(safe: Insets) {
    const stage = $("stage").getBoundingClientRect();
    const { center, radius } = mobileControls();
    const protectedAreas = [
      new DOMRect(center.x - radius, center.y - radius, radius * 2, radius * 2),
      ...(!interactions.hidden ? [interactions.getBoundingClientRect()] : []),
    ];
    const top = Math.max(
      stage.top + safe.top + GAP_PX,
      $("bar").getBoundingClientRect().bottom + GAP_PX,
    );
    const pages = [...sites.values()]
      .filter(
        ({ box, frame }) =>
          !box.hidden &&
          !box.classList.contains("aside") &&
          frame.offsetHeight >= BETWEEN_PX &&
          frame.offsetHeight <= stage.height / 2,
      )
      .map(({ frame }) => frame)
      .sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
    for (const frame of pages) {
      let own = frame.getBoundingClientRect();
      let lift = 0;
      let shift = 0;
      for (const area of [...protectedAreas].sort((a, b) => b.bottom - a.bottom)) {
        const moved = new DOMRect(own.x + shift, own.y - lift, own.width, own.height);
        if (!meet(moved, area)) continue;
        // In a very short window a page can stand beside a control instead of over the bar.
        if (area.top - top - GAP_PX < 44) {
          const slot = [
            {
              left: stage.left + safe.left + GAP_PX,
              width: area.left - stage.left - safe.left - 2 * GAP_PX,
            },
            {
              left: area.right + GAP_PX,
              width: stage.right - safe.right - area.right - 2 * GAP_PX,
            },
          ]
            .filter(({ width }) => width >= 44)
            .sort((a, b) => b.width - a.width)[0];
          if (slot) {
            frame.style.maxWidth = `${slot.width}px`;
            own = frame.getBoundingClientRect();
            shift = slot.left - own.left;
            continue;
          }
        }
        const height = Math.max(44, area.top - top - GAP_PX);
        if (own.height > height) {
          frame.style.maxHeight = `${height}px`;
          own = frame.getBoundingClientRect();
        }
        lift = Math.max(lift, own.bottom - area.top + GAP_PX);
      }
      if (lift > 0) frame.style.setProperty("--interaction-lift", `${lift}px`);
      if (shift) frame.style.setProperty("--interaction-shift", `${shift}px`);
      protectedAreas.push(new DOMRect(own.x + shift, own.y - lift, own.width, own.height));
    }
  }
  /** What is said under the bar goes below whatever small thing would hide it. */
  const notices = $("notices");
  function clearNotices() {
    notices.style.top = "";
    const said = [banner, $("lead"), $("news"), $("prompt-note")].filter(
      (line) => line.offsetHeight > 0,
    );
    if (said.length === 0) return;
    const lines = said.map((line) => line.getBoundingClientRect());
    const left = Math.min(...lines.map((line) => line.left));
    const right = Math.max(...lines.map((line) => line.right));
    const { top, bottom } = notices.getBoundingClientRect();
    const down = (by: number) => new DOMRect(left, top + by, right - left, bottom - top);
    const inTheWay = [...sites.values()]
      .filter(({ box, frame }) => !box.hidden && frame.offsetHeight <= box.offsetHeight / 2)
      .filter(({ box, frame }) => !box.matches(".aside") && frame.offsetHeight >= BETWEEN_PX)
      .map(({ frame }) => frame.getBoundingClientRect())
      .concat([$("lantern"), interactions].map((one) => one.getBoundingClientRect()))
      .sort((a, b) => a.top - b.top);
    let step = 0;
    for (const other of inTheWay) if (meet(down(step), other)) step = other.bottom + GAP_PX - top;
    // With no room left below, they stay where they are.
    const stage = $("stage").getBoundingClientRect();
    if (step > 0 && down(step).bottom <= stage.bottom)
      notices.style.top = `${top - stage.top + step}px`;
  }
  // They come, go and grow without a page being moved.
  const noticed = new ResizeObserver(clearNotices);
  for (const id of ["banner", "lead", "news", "lantern", "prompt-note"]) noticed.observe($(id));

  const meet = (one: DOMRect, other: DOMRect) =>
    one.width > 0 &&
    one.left < other.right &&
    other.left < one.right &&
    one.top < other.bottom &&
    other.top < one.bottom;
  addEventListener("resize", makeRoom);

  // Pages lying on the map, like papers on the ground
  const papers = new Map<string, { frame: HTMLIFrameElement; options: MapPage }>();
  function lay() {
    for (const { frame, options } of papers.values()) {
      const { x, y, width, height } = options.position;
      const at = onScreen({ x, y });
      frame.hidden = !at || options.visible === false;
      if (!at) continue;
      const scale = options.scale ?? 1;
      Object.assign(frame.style, {
        width: `${width / scale}px`,
        height: `${height / scale}px`,
        transform: `translate(${at.x}px, ${at.y}px) scale(${at.scale * scale})`,
      });
    }
    requestAnimationFrame(lay);
  }
  lay();

  // What can be done here: SPACE, or a tap
  const noKeys = matchMedia("(hover: none)");
  const coarsePointer = matchMedia("(any-pointer: coarse)");
  const prompts = new Map<string, Offer>();
  const prompt = $("prompt") as HTMLButtonElement;
  const detail = $("prompt-detail");
  const note = $("prompt-note");
  /** The one they read is the one SPACE does. */
  let offered: Offer | undefined;
  let told: Offer | undefined;
  /** A door says one thing after another: what is offered everywhere doesn't show in between. */
  const SETTLES_MS = 300;
  let wentAt = -Infinity;
  /** Who asked for quiet, by the start of their prompts' names. */
  const holds = new Set<string>();
  const wordsForInput = (message: string) =>
    noKeys.matches
      ? message.replace("Press SPACE or touch", "Touch")
      : !coarsePointer.matches
        ? message.replace("SPACE or touch", "SPACE or click")
        : message;
  const renderPrompt = () => {
    const thumb = touchInput.matches && interactionLayout() === "thumb";
    interactions.hidden = !offered;
    prompt.hidden = !offered;
    detail.hidden = !offered || !thumb;
    note.hidden = !told;
    const message = wordsForInput(offered?.message ?? "");
    const label = offered?.label?.trim() || "Interact";
    prompt.textContent = thumb ? label : message;
    prompt.setAttribute("aria-label", thumb ? `${label}. ${message}` : message);
    detail.textContent = message;
    note.textContent = wordsForInput(told?.message ?? "");
    clearPrompt();
  };
  const showPrompt = () => {
    const isSettled = performance.now() - wentAt > SETTLES_MS;
    const now = actionAndNote(
      [...prompts]
        .filter(([id, offer]) => !isHeldBack(id, offer, holds))
        .map(([, offer]) => offer)
        .filter(({ turn }) => isSettled || turn !== "everywhere"),
      me(),
    );
    if (now.action === offered && now.note === told) return;
    offered = now.action;
    told = now.note;
    renderPrompt();
  };
  // Which is the nearest changes as they walk.
  const NEAREST_MS = 100;
  setInterval(() => prompts.size > 0 && showPrompt(), NEAREST_MS);
  const act = () => {
    offered?.act();
  };
  const pressing = offerPress<Offer>();
  prompt.onpointerdown = () => pressing.start(offered);
  prompt.onpointercancel = () => pressing.cancel();
  prompt.onclick = (event) => {
    prompt.blur();
    pressing.take(offered, event.detail > 0)?.act();
  };
  addEventListener("keydown", (event) => {
    if (event.code !== "Space" || event.repeat || modal.open || !prompts.size) return;
    if ((event.target as Element).closest?.("input, textarea, select, button, [contenteditable]"))
      return;
    event.preventDefault();
    act();
  });
  onInteractionLayoutChange(renderPrompt);
  for (const query of [touchInput, noKeys, coarsePointer])
    query.addEventListener("change", renderPrompt);
  let arranging = 0;
  const arrangeInteraction = new ResizeObserver(() => {
    cancelAnimationFrame(arranging);
    arranging = requestAnimationFrame(makeRoom);
  });
  arrangeInteraction.observe(interactions);
  arrangeInteraction.observe($("stage"));

  // The page beside the map
  const side = $("side");
  let sideIds: string[] = [];
  /** Whether it was open in the room they came from. */
  let wasBeside = false;
  const showSide = (shown: boolean) => {
    if (shown) covered();
    document.body.classList.toggle("beside", shown);
    sideOpen.hidden = !sideIds.length;
    sideOpen.setAttribute("aria-expanded", String(shown));
    $("travel-open").hidden = !sideIds.length;
    // The panel says so when it has that list; the demo's has none.
    if (!sideIds.length) $("housing-open").hidden = true;
    makeRoom();
    dispatchEvent(new Event("resize"));
  };
  const sidePage = () => $("side-page").querySelector("iframe") ?? undefined;
  const askSide = (asked: object) => {
    const frame = sidePage();
    frame?.contentWindow?.postMessage(
      { type: "manytowns-panel", ...asked },
      frame ? originOf(frame) : "/",
    );
  };
  /** Which part of the panel is up. */
  let tab = "chat";
  const showTab = (next: string) => {
    showSide(true);
    askSide({ tab: next });
  };
  $("side-close").onclick = () => showSide(false);
  sideOpen.onclick = () => {
    sideOpen.blur();
    const isOpen = document.body.classList.contains("beside");
    if (isOpen && tab === "chat") showSide(false);
    // Its number may be the inbox's: then that is what they come for.
    else showTab(!isOpen && inbox.others > 0 && chat.count === 0 ? "inbox" : "chat");
  };

  const chat = { count: 0, isTalk: false };
  /** `others`: without the private messages, which the chat counts too. */
  const inbox = { count: 0, others: 0 };
  const inboxOpen = $("inbox-open");
  const showCounts = () => {
    const count = chat.count + inbox.others;
    const name =
      count > 0 ? `Chat (${count} new)` : chat.isTalk ? "Chat. Somebody spoke near you" : "Chat";
    sideOpen.title = name;
    sideOpen.setAttribute("aria-label", name);
    sideOpen.classList.toggle("new", count > 0 || chat.isTalk);
    sideOpen.querySelector(".dot")?.remove();
    if (count > 0) sideOpen.append(badge(count));
    else if (chat.isTalk) sideOpen.append(make("b", "dot"));
    waiting.set("chat", count);
    tellWaiting();
    if (tab === "inbox") inboxOpen.textContent = "← Chat";
    else
      inboxOpen.replaceChildren(
        drawn(ENVELOPE),
        "Inbox",
        ...(inbox.count > 0 ? [badge(inbox.count)] : []),
      );
    inboxOpen.setAttribute(
      "aria-label",
      tab === "inbox"
        ? "Back to the chat"
        : inbox.count > 0
          ? `Inbox (${inbox.count} new)`
          : "Inbox",
    );
  };
  inboxOpen.onclick = () => showTab(tab === "inbox" ? "chat" : "inbox");

  /** Something came in while they were looking at the game. */
  const NEWS_MS = 12_000;
  const news = $("news");
  let newsTimer = 0;
  const hideNews = () => {
    clearTimeout(newsTimer);
    news.hidden = true;
  };
  const showNews = (text: string) => {
    hideNews();
    news.textContent = text;
    news.hidden = false;
    newsTimer = window.setTimeout(hideNews, NEWS_MS);
  };
  news.onclick = () => {
    hideNews();
    showTab("inbox");
  };
  $("travel-open").onclick = () => showTab("travel");
  $("housing-open").onclick = () => showTab("housing");

  const HELP = "manytowns-guide";
  let home = "";
  $("to-demo").onclick = () => location.assign(home);
  /** Somebody called Hold or Cut in this room, and nobody has carried on yet. */
  let isHeld = false;
  /** Our own pages say these few things to the game around them. */
  addEventListener("message", ({ source, data }) => {
    if (typeof data?.type !== "string") return;
    const isFrom = (frame?: HTMLIFrameElement | null) => !!frame && source === frame.contentWindow;
    if (isFrom(sidePage())) {
      if (data.type === "manytowns-housing") $("housing-open").hidden = false;
      if (data.type === "manytowns-tab") {
        tab = String(data.tab);
        if (tab === "inbox") hideNews();
        showCounts();
      }
      if (
        data.type === "manytowns-inbox" &&
        [data.count, data.others].every(Number.isSafeInteger)
      ) {
        Object.assign(inbox, { count: data.count, others: data.others });
        inboxOpen.hidden = false;
        showCounts();
        if (typeof data.news === "string") showNews(data.news);
      }
      if (data.type === "manytowns-held") isHeld = data.isHeld === true;
      // Help is one page, wherever it is asked for. The panel has the calls itself, should ours fail.
      if (data.type === "manytowns-help") {
        const help = buttons.get(HELP);
        if (help) help.click();
        else askSide({ show: "safety" });
      }
      if (data.type !== "manytowns-chat-unread" || !Number.isSafeInteger(data.count)) return;
      Object.assign(chat, { count: data.count, isTalk: data.isTalk === true });
      showCounts();
      return;
    }
    const inModal = $("modal-page").querySelector("iframe");
    if (isFrom(inModal) && data.type === "manytowns-help") {
      if (data.ask === "state") {
        inModal!.contentWindow!.postMessage({ type: "manytowns-held", isHeld }, originOf(inModal!));
        return;
      }
      closeModal();
      if (data.call) askSide({ call: data.call });
      else if (data.show === "conduct" || data.show === "feedback") {
        showTab("report");
        askSide({ show: data.show });
      } else if (data.show === "muted") {
        showTab("chat");
        askSide({ show: "muted" });
      }
      return;
    }
    if (data.type === "manytowns-home" && typeof data.url === "string") {
      if (![...sites.values()].some(({ frame }) => isFrom(frame))) return;
      // Only ever back to a page of our own.
      const { origin, href } = new URL(data.url, location.href);
      if (origin !== location.origin) return;
      home = href;
      $("to-demo").hidden = false;
      // A visitor there has no account behind them.
      $("characters-open").hidden = true;
      $("log-out").hidden = true;
    }
  });

  // A page in the open screen shows something large, such as a map, or is done with it.
  addEventListener("message", ({ source, data }) => {
    if (data?.type !== "manytowns-large") return;
    if (source !== $("modal-page").querySelector("iframe")?.contentWindow) return;
    modal.classList.toggle("large", data.isLarge === true);
  });

  const self = {
    /** Let a page ask for a map spot without closing its frame or making the map inert. */
    pickMap(): () => void {
      const page = modal.open ? modal.querySelector("iframe") : null;
      if (page) {
        modalAside = page;
        modal.close();
      }
      const beside = document.body.classList.contains("beside") ? sidePage() : undefined;
      if (beside) showSide(false);
      let returned = false;
      const restore = () => {
        if (returned) return;
        // Settings and other dialogs keep focus until they close.
        const above = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter(
          (dialog) => dialog !== modal,
        );
        if (above.length || isFurnishing) {
          mapRestores.add(restore);
          for (const dialog of above) dialog.addEventListener("close", restore, { once: true });
          return;
        }
        mapRestores.delete(restore);
        returned = true;
        if (beside && beside === sidePage()) showSide(true);
        if (page && modalAside === page && modal.contains(page)) {
          modalAside = null;
          modal.showModal();
        }
      };
      return restore;
    },
    /** Shuts the page beside the map where there is no room for both. */
    showMap() {
      if ($("side").offsetWidth > innerWidth / 2) showSide(false);
    },
    addButton(button: Button, pressed: () => void) {
      if (button.id === LOUDNESS_BUTTON && !hasVoice()) return;
      const node = buttons.get(button.id) ?? make("button");
      node.replaceChildren();
      const word = bar.wordOf(button.id);
      node.className = bar.classOf(button.id);
      node.title = button.toolTip ?? button.label ?? word ?? "";
      if (button.imageSrc) {
        const image = make("img");
        image.src = button.imageSrc;
        image.alt = button.toolTip ?? button.label ?? "";
        node.append(image);
      }
      const icon = bar.iconOf(button.id);
      if (icon && !button.imageSrc) node.append(drawn(icon));
      if (word || button.label) node.append(make("span", "word", word ?? button.label));
      const count = button.count ?? 0;
      if (count > 0) node.append(badge(count));
      // A picture with a dot on it is one with news.
      node.classList.toggle("new", count > 0 || /-dot\.png$/u.test(button.imageSrc ?? ""));
      waiting.set(button.id, count);
      tellWaiting();
      node.style.background = button.bgColor ?? "";
      node.style.color = button.textColor ?? "";
      node.onclick = () => {
        // Or SPACE would press it again.
        node.blur();
        pressed();
      };
      buttons.set(button.id, node);
      bar.put(button.id, node);
    },
    removeButton,

    openModal(
      {
        title,
        src,
        allowApi,
        allow,
        position,
      }: {
        title: string;
        src: string;
        allowApi?: boolean;
        allow?: string | null;
        position?: string;
      },
      closed: () => void,
    ) {
      closeModal();
      covered();
      modalClosed = closed;
      $("modal-title").textContent = title;
      modal.className = position ?? "center";
      $("modal-page").replaceChildren(page(src, title, allowApi, allow));
      modal.showModal();
    },
    closeModal,

    openBanner({
      text,
      bgColor,
      textColor,
      closable = true,
      timeToClose = 0,
    }: {
      text: string;
      bgColor?: string;
      textColor?: string;
      closable?: boolean;
      timeToClose?: number;
    }) {
      closeBanner();
      $("banner-text").textContent = text;
      banner.style.background = bgColor ?? "";
      banner.style.color = textColor ?? "";
      $("banner-close").hidden = !closable;
      banner.hidden = false;
      if (timeToClose) bannerTimer = window.setTimeout(closeBanner, timeToClose);
    },
    closeBanner,

    openWebsite(options: PageOptions): string {
      const id = `site-${++made}`;
      const box = make("div", "corner");
      const frame = page(options.url, "", options.allowApi, options.allow);
      box.append(frame);
      box.hidden = options.visible === false;
      place(box, options);
      $("corners").append(box);
      raise(box, frame);
      sites.set(id, { box, frame, options: { ...options } });
      makeRoom();
      return id;
    },
    changeWebsite(id: string, change: Partial<PageOptions>) {
      const site = sites.get(id);
      if (!site) return;
      Object.assign(site.options, change);
      if (change.url) site.frame.src = change.url;
      const before = site.frame.offsetHeight;
      site.box.hidden = site.options.visible === false;
      place(site.box, site.options);
      // Opening brings a page to the front; one more line in it, such as a lost Body, doesn't.
      if (site.frame.offsetHeight > before * 1.5) raise(site.box, site.frame);
      makeRoom();
    },
    closeWebsite(id: string) {
      const site = sites.get(id);
      if (!site) return;
      frames.drop(site.frame);
      site.box.remove();
      sites.delete(id);
      makeRoom();
    },
    /** The part of the game that no page or button lies across. */
    free() {
      const stage = $("stage").getBoundingClientRect();
      const boxOf = (one: HTMLElement) => {
        const { x, y, width, height } = one.getBoundingClientRect();
        return { x: x - stage.x, y: y - stage.y, width, height };
      };
      const directing = document.getElementById("direct-figures");
      const over = [
        $("bar"),
        $("props"),
        ...(directing ? [directing] : []),
        ...[...sites.values()]
          .filter(({ box }) => !box.hidden && !box.classList.contains("aside"))
          .map(({ frame }) => frame),
      ];
      return rightOf(boxOf($("props")), freeOf(stage, over.map(boxOf)));
    },
    /** For as long as somebody furnishes a home. */
    furnishing(on: boolean) {
      isFurnishing = on;
      makeRoom();
      if (!on) for (const restore of [...mapRestores]) restore();
    },
    websites: () => [...sites].map(([id, { options }]) => ({ ...options, id })),

    layPaper(options: MapPage) {
      const known = papers.get(options.name);
      if (known) {
        if (known.options.url !== options.url) known.frame.src = options.url;
        known.options = options;
        return;
      }
      const frame = page(options.url, options.name, options.allowApi);
      $("papers").append(frame);
      papers.set(options.name, { frame, options });
    },
    removePaper(name: string) {
      const paper = papers.get(name);
      if (!paper) return;
      frames.drop(paper.frame);
      paper.frame.remove();
      papers.delete(name);
    },

    offer(
      id: string,
      message: string,
      pressed: () => void,
      turn: Turn = "usual",
      /** Where it is. A note only tells them something: pressing it does nothing. */
      more: { at?: () => Point | undefined; isNote?: boolean; label?: string } = {},
    ) {
      // Said again, it is the newest.
      prompts.delete(id);
      prompts.set(id, { message, act: pressed, turn, ...more });
      showPrompt();
    },
    holdOffers(id: string) {
      holds.add(id);
      showPrompt();
    },
    /** One hold, or all of a page when `id` ends in a colon. Whether there was one. */
    letOffers(id: string): boolean {
      const gone = [...holds].filter((hold) => hold === id || ownerOf(hold) === id);
      for (const hold of gone) holds.delete(hold);
      if (gone.length) showPrompt();
      return gone.length > 0;
    },
    /** As SPACE does. */
    act,
    withdraw(id: string) {
      const gone = prompts.get(id);
      if (gone && gone.turn !== "everywhere") wentAt = performance.now();
      prompts.delete(id);
      showPrompt();
    },

    openSide({
      url,
      allowApi,
      percentWidth,
    }: {
      url: string;
      allowApi?: boolean;
      percentWidth?: number;
    }): string {
      drop($("side-page"));
      const id = `side-${++made}`;
      sideIds = [id];
      side.style.setProperty("--wide", `${percentWidth ?? 50}%`);
      $("side-page").append(page(url, "Chat and travel", allowApi));
      // It would cover some of the map, so it waits to be asked for. It stays open into the next room.
      showSide(wasBeside && innerWidth > 800);
      return id;
    },
    closeSide(id?: string) {
      if (id && !sideIds.includes(id)) return;
      drop($("side-page"));
      if (sideIds.length) wasBeside = document.body.classList.contains("beside");
      sideIds = [];
      isHeld = false;
      tab = "chat";
      waiting.delete("chat");
      showSide(false);
    },

    /** Something the game itself has to tell them. */
    tell(title: string, text: string) {
      const notice = $("notice") as HTMLDialogElement;
      $("notice-title").textContent = title;
      $("notice-text").textContent = text;
      if (!notice.open) notice.showModal();
    },

    /** A new room starts with nothing of the last one's. */
    clear() {
      mapRestores.clear();
      modalClosed = () => {};
      closeModal();
      closeBanner();
      for (const id of [...buttons.keys()]) removeButton(id);
      for (const id of [...sites.keys()]) self.closeWebsite(id);
      for (const name of [...papers.keys()]) self.removePaper(name);
      prompts.clear();
      holds.clear();
      showPrompt();
      self.closeSide();
    },
  };
  renderPrompt();
  return self;
}
export type GameScreen = ReturnType<typeof gameScreen>;
