/** A map of the places the server has allowed this player to see. */
import type { NavigationMapView, NavigationPoint, NavigationRegion } from "../navigation.ts";
import { byId, closeOnEscape, el, fetchScreen, showScreenMessage, wa } from "./rp-screen.ts";

type Place = NavigationMapView["places"][number];
export interface MapMarker {
  placeId: string;
  number: number;
  point: NavigationPoint;
}

/** A room alone is not a position. Only entrances with boxes can be drawn. */
export function markersInRegion(places: readonly Place[], region: NavigationRegion): MapMarker[] {
  return places.flatMap((place, index) => {
    const seen = new Set<string>();
    return place.spots.flatMap(({ room, box }) => {
      if (room !== region.room || !box) return [];
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const key = `${point.x},${point.y}`;
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || seen.has(key)) return [];
      seen.add(key);
      return [{ placeId: place.id, number: index + 1, point }];
    });
  });
}

/** Never put an interior's coordinates on the map of a different room. */
export function playerPoint(
  view: NavigationMapView,
  region: NavigationRegion,
  position: NavigationPoint | null,
): NavigationPoint | null {
  return view.here.room === region.room &&
    position &&
    Number.isFinite(position.x) &&
    Number.isFinite(position.y)
    ? position
    : null;
}

/** Fit public geometry and a known live position, preserving distance and direction. */
export function mapProjection(
  bounds: NavigationRegion["bounds"],
  points: readonly NavigationPoint[],
): (point: NavigationPoint) => NavigationPoint {
  let left = bounds.x;
  let top = bounds.y;
  let right = bounds.x + bounds.width;
  let bottom = bounds.y + bounds.height;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);
  const scale = Math.min(560 / width, 320 / height);
  const x = (640 - width * scale) / 2;
  const y = (400 - height * scale) / 2;
  return (point) => ({ x: x + (point.x - left) * scale, y: y + (point.y - top) * scale });
}

/** A numbered label may move to keep it readable; a line still marks its true entrance. */
export function markerLabels(points: readonly NavigationPoint[], gap = 48): NavigationPoint[] {
  const labels: NavigationPoint[] = [];
  for (const point of points) {
    let picked = point;
    let found = false;
    for (let ring = 0; ring <= 6 && !found; ring += 1) {
      const steps = ring === 0 ? 1 : ring * 8;
      for (let step = 0; step < steps; step += 1) {
        const angle = (step / steps) * Math.PI * 2;
        const candidate = {
          x: Math.max(gap / 2, Math.min(640 - gap / 2, point.x + Math.cos(angle) * ring * gap)),
          y: Math.max(gap / 2, Math.min(400 - gap / 2, point.y + Math.sin(angle) * ring * gap)),
        };
        if (
          labels.every((other) => Math.hypot(other.x - candidate.x, other.y - candidate.y) >= gap)
        ) {
          picked = candidate;
          found = true;
          break;
        }
      }
    }
    labels.push(picked);
  }
  return labels;
}

/** Prefer a marked entrance; a room without a box remains selectable in the list. */
export function regionForPlace(
  view: NavigationMapView,
  placeId: string,
  preferredId?: string | null,
): NavigationRegion | undefined {
  const place = view.places.find(({ id }) => id === placeId);
  const regions = view.regions.filter((region) =>
    place?.spots.some((spot) => spot.room === region.room && spot.box),
  );
  return regions.find(({ id }) => id === preferredId) ?? regions[0];
}

let view: NavigationMapView | null = null;
let regionId: string | null = null;
let selectedId: string | null = null;
let position: NavigationPoint | null = null;
let ledTo: string | null = null;
let arrowBusy = false;
let loading = false;
let leadAvailable = false;

const selectedPlace = () => view?.places.find(({ id }) => id === selectedId);
const selectedRegion = () => view?.regions.find(({ id }) => id === regionId);

function locationLine(): void {
  if (!view) return;
  const here = view.regions.find(({ id }) => id === view!.here.region);
  const region = selectedRegion();
  byId("map-location").textContent =
    region && playerPoint(view, region, position)
      ? "Your position is shown with a diamond."
      : here
        ? `You are in ${here.name}.`
        : "Your position is unavailable. You can still pick a place below.";
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

function key(label: string, cls: string): HTMLElement {
  const mark = el("i", `map-key ${cls}`);
  mark.setAttribute("aria-hidden", "true");
  return el("span", "", mark, label);
}

function drawMap(): void {
  const region = selectedRegion();
  const picture = byId("map-picture");
  const legend = byId("map-legend");
  picture.replaceChildren();
  legend.replaceChildren();
  byId("map-figure").hidden = !region;
  byId("map-region-title").textContent = region?.name ?? "Map";
  if (!view || !region) return;
  const markers = markersInRegion(view.places, region);
  const here = playerPoint(view, region, position);
  const project = mapProjection(region.bounds, [
    ...markers.map(({ point }) => point),
    ...(here ? [here] : []),
  ]);
  for (const path of region.paths ?? []) {
    const points = path.points.map((point) => {
      const at = project(point);
      return `${at.x},${at.y}`;
    });
    picture.append(svg("polyline", { class: "map-path", points: points.join(" ") }));
  }
  const anchors = markers.map(({ point }) => project(point));
  const narrow = window.matchMedia("(max-width:680px)").matches;
  const labels = markerLabels(
    [...(here ? [project(here)] : []), ...anchors],
    narrow ? 72 : 48,
  ).slice(here ? 1 : 0);
  // Draw lines first, so they never cross over a numbered label.
  anchors.forEach((at, index) => {
    const label = labels[index]!;
    if (Math.hypot(at.x - label.x, at.y - label.y) > 1) {
      picture.append(
        svg("line", { class: "map-join", x1: at.x, y1: at.y, x2: label.x, y2: label.y }),
      );
      picture.append(svg("circle", { class: "map-anchor", cx: at.x, cy: at.y, r: 3 }));
    }
  });
  markers.forEach((marker, index) => {
    const at = labels[index]!;
    const group = svg("g", {
      class: "map-marker",
      "data-selected": marker.placeId === selectedId ? "true" : "false",
    });
    if (view?.objective?.placeId === marker.placeId) {
      group.append(svg("circle", { class: "map-goal", cx: at.x, cy: at.y, r: 23 }));
    }
    group.append(svg("circle", { class: "map-pin", cx: at.x, cy: at.y, r: 17 }));
    const number = svg("text", { x: at.x, y: at.y });
    number.textContent = String(marker.number);
    group.append(number);
    group.addEventListener("click", () => select(marker.placeId));
    picture.append(group);
  });
  if (here) {
    const at = project(here);
    const radius = narrow ? 17 : 10;
    picture.append(
      svg("path", {
        class: "map-here",
        d: `M ${at.x} ${at.y - radius} l ${radius} ${radius} ${-radius} ${radius} ${-radius} ${-radius} Z`,
      }),
    );
  }
  if (markers.length) legend.append(key("Place or entrance", ""));
  if (here) legend.append(key("You are here", "here"));
  if (markers.some(({ placeId }) => placeId === view!.objective?.placeId))
    legend.append(key("Goal", "goal"));
  byId("map-caption").textContent = markers.length
    ? "Numbers match the place list. Pick a place to show its entrance."
    : "No entrances are marked on this map. Places are listed below.";
  locationLine();
}

function markSelection(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-map-place]")) {
    button.setAttribute("aria-pressed", String(button.dataset.mapPlace === selectedId));
    const on = button.querySelector<HTMLElement>("[data-arrow-on]");
    if (on) on.hidden = button.dataset.mapPlace !== ledTo;
  }
}

function drawSelection(): void {
  const section = byId("map-selection");
  const place = selectedPlace();
  section.hidden = !place;
  section.replaceChildren();
  if (!view || !place) return;
  const title = el("h2", "", place.name);
  title.id = "map-selected-name";
  section.setAttribute("aria-labelledby", title.id);
  section.append(title);
  if (place.about) section.append(el("p", "", place.about));
  const region = regionForPlace(view, place.id);
  const marked = selectedRegion() && markersInRegion([place], selectedRegion()!).length > 0;
  if (!marked)
    section.append(
      el(
        "p",
        "dim",
        region ? `Marked in ${region.name}.` : "Its location is not marked on the map.",
      ),
    );
  const check = el("input");
  check.type = "checkbox";
  check.id = "map-show-arrow";
  check.checked = ledTo === place.id;
  check.disabled = !leadAvailable || arrowBusy;
  check.addEventListener("change", () => void changeArrow(place, check.checked));
  const label = el("label", "", check, "Show arrow");
  label.id = "map-arrow";
  section.append(label);
  const following = view.places.find(({ id }) => id === ledTo);
  const note = el(
    "p",
    "",
    !leadAvailable
      ? "The arrow is unavailable here."
      : following
        ? `The arrow leads to ${following.name}.`
        : "Turn this on, then close the map to follow the arrow.",
  );
  note.id = "map-arrow-note";
  section.append(note);
  const stop = el("button", "", "Stop arrow");
  stop.id = "map-stop-arrow";
  stop.type = "button";
  stop.hidden = !ledTo || ledTo === place.id;
  stop.disabled = !leadAvailable || arrowBusy;
  stop.addEventListener("click", () => void changeArrow(null, false));
  section.append(stop);
}

function markLed(id: unknown): void {
  ledTo = typeof id === "string" ? id : null;
  markSelection();
  // Keep the checkbox and its keyboard focus in place on a lead update.
  const checkbox = document.getElementById("map-show-arrow") as HTMLInputElement | null;
  if (checkbox) checkbox.checked = ledTo === selectedId;
  const note = document.getElementById("map-arrow-note");
  const following = view?.places.find((place) => place.id === ledTo);
  if (note && leadAvailable)
    note.textContent = following
      ? `The arrow leads to ${following.name}.`
      : "Turn this on, then close the map to follow the arrow.";
  const stop = document.getElementById("map-stop-arrow");
  if (stop) stop.hidden = !ledTo || ledTo === selectedId;
}

async function changeArrow(place: Place | null, show: boolean): Promise<void> {
  if (arrowBusy || !leadAvailable) return;
  const api = wa()?.room?.lead;
  arrowBusy = true;
  byId("map-problem").textContent = "";
  const checkbox = byId<HTMLInputElement>("map-show-arrow");
  checkbox.disabled = true;
  try {
    await api.to(show ? place : null);
    markLed(await api.now());
  } catch {
    checkbox.checked = ledTo === selectedId;
    byId("map-problem").textContent = "The arrow couldn't be changed. Try again.";
  } finally {
    arrowBusy = false;
    const current = document.getElementById("map-show-arrow") as HTMLInputElement | null;
    if (current) current.disabled = !leadAvailable;
    const stop = document.getElementById("map-stop-arrow") as HTMLButtonElement | null;
    if (stop) stop.disabled = !leadAvailable;
  }
}

function select(id: string, reveal = false): void {
  if (!view?.places.some((place) => place.id === id)) return;
  selectedId = id;
  const region = regionForPlace(view, id, regionId);
  if (region) regionId = region.id;
  drawTabs();
  drawMap();
  markSelection();
  drawSelection();
  if (reveal) byId("map-selection").scrollIntoView({ block: "nearest" });
}

function changeRegion(id: string, focus = false): void {
  if (!view?.regions.some((region) => region.id === id)) return;
  regionId = id;
  drawTabs();
  drawMap();
  drawSelection();
  byId("map-main").scrollTop = 0;
  if (focus) {
    const tab = document.querySelector<HTMLButtonElement>("#map-tabs [aria-selected=true]");
    tab?.focus();
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function drawTabs(): void {
  const tabs = byId("map-tabs");
  tabs.hidden = !view || view.regions.length < 2;
  tabs.replaceChildren();
  if (!view) return;
  byId("map-region").setAttribute("role", view.regions.length > 1 ? "tabpanel" : "region");
  byId("map-region").setAttribute("aria-labelledby", "map-region-title");
  const goalRegion = view.objective ? regionForPlace(view, view.objective.placeId) : undefined;
  view.regions.forEach((region, index) => {
    const button = el(
      "button",
      "",
      `${region.name}${goalRegion?.id === region.id ? " · Goal" : ""}`,
    );
    button.type = "button";
    button.id = `map-tab-${index}`;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(region.id === regionId));
    button.setAttribute("aria-controls", "map-region");
    button.tabIndex = region.id === regionId ? 0 : -1;
    button.addEventListener("click", () => changeRegion(region.id, true));
    button.addEventListener("keydown", (event) => {
      const regions = view!.regions;
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? regions.length - 1
            : event.key === "ArrowRight"
              ? (index + 1) % regions.length
              : event.key === "ArrowLeft"
                ? (index + regions.length - 1) % regions.length
                : null;
      if (next === null) return;
      event.preventDefault();
      changeRegion(regions[next]!.id, true);
    });
    tabs.append(button);
    if (region.id === regionId && view!.regions.length > 1)
      byId("map-region").setAttribute("aria-labelledby", button.id);
  });
}

function drawPlaces(): void {
  const list = byId("map-list");
  list.replaceChildren();
  if (!view) return;
  view.places.forEach((place, index) => {
    const number = el("span", "map-number", String(index + 1));
    number.setAttribute("aria-hidden", "true");
    const words = el("span", "map-words", el("b", "", place.name));
    const region = regionForPlace(view!, place.id);
    words.append(el("small", "", region ? region.name : "Location not marked"));
    const badges = el("span", "map-badges");
    if (view!.objective?.placeId === place.id) badges.append(el("span", "", "Goal"));
    const arrow = el("span", "", "Arrow on");
    arrow.dataset.arrowOn = "";
    arrow.hidden = ledTo !== place.id;
    badges.append(arrow);
    words.append(badges);
    const button = el("button", "", number, words);
    button.type = "button";
    button.dataset.mapPlace = place.id;
    button.setAttribute("aria-pressed", String(place.id === selectedId));
    button.setAttribute("aria-controls", "map-selection");
    button.addEventListener("click", () => select(place.id, true));
    list.append(el("li", "", button));
  });
  byId("map-empty").hidden = view.places.length !== 0;
}

async function load(): Promise<void> {
  if (loading) return;
  loading = true;
  showScreenMessage(["Opening the map…", ""]);
  const read = await fetchScreen<NavigationMapView>("/chat/map.json");
  loading = false;
  if (read.state !== "ok") {
    showScreenMessage(
      read.state === "signed_out"
        ? ["Sign in to see the map", "Reload the game to sign in again."]
        : ["The map couldn't be loaded", "Try again in a minute."],
      read.state === "signed_out" ? undefined : () => void load(),
    );
    return;
  }
  view = read.body;
  regionId = view.regions.some(({ id }) => id === regionId)
    ? regionId
    : (view.here.region ?? view.regions[0]?.id ?? null);
  selectedId = view.places.some(({ id }) => id === selectedId)
    ? selectedId
    : (view.objective?.placeId ??
      view.places.find(({ id }) => id === ledTo)?.id ??
      view.places[0]?.id ??
      null);
  byId("map-title").textContent = view.title || "Map";
  const goal = byId<HTMLButtonElement>("map-objective");
  goal.hidden = !view.objective;
  goal.textContent = view.objective ? `Goal: ${view.objective.label}` : "";
  goal.onclick = () => {
    if (view?.objective) select(view.objective.placeId);
  };
  drawTabs();
  drawPlaces();
  drawMap();
  drawSelection();
  locationLine();
  document.body.dataset.state = "ok";
}

async function start(): Promise<void> {
  closeOnEscape();
  byId("map-close").addEventListener("click", () => wa()?.ui?.modal?.closeModal?.());
  try {
    const api = wa();
    await api?.onInit?.();
    const lead = api?.room?.lead;
    leadAvailable = typeof lead?.to === "function" && typeof lead?.now === "function";
    if (leadAvailable) {
      try {
        markLed(await lead.now());
      } catch {
        /* The map still works without an arrow. */
      }
      lead.onChange?.subscribe?.(markLed);
    }
    try {
      const point = await api?.player?.getPosition?.();
      if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) position = point;
      api?.player?.onPlayerMove?.((point: NavigationPoint) => {
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
        position = point;
        if (view) drawMap();
      });
    } catch {
      /* A room without position tracking still has its place list. */
    }
  } catch {
    /* The fetch explains missing authentication; don't invent a position. */
  }
  await load();
}

if (typeof document !== "undefined" && document.getElementById("map-page")) void start();
