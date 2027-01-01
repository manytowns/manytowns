import { type IndoorDoor, parseIndoorDoors } from "../shared/indoor-doors.ts";
import type { Crossing } from "../world/crossings";
import type { Settings } from "./settings";
import type { Point } from "../world/room";
import type { TownSky } from "./weather";

/** Whether somebody may go to another world: why not, or first whose place it is, or where to. */
export type Leaving =
  | { refused: string; title: string }
  | { ask: { address: string; name: string; runBy: string } }
  | { go: string };

/** Somebody from another world at our gate. */
export type Arriving =
  | { refused: string; title: string }
  | { askPassword: { isWrong: boolean; name: string } }
  | { who: string };

/** What the page for visitors says (visitors.ts). */
export interface VisitorsPage {
  welcome: string | null;
  pick: {
    question: string;
    choices: readonly { id: string; name: string; about?: string; picture?: string }[];
  } | null;
  /** To start with. */
  name: string;
  /** Who this browser came in as before, when they are still there. */
  me: string | null;
  /** Why nobody new can come in now. */
  full: string | null;
}
export type LetIn = { refused: string; title: string } | { who: string };

export type Entrance =
  /** Why not, in words for the player. */
  | { refused: string; title?: string; signedOut?: boolean }
  | { goTo: string }
  | {
      wamUrl: string;
      roomName: string;
      name: string;
      /** As our own server and staff know them. A browser never hears it: it can be an email address. */
      account: string;
      /** As everybody in the room knows them. */
      uuid: string;
      picture: string;
      tags: string[];
      /** Here with a pass from another world, without an account. */
      isGuest: boolean;
      token: string;
      /** Here for a while, without an account. */
      isVisitor: boolean;
      /** Ways round firewalls for voice. */
      iceServers: unknown[];
      /** Where they start, as scripts count. Otherwise the map says. */
      arriveAt?: Point;
      /** They wake up here, so the picture comes slowly. */
      wakesUp?: boolean;
      /** What the hour in this room should be from now on. */
      townClock?: string;
      /** The hour the game's towns start at, until staff pick one. */
      startHour?: string;
      /** The world's default for touch interaction controls; a player may choose another. */
      interactionPromptLayout?: "bottom" | "thumb";
    };

type CrossingAsked = Pick<Crossing, "id" | "kind" | "name">;

/** Our own server decides who gets in where. */
export function askPlatform({ apiUrl, apiToken, playUrl }: Settings) {
  async function ask(path: string, query: Record<string, string>): Promise<any> {
    const url = new URL(path, apiUrl);
    url.search = new URLSearchParams(query).toString();
    const answer = await fetch(url, { headers: { authorization: apiToken } });
    if (!answer.ok && answer.status >= 500) throw new Error(`${path} answered ${answer.status}`);
    return answer.json();
  }
  async function tell(path: string, what: object): Promise<any> {
    const answer = await fetch(new URL(path, apiUrl), {
      method: "POST",
      headers: { authorization: apiToken, "content-type": "application/json" },
      body: JSON.stringify(what),
    });
    if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
    return answer.json();
  }
  return {
    /** Whether the game shows newcomers what it is, at /about. If in doubt, they get the log-in as before. */
    hasAboutPage: (): Promise<boolean> =>
      fetch(new URL("/about", apiUrl), { method: "HEAD", signal: AbortSignal.timeout(2000) }).then(
        ({ ok }) => ok,
        () => false,
      ),
    /** Somebody signed in: which account it is, and its address. */
    async signedIn(account: { sub: string; email: string }): Promise<void> {
      await tell("/api/signed-in", account);
    },
    leave: (asked: object): Promise<Leaving> => tell("/api/crossing/leave", asked),
    arrive: (asked: object): Promise<Arriving> => tell("/api/crossing/arrive", asked),
    invited: async (code: string): Promise<boolean> =>
      (await tell("/api/crossing/invited", { code })).isInvited === true,
    visitorsPage: async (asked: {
      address: string | null;
      who?: string;
    }): Promise<VisitorsPage | null> => (await tell("/api/visitors/page", asked)).page,
    letVisitorIn: (asked: object): Promise<LetIn> => tell("/api/visitors", asked),
    async welcomed(): Promise<{ address: string; name: string }[]> {
      const { worlds, error } = await ask("/api/crossing/welcomed", {});
      if (!worlds) throw new Error(`No list of the worlds that are welcome: ${error}`);
      return worlds;
    },
    /** The doors inside the room this token is for, and how long until one shuts by itself. */
    async doors(token: string): Promise<{ doors: IndoorDoor[]; shutsIn: number }> {
      const answer = await fetch(new URL("/chat/doors.json", apiUrl), {
        headers: { "x-room-token": token },
      });
      if (!answer.ok) throw new Error(`The doors answered ${answer.status}`);
      const { indoor } = (await answer.json()) as { indoor: { shutsIn: number | null }[] };
      return {
        doors: parseIndoorDoors(JSON.stringify(indoor)),
        shutsIn: Math.min(...indoor.map(({ shutsIn }) => shutsIn ?? Infinity)),
      };
    },
    /** The real sky over the town a room is in; null for a room in no town. */
    async weather(room: string): Promise<TownSky | null> {
      const { weather, error } = await ask("/api/weather", { playUri: room });
      if (weather === undefined) throw new Error(`No weather for ${room}: ${error}`);
      return weather;
    },
    /** Who lies in a room, bleeding out or dead. */
    async fallen(room: string): Promise<{ uuid: string; isDead: boolean }[]> {
      const { fallen, error } = await ask("/api/fallen", { playUri: room });
      if (!fallen) throw new Error(`Nobody can say who is down in ${room}: ${error}`);
      return fallen;
    },
    /** Who in a room is busy, and with what, in words. Null when no game here makes anybody busy. */
    async busy(room: string): Promise<{ uuid: string; says: string }[] | null> {
      const { busy, error } = await ask("/api/busy", { playUri: room });
      if (busy === undefined) throw new Error(`Nobody can say who is busy in ${room}: ${error}`);
      return busy;
    },
    /** Why this one can't drag that one here, in words for them, or null. */
    async whyNotDrag(room: string, who: string, whom: string): Promise<string | null> {
      return (await tell("/api/drag", { playUri: room, who, whom })).whyNot;
    },
    /** Why they can't go over this crossing, in words for them, or null. */
    async whyNotCross(room: string, who: string, crossing: CrossingAsked): Promise<string | null> {
      const { id, kind, name } = crossing;
      const asked = { playUri: room, who, crossing: { id, kind, name } };
      return (await tell("/api/map-crossing", asked)).whyNot;
    },
    /** They came out at its other end. */
    async crossed(room: string, who: string, crossing: CrossingAsked): Promise<void> {
      const { id, kind, name } = crossing;
      const over = { playUri: room, who, crossing: { id, kind, name }, isOver: true };
      await tell("/api/map-crossing", over);
    },
    /** Where a room's map is, for whoever our own programs stand in it. */
    async mapOf(room: string): Promise<string> {
      const { wamUrl } = await ask("/api/map", { playUri: room });
      if (!wamUrl) throw new Error(`${room} isn't one of our rooms`);
      return wamUrl;
    },
    async enter(who: string, room: string): Promise<Entrance> {
      const [map, access] = await Promise.all([
        ask("/api/map", { playUri: room }),
        ask("/api/room/access", { userIdentifier: who, playUri: room }),
      ]);
      if (map.redirectUrl) return { goTo: map.redirectUrl };
      if (access.type === "redirect") return { goTo: access.urlToRedirect };
      const problem = [access, map].find(({ status }) => status === "error");
      if (problem) {
        return {
          refused: [problem.subtitle, problem.details].filter(Boolean).join("\n"),
          title: problem.title === "ERROR" ? undefined : problem.title,
          signedOut: problem.code === "IDENTITY_SESSION_UNAVAILABLE",
        };
      }
      const ways = await ask("/api/ice-servers", { userIdentifier: who, roomUrl: room }).catch(
        () => undefined,
      );
      if (!map.wamUrl) return { refused: "That room isn't one of ours." };
      return {
        wamUrl: map.wamUrl,
        roomName: map.roomName,
        name: access.username,
        account: access.userUuid,
        uuid: access.uuidForOthers,
        picture: access.characterTextures[0].url.replace(playUrl, ""),
        tags: access.tags,
        isGuest: access.isGuest === true,
        isVisitor: access.isVisitor === true,
        token: access.userRoomToken,
        // Not every install has them, and voice still works without on most networks.
        iceServers: Array.isArray(ways) ? ways : [],
        arriveAt: access.arriveAt ?? undefined,
        wakesUp: access.wakesUp,
        townClock: access.townClock ?? undefined,
        startHour: access.startHour ?? undefined,
        interactionPromptLayout: access.interactionPromptLayout === "thumb" ? "thumb" : "bottom",
      };
    },
  };
}
