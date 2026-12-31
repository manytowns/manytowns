/**
 * What the in-game modal screens (inventory, game night, rules, runner's kit) share in
 * the browser.
 *
 * Importable without a DOM, because the screens' pure helpers are also used by
 * the api and the tests.
 */

type WaLike = any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare global {
  interface Window {
    WA?: WaLike;
    __rpStub?: WaLike;
  }
}

export const wa = (): WaLike | undefined =>
  typeof window === "undefined" ? undefined : (window.WA ?? window.__rpStub);

export const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Build an element. Text goes in as text nodes, never as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children);
  return node;
}

/** Fill the page with one message, with a button when trying again could help. */
export function showScreenMessage(
  [title, body]: readonly [title: string, body: string],
  retry?: () => void,
): void {
  document.body.dataset.state = "message";
  byId("message").replaceChildren(el("h2", "", title), el("p", "", body));
  if (!retry) return;
  const button = el("button", "", "Try again");
  button.type = "button";
  button.addEventListener("click", retry);
  byId("message").append(button);
}

/** Escape closes the modal; the game itself does that only while it has focus. */
export function closeOnEscape(): void {
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") wa()?.ui?.modal?.closeModal?.();
  });
}

/** Read a screen's JSON as the player in this room, or PUT `body` to the same path. */
export async function fetchScreen<T>(
  path: string,
  body?: unknown,
): Promise<{ state: "signed_out" | "unavailable" } | { state: "ok"; body: T }> {
  try {
    const response = await fetch(path, {
      credentials: "include",
      headers: {
        ...(await roomTokenHeader()),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      // Keepalive lets a save finish when the player closes the screen right after a change.
      ...(body === undefined ? {} : { method: "PUT", body: JSON.stringify(body), keepalive: true }),
    });
    if (response.status === 401 || response.status === 403) return { state: "signed_out" };
    if (response.ok) return { state: "ok", body: (await response.json()) as T };
  } catch {
    // Offline, or not JSON: the same to the player as the server being down.
  }
  return { state: "unavailable" };
}

type Asked<T> = { ok: true; body: T } | { ok: false; message: string; uncertain?: boolean };

export interface ScreenRequestOptions {
  /** Bounds the whole request, including room-token readiness and reading its answer. */
  timeoutMs?: number;
  /** For mutations whose reply can be lost after the server has acted. */
  reportUncertain?: boolean;
}

async function ask<T>(
  path: string,
  init: RequestInit,
  options: ScreenRequestOptions = {},
): Promise<Asked<T>> {
  const failed = (uncertain: boolean): Asked<T> => ({
    ok: false,
    message: "That didn't go through. Try again in a minute.",
    ...(uncertain && options.reportUncertain ? { uncertain: true } : {}),
  });
  const controller = options.timeoutMs === undefined ? undefined : new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timed =
    controller &&
    new Promise<Asked<T>>((resolve) => {
      timer = setTimeout(
        () => {
          controller.abort();
          resolve(failed(true));
        },
        Math.max(1, options.timeoutMs!),
      );
    });
  const work = async (): Promise<Asked<T>> => {
    try {
      const response = await fetch(path, {
        ...init,
        ...(controller && { signal: controller.signal }),
        credentials: "include",
        headers: { ...(await roomTokenHeader()), ...init.headers },
      });
      const answer = (await response.json()) as T & { message?: string };
      if (response.ok) return { ok: true, body: answer };
      if (answer.message && response.status < 500) return { ok: false, message: answer.message };
      if (response.status === 401) {
        return { ok: false, message: "You're signed out. Reload the game to sign in again." };
      }
      return failed(response.status >= 500);
    } catch {
      // A missing reply cannot tell a mutation's caller whether the server acted.
      return failed(true);
    }
  };
  try {
    return await (timed ? Promise.race([work(), timed]) : work());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST a change. A refusal comes back with the line to show, whatever went wrong.
 * `keepalive` lets a small one finish while the page goes away.
 */
export const postScreen = <T>(
  path: string,
  body: unknown,
  keepalive = false,
  options?: ScreenRequestOptions,
): Promise<Asked<T>> =>
  ask(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive,
    },
    options,
  );

/** Read something that may be refused, with the line to show then. */
export const askScreen = <T>(path: string, options?: ScreenRequestOptions): Promise<Asked<T>> =>
  ask(path, {}, options);

/** Leave the game for another page. */
export function goToPage(url: string): void {
  void wa()?.nav?.goToPage?.(url);
}

/** Walk to another room and put this screen away. */
export function goToRoom(url: string): void {
  void wa()?.nav?.goToRoom?.(url);
  wa()?.ui?.modal?.closeModal?.();
}

/**
 * Redraw without losing what somebody is in the middle of: folds they opened, the
 * boxes they typed in, and where the keyboard was. Goes by element id.
 */
export function redraw(draw: () => void): void {
  const folds = new Map<string, boolean>();
  const typed = new Map<string, string | boolean>();
  for (const fold of document.querySelectorAll<HTMLDetailsElement>("details[id]")) {
    folds.set(fold.id, fold.open);
  }
  type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  for (const field of document.querySelectorAll<Field>("input[id],textarea[id],select[id]")) {
    if (field instanceof HTMLInputElement && field.type === "checkbox") {
      if (field.checked !== field.defaultChecked) typed.set(field.id, field.checked);
    } else if (field instanceof HTMLSelectElement) {
      if (field.value !== field.dataset.was) typed.set(field.id, field.value);
    } else if (field.value !== field.defaultValue) {
      typed.set(field.id, field.value);
    }
  }
  const active = document.activeElement;
  const focused = active?.id;
  const isText = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
  const caret = isText ? active.selectionStart : null;
  draw();
  for (const [id, open] of folds) {
    const fold = document.getElementById(id);
    if (fold instanceof HTMLDetailsElement) fold.open = open;
  }
  for (const [id, value] of typed) {
    const field = document.getElementById(id) as Field | null;
    if (!field) continue;
    if (typeof value === "boolean") (field as HTMLInputElement).checked = value;
    else if (field instanceof HTMLSelectElement) {
      // What was picked may not be on offer any more.
      if ([...field.options].some((option) => option.value === value)) field.value = value;
    } else field.value = value;
  }
  const again = focused ? document.getElementById(focused) : null;
  again?.focus({ preventScroll: true });
  // Date and time boxes have no caret to put back.
  if (caret !== null) (again as HTMLInputElement | null)?.setSelectionRange(caret, caret);
}

export async function roomTokenHeader(): Promise<Record<string, string>> {
  try {
    await wa()?.onInit?.();
    const token = wa()?.player?.userRoomToken;
    return token ? { "X-Room-Token": token } : {};
  } catch {
    // Without a room token the api answers 401 and the player sees why.
    return {};
  }
}

/** A list of people, and a button for what to do with the one picked. */
export function somebody(label: string, people: string[], act: (name: string) => void) {
  const list = el("select");
  list.setAttribute("aria-label", label);
  list.append(...people.map((name) => el("option", "", name)));
  const form = el("form", "row", list, el("button", "", label));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    act(list.value);
  });
  return form;
}
