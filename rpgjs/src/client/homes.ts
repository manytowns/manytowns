/**
 * Homes and shops that belong to players: what is written at their doors, the prompt in one that
 * nobody has, and the way to the panel of one's own. Our own server says whose each is and lets
 * them claim it (packages/api/src/homes.ts); the panel is its page /chat/home.
 */
import type { Box, Point, Wam } from "../world/room";
import { standsIn, TILE } from "../world/room";
import { onScreen } from "./screen";
import type { GameScreen } from "./ui";

/** Sent round the room by whoever changed a place, here or on the panel. */
export const HOMES_CHANGED = "manytowns-homes";
const PROMPT = "home";
const LOOK_MS = 200;
/** How tall a door is, at the foot of its doorway. */
const LEAF_PX = 2 * TILE;
const CALLED = { home: "home", shop: "shop", market: "stall" } as const;

/** What the map draws of a home or shop, as our server says it (packages/api/src/homes.ts). */
interface Place {
  id: string;
  kind: keyof typeof CALLED;
  isTaken: boolean;
  isMine: boolean;
  isFree: boolean;
  name: string | null;
  door: string | null;
  sign: { isOpen: boolean; offers: string } | null;
}

export interface RoomOfHomes {
  wam: Wam;
  token: string;
  pagesUrl: string;
}
interface Shown {
  place: Place;
  box: Box;
  plaque: HTMLElement;
  /** What the plaque hangs over. */
  over: Box;
}

const hasPlaces = ({ areas }: Wam) =>
  areas.some(({ properties }) =>
    properties.some(({ type }) => type === "personalAreaPropertyData"),
  );

/** What is written at the door, for everybody. */
export function wordsAt({ name, kind, isTaken, sign }: Place): { name: string; sign: string } {
  if (!isTaken) return { name: `Empty ${CALLED[kind]}`, sign: "" };
  if (!name) return { name: "", sign: "" };
  if (!sign) return { name, sign: "" };
  const offers = sign.isOpen && sign.offers ? `: ${sign.offers}` : "";
  return { name, sign: (sign.isOpen ? "Open" : "Closed") + offers };
}

export function homesHere(game: {
  /** Where the player's feet are. */
  feet(): Point | undefined;
  screen: GameScreen;
  /** Tell everybody in the room that a place changed. */
  tell(): void;
  /** Where this player may place props now, unless they are staff. */
  mayFurnish(homes: Box[]): void;
  /** Open the props with what a new home needs. */
  furnish(): void;
}) {
  const button = document.getElementById("home-open") as HTMLButtonElement;
  const plaques = document.getElementById("plaques")!;
  let room: RoomOfHomes | undefined;
  let shown: Shown[] = [];
  let here: Shown | undefined;
  let isClaiming = false;
  let isStaff = false;

  async function ask(now: RoomOfHomes, place?: string): Promise<string> {
    let problem = "The game didn't answer. Try that again.";
    try {
      const answer = await fetch("/editor-assets/homes", {
        method: place ? "POST" : "GET",
        headers: {
          "x-room-token": now.token,
          ...(place && { "content-type": "application/json" }),
        },
        ...(place && { body: JSON.stringify({ place }) }),
      });
      const said = await answer.json();
      if (answer.ok) {
        if (room !== now) return "";
        isStaff = said.isStaff;
        show(now, said.places);
        return "";
      }
      problem = said.message ?? problem;
    } catch {
      // Said by whoever asked.
    }
    return problem;
  }

  function show(now: RoomOfHomes, places: Place[]): void {
    shown = places.flatMap((place) => {
      const box = now.wam.areas.find(({ id }) => id === place.id);
      if (!box) return [];
      const door = place.door && now.wam.areas.find(({ name }) => name === place.door);
      const plaque = document.createElement("div");
      const { name, sign } = wordsAt(place);
      plaque.className = place.isMine ? "mine" : "";
      plaque.append(name);
      if (sign) {
        const line = document.createElement("small");
        line.textContent = sign;
        plaque.append(line);
      }
      // Without a door it hangs at the top of the place.
      return [{ place, box, plaque, over: door || { ...box, height: 0 } }];
    });
    plaques.replaceChildren(
      ...shown.filter(({ plaque }) => plaque.textContent).map(({ plaque }) => plaque),
    );
    // One they had claimed before places had a door and a name is theirs to furnish too.
    const mine = shown.filter(({ place }) => place.isMine || (place.isFree && place.isTaken));
    game.mayFurnish(mine.map(({ box }) => box));
    here = undefined;
    look();
  }

  async function claim({ place }: Shown): Promise<void> {
    const now = room;
    if (!now || isClaiming) return;
    isClaiming = true;
    game.screen.withdraw(PROMPT);
    const problem = await ask(now, place.id);
    isClaiming = false;
    if (room !== now) return;
    if (problem) {
      game.screen.tell("Not this one", problem);
      void ask(now);
      return;
    }
    game.tell();
    game.furnish();
  }

  /** What they can do where they stand. */
  function look(): void {
    const at = game.feet();
    const now = at && shown.find(({ box }) => standsIn(at, box));
    if (now === here) return;
    here = now;
    const { place } = now ?? {};
    if (place?.isFree && !isClaiming)
      game.screen.offer(
        PROMPT,
        `Nobody has this ${CALLED[place.kind]}. Press SPACE or touch here to make it yours`,
        () => void claim(now!),
        "last",
      );
    else game.screen.withdraw(PROMPT);
    button.hidden = !place || !(place.isMine || isStaff);
    if (!place) return;
    button.title = place.isMine ? `Your ${CALLED[place.kind]}` : `This ${CALLED[place.kind]}`;
    button.setAttribute("aria-label", button.title);
  }
  setInterval(look, LOOK_MS);

  button.onclick = () => {
    button.blur();
    if (!here || !room) return;
    const src = `${room.pagesUrl}/chat/home?place=${encodeURIComponent(here.place.id)}`;
    game.screen.openModal({ title: button.title, src, allowApi: true, position: "left" }, () => {});
  };

  function lay(): void {
    requestAnimationFrame(lay);
    for (const { plaque, over } of shown) {
      const top = Math.max(over.y, over.y + over.height - LEAF_PX);
      const at = onScreen({ x: over.x + over.width / 2, y: top });
      if (at) plaque.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -100%)`;
    }
  }
  lay();

  return {
    enter(now: RoomOfHomes): void {
      room = now;
      if (hasPlaces(now.wam)) void ask(now);
    },
    leave(): void {
      room = undefined;
      shown = [];
      here = undefined;
      button.hidden = true;
      plaques.replaceChildren();
    },
    changed: () => void (room && hasPlaces(room.wam) && ask(room)),
  };
}
