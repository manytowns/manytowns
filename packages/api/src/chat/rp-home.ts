/** The panel of one home or shop (browser): for its owner, and for staff. */
import {
  byId as $,
  closeOnEscape,
  el,
  postScreen,
  redraw,
  roomTokenHeader,
  showScreenMessage,
  wa,
  somebody,
} from "./rp-screen.ts";

export interface HomePanel {
  id: string;
  area: string;
  kind: "home" | "shop" | "market";
  isTaken: boolean;
  isMine: boolean;
  isFree: boolean;
  name: string | null;
  door: string | null;
  sign: { isOpen: boolean; offers: string } | null;
  letsIn: "anyone" | "keys" | "owner";
  isStaff: boolean;
  /** Only for staff. */
  owner: { character: string; player: string } | null;
  /** Only for staff: the name it started with. */
  plainName: string | null;
  /** Only for the owner of a place with a door. */
  keys: { door: string; holders: string[] } | null;
  /** Who else is in the room, as they are seen there. */
  here: string[];
  most: { name: number; offers: number };
}

const CALLED = { home: "home", shop: "shop", market: "stall" } as const;
/** Heard by the game, which shows the new name and door to everybody in the room. */
const CHANGED = "manytowns-homes";

const WHO = [
  ["anyone", "Anybody", "The door opens for everybody."],
  ["keys", "People with a key", "Everybody else has to knock."],
  ["owner", "Only you", "Everybody has to knock, also people with a key."],
] as const;

const TEXT_FIELDS = ["name", "offers"] as const;
type TextField = (typeof TEXT_FIELDS)[number];
type TextChanges = Partial<Record<TextField, string>>;

function start(): void {
  const query = `?place=${encodeURIComponent(new URLSearchParams(location.search).get("place") ?? "")}`;
  const say = $("say");
  let place: HomePanel;
  let refreshFields: Array<() => void> = [];
  const pendingText: Partial<Record<TextField, number>> = {};
  let pendingDrafts: TextChanges = {};
  const fieldId = (name: keyof TextChanges) => `home-${place.id}-${name}`;

  const tell = () => void wa()?.event?.broadcast?.(CHANGED, {});

  async function send(path: string, body: object, text: TextChanges = {}): Promise<boolean> {
    for (const name of TEXT_FIELDS) {
      if (text[name] !== undefined) pendingText[name] = (pendingText[name] ?? 0) + 1;
    }
    const answer = await postScreen<Partial<HomePanel> & { ended?: true }>(path, body);
    for (const name of TEXT_FIELDS) {
      if (text[name] !== undefined) pendingText[name]! -= 1;
    }
    say.textContent = answer.ok ? "" : answer.message;
    if (!answer.ok) return false;
    for (const name of TEXT_FIELDS) {
      const sent = text[name];
      const input = document.getElementById(fieldId(name)) as HTMLInputElement | null;
      if (sent !== undefined && input) {
        // Later typing is still a draft, even if it returns to the old saved value.
        input.defaultValue = input.value.trim() === sent ? input.value : sent;
      }
    }
    tell();
    if (answer.body.ended && !place.isStaff) {
      wa()?.ui?.modal?.closeModal?.();
      return true;
    }
    if (answer.body.id) {
      place = answer.body as HomePanel;
      draw();
    } else await load();
    return true;
  }
  const save = (changes: TextChanges & { isOpen?: boolean; letsIn?: HomePanel["letsIn"] }) =>
    send(`/chat/home/save${query}`, changes, changes);

  const button = (label: string, act: () => void) => {
    const node = el("button", "", label);
    node.type = "button";
    node.addEventListener("click", act);
    return node;
  };

  /** Choices share one box, with the picked one filled. */
  function pick(label: string, choices: [name: string, isPicked: boolean, act: () => void][]) {
    const group = el("div", "pick");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    for (const [name, isPicked, act] of choices) {
      const node = button(name, () => !isPicked && act());
      node.setAttribute("aria-pressed", String(isPicked));
      group.append(node);
    }
    return group;
  }

  /** One line of text, whose button shows once there is something to save. */
  function field(
    name: keyof TextChanges,
    label: string,
    was: string,
    most: number,
    hint: string,
    keep: (v: string) => void,
  ) {
    const input = el("input");
    input.id = fieldId(name);
    input.value = pendingDrafts[name] ?? was;
    input.defaultValue = was;
    input.maxLength = most;
    input.placeholder = hint;
    input.setAttribute("aria-label", label);
    const done = el("button", "", "Save");
    const refresh = () => (done.hidden = input.value.trim() === was);
    refreshFields.push(refresh);
    refresh();
    input.addEventListener("input", refresh);
    const form = el("form", "row", input, done);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (input.value.trim() !== was) keep(input.value.trim());
    });
    return form;
  }

  function keys({ door, holders }: { door: string; holders: string[] }): HTMLElement {
    const held = holders.map((name) => {
      const back = button("Take back", () => void send("/chat/doors/take", { door, name }));
      back.setAttribute("aria-label", `Take back ${name}'s key`);
      return el("li", "", el("span", "", name), back);
    });
    const without = place.here.filter((name) => !holders.includes(name));
    return el(
      "section",
      "",
      el("h2", "", "Keys"),
      ...(held.length ? [el("ul", "", ...held)] : []),
      without.length
        ? somebody(
            "Give a key",
            without,
            (target) => void send("/chat/doors/give", { door, target }),
          )
        : el("p", "dim", "To give somebody a key, press them wherever you meet."),
    );
  }

  /** Something that can't be taken back asks once more first. */
  function sure(label: string, question: string, act: (reason: string) => void, why = false) {
    const box = el("section", "end");
    const ask = button(label, () => {
      const reason = el("input");
      reason.maxLength = 500;
      reason.placeholder = "Why? Only staff see it";
      reason.setAttribute("aria-label", "Why");
      box.replaceChildren(
        el("p", "", question),
        ...(why ? [el("div", "row", reason)] : []),
        el(
          "div",
          "row",
          button(label, () => act(reason.value.trim())),
          button("Keep it", draw),
        ),
      );
      (why ? reason : box.querySelector("button"))?.focus();
    });
    box.append(ask);
    return box;
  }

  function mine(): HTMLElement[] {
    const { name, sign, letsIn, most } = place;
    const called = CALLED[place.kind];
    const end = `/chat/home/end${query}`;
    return [
      el(
        "section",
        "",
        el("h2", "", "Name on the door"),
        field(
          "name",
          "Name",
          name ?? "",
          most.name,
          "A name",
          (value) => void save({ name: value }),
        ),
      ),
      ...(sign
        ? [
            el(
              "section",
              "",
              el("h2", "", "Sign"),
              pick("Sign", [
                ["Open", sign.isOpen, () => void save({ isOpen: true })],
                ["Closed", !sign.isOpen, () => void save({ isOpen: false })],
              ]),
              field(
                "offers",
                "What you offer",
                sign.offers,
                most.offers,
                "What you offer",
                (offers) => void save({ offers }),
              ),
            ),
          ]
        : []),
      ...(place.keys
        ? [
            el(
              "section",
              "",
              el("h2", "", "Who comes in"),
              pick(
                "Who comes in",
                WHO.map(([id, label]) => [label, id === letsIn, () => void save({ letsIn: id })]),
              ),
              el("p", "dim", WHO.find(([id]) => id === letsIn)![2]),
            ),
            ...(letsIn === "keys" || place.keys.holders.length ? [keys(place.keys)] : []),
          ]
        : []),
      sure(
        `Give up this ${called}`,
        `Somebody else can take it then. What you put inside stays there.`,
        () => void send(end, {}),
      ),
    ];
  }

  function staff(): HTMLElement {
    const box = el("section", "staff", el("h2", "", "Staff"));
    const called = CALLED[place.kind];
    if (!place.isTaken) {
      box.append(
        el("p", "", `Nobody has this ${called}.`),
        place.here.length
          ? somebody(
              "Hand it to them",
              place.here,
              (to) => void send(`/chat/home/hand${query}`, { to }),
            )
          : el("p", "dim", "You can hand it to somebody who is here with you."),
      );
      return box;
    }
    const { owner } = place;
    if (owner) box.append(el("p", "", `It is ${owner.character}'s, played by ${owner.player}.`));
    if (place.isMine) return box;
    if (place.sign?.offers) box.append(el("p", "", `On its sign: "${place.sign.offers}"`));
    box.append(
      ...(place.plainName && (place.name !== place.plainName || place.sign?.offers)
        ? [
            sure(
              place.sign ? "Reset its name and sign" : "Reset its name",
              `It goes back to "${place.plainName}"${place.sign ? ", with nothing on offer" : ""}.`,
              () => void send(`/chat/home/clear${query}`, {}),
            ),
          ]
        : []),
      ...(owner
        ? [
            sure(
              `Take this ${called} back`,
              `${owner.character} loses it, and somebody else can have it. What is inside stays there.`,
              (reason) => void send(`/chat/home/end${query}`, { reason }),
              true,
            ),
          ]
        : []),
    );
    return box;
  }

  function draw(): void {
    pendingDrafts = {};
    for (const name of TEXT_FIELDS) {
      const input = document.getElementById(fieldId(name)) as HTMLInputElement | null;
      if (pendingText[name] && input) pendingDrafts[name] = input.value;
    }
    redraw(() => {
      refreshFields = [];
      $("title").textContent = place.name ?? `Empty ${CALLED[place.kind]}`;
      $("place").replaceChildren(
        ...(place.isMine ? mine() : []),
        ...(place.isStaff ? [staff()] : []),
      );
      document.body.dataset.state = "ok";
    });
    pendingDrafts = {};
    // Restoring a draft does not fire an input event.
    for (const refresh of refreshFields) refresh();
  }

  async function load(): Promise<void> {
    try {
      const response = await fetch(`/chat/home.json${query}`, { headers: await roomTokenHeader() });
      const answer = (await response.json()) as HomePanel & { message?: string };
      if (response.ok) {
        place = answer;
        draw();
        return;
      }
      showScreenMessage(["Not yours", answer.message ?? "Close this and look again."]);
    } catch {
      showScreenMessage(["No answer", "The game can't be reached just now."], () => void load());
    }
  }
  void load();
}

if (typeof document !== "undefined" && document.getElementById("home")) {
  start();
  closeOnEscape();
}
