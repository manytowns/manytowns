/**
 * The "Add your art" screen: pick a picture, cut it out, say how big it is, how it sits
 * and what it is called, then send it. Everything up to the last step happens in the
 * browser (rp-art-cut.ts does the pixel work), so nothing is uploaded until it is sent.
 *
 * A player's art waits for staff; staff art goes straight into the game. The same screen
 * lists a person's own art, everybody's, and for staff the ones to review.
 */
import {
  ART_SIZES,
  cutOut,
  seatOnTiles,
  shrink,
  TOLERANCE,
  type CutNote,
  type Mask,
  type Pixels,
} from "./rp-art-cut.ts";
import {
  byId as $,
  closeOnEscape,
  el,
  fetchScreen,
  roomTokenHeader,
  showScreenMessage,
  wa,
} from "./rp-screen.ts";

export const ART_NAME_MAX = 40;
export const ART_WHO_MAX = 60;
export const ART_REASON_MAX = 160;
/** How many pictures one player may have waiting for staff at a time. */
export const ART_MAX_WAITING = 10;

export const ART_SITS = [
  { id: "stand", label: "Stands on the ground", detail: "People walk round it" },
  { id: "flat", label: "Lies flat", detail: "People walk over it" },
  { id: "wall", label: "Hangs on a wall", detail: "Out of the way" },
  { id: "table", label: "Sits on a table", detail: "Small things" },
] as const;
export type ArtSit = (typeof ART_SITS)[number]["id"];

export interface ArtEntry {
  id: string;
  name: string;
  /** The sender's character, which is who the art is credited to. */
  by: string;
  /** Who made it, when that is somebody else. */
  artist: string | null;
  sit: ArtSit;
  /** The sprite as a data URL. */
  sprite: string;
  state: "waiting" | "approved" | "turned_down";
  reason: string | null;
  mine: boolean;
  hidden: boolean;
  /** Sent to staff only. */
  reviewedBy?: string;
}

export interface ArtResponse {
  staff: boolean;
  /** The name this person's art is credited to. */
  you: string;
  /** Their character's walking sheet, for the previews. */
  figure: string | null;
  art: ArtEntry[];
  /** The picture this request added. */
  added?: string;
}

/** The credit line under a picture's name. */
export const creditLine = (art: Pick<ArtEntry, "by" | "artist">): string =>
  art.artist ? `Added by ${art.by}. Made by ${art.artist}.` : `By ${art.by}`;

/** The words on a picture's tag. */
export function artStatus(art: Pick<ArtEntry, "state" | "mine" | "hidden">): string {
  if (art.state === "waiting") return art.mine ? "Waiting for staff to review" : "Pending review";
  if (art.state === "turned_down") return "Not approved";
  return art.hidden ? "Hidden from the game" : "In the game";
}

const STEPS = ["Picture", "Cut-out", "Size", "Sits", "Name"] as const;
const REASONS = [
  "It does not fit the setting.",
  "The cut-out needs tidying. Try a plainer background.",
  "We need to know who made it.",
];
const CUT_NOTES: Record<CutNote, { text: string; warn?: true }> = {
  removed: { text: "The background is gone. Does the right-hand picture look right?" },
  clear: { text: "This picture already had a clear background." },
  whole: { text: "Keeping the whole picture, right to its edges." },
  fills_frame: { text: "This picture fills its frame, so nothing was removed." },
  busy: {
    text: "This background is busy, so it is hard to cut out by itself. Tap the parts to remove, or start from a picture on a plain background.",
    warn: true,
  },
  nearly_empty: {
    text: "Almost everything was removed. Slide to the left, or keep the whole picture.",
    warn: true,
  },
};
const MESSAGES = {
  loading: ["One moment", "Getting the art."],
  signed_out: ["You are signed out", "Reload the game, sign in and open this again."],
  unavailable: ["That did not load", "The game's server did not answer."],
} as const;
/** The longest side a picture is worked on at, and sent at. */
const WORK_SIDE = 640;
const VIEW = 320;
const MOST_STEPS = 5;

type Page = "add" | "mine" | "all" | "review";

interface Draft {
  source: HTMLCanvasElement;
  picture: Pixels;
  hasClear: boolean;
  taps: number[];
  whole: boolean;
  tolerance: number;
  mask: Mask;
  note: CutNote;
  size: number;
  extra: number;
  edge: boolean;
  sprite: Pixels | null;
  sit: ArtSit;
  name: string;
  artist: string;
  permission: boolean;
  replaces: string | null;
}

function canvas(width: number, height: number, cls = ""): HTMLCanvasElement {
  const made = el("canvas", cls);
  made.width = width;
  made.height = height;
  return made;
}

function toCanvas(pixels: Pixels): HTMLCanvasElement {
  const made = canvas(pixels.width, pixels.height);
  const data = new ImageData(pixels.width, pixels.height);
  data.data.set(pixels.data);
  made.getContext("2d")!.putImageData(data, 0, 0);
  return made;
}

function button(label: string, onClick: () => void, cls = "b"): HTMLButtonElement {
  const made = el("button", cls, label);
  made.type = "button";
  made.addEventListener("click", onClick);
  return made;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("not a picture"));
    image.src = url;
  });
}

function startArt(): void {
  const artBase =
    document.getElementById("add-art")?.dataset.context === "manager"
      ? "/manager/assets/add/prop"
      : "/chat/art";
  let view: ArtResponse = { staff: false, you: "", figure: null, art: [] };
  let page: Page = "mine";
  let step = 0;
  let reached = 0;
  let draft: Draft | null = null;
  let said = "";
  let turning: string | null = null;
  let busy = false;
  let figure: HTMLImageElement | null = null;
  const originals = new Map<string, Promise<string>>();

  const waiting = () => view.art.filter((art) => art.state === "waiting");

  // ---- drawing the previews

  /** Bare ground, or a plank wall with ground under it from `floor` down. */
  function backdrop(g: CanvasRenderingContext2D, floor = 0): void {
    const { width, height } = g.canvas;
    g.imageSmoothingEnabled = false;
    g.fillStyle = "#5d4e3b";
    g.fillRect(0, 0, width, height);
    for (let at = 0; at < (width * height) / 90; at += 1) {
      g.fillStyle = at % 2 ? "#53452f" : "#6a5a45";
      g.fillRect((at * 73) % width, (at * 151) % height, 2, 1);
    }
    if (!floor) return;
    g.fillStyle = "#7a5b3c";
    g.fillRect(0, 0, width, floor);
    g.fillStyle = "#4c3622";
    for (let y = 9; y <= floor; y += 10) g.fillRect(0, y, width, 1);
    g.fillRect(0, floor - 3, width, 3);
  }

  /** The player's own character facing out, feet at (x, y); a plain shape until it loads. */
  function person(g: CanvasRenderingContext2D, x: number, y: number): void {
    if (figure) {
      const [w, h] = [figure.naturalWidth / 3, figure.naturalHeight / 4];
      g.drawImage(figure, w, 0, w, h, Math.round(x - w / 2), y - h, w, h);
      return;
    }
    g.fillStyle = "#1b1712";
    g.beginPath();
    g.arc(x, y - 40, 7, 0, 7);
    g.roundRect(x - 8, y - 32, 16, 32, 5);
    g.fill();
  }

  function table(g: CanvasRenderingContext2D, x: number, y: number): void {
    g.fillStyle = "#3a2716";
    g.fillRect(x - 30, y - 24, 60, 24);
    g.fillStyle = "#5a3f26";
    g.fillRect(x - 32, y - 40, 64, 20);
    g.fillStyle = "#7d5a38";
    g.fillRect(x - 31, y - 39, 62, 15);
  }

  function stamp(
    g: CanvasRenderingContext2D,
    sprite: CanvasImageSource & { width: number; height: number },
    x: number,
    y: number,
    most: readonly [number, number] = [999, 999],
  ): void {
    const scale = Math.min(1, most[0] / sprite.width, most[1] / sprite.height);
    const [w, h] = [Math.round(sprite.width * scale), Math.round(sprite.height * scale)];
    g.drawImage(sprite, Math.round(x - w / 2), Math.round(y - h), w, h);
  }

  function sitPreview(sit: ArtSit, sprite: HTMLCanvasElement): HTMLCanvasElement {
    const made = canvas(150, 110);
    const g = made.getContext("2d")!;
    backdrop(g, sit === "wall" ? 76 : 0);
    if (sit === "stand") {
      person(g, 36, 96);
      stamp(g, sprite, 98, 100, [86, 92]);
    } else if (sit === "flat") {
      stamp(g, sprite, 75, 100, [120, 74]);
      person(g, 75, 84);
    } else if (sit === "wall") {
      stamp(g, sprite, 98, 66, [90, 58]);
      person(g, 36, 104);
    } else {
      person(g, 28, 100);
      table(g, 98, 102);
      stamp(g, sprite, 98, 76, [56, 62]);
    }
    return made;
  }

  function besidePerson(sprite: HTMLCanvasElement): HTMLCanvasElement {
    const made = canvas(224, 176, "game");
    const g = made.getContext("2d")!;
    backdrop(g);
    person(g, 28, 168);
    stamp(g, sprite, 136, 170);
    return made;
  }

  // ---- the draft

  function work(): void {
    if (!draft) return;
    const { mask, note } = cutOut(draft.picture, draft);
    Object.assign(draft, { mask, note, sprite: shrink(draft.picture, mask, draft) });
  }

  async function begin(blob: Blob, from?: ArtEntry): Promise<void> {
    const url = URL.createObjectURL(blob);
    try {
      const image = await loadImage(url);
      const scale = Math.min(1, WORK_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
      const source = canvas(
        Math.max(1, Math.round(image.naturalWidth * scale)),
        Math.max(1, Math.round(image.naturalHeight * scale)),
      );
      const g = source.getContext("2d", { willReadFrequently: true })!;
      g.imageSmoothingQuality = "high";
      g.drawImage(image, 0, 0, source.width, source.height);
      const picture = g.getImageData(0, 0, source.width, source.height);
      draft = {
        source,
        picture,
        hasClear: picture.data.some((value, at) => at % 4 === 3 && value < 255),
        taps: [],
        whole: false,
        tolerance: TOLERANCE.start,
        mask: new Uint8Array(),
        note: "removed",
        size: 1,
        extra: 0,
        edge: true,
        sprite: null,
        sit: from?.sit ?? "stand",
        name: from?.name ?? "",
        artist: from?.artist ?? "",
        permission: false,
        replaces: from?.id ?? null,
      };
      work();
      [page, step, reached, said] = ["add", 1, 1, ""];
      problem("");
      render();
    } catch {
      problem("That file is not a picture this can read. Try a JPG or PNG.");
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function original(id: string): Promise<string> {
    let url = originals.get(id);
    if (!url) {
      url = (async () => {
        const response = await fetch(`${artBase}/picture/${id}`, {
          headers: await roomTokenHeader(),
        });
        if (!response.ok) throw new Error("gone");
        return URL.createObjectURL(await response.blob());
      })();
      originals.set(id, url);
      // Asking again may work, so do not remember a failure.
      url.catch(() => originals.delete(id));
    }
    return url;
  }

  async function fixAndSendAgain(art: ArtEntry): Promise<void> {
    try {
      await begin(await (await fetch(await original(art.id))).blob(), art);
    } catch {
      problem("Your picture did not load. Try again, or start from the file.");
    }
  }

  // ---- talking to the server

  const problem = (text: string) => {
    $("problem").textContent = text;
  };

  async function send(verb: string, payload: unknown): Promise<boolean> {
    if (busy) return false;
    busy = true;
    problem("");
    render();
    let failed = "";
    try {
      const response = await fetch(`${artBase}/${verb}`, {
        method: "POST",
        headers: { ...(await roomTokenHeader()), "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (response.ok) view = (await response.json()) as ArtResponse;
      else {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        failed =
          response.status === 401
            ? "You are signed out. Reload this page and try again."
            : response.status === 413
              ? "That picture is too big to send. Try a smaller one."
              : (body?.message ?? "The game's server did not save that. Try again.");
      }
    } catch {
      failed = "The game's server did not answer. Try again.";
    }
    busy = false;
    problem(failed);
    render();
    return !failed;
  }

  async function submit(): Promise<void> {
    if (!draft?.sprite) return;
    const { name, artist, sit, permission, replaces, source, hasClear } = draft;
    const sent = await send("send", {
      name,
      artist,
      sit,
      permission,
      replaces,
      sprite: toCanvas(seatOnTiles(draft.sprite)).toDataURL("image/png"),
      picture: hasClear ? source.toDataURL("image/png") : source.toDataURL("image/jpeg", 0.88),
    });
    if (!sent) return;
    draft = null;
    [step, reached] = [0, 0];
    if (view.staff) {
      said = `"${name.trim()}" is in the game. Find it under "Added art" in the map editor.`;
      go("mine");
      // The editor is behind this window, and picks the new art up as it closes.
      wa()?.ui?.modal?.closeModal?.();
      return;
    }
    said = `"${name.trim()}" is in the queue. You can place it once staff approve it.`;
    go("mine");
  }

  // ---- the steps

  function pickStep(body: HTMLElement): void {
    const input = el("input");
    input.type = "file";
    input.accept = "image/*";
    input.addEventListener("change", () => {
      if (input.files?.[0]) void begin(input.files[0]);
    });
    const drop = el(
      "label",
      "drop",
      el("b", "", "Drop a picture here"),
      "or tap to choose a file",
      input,
    );
    drop.id = "drop";
    body.append(
      el("h2", "", "Pick a picture"),
      el("p", "dim", "A drawing, painting or photo of one thing. A plain background works best."),
      drop,
    );
    if (!view.staff) {
      body.append(
        el(
          "p",
          "dim",
          "Staff look at every picture before it goes into the game. You will see here when they have.",
        ),
      );
    }
  }

  function cutStep(body: HTMLElement, now: Draft): void {
    const { width, height } = now.picture;
    const scale = Math.min(VIEW / width, VIEW / height);
    const [left, top] = [(VIEW - width * scale) / 2, (VIEW - height * scale) / 2];
    const note = el("p");
    const before = canvas(VIEW, VIEW);
    const after = canvas(VIEW, VIEW, "tap");
    before.getContext("2d")!.drawImage(now.source, left, top, width * scale, height * scale);
    const undo = button("Undo last tap", () => {
      now.taps.pop();
      redraw();
    });
    const whole = button("", () => {
      now.whole = !now.whole;
      if (now.whole) now.taps = [];
      redraw();
    });
    const redraw = () => {
      work();
      const kept = new ImageData(width, height);
      kept.data.set(now.picture.data);
      now.mask.forEach((keep, at) => {
        if (!keep) kept.data[at * 4 + 3] = 0;
      });
      const cut = canvas(width, height);
      cut.getContext("2d")!.putImageData(kept, 0, 0);
      const g = after.getContext("2d")!;
      g.clearRect(0, 0, VIEW, VIEW);
      g.drawImage(cut, left, top, width * scale, height * scale);
      const { text, warn } = CUT_NOTES[now.note];
      note.textContent = text;
      note.className = warn ? "note" : "dim";
      undo.disabled = !now.taps.length;
      whole.textContent = now.whole ? "Remove the background again" : "Keep the whole picture";
      foot();
    };
    after.addEventListener("click", (event) => {
      const box = after.getBoundingClientRect();
      const x = Math.floor((((event.clientX - box.left) * VIEW) / box.width - left) / scale);
      const y = Math.floor((((event.clientY - box.top) * VIEW) / box.height - top) / scale);
      if (x < 0 || y < 0 || x >= width || y >= height || !now.mask[y * width + x]) return;
      now.taps.push(y * width + x);
      redraw();
    });
    const slider = el("input");
    slider.type = "range";
    [slider.min, slider.max] = [String(TOLERANCE.min), String(TOLERANCE.max)];
    slider.value = String(now.tolerance);
    let queued = false;
    slider.addEventListener("input", () => {
      now.tolerance = Number(slider.value);
      now.whole = false;
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        redraw();
      });
    });
    body.append(
      el("h2", "", "Check the cut-out"),
      note,
      el(
        "div",
        "two",
        el("figure", "", before, el("figcaption", "", "Your picture")),
        el("figure", "", after, el("figcaption", "", "Tap anything left over to remove it")),
      ),
      el("label", "field", "How much background to remove", slider),
      el("div", "row", undo, whole),
    );
    redraw();
  }

  function sizeStep(body: HTMLElement, now: Draft): void {
    const choose = (size: number, extra: number) => {
      Object.assign(now, { size, extra });
      work();
      render();
    };
    const cards = ART_SIZES.map(({ label }, size) => {
      const extra = size === now.size ? now.extra : 0;
      const sprite = shrink(now.picture, now.mask, { size, extra, edge: now.edge });
      const card = button(label, () => choose(size, extra), "card");
      if (sprite) card.prepend(besidePerson(toCanvas(sprite)));
      card.setAttribute("aria-pressed", String(size === now.size));
      return card;
    });
    const less = button("A bit smaller", () => choose(now.size, now.extra - 1));
    const more = button("A bit bigger", () => choose(now.size, now.extra + 1));
    less.disabled = now.extra <= -MOST_STEPS;
    more.disabled = now.extra >= MOST_STEPS;
    const edge = el("input");
    edge.type = "checkbox";
    edge.checked = now.edge;
    edge.addEventListener("change", () => {
      now.edge = edge.checked;
      choose(now.size, now.extra);
    });
    body.append(
      el("h2", "", "How big is it?"),
      el("p", "dim", "It is shown next to your character."),
      el("div", "two", ...cards),
      el("div", "row", less, more),
      el("label", "tick", edge, "Add a dark edge, like the game's own art"),
    );
  }

  function sitStep(body: HTMLElement, now: Draft): void {
    const sprite = toCanvas(now.sprite!);
    body.append(
      el("h2", "", "How does it sit?"),
      el("p", "dim", "This decides whether people can walk through it."),
      el(
        "div",
        "two",
        ...ART_SITS.map(({ id, label, detail }) => {
          const card = button(
            label,
            () => {
              now.sit = id;
              render();
            },
            "card",
          );
          card.prepend(sitPreview(id, sprite));
          card.append(el("small", "", detail));
          card.setAttribute("aria-pressed", String(id === now.sit));
          return card;
        }),
      ),
    );
  }

  function nameStep(body: HTMLElement, now: Draft): void {
    const text = (key: "name" | "artist", label: string, most: number, hint: string) => {
      const input = el("input");
      input.type = "text";
      input.id = key;
      input.maxLength = most;
      input.placeholder = hint;
      input.value = now[key];
      input.addEventListener("input", () => {
        now[key] = input.value;
        foot();
      });
      return el("label", "field", label, input);
    };
    const permission = el("input");
    permission.type = "checkbox";
    permission.id = "permission";
    permission.checked = now.permission;
    permission.addEventListener("change", () => {
      now.permission = permission.checked;
      foot();
    });
    body.append(
      el("h2", "", "Name it"),
      text("name", "What is it?", ART_NAME_MAX, "Old jukebox"),
      el("p", "dim", `It will be credited to ${view.you}, where everyone can see it.`),
      text("artist", "Did someone else make it? (optional)", ART_WHO_MAX, "The artist's name"),
      el("label", "tick", permission, "I made it, or I have permission to use it"),
    );
  }

  // ---- the lists

  function artCard(art: ArtEntry): HTMLElement {
    const image = el("img");
    image.src = art.sprite;
    image.alt = "";
    const words = el("div", "", el("b", "", art.name), el("small", "", creditLine(art)));
    words.append(el("span", `tag ${art.state}`, artStatus(art)));
    if (art.reason) words.append(el("p", "", `Staff said: ${art.reason}`));
    if (art.reviewedBy && art.state === "approved") {
      words.append(el("small", "", `Approved by ${art.reviewedBy}`));
    }
    const actions = el("div", "row");
    if (art.mine && art.state === "turned_down") {
      actions.append(button("Fix and send again", () => void fixAndSendAgain(art)));
    }
    if (art.mine && art.state !== "approved") {
      const label = art.state === "waiting" ? "Take it back" : "Remove";
      actions.append(button(label, () => void send("remove", { id: art.id })));
    }
    if (view.staff && art.state === "approved") {
      const label = art.hidden ? "Show again" : "Hide from the game";
      actions.append(button(label, () => void send("hide", { id: art.id, hidden: !art.hidden })));
    }
    if (actions.childElementCount) words.append(actions);
    return el("div", art.hidden || art.state !== "approved" ? "art off" : "art", image, words);
  }

  function listPage(body: HTMLElement): void {
    if (said) body.append(el("p", "note", said));
    const list = page === "mine" ? view.art.filter((art) => art.mine) : view.art;
    if (page === "all" && list.length) {
      body.append(
        el("p", "dim", "Pictures marked as pending can't be placed until staff approve them."),
      );
    }
    if (list.length) body.append(...list.map(artCard));
    else {
      body.append(
        el(
          "p",
          "dim",
          page === "mine"
            ? "You have not added any art yet. Any drawing or photo of one thing will do."
            : "Nobody has added any art yet.",
        ),
        button("Add a picture", () => go("add"), "b main"),
      );
    }
  }

  function reviewCard(art: ArtEntry): HTMLElement {
    const picture = el("img");
    picture.alt = "What they sent";
    const caption = el("figcaption", "", "What they sent");
    original(art.id).then(
      (url) => {
        picture.src = url;
      },
      () => {
        caption.textContent = "Their picture did not load";
      },
    );
    const game = canvas(176, 176, "game");
    backdrop(game.getContext("2d")!);
    void loadImage(art.sprite).then((sprite) => {
      const g = game.getContext("2d")!;
      person(g, 28, 168);
      stamp(g, sprite, 112, 170, [120, 160]);
    });
    const card = el(
      "div",
      "sent",
      el(
        "div",
        "",
        el("b", "", art.name),
        el("small", "", creditLine(art)),
        el("small", "", `${ART_SITS.find((sit) => sit.id === art.sit)!.label}.`),
      ),
      el(
        "div",
        "two",
        el("figure", "", picture, caption),
        el("figure", "", game, el("figcaption", "", "In the game")),
      ),
    );
    if (turning !== art.id) {
      card.append(
        el(
          "div",
          "row",
          button("Approve", () => void send("review", { id: art.id, approve: true }), "b main"),
          button("Turn down", () => {
            turning = art.id;
            render();
          }),
        ),
      );
      return card;
    }
    const turnDown = async (reason: string) => {
      if (await send("review", { id: art.id, approve: false, reason })) turning = null;
      render();
    };
    const own = el("input");
    own.type = "text";
    own.id = "reason";
    own.maxLength = ART_REASON_MAX;
    card.append(
      el("p", "", "Tell them why:"),
      el("div", "row", ...REASONS.map((reason) => button(reason, () => void turnDown(reason)))),
      el("label", "field", "Or in your own words", own),
      el(
        "div",
        "row",
        button("Send this reason", () => {
          if (own.value.trim()) void turnDown(own.value);
          else own.focus();
        }),
        button("Cancel", () => {
          turning = null;
          render();
        }),
      ),
    );
    return card;
  }

  function reviewPage(body: HTMLElement): void {
    const queue = waiting();
    body.append(
      el(
        "p",
        "dim",
        queue.length
          ? "Nobody can place these until you approve them."
          : "Nothing is waiting. New pictures from players show up here.",
      ),
      ...queue.map(reviewCard),
    );
  }

  // ---- the frame round them

  function foot(): void {
    const bar = $("foot");
    bar.hidden = page !== "add" || step === 0;
    if (bar.hidden || !draft) return;
    const last = step === STEPS.length - 1;
    const next = button(
      last
        ? busy
          ? "Sending"
          : view.staff
            ? "Add it to the game"
            : "Send to staff for review"
        : step === 1
          ? "Looks right"
          : "Next",
      () => {
        if (last) return void submit();
        step += 1;
        reached = Math.max(reached, step);
        render();
      },
      "b main",
    );
    next.disabled = busy || !draft.sprite || (last && !(draft.name.trim() && draft.permission));
    bar.replaceChildren(
      button("Back", () => {
        step -= 1;
        render();
      }),
      next,
    );
  }

  function frame(): void {
    const pages: [Page, string][] = [
      ["add", "Add a picture"],
      ["mine", "Your art"],
      ["all", "Everyone's"],
    ];
    if (view.staff) {
      const count = waiting().length;
      pages.push(["review", count ? `To review (${count})` : "To review"]);
    }
    $("tabs").replaceChildren(
      ...pages.map(([id, label]) => {
        const tab = button(label, () => go(id), "");
        if (id === page) tab.setAttribute("aria-current", "page");
        return tab;
      }),
    );
    $("steps").hidden = page !== "add";
    $("steps").replaceChildren(
      ...STEPS.map((label, index) => {
        const tab = button(
          label,
          () => {
            step = index;
            render();
          },
          "",
        );
        tab.disabled = index > reached || (index > 1 && !draft?.sprite);
        if (index === step) tab.setAttribute("aria-current", "step");
        return el("li", "", tab);
      }),
    );
  }

  function render(): void {
    const body = $("body");
    body.replaceChildren();
    frame();
    if (page === "review") reviewPage(body);
    else if (page !== "add") listPage(body);
    else if (!draft || step === 0) pickStep(body);
    else [cutStep, sizeStep, sitStep, nameStep][step - 1]!(body, draft);
    foot();
  }

  function go(to: Page): void {
    page = to;
    turning = null;
    if (to !== "mine") said = "";
    problem("");
    render();
    $("body").scrollTop = 0;
  }

  async function load(): Promise<void> {
    showScreenMessage(MESSAGES.loading);
    const read = await fetchScreen<ArtResponse>(`${artBase}.json`);
    if (read.state !== "ok") {
      const retry = read.state === "unavailable" ? () => void load() : undefined;
      showScreenMessage(MESSAGES[read.state], retry);
      return;
    }
    view = read.body;
    document.body.dataset.state = "ok";
    if (view.figure) {
      loadImage(view.figure).then(
        (image) => {
          figure = image;
          if (page === "review" || (page === "add" && step > 1 && step < 4)) render();
        },
        () => undefined,
      );
    }
    const mine = view.art.some((art) => art.mine);
    go(view.staff && waiting().length ? "review" : mine ? "mine" : "add");
  }

  for (const kind of ["dragenter", "dragover"]) {
    addEventListener(kind, (event) => {
      event.preventDefault();
      document.getElementById("drop")?.classList.add("on");
    });
  }
  addEventListener("dragleave", () => document.getElementById("drop")?.classList.remove("on"));
  addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file) void begin(file);
  });
  closeOnEscape();
  void load();
}

if (typeof document !== "undefined" && document.getElementById("add-art")) startArt();
