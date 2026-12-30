/**
 * Pictures on a handout: the pages on the sheet, each close up when pressed, and the box a Guide
 * picks them in. A PDF is drawn as pictures here, so no server and no reader ever opens the file.
 */
import { button, dim, row } from "./rp-paper-look.ts";
import { PICTURE_SIDE, PICTURES_MAX, type PaperPicture } from "./rp-paper-types.ts";
import { el, roomTokenHeader } from "./rp-screen.ts";

/** By paper and page. A page never changes under a reader: the sheet asks again when it is drawn. */
async function load(paper: string, page: number, asData = false): Promise<string | null> {
  try {
    const answer = await fetch(`/chat/papers/page?paper=${paper}&page=${page}`, {
      credentials: "include",
      headers: await roomTokenHeader(),
    });
    if (!answer.ok) return null;
    const blob = await answer.blob();
    if (!asData) return URL.createObjectURL(blob);
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** The game gives this page the whole window meanwhile. */
const large = (isLarge: boolean) =>
  window.parent.postMessage({ type: "manytowns-large", isLarge }, "*");

/** All pages, large, from the one that was pressed. Fingers can't zoom inside the game. */
function closeUp(urls: (string | null)[], from: number, names: string[]): void {
  const pages = urls.map((url, at) => {
    const page = el("img");
    page.alt = names[at]!;
    if (url) page.src = url;
    return page;
  });
  const box = el("dialog", "closeup", el("div", "pages", ...pages));
  box.ariaLabel = "Close up";
  const close = button("Close", () => box.close(), "go");
  box.prepend(close);
  // Escape closes this and not the whole paper with it.
  box.addEventListener("keydown", (event) => event.key === "Escape" && event.stopPropagation());
  box.addEventListener("close", () => {
    box.remove();
    large(false);
  });
  document.body.append(box);
  box.showModal();
  large(true);
  // Again once the page is as large as it gets.
  const start = () => pages[from]?.scrollIntoView();
  start();
  addEventListener("resize", start, { once: true });
}

export function pagesOf(paper: {
  id: string;
  outside: string;
  pictures: PaperPicture[];
}): HTMLElement {
  const { id, outside, pictures } = paper;
  const many = pictures.length > 1;
  const names = pictures.map((_, at) =>
    many ? `${outside}, page ${at + 1} of ${pictures.length}` : outside,
  );
  const urls: (string | null)[] = pictures.map(() => null);
  const shown = pictures.map(({ width, height }, at) => {
    const page = el("img");
    page.width = width;
    page.height = height;
    page.alt = "";
    const press = button("", () => closeUp(urls, at, names), "picture");
    press.title = "Look closer";
    press.ariaLabel = `${names[at]}. Look closer`;
    press.append(page);
    const fetchIt = () =>
      void load(id, at).then((url) => {
        urls[at] = url;
        if (url) page.src = url;
        else press.replaceWith(button("This page didn't load. Try again", retry));
      });
    const retry = (event?: Event) => {
      (event?.currentTarget as HTMLElement | undefined)?.replaceWith(press);
      fetchIt();
    };
    fetchIt();
    return press;
  });
  return el(
    "div",
    "pictures",
    el("p", "closer", `Press ${many ? "a page" : "it"} to see it large.`),
    ...shown,
  );
}

// ── Picking them ────────────────────────────────────────────────────────────

/** A page to send: new, or the number of one that is there already. */
type Picked = { page: string | number; url: string | null };

class PictureError extends Error {}

function drawn(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = el("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const brush = canvas.getContext("2d")!;
  brush.fillStyle = "#fff";
  brush.fillRect(0, 0, canvas.width, canvas.height);
  return [canvas, brush];
}

async function fromPicture(file: File): Promise<string> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new PictureError(`${file.name} can't be read. Save it as a PNG or JPEG.`);
  });
  const scale = Math.min(1, PICTURE_SIDE / Math.max(picture.width, picture.height));
  const [canvas, brush] = drawn(picture.width * scale, picture.height * scale);
  brush.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return canvas.toDataURL("image/jpeg", 0.9);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pdf: Promise<any> | undefined;
async function fromPdf(file: File, room: number): Promise<string[]> {
  const from = "/chat/papers/pdf/";
  // Large, and only a Guide with a PDF needs it.
  pdf ??= import(`${from}pdf.min.mjs`).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = `${from}pdf.worker.min.mjs`;
    return lib;
  });
  const lib = await pdf.catch((cause) => {
    pdf = undefined;
    throw new PictureError("The PDF reader didn't load. Try again.", { cause });
  });
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    ...{ wasmUrl: from, standardFontDataUrl: from, enableXfa: false },
  });
  try {
    const read = await task.promise.catch((cause: { name?: string }) => {
      throw new PictureError(
        cause.name === "PasswordException"
          ? `${file.name} has a password. Save it without one.`
          : `${file.name} can't be read as a PDF.`,
      );
    });
    if (read.numPages > room) {
      throw new PictureError(
        `${file.name} has ${read.numPages} pages, and there is room for ${room}.`,
      );
    }
    const pages: string[] = [];
    for (let at = 1; at <= read.numPages; at++) {
      const page = await read.getPage(at);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PICTURE_SIDE / Math.max(width, height) });
      const [canvas] = drawn(viewport.width, viewport.height);
      await page.render({ canvas, viewport }).promise;
      pages.push(canvas.toDataURL("image/jpeg", 0.9));
    }
    return pages;
  } finally {
    void task.destroy();
  }
}

/**
 * The box to pick pictures in. `sent()` is what the server is told: null while a file is still
 * being read. `complain` shows what is wrong with one.
 */
export function pictureField(
  had: { id: string; pictures: PaperPicture[] } | undefined,
  complain: (message: string) => void,
  draft?: (string | number)[],
  changed: () => void = () => {},
) {
  const picked: Picked[] = (draft ?? (had?.pictures ?? []).map((_, page) => page)).map((page) => ({
    page,
    url: typeof page === "string" ? page : null,
  }));
  let hasChanges = draft !== undefined;
  const change = () => {
    hasChanges = true;
    changed();
  };
  let isReading = false;
  const file = el("input");
  file.type = "file";
  file.multiple = true;
  file.accept = "image/png,image/jpeg,image/webp,application/pdf";
  file.hidden = true;
  const list = el("ol", "picked");
  const add = button("Add pictures or a PDF", () => file.click());
  const node = el(
    "div",
    "field",
    list,
    row(add),
    dim("From Google Docs: File, Download, PDF. Use only what you may share."),
    file,
  );

  const draw = (focus?: number) => {
    list.hidden = !picked.length;
    list.replaceChildren(
      ...picked.map((one, at) => {
        const page = el("img");
        page.alt = `Page ${at + 1}`;
        if (one.url) page.src = one.url;
        const turn = (label: string, says: string, press: () => void) => {
          const node = button(label, press);
          node.ariaLabel = node.title = `${says} page ${at + 1}`;
          return node;
        };
        const earlier = turn("\u2190", "Move forward", () => {
          picked.splice(at - 1, 2, one, picked[at - 1]!);
          change();
          draw(at - 1);
        });
        earlier.disabled = at === 0;
        const remove = turn("\u00d7", "Remove", () => {
          picked.splice(at, 1);
          change();
          draw(Math.min(at, picked.length - 1));
        });
        return el("li", "", page, row(earlier, remove));
      }),
    );
    add.disabled = isReading || picked.length >= PICTURES_MAX;
    add.textContent = isReading
      ? "Reading it..."
      : picked.length >= PICTURES_MAX
        ? `That is all ${PICTURES_MAX} pages`
        : "Add pictures or a PDF";
    if (focus === undefined) return;
    const next = list.children[focus]?.querySelector<HTMLElement>("button:not(:disabled)");
    (next ?? add).focus();
  };

  async function take(files: File[]): Promise<void> {
    if (isReading || !files.length) return;
    isReading = true;
    complain("");
    draw();
    try {
      for (const one of files) {
        const room = PICTURES_MAX - picked.length;
        if (room < 1) throw new PictureError(`A handout has room for ${PICTURES_MAX} pages.`);
        const isPdf = one.type === "application/pdf" || /\.pdf$/iu.test(one.name);
        const pages = isPdf ? await fromPdf(one, room) : [await fromPicture(one)];
        picked.push(...pages.map((page) => ({ page, url: page })));
        change();
      }
    } catch (error) {
      complain(error instanceof PictureError ? error.message : "That file can't be read.");
    } finally {
      isReading = false;
      draw();
    }
  }
  file.addEventListener("change", () => {
    const files = [...(file.files ?? [])];
    file.value = "";
    void take(files);
  });
  node.addEventListener("dragover", (event) => event.preventDefault());
  node.addEventListener("drop", (event) => {
    event.preventDefault();
    void take([...(event.dataTransfer?.files ?? [])]);
  });
  // A saved draft must keep the page itself: the server's page numbers may change later.
  const ready = Promise.all(
    picked.map(async (one) => {
      if (typeof one.page !== "number") return;
      const url = had ? await load(had.id, one.page, true) : null;
      if (!url) throw new Error("A page could not be opened.");
      one.page = one.url = url;
    }),
  ).then(() => {
    draw();
  });
  draw();
  return {
    node,
    ready,
    pages: () => picked.map(({ page }) => page),
    // Leave untouched server pages alone; sending their snapshots would encode them again.
    sent: () => (isReading ? null : hasChanges ? picked.map(({ page }) => page) : undefined),
  };
}
