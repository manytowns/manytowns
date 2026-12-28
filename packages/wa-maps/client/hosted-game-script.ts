/**
 * Emit the map-script fragment that follows a hosted game: the button to a player's
 * own module, staff's announcements and calls to the table, and the table's screen in
 * a module room. It also keeps what belongs to the floor of a game whether or not one
 * is on: the Call a Guide button, and the plot cards and papers lying in the room. It asks the server every half minute, and at once when somebody in
 * the room says that something changed. IIFE-wrapped, to be appended to any room's
 * script. When no game is on it shows nothing.
 *
 * The server says who is in what (packages/api/src/routes/hosted-game.ts); a made-up
 * message only makes the others look.
 */

import { NO_GAME_ROOMS, type GameRooms } from "../src/game-rooms.ts";
import { papersScript } from "./papers-script.ts";

/**
 * @param chatUrl absolute `<app-origin>/chat` URL, baked in at emit time.
 * @param room `table`: the room is one behind a lobby door. `game`: what the game of this town adds.
 */
export function emitHostedGameScript(
  chatUrl: string,
  room: { table?: boolean; game?: GameRooms } = {},
): string {
  const { floor, screens } = room.game ?? NO_GAME_ROOMS;
  return `// Hosted game (generated) — do not edit by hand.
/* global WA */
(function () {
  const CHAT_URL = ${JSON.stringify(chatUrl)};
  const IS_TABLE = ${JSON.stringify(room.table === true)};
  const POLL_MS = 30000;
  // Some news can't wait half a minute, so staff hear of it sooner.
  const STAFF_POLL_MS = 10000;
  const CHANGED = "manytowns-game";
  const SEEN = "manytownsGameSeen";
  const GO = "manytowns-your-room";
  const TABLE = "manytowns-table";
  const AMBER = "var(--accent)";
  const INK = "var(--on-accent)";
  let mine;
  let goes = false;
  // The module this room was open for when the player came in.
  let table;
  let left = false;
  const askServer = async () => {
    const response = await fetch(CHAT_URL + "/game/now.json", {
      headers: { "x-room-token": WA.player.userRoomToken },
    });
    if (!response.ok) throw new Error("now.json: " + response.status);
    return response.json();
  };
  const showGoButton = (shown) => {
    if (shown === goes) return;
    goes = shown;
    if (!shown) return WA.ui.actionBar.removeButton(GO);
    WA.ui.actionBar.addButton({
      id: GO,
      label: "Go to your room",
      bgColor: AMBER,
      textColor: INK,
      callback: () => {
        if (mine) WA.nav.goToRoom(mine.url);
      },
    });
  };
  // Shown once each, one at a time: a banner takes the place of the one before it.
  const tell = async ({ announcement }) => {
    const called = mine && mine.calledAt && !(table && table === mine.id);
    const news = [
      ...(called ? [{ at: "call " + mine.calledAt, text: "They're waiting for you at " + mine.name + "." }] : []),
      ...(announcement ? [{ at: "news " + announcement.at, text: announcement.text }] : []),
    ];
    const seen = WA.player.state[SEEN];
    const last = Array.isArray(seen) ? seen : [];
    const next = news.find(({ at }) => !last.includes(at));
    if (!next) return;
    WA.ui.banner.openBanner({
      id: "manytowns-game",
      text: next.text,
      bgColor: AMBER,
      textColor: INK,
      closable: true,
      timeToClose: 120000,
    });
    await WA.player.state.saveVariable(SEEN, [...last, next.at].slice(-6), {
      public: false,
      persist: true,
      scope: "world",
    });
  };
  const openTable = () => {
    WA.ui.modal.openModal({
      title: "Your table",
      src: CHAT_URL + "/game/table",
      position: "left",
      allow: null,
      allowApi: true,
    });
  };
  const sitDown = ({ behind, town }) => {
    if (!table) {
      if (!behind) return;
      table = behind;
      WA.ui.actionBar.addButton({ id: TABLE, label: "Table", callback: openTable });
      openTable();
      return;
    }
    if (behind === table || left) return;
    // The module ended, or staff gave it another door: this room is no longer its own.
    left = true;
    WA.nav.goToRoom(mine && mine.id === table ? mine.url : town);
  };
  // Help: one button for everybody. Its words say how a call for a Guide stands, and
  // for staff how many are waiting.
  const GUIDE = "manytowns-guide";
  const CARDS = "manytowns-cards";
  const NEAR = 56;
  let guideTip;
  /** What staff were told of last time, and what of it stays until it is over. */
  let known = new Set();
  let down = [];
  /** Only staff have those. */
  let hasCards = false;
  const openLeft = (title, path) => {
    WA.ui.modal.openModal({ title, src: CHAT_URL + path, position: "left", allow: null, allowApi: true });
  };
  /** What the game itself has to show here (GameRooms.floor in src/game-rooms.ts). */
  const GAME = ${floor ? `(${floor})({ CHAT_URL, openLeft })` : "{}"};
  const showGuideButton = (tip, hasDot, count) => {
    if (tip === guideTip) return;
    if (guideTip) WA.ui.actionBar.removeButton(GUIDE);
    guideTip = tip;
    WA.ui.actionBar.addButton({
      id: GUIDE,
      imageSrc: CHAT_URL + (hasDot ? "/guide/hand-dot.png" : "/guide/hand.png"),
      toolTip: tip,
      count,
      callback: () => openLeft("Help", "/guide"),
    });
  };
  const showGuide = (guide, more = {}) => {
    const isStaff = Boolean(guide && guide.waiting !== undefined);
    const tip = isStaff && !("taken" in guide)
      ? "Calls for a Guide" + (guide.waiting ? " (" + guide.waiting + ")" : "")
      : !guide ? "Help" : guide.taken ? "Help. A Guide has your call" : "Help. Your call is in";
    showGuideButton(tip + (more.says || ""), Boolean(more.hasDot), isStaff ? guide.waiting : 0);
    if (isStaff !== hasCards) {
      hasCards = isStaff;
      if (!isStaff) WA.ui.actionBar.removeButton(CARDS);
      else {
        WA.ui.actionBar.addButton({
          id: CARDS,
          imageSrc: CHAT_URL + "/cards/card.png",
          toolTip: "Plot cards",
          callback: () => openLeft("Plot cards", "/cards"),
        });
      }
    }
    tellNews([...((isStaff && guide.news) || []), ...(more.news || [])]);
  };
  // A banner says each piece of news once. One that "stays" keeps it up until it is over.
  const tellNews = (news) => {
    const fresh = news.filter(({ id }) => !known.has(id));
    const staying = news.filter(({ stays }) => stays);
    const isLess = down.some((id) => staying.every((one) => one.id !== id));
    known = new Set(news.map(({ id }) => id));
    down = staying.map(({ id }) => id);
    if (fresh.length === 0 && !isLess) return;
    const shown = [...fresh, ...staying.filter((one) => !fresh.includes(one))];
    if (shown.length === 0) return WA.ui.banner.closeBanner();
    WA.ui.banner.openBanner({
      id: GUIDE,
      text: shown.slice(0, 3).map(({ says }) => says).join(" "),
      bgColor: AMBER,
      textColor: INK,
      closable: true,
      timeToClose: staying.length > 0 ? 330000 : 30000,
    });
  };
  // Whoever came to a game is asked how it was, from its last hour until they have answered.
  const ASK = "manytowns-feedback";
  let asked;
  const showAsk = (game) => {
    if (game === asked) return;
    if (asked) WA.ui.actionBar.removeButton(ASK);
    asked = game;
    if (!game) return;
    WA.ui.actionBar.addButton({
      id: ASK,
      label: "How was the game?",
      callback: () => openLeft("How was the game?", "/game/feedback"),
    });
  };
  // Plot cards: a mark on the map for each one here, and a prompt beside it. The server
  // leaves out the ones that are not for this player.
  let marked = new Map();
  let cards = [];
  let spot;
  let nearCard;
  let cardPrompt;
  const wordsAt = (card) => {
    const touch = "Press SPACE or touch here to look closer";
    if (card.name) return card.name + ". " + touch;
    return card.some ? card.some + " " + touch : touch;
  };
  const greetCard = () => {
    const from = (card) => Math.hypot(card.x - spot.x, card.y - spot.y);
    const close = spot
      ? cards.filter((card) => from(card) < NEAR).sort((a, b) => from(a) - from(b))[0]
      : undefined;
    if ((close && close.id) === (nearCard && nearCard.id)) return;
    nearCard = close;
    if (cardPrompt) cardPrompt.remove();
    cardPrompt = close
      ? WA.ui.displayActionMessage({
          message: wordsAt(close),
          at: { x: close.x, y: close.y },
          callback: () => openLeft(close.name ? "Plot cards" : "A closer look", "/cards#" + close.id),
        })
      : undefined;
  };
  const showCards = (list) => {
    const wanted = new Map(list.map((card) => [card.id, JSON.stringify(card)]));
    for (const id of marked.keys()) if (!wanted.has(id)) WA.room.mark.lift(id);
    for (const { id, x, y, look, picture, some, name, for: whom } of list) {
      if (marked.get(id) === wanted.get(id)) continue;
      const label = name && (whom ? name + " (only " + whom + ")" : name);
      WA.room.mark.put({ id, x, y, look, picture, isSecret: Boolean(some), label });
    }
    marked = wanted;
    cards = list;
    greetCard();
  };
${papersScript(screens.find(({ isBag }) => isBag))}
  const look = async () => {
    const now = await askServer();
    if (GAME.first) await GAME.first(now);
    showGuide(now.guide, GAME.help && GAME.help(now));
    if (GAME.then) GAME.then(now);
    showAsk(now.asks);
    showCards(Array.isArray(now.cards) ? now.cards : []);
    showPapers(now.papers);
    mine = now.mine ?? undefined;
    if (now.doors && globalThis.manytownsLobby) globalThis.manytownsLobby.show(now.doors, CHAT_URL);
    if (IS_TABLE && now.game) sitDown(now);
    showGoButton(Boolean(mine && mine.id !== now.behind));
    if (now.game) await tell(now);
  };
  // One look at a time; news that comes meanwhile asks for one more.
  let looking = false;
  let stale = false;
  const lookAgain = async () => {
    stale = true;
    if (looking) return;
    looking = true;
    try {
      while (stale) {
        stale = false;
        await look();
      }
    } catch (error) {
      console.error("Game: could not look", error);
    } finally {
      looking = false;
    }
  };
  // The game keeps the last room's buttons and screen up when somebody changes rooms.
  const clearLastRoom = () => {
    WA.controls.restorePlayerControls();
    WA.ui.actionBar.removeButton(GO);
    WA.ui.actionBar.removeButton(TABLE);
    WA.ui.actionBar.removeButton(GUIDE);
    WA.ui.actionBar.removeButton(CARDS);
    if (GAME.clear) GAME.clear();
    WA.ui.actionBar.removeButton(ASK);
    WA.ui.actionBar.removeButton(DESK);
    WA.ui.modal.closeModal();
  };
  WA.onInit()
    .then(() => {
      clearLastRoom();
      WA.event.on(CHANGED).subscribe(() => lookAgain());
      WA.player.onPlayerMove(({ x, y }) => {
        spot = { x, y };
        greetCard();
        greetPaper();
      });
      WA.player.getPosition().then((at) => {
        spot = spot || at;
        greetCard();
        greetPaper();
      });
      try {
        startPapers();
      } catch (error) {
        console.error("Papers: could not start", error);
      }
      let lookedAt = Date.now();
      setInterval(() => {
        if (!hasCards && Date.now() - lookedAt < POLL_MS) return;
        lookedAt = Date.now();
        lookAgain();
      }, STAFF_POLL_MS);
      return lookAgain();
    })
    .catch((error) => console.error("Game: could not start", error));
})();
`;
}
