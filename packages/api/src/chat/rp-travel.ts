/**
 * The travel picker — the browser client for the chat panel's Travel tab. Served
 * (type-stripped) as a co-website module alongside rp-panel-client, which it leaves
 * untouched: the two share only the panel shell's DOM ids. It fetches the world tree
 * from /chat/travel.json (room-token auth, the panel's cookie-free identity) and
 * relocates the player with WA.nav.goToRoom — an in-place map load, verified present
 * in the game. All DOM is built with
 * textContent (never innerHTML), so a room name can never inject markup.
 *
 * The panel host is torn down and recreated on a room change. Within one mount,
 * successful results are refreshed when a Travel-tab activation finds them stale.
 */

// window.WA is injected by the WA iframe API; absent in a stub/preview context.
type WaLike = any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare global {
  interface Window {
    WA?: WaLike;
    __rpStub?: WaLike;
  }
}

export interface TravelRoom {
  name: string;
  description: string;
  roomUrl: string;
  path: string;
  isEntry: boolean;
  visibility: "public" | "staff";
  source: string;
  isCurrent: boolean;
}
export interface TravelHub {
  slug: string;
  name: string;
  description: string;
  visibility: "public" | "staff";
  entries: TravelRoom[];
  rooms: TravelRoom[];
}
export interface TravelTree {
  world: string | null;
  currentPath: string | null;
  staffView: boolean;
  personalModules: boolean;
  hubs: TravelHub[];
  modules: TravelRoom[];
}

/** A place in the town they are in (registry/places.ts). The arrow leads there. */
export interface TownPlace {
  id: string;
  name: string;
  called: string;
  about: string;
  room: string;
  spots: unknown[];
}
export interface TownPlaces {
  town: string | null;
  places: TownPlace[];
}

/** A world on a site of its own, in the same setting (crossing/crossing.ts, OtherWorlds). */
export interface OtherWorldRow {
  address: string;
  name: string;
  runBy: string | null;
  lock: "open" | "password" | "invited";
  isOfficial: boolean;
  isUp: boolean;
  people: number | null;
  canWalk: boolean;
}
export interface Beyond {
  home: { address: string; name: string } | null;
  worlds: OtherWorldRow[];
}

export const TRAVEL_CACHE_TTL_MS = 60_000;
const RECENTS_KEY = "mt.travel.recents.v1";
const MAX_RECENTS = 5;
const FEW_PLACES = 8;

const wa = (): WaLike | undefined =>
  typeof window === "undefined" ? undefined : (window.WA ?? window.__rpStub);

let roomToken: string | undefined;
// idle → not yet loaded, or a prior attempt failed (retry on next Travel open);
// loading → a fetch is in flight (guard against a re-entrant double load);
// done → loaded successfully (refetch after the bounded freshness window).
let loadState: "idle" | "loading" | "done" = "idle";
let lastLoadedAt = 0;

// Resolve identity once: the room token is populated only after WA.onInit(). Every
// fetch awaits this so a fast Travel-tab click before init still authenticates.
const ready: Promise<void> = (async () => {
  const api = wa();
  if (!api?.onInit) return;
  try {
    await api.onInit();
    roomToken = api.player?.userRoomToken;
    api.room?.lead?.onChange?.subscribe?.(markLed);
  } catch {
    roomToken = undefined;
  }
})();

function currentRoomId(): string {
  try {
    return wa()?.room?.id ?? "";
  } catch {
    return "";
  }
}

/** Navigate the player in-place. void-return per the scripting API; failures are logged. */
function travelTo(room: TravelRoom): void {
  const api = wa();
  try {
    rememberRecent(room.roomUrl);
    api?.nav?.goToRoom?.(room.roomUrl);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("Travel: goToRoom failed", err);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function travelSearchMatches(query: string, values: readonly string[]): boolean {
  const needle = normalized(query);
  return !needle || values.some((value) => value.toLocaleLowerCase().includes(needle));
}

export function travelTreeIsStale(loadedAt: number, now = Date.now()): boolean {
  return loadedAt <= 0 || now < loadedAt || now - loadedAt >= TRAVEL_CACHE_TTL_MS;
}

export function travelRoomSearchValues(room: TravelRoom): string[] {
  return [room.name, room.description, room.path];
}

export function travelHubHeaderSearchValues(
  hub: TravelHub,
  landing: TravelRoom | undefined,
): string[] {
  return [hub.name, hub.description, ...(landing ? travelRoomSearchValues(landing) : [])];
}

function destinationMap(tree: TravelTree): Map<string, TravelRoom> {
  const byUrl = new Map<string, TravelRoom>();
  const rooms = [...tree.hubs.flatMap((hub) => [...hub.entries, ...hub.rooms]), ...tree.modules];
  for (const room of rooms) {
    if (!byUrl.has(room.roomUrl)) byUrl.set(room.roomUrl, room);
  }
  return byUrl;
}

/** Resolve stored URLs only through the freshly fetched, identity-filtered tree. */
export function validatedRecentDestinations(tree: TravelTree, stored: unknown): TravelRoom[] {
  if (!Array.isArray(stored)) return [];
  const available = destinationMap(tree);
  const seen = new Set<string>();
  const valid: TravelRoom[] = [];
  for (const value of stored) {
    if (typeof value !== "string" || seen.has(value)) continue;
    const room = available.get(value);
    if (!room) continue;
    seen.add(value);
    valid.push(room);
    if (valid.length === MAX_RECENTS) break;
  }
  return valid;
}

function storedRecentUrls(): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(RECENTS_KEY) ?? "[]") as unknown;
  } catch {
    return [];
  }
}

function writeRecentUrls(urls: readonly string[]): void {
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(urls));
  } catch {
    // Storage can be disabled in a third-party iframe; travel itself still works.
  }
}

function rememberRecent(roomUrl: string): void {
  const stored = storedRecentUrls();
  const prior = Array.isArray(stored)
    ? stored.filter((value): value is string => typeof value === "string")
    : [];
  writeRecentUrls([roomUrl, ...prior.filter((value) => value !== roomUrl)].slice(0, MAX_RECENTS));
}

function indexFor(node: HTMLElement, values: readonly string[]): void {
  node.dataset.travelSearch = values.join("\n").toLocaleLowerCase();
}

/** One place: its name, what it is, and a button to go there. */
function placeRow(
  room: TravelRoom | undefined,
  { name, about, isStaff }: { name: string; about: string; isStaff: boolean },
): HTMLElement {
  const row = el("div", "rp-place");
  const words = el("div");
  words.append(el("b", "", name));
  if (isStaff) words.append(el("span", "rp-chip", "staff"));
  if (about) words.append(el("p", "", about));
  row.append(words);
  if (room?.isCurrent) row.append(el("span", "rp-here", "You are here"));
  else if (room) {
    const go = el("button", "", "Go");
    go.type = "button";
    go.setAttribute("aria-label", `Go to ${name}`);
    go.addEventListener("click", () => travelTo(room));
    row.append(go);
  }
  return row;
}

function roomRow(room: TravelRoom): HTMLElement {
  const row = placeRow(room, {
    name: room.name,
    about: room.description,
    isStaff: room.visibility === "staff",
  });
  indexFor(row, travelRoomSearchValues(room));
  return row;
}

function hubSection(hub: TravelHub, staffView: boolean): HTMLElement {
  const section = el("div", "rp-hub");
  section.dataset.travelGroup = "hub";
  // Landing = the hub's first entry room; staff hubs with none fall back to the
  // first room so the header still points somewhere real.
  const landing = hub.entries[0] ?? (staffView ? hub.rooms[0] : undefined);
  const header = placeRow(landing, {
    name: hub.name,
    about: hub.description || landing?.description || "",
    isStaff: hub.visibility === "staff",
  });
  header.dataset.travelHeader = "true";
  indexFor(header, travelHubHeaderSearchValues(hub, landing));
  section.append(header);

  // Below it: the hub's other ways in, or for staff all of its rooms. Not the landing again,
  // compared by PATH: the server builds `entries` and `rooms` as distinct objects for one room.
  const source = staffView ? hub.rooms : hub.entries;
  for (const room of source.filter(({ path }) => path !== landing?.path)) {
    const row = roomRow(room);
    row.classList.add("rp-within");
    section.append(row);
  }
  return section;
}

function recentSection(tree: TravelTree): HTMLElement | null {
  const recent = validatedRecentDestinations(tree, storedRecentUrls());
  // Prune revoked or malformed entries immediately. Stored names are never used;
  // every rendered label and navigation target comes from this fresh tree.
  writeRecentUrls(recent.map((room) => room.roomUrl));
  if (recent.length === 0) return null;

  const section = el("div", "rp-recentsec");
  section.dataset.travelGroup = "recents";
  section.append(el("div", "rp-mh", "Where you were"));
  const strip = el("div", "rp-recents");
  for (const room of recent) {
    const button = el("button", "rp-recent", room.name);
    button.type = "button";
    button.addEventListener("click", () => travelTo(room));
    indexFor(button, travelRoomSearchValues(room));
    strip.append(button);
  }
  section.append(strip);
  return section;
}

/** Which of them the arrow leads to now. The game knows, and says when that changes. */
let ledTo: string | null = null;
function markLed(id: string | null): void {
  ledTo = id;
  for (const row of Array.from(document.querySelectorAll<HTMLElement>("[data-lead]"))) {
    const isLed = row.dataset.lead === id;
    row.setAttribute("aria-pressed", String(isLed));
    row.querySelector(".rp-lead-stop")!.toggleAttribute("hidden", !isLed);
  }
}

function townSection({ town, places }: TownPlaces): HTMLElement | null {
  const lead = wa()?.room?.lead;
  if (!lead || places.length === 0) return null;
  const section = el("div", "rp-town");
  section.dataset.travelGroup = "town";
  section.append(
    el("h2", "", `In ${town}`),
    el("p", "rp-dimmed", "Pick a place and a green arrow leads you there."),
  );
  for (const place of places) {
    const row = el("button", "rp-lead");
    row.type = "button";
    row.dataset.lead = place.id;
    const words = el("span");
    words.append(el("b", "", place.name));
    if (place.about) words.append(el("small", "", place.about));
    row.append(words, el("span", "rp-lead-stop", "Stop ×"));
    indexFor(row, [place.name, place.about]);
    row.addEventListener("click", () => lead.to(ledTo === place.id ? null : place));
    section.append(row);
  }
  return section;
}

const LOCK_WORDS = { open: "", password: "Needs a password", invited: "By invitation" } as const;

/** What is said of a world under its name. */
export function aboutOtherWorld({ runBy, isUp, people, lock }: OtherWorldRow): string {
  const there = people === null ? "" : people === 0 ? "nobody there now" : `${people} there now`;
  return [runBy ? `Run by ${runBy}` : "", isUp ? there : "closed now", LOCK_WORDS[lock]]
    .filter(Boolean)
    .map((fact) => fact[0]!.toUpperCase() + fact.slice(1))
    .join(" · ");
}

function worldRow(world: OtherWorldRow): HTMLElement {
  const row = el("div", "rp-place");
  const words = el("div");
  words.append(el("b", "", world.name), el("p", "", aboutOtherWorld(world)));
  row.append(words);
  indexFor(row, [world.name, world.runBy ?? ""]);
  if (!world.isUp) return row;
  const go = el("button", "", world.canWalk ? "Go" : "Open");
  go.type = "button";
  go.setAttribute(
    "aria-label",
    world.canWalk ? `Go to ${world.name}` : `Open ${world.name} in a new tab`,
  );
  go.addEventListener("click", () => {
    if (world.canWalk) wa()?.nav?.goToRoom?.(`${world.address}/`);
    else wa()?.nav?.openTab?.(`${world.address}/`);
  });
  row.append(go);
  return row;
}

/** The worlds beyond this one: the official ones, those that players host, or a guest's way home. */
function beyondSections({ home, worlds }: Beyond): HTMLElement[] {
  const section = (title: string, about: string, rows: HTMLElement[]) => {
    const part = el("div", "rp-beyond");
    part.dataset.travelGroup = "beyond";
    part.append(el("h2", "", title));
    if (about) part.append(el("p", "rp-dimmed", about));
    part.append(...rows);
    return part;
  };
  if (home) {
    const row = el("div", "rp-place");
    const words = el("div");
    words.append(el("b", "", home.name), el("p", "", "Where you came from"));
    const go = el("button", "", "Go home");
    go.type = "button";
    go.addEventListener("click", () => wa()?.nav?.goToRoom?.(`${home.address}/`));
    row.append(words, go);
    indexFor(row, [home.name]);
    return [section("Your own world", "", [row])];
  }
  const official = worlds.filter(({ isOfficial }) => isOfficial);
  const others = worlds.filter(({ isOfficial }) => !isOfficial);
  return [
    ...(official.length
      ? [section("Other official worlds", "Each has accounts of its own.", official.map(worldRow))]
      : []),
    ...(others.length
      ? [
          section(
            "Unofficial",
            "Other players host these. What happens there doesn't count here.",
            others.map(worldRow),
          ),
        ]
      : []),
  ];
}

function applyFilter(view: HTMLElement, query: string): void {
  let visible = 0;
  for (const item of Array.from(view.querySelectorAll<HTMLElement>("[data-travel-search]"))) {
    const matches = travelSearchMatches(query, [item.dataset.travelSearch ?? ""]);
    item.hidden = !matches;
    if (matches) visible += 1;
  }
  for (const group of Array.from(view.querySelectorAll<HTMLElement>("[data-travel-group]"))) {
    const hasMatch = Array.from(group.querySelectorAll<HTMLElement>("[data-travel-search]")).some(
      (item) => !item.hidden,
    );
    group.hidden = !hasMatch;
    // A child destination match keeps its hub context/action visible while its
    // nonmatching sibling rows remain hidden.
    if (hasMatch && group.dataset.travelGroup === "hub") {
      const header = group.querySelector<HTMLElement>("[data-travel-header]");
      if (header) header.hidden = false;
    }
  }
  const empty = document.getElementById("rp-travel-empty");
  if (empty) {
    empty.textContent = normalized(query)
      ? "No place by that name."
      : "There is nowhere to go from here yet.";
    empty.hidden = visible > 0;
  }
}

function render(tree: TravelTree, here: TownPlaces, beyond: Beyond): void {
  const view = document.getElementById("rp-travel-view");
  if (!view) return;
  view.textContent = "";

  const town = townSection(here);
  const rooms = destinationMap(tree).size;
  // A few places are read faster than searched.
  if (rooms + (town ? here.places.length : 0) + beyond.worlds.length > FEW_PLACES) {
    const filter = el("input", "rp-travel-filter");
    filter.type = "search";
    filter.placeholder = "Find a place";
    filter.setAttribute("aria-label", "Find a place");
    filter.autocomplete = "off";
    filter.addEventListener("input", () => applyFilter(view, filter.value));
    view.append(filter);
  }
  const elsewhere = el("div");
  elsewhere.dataset.travelGroup = "elsewhere";
  const others = beyondSections(beyond);
  // A guest looks for the way home first, and it can be far from any door.
  if (beyond.home) view.append(...others);
  if (town) view.append(town);
  view.append(elsewhere);
  if (town) elsewhere.append(el("h2", "", "Elsewhere"));
  if (rooms > FEW_PLACES) {
    const recent = recentSection(tree);
    if (recent) elsewhere.append(recent);
  }
  for (const hub of tree.hubs) elsewhere.append(hubSection(hub, tree.staffView));

  // Actual staff retain the full hubless diagnostic view. Every non-staff identity,
  // including global GMs, receives the server-filtered personal module section.
  const hasModules = tree.modules.length > 0;
  if (hasModules) {
    const sec = el("div", "rp-modsec");
    sec.dataset.travelGroup = "modules";
    sec.append(el("div", "rp-mh", tree.personalModules ? "Your modules" : "Module rooms"));
    sec.append(...tree.modules.map(roomRow));
    elsewhere.append(sec);
  }

  if (!beyond.home) view.append(...others);

  const empty = el("div", "rp-tv-msg", "There is nowhere to go from here yet.");
  empty.id = "rp-travel-empty";
  view.append(empty);
  applyFilter(view, "");
  markLed(ledTo);
}

/** Without them the rest of the tab still works. */
async function townPlaces(headers: Record<string, string>): Promise<TownPlaces> {
  const none: TownPlaces = { town: null, places: [] };
  try {
    const lead = wa()?.room?.lead;
    if (!lead) return none;
    ledTo = (await lead.now()) as string | null;
    const room = encodeURIComponent(currentRoomId());
    const res = await fetch(`/chat/places.json?roomUrl=${room}`, { headers });
    return res.ok ? ((await res.json()) as TownPlaces) : none;
  } catch {
    return none;
  }
}

/** And without these. */
async function otherWorlds(headers: Record<string, string>): Promise<Beyond> {
  const none: Beyond = { home: null, worlds: [] };
  try {
    const res = await fetch("/chat/other-worlds.json", { headers });
    return res.ok ? ((await res.json()) as Beyond) : none;
  } catch {
    return none;
  }
}

async function loadTree(): Promise<void> {
  const view = document.getElementById("rp-travel-view");
  if (!view) return;
  loadState = "loading";
  view.textContent = "";
  view.append(el("div", "rp-tv-msg", "One moment..."));
  await ready;
  try {
    const headers: Record<string, string> = roomToken ? { "X-Room-Token": roomToken } : {};
    const [res, places, beyond] = await Promise.all([
      fetch(`/chat/travel.json?roomUrl=${encodeURIComponent(currentRoomId())}`, { headers }),
      townPlaces(headers),
      otherWorlds(headers),
    ]);
    if (res.status === 401) {
      view.textContent = "";
      view.append(el("div", "rp-tv-msg", "Sign in to travel."));
      loadState = "idle"; // a later sign-in should let a re-open retry
      return;
    }
    render((await res.json()) as TravelTree, places, beyond);
    lastLoadedAt = Date.now();
    loadState = "done"; // commit ONLY after a successful render
  } catch {
    view.textContent = "";
    view.append(el("div", "rp-tv-msg", "The list isn't loading. Try again in a minute."));
    loadState = "idle"; // a transient failure must not freeze the tab — allow retry
  }
}

function activate(target: "chat" | "travel"): void {
  document.getElementById("rp-chat-view")?.toggleAttribute("hidden", target !== "chat");
  document.getElementById("rp-travel-view")?.toggleAttribute("hidden", target !== "travel");
  for (const btn of Array.from(document.querySelectorAll<HTMLElement>(".rp-tab"))) {
    btn.setAttribute("aria-selected", String(btn.dataset.view === target));
  }
  // Load on first open, retry failures, and refresh a successful tree after 60s.
  if (
    target === "travel" &&
    (loadState === "idle" || (loadState === "done" && travelTreeIsStale(lastLoadedAt)))
  ) {
    void loadTree();
  }
}

if (typeof document !== "undefined") {
  for (const btn of Array.from(document.querySelectorAll<HTMLElement>(".rp-tab"))) {
    btn.addEventListener("click", () =>
      activate(btn.dataset.view === "travel" ? "travel" : "chat"),
    );
  }
}
