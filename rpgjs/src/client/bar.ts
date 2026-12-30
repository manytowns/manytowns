/**
 * The bar at the top: what a player presses all the time, with words where there is room, and a
 * menu for the rest. In a narrow window more of it moves to the menu.
 */
const $ = (id: string) => document.getElementById(id)!;

interface Item {
  /** What the bar and the menu call it. Without one it shows whatever its script gave it. */
  word?: string;
  /** Always in the menu. */
  isRare?: boolean;
  /** Which goes to the menu first when the bar is too long; without one it never does. */
  leaves?: number;
  /** A picture alone will do for these, however wide the window is. */
  isPlain?: boolean;
  /** Its word stays, however narrow the window is. */
  isNamed?: boolean;
  /** Lines of a picture, for a button whose script gave only words. */
  icon?: string;
}

/** In the order they stand in. */
const ITEMS: Record<string, Item> = {
  "to-demo": { isNamed: true },
  mic: { word: "Microphone", isPlain: true },
  "camera-stop": { word: "Camera", isPlain: true },
  "cameras-float": { word: "Small window for cameras", isPlain: true, leaves: 6 },
  "manytowns-voice": { word: "How loud you speak", isPlain: true, leaves: 9 },
  "emote-open": { word: "Emotes", isPlain: true, leaves: 7 },
  "manytowns-action-mode": {
    word: "Action mode",
    icon: "M5 4l12 12M19 4 7 16M4 15l5 5M20 15l-5 5M6 18l-3 3M18 18l3 3",
  },
  // Whatever a room or a script adds, such as a chase or a stage, stands here.
  other: { isNamed: true, leaves: 10 },
  // The demo's staff desk.
  "manytowns-desk": { word: "Run the game", icon: "M6 21V4h12l-3 4 3 4H6" },
  "home-open": { word: "This place", leaves: 5 },
  "manytowns-map": { word: "Map", icon: "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16" },
  "manytowns-loot": { word: "Loot" },
  "manytowns-inventory": { word: "Inventory", leaves: 4 },
  "manytowns-game-night": { word: "Game night", leaves: 3 },
  "manytowns-rules": { word: "Rules", leaves: 2 },
  "manytowns-people": { word: "Who is online", leaves: 1 },
  "manytowns-npc": { word: "Play an NPC", isRare: true },
  "manytowns-disguise": { word: "Disguises", isRare: true },
  "manytowns-kit": { word: "Runner's kit", isRare: true },
  "manytowns-desk-kit": { word: "Runner's kit", isRare: true },
  "manytowns-cards": { word: "Plot cards", isRare: true },
  "manytowns-mail": { word: "Handouts and mail", isRare: true },
  "manytowns-light": { word: "Time and lights", isRare: true },
  "props-open": { word: "Props", isRare: true },
  "travel-open": { word: "Travel", isRare: true },
  "housing-open": { word: "Properties", isRare: true },
  "characters-open": { word: "Characters", isRare: true },
  "settings-open": { word: "Settings", isRare: true },
  "manytowns-guide": { word: "Help", isNamed: true },
  "menu-open": {},
  "side-open": {},
};
const ORDER = Object.keys(ITEMS);
const itemOf = (id: string): Item => ITEMS[id] ?? ITEMS.other!;
const placeOf = (id: string) => ORDER.indexOf(id in ITEMS ? id : "other");

export function gameBar() {
  const [bar, menu, open] = [$("bar"), $("menu"), $("menu-open")];
  const nodes = new Map<string, HTMLElement>();
  for (const node of [...bar.querySelectorAll("button"), ...menu.querySelectorAll("button")]) {
    nodes.set(node.id, node);
  }

  const show = (isShown: boolean) => {
    menu.hidden = !isShown;
    open.setAttribute("aria-expanded", String(isShown));
  };
  open.onclick = ({ detail }) => {
    show(!!menu.hidden);
    // A mouse or finger gives the keys back to the game, or SPACE would press it again.
    if (menu.hidden || detail > 0) open.blur();
    else menu.querySelector<HTMLElement>("button:not([hidden])")?.focus();
  };
  menu.addEventListener("click", ({ target }) => {
    if ((target as Element).closest("button")) show(false);
  });
  addEventListener("keydown", ({ key }) => {
    if (key !== "Escape" || menu.hidden) return;
    show(false);
    open.focus();
  });
  addEventListener(
    "pointerdown",
    ({ target }) => {
      if (!menu.contains(target as Node) && !open.contains(target as Node)) show(false);
    },
    true,
  );

  const sorted = (ids: string[]) => ids.sort((a, b) => placeOf(a) - placeOf(b));
  /** Moving a button would take the keyboard off it, so only what is out of place moves. */
  function fill(box: HTMLElement, ids: string[]) {
    for (const [at, id] of ids.entries()) {
      const node = nodes.get(id)!;
      if (box.children[at] !== node) box.insertBefore(node, box.children[at] ?? null);
    }
  }
  const isTooLong = () => bar.scrollWidth > bar.clientWidth;

  let isWaiting = false;
  function arrange() {
    isWaiting = false;
    const held = document.activeElement as HTMLElement | null;
    const ids = sorted([...nodes.keys()]);
    const rare = new Set(ids.filter((id) => itemOf(id).isRare));
    const put = () => {
      fill(
        menu,
        ids.filter((id) => rare.has(id)),
      );
      fill(
        bar,
        ids.filter((id) => !rare.has(id)),
      );
    };
    bar.classList.add("words");
    put();
    if (isTooLong()) bar.classList.remove("words");
    const leaving = ids
      .filter((id) => itemOf(id).leaves !== undefined && !nodes.get(id)!.hidden)
      .sort((a, b) => itemOf(a).leaves! - itemOf(b).leaves!);
    while (isTooLong() && leaving.length > 0) {
      rare.add(leaving.shift()!);
      put();
    }
    open.classList.toggle("new", menu.querySelector("button:not([hidden]) .dot, .new") !== null);
    if (held !== document.activeElement && held?.isConnected) held.focus();
  }
  /** Once for however many buttons a room script adds at a time. */
  function arrangeSoon() {
    if (isWaiting) return;
    isWaiting = true;
    requestAnimationFrame(arrange);
  }
  new ResizeObserver(arrangeSoon).observe($("stage"));
  // Other parts of the game show and hide their own buttons.
  for (const box of [bar, menu]) {
    new MutationObserver(arrangeSoon).observe(box, {
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
  }
  // The letters come in after the first look, and are wider.
  void document.fonts?.ready.then(arrangeSoon);

  return {
    arrange: arrangeSoon,
    closeMenu: () => show(false),
    put(id: string, node: HTMLElement) {
      nodes.set(id, node);
      if (!node.isConnected) bar.append(node);
      arrangeSoon();
    },
    remove(id: string) {
      nodes.get(id)?.remove();
      nodes.delete(id);
      arrangeSoon();
    },
    wordOf: (id: string): string | undefined => ITEMS[id]?.word,
    iconOf: (id: string): string | undefined => ITEMS[id]?.icon,
    /** Its word is written out always, or not at all. */
    classOf(id: string): string {
      const { isNamed, isPlain } = itemOf(id);
      return isNamed ? "named" : isPlain ? "plain" : "";
    },
  };
}
