/**
 * The part of a room's script that has to do with papers: those that lie about, putting one
 * down, handing one over, and the Post Office. It stands inside emitHostedGameScript, which
 * asks the server what there is and shares its helpers with it: CHAT_URL, openLeft, lookAgain,
 * spot, NEAR.
 */
import type { RoomScreen } from "../src/game-rooms.ts";
import { POST_OFFICES } from "../src/plan/zones.ts";

/** @param bag the screen papers are kept in, when the game has one. */
export const papersScript = (bag: RoomScreen | undefined): string => `
  // Papers (packages/api/src/papers.ts). The page in the bag asks for one to be put down by
  // this name (packages/api/src/chat/rp-papers.ts).
  const PAPER_ASKED = "manytownsPaper";
  /** RP_EVENT of packages/api/src/chat/rp-events.ts. */
  const ROLEPLAY = "dystopia:rp:msg:v1";
  const BAG = ${JSON.stringify(bag ?? null)};
  const DESK = "manytowns-mail";
  const POST_OFFICES = ${JSON.stringify(POST_OFFICES)};
  /** Papers this close together are one pile. */
  const PILE = 24;
  const PAPER_NOTE_MS = 6000;
  let ground = [];
  let laid = new Map();
  let nearPaper = "";
  let paperPrompt;
  let handsKey = "";
  let handsPrompt;
  let paperNote;
  let bagTip = BAG ? BAG.title : "";
  let deskTip;
  const notePaper = (message) => {
    if (paperNote) paperNote.remove();
    const note = (paperNote = WA.ui.displayActionMessage({ message, isNote: true, callback: () => {} }));
    setTimeout(() => note.remove(), PAPER_NOTE_MS);
  };
  const askPapers = async (path, body) => {
    const response = await fetch(CHAT_URL + "/papers" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "x-room-token": WA.player.userRoomToken,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error("papers: " + response.status), { said: answer.message });
    }
    return answer;
  };
  /** What people nearby see of it is said as this player, and everybody looks again. */
  const handlePaper = async (what) => {
    try {
      const done = await askPapers("/act", what);
      if (done.say) {
        const { x, y } = await WA.player.getPosition();
        await WA.event.broadcast(ROLEPLAY, { v: 1, ...done.say, x, y, ts: Date.now() });
      }
      await WA.event.broadcast(CHANGED, null);
      return done;
    } catch (error) {
      console.error("Papers: could not", what.do, error);
      notePaper(error.said || "That didn't go through. Try again.");
      return null;
    } finally {
      lookAgain();
    }
  };
  const greetPaper = () => {
    const from = (one) => Math.hypot(one.x - spot.x, one.y - spot.y);
    const first = spot
      ? ground.filter((one) => from(one) < NEAR).sort((a, b) => from(a) - from(b))[0]
      : undefined;
    const pile = first
      ? ground.filter((one) => Math.hypot(one.x - first.x, one.y - first.y) < PILE)
      : [];
    const key = pile.map(({ id }) => id).join();
    if (key === nearPaper) return;
    nearPaper = key;
    if (paperPrompt) paperPrompt.remove();
    paperPrompt = undefined;
    if (!first) return;
    const what = pile.length > 1
      ? "some papers here"
      : first.what.replace(/^an? /, "the ") + " here";
    const greet = () => {
      paperPrompt = WA.ui.displayActionMessage({
        message: "Press SPACE or touch here to look at " + what,
        at: { x: first.x, y: first.y },
        callback: () => {
          openLeft("Papers", pile.length > 1 ? "/papers#pile=" + key : "/papers#found=" + key);
          if (nearPaper === key) greet();
        },
      });
    };
    greet();
  };
  const showGround = (list) => {
    const wanted = new Map(list.map((one) => [one.id, JSON.stringify(one)]));
    for (const id of laid.keys()) if (!wanted.has(id)) WA.room.mark.lift(id);
    for (const { id, x, y, isShut } of list) {
      if (laid.get(id) !== wanted.get(id)) {
        WA.room.mark.put({ id, x, y, look: isShut ? "letter" : "note" });
      }
    }
    laid = wanted;
    ground = list;
    greetPaper();
  };
  /** Somebody holds a paper out to them, or they hold one out themselves. */
  const showHands = ({ offer, holding }) => {
    const key = JSON.stringify([offer && offer.id, offer && offer.isToRead, holding]);
    if (key === handsKey) return;
    handsKey = key;
    if (handsPrompt) handsPrompt.remove();
    handsPrompt = undefined;
    const touch = "Press SPACE or touch here to ";
    if (offer) {
      handsPrompt = WA.ui.displayActionMessage({
        message: offer.from + (offer.isToRead ? " shows people here " : " holds out ") + offer.what + ". " +
          touch + (offer.isToRead ? "read it" : "take it"),
        callback: async () => {
          if (offer.isToRead) return openLeft("Papers", "/papers#found=" + offer.id);
          const done = await handlePaper({ do: "accept", paper: offer.id });
          if (done) openLeft("Papers", "/papers#read=" + offer.id);
        },
      });
    } else if (holding) {
      handsPrompt = WA.ui.displayActionMessage({
        message: (holding.isToRead ? "People here can read your paper. " : "You're holding out a paper. ") +
          touch + "put it away",
        callback: () => handlePaper({ do: "unoffer" }),
      });
    }
  };
  /** A dot for what they haven't read, in the bag or at the Post Office. */
  const showBag = ({ unread, waiting }) => {
    if (!BAG) return;
    const tip = BAG.title + (unread
      ? ". You have a paper you haven't read"
      : waiting ? ". Mail is waiting for you at the Post Office" : "");
    if (tip === bagTip) return;
    bagTip = tip;
    const isNews = unread + waiting > 0;
    WA.ui.actionBar.addButton({
      id: "manytowns-" + BAG.path,
      imageSrc: CHAT_URL + "/" + BAG.path + "/" + (isNews ? BAG.icon.replace(/\\.(?=[^.]*$)/, "-dot.") : BAG.icon),
      toolTip: tip,
      callback: () => {
        WA.ui.modal.openModal({
          title: BAG.title,
          src: CHAT_URL + "/" + (isNews ? "papers" : BAG.path),
          position: "center",
          allow: null,
          allowApi: true,
        });
      },
    });
  };
  /** Only Guides are told how many letters to NPCs there are. */
  const showDesk = (letters) => {
    const tip = letters === undefined
      ? undefined
      : "Handouts and mail" + (letters ? " (" + letters + " to NPCs)" : "");
    if (tip === deskTip) return;
    deskTip = tip;
    if (tip === undefined) return WA.ui.actionBar.removeButton(DESK);
    WA.ui.actionBar.addButton({
      id: DESK,
      imageSrc: CHAT_URL + (letters ? "/papers/mail-dot.png" : "/papers/mail.png"),
      toolTip: tip,
      callback: () => openLeft("Handouts and mail", "/papers/desk"),
    });
  };
  const showPapers = (papers) => {
    if (!papers) return;
    showGround(papers.ground);
    showHands(papers);
    showBag(papers);
    showDesk(papers.toNpcs);
  };
  /** They pick the spot themselves: a table, a doorstep, the ground. */
  const putPaper = async ({ put, isShut }) => {
    if (!WA.room.mark.choose) return notePaper("You can't put papers down here.");
    const at = await WA.room.mark.choose({ look: isShut ? "letter" : "note" });
    if (at) await handlePaper({ do: "put", paper: put, x: at.x, y: at.y });
  };
  const startPapers = () => {
    WA.player.state.onVariableChange(PAPER_ASKED).subscribe((asked) => {
      if (asked && asked.put) putPaper(asked).catch((error) => console.error("Papers:", error));
      else lookAgain();
    });
    WA.ui.onRemotePlayerClicked.subscribe(async (player) => {
      try {
        if (!player.addChoices) return;
        const { papers } = await askPapers(".json?where=bag");
        if (papers.length === 0) return;
        const names = papers.map(({ outside }) => outside);
        player.addChoices("Give a paper", "Give " + player.name, names, (at) =>
          handlePaper({ do: "offer", paper: papers[at].id, to: player.name, uuid: player.userUuid }),
        );
      } catch (error) {
        console.error("Papers: could not look", error);
      }
    });
    for (const name of POST_OFFICES) {
      let counter;
      const greet = () => {
        counter = WA.ui.displayActionMessage({
          message: "Press SPACE or touch here to use the Post Office",
          area: name,
          callback: () => {
            openLeft("Post Office", "/papers#post");
            greet();
          },
        });
      };
      for (const areas of [WA.room.area, WA.mapEditor.area]) {
        areas.onEnter(name).subscribe(() => {
          if (!counter) greet();
        });
        areas.onLeave(name).subscribe((event) => {
          if ((event && event.reason === "initial") || !counter) return;
          counter.remove();
          counter = undefined;
        });
      }
    }
  };
`;
