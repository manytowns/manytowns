import { describe, expect, it } from "vitest";
import { app, config, PLAY } from "../support/api-harness.ts";

class FakeElement {
  className = "";
  dataset: Record<string, string> = {};
  hidden = false;
  href = "";
  readonly children: FakeElement[] = [];
  private value = "";

  get textContent(): string {
    return this.value;
  }

  set textContent(value: string) {
    this.value = value;
    if (value === "") this.children.length = 0;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  append(...children: FakeElement[]): void {
    this.children.push(...children);
  }
}

function inlineKioskScript(html: string): string {
  const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gu)]
    .map((match) => match[1] ?? "")
    .find((source) => source.includes("const render = (feed) =>"));
  expect(script).toBeDefined();
  return script!;
}

async function renderFeedInShell(html: string, feed: unknown) {
  const status = new FakeElement();
  const list = new FakeElement();
  const word = new FakeElement();
  const sections = new FakeElement();
  const byId: Record<string, FakeElement> = {
    "kiosk-news-status": status,
    "kiosk-news-list": list,
    "kiosk-word": word,
    "kiosk-sections": sections,
  };
  const document = {
    getElementById(id: string) {
      return byId[id] ?? null;
    },
    createElement() {
      return new FakeElement();
    },
  };
  const window = {
    WA: {
      async onInit() {},
      player: { userRoomToken: "room-token" },
    },
  };
  let fetchUrl: string | undefined;
  let fetchOptions: Record<string, unknown> | undefined;
  const fetch = async (url: string, options: Record<string, unknown>) => {
    fetchUrl = url;
    fetchOptions = options;
    return {
      status: 200,
      ok: true,
      async text() {
        return JSON.stringify(feed);
      },
    };
  };

  let poll = async () => {};
  const setInterval = (load: () => void) => {
    poll = async () => {
      load();
      await settle();
    };
  };
  const settle = async () => {
    for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();
  };
  new Function("window", "document", "fetch", "setInterval", inlineKioskScript(html))(
    window,
    document,
    fetch,
    setInterval,
  );
  await settle();
  return { fetchOptions, fetchUrl, list, poll, sections, status, word };
}

export function registerKioskNewsCases() {
  describe("/kiosk/news", () => {
    it("serves a data-free shell that authenticates through the game room token", async () => {
      const response = await app.inject({ method: "GET", url: "/kiosk/news" });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      const nonce = /<script nonce="([A-Za-z0-9+/=]+)">/u.exec(response.body)?.[1];
      expect(nonce).toBeDefined();
      expect(response.body).toContain(`<style nonce="${nonce}">`);
      expect(response.headers["content-security-policy"]).toBe(
        `default-src 'none'; script-src 'nonce-${nonce}' ${config.playUrl}; connect-src 'self'; style-src 'nonce-${nonce}'; img-src 'none'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' ${config.playUrl}`,
      );
      expect(response.body).toContain('data-kiosk-shell="news-board-v1"');
      expect(response.body).toContain(`${PLAY}/iframe_api.js`);
      expect(response.body).toContain("window.WA.player?.userRoomToken");
      expect(response.body).toContain('fetch("/chat/news.json"');
      expect(response.body).toContain('\"X-Room-Token\": roomToken');
      expect(response.body).toContain('credentials: "omit"');
      expect(response.body).toContain('cache: "no-store"');
      expect(response.body).toContain('redirect: "error"');
      expect(response.body).not.toContain("innerHTML");
      // The look's fonts are the only files it reads.
      expect(response.body.replaceAll("/assets/theme/fonts/", "")).not.toContain("/assets/");
    });

    it("puts the word in town first, and leaves the section out when there is none", async () => {
      const shell = (await app.inject({ method: "GET", url: "/kiosk/news" })).body;
      const feed = { notes: [], notesAvailable: true, live: null };
      const line = { text: "The <mill> stands.", at: "2027-01-22T23:20:00Z" };
      const lines = [line];
      const { status, word, poll } = await renderFeedInShell(shell, { ...feed, word: lines });
      expect(word.children[0]!.textContent).toBe("Word in town");
      expect(word.children[1]!.children[0]!.textContent).toBe("The <mill> stands.");
      // The board isn't empty, so it must not say so.
      expect(status.hidden).toBe(true);
      // Looks again every half minute, and follows a line that was taken down.
      lines.length = 0;
      await poll();
      expect(word.hidden).toBe(true);
      expect(status.textContent).toBe("No notices have been posted yet.");

      const many = Array.from({ length: 7 }, (_, index) => ({ ...line, text: `Line ${index}` }));
      const busy = (await renderFeedInShell(shell, { ...feed, word: many })).word;
      expect(busy.children).toHaveLength(7);
      expect(busy.children[6]!.children[0]!.textContent).toBe("Earlier (2)");
      expect(busy.children[6]!.children).toHaveLength(3);
    });

    it("shows the game's own sections, and none when it has nothing to say", async () => {
      const shell = (await app.inject({ method: "GET", url: "/kiosk/news" })).body;
      const base = { notes: [], notesAvailable: true, live: null };
      const at = "2027-01-22T23:20:00.000Z";
      const { sections, status } = await renderFeedInShell(shell, {
        ...base,
        sections: [
          {
            title: "Coming up",
            items: [
              {
                ...{ title: "<b>The Rig</b>", link: "https://events.example/1", isNow: true },
                ...{ note: "By the river", when: `{${at} zone} to {${at}}`, small: `{${at} day}` },
              },
            ],
          },
          { title: "Nothing yet", items: [], empty: "None on the calendar." },
          {
            title: "Changed",
            items: [{ tag: "Card", note: "By May 1", title: "<b>Hat</b>", text: "Lasts longer." }],
            more: { label: "See every change", url: "https://events.example/changes" },
          },
        ],
      });
      expect(sections.hidden).toBe(false);
      const [coming, nothing, changed] = sections.children;
      const [heading, rig] = coming!.children;
      expect(heading!.textContent).toBe("Coming up");
      const words = (node: FakeElement) => node.children.map((child) => child.textContent);
      expect(words(rig!.children[0]!)).toEqual(["By the river", "On now"]);
      expect(rig!.children[1]!.children[0]).toMatchObject({
        ...{ textContent: "<b>The Rig</b>", href: "https://events.example/1" },
      });
      const [when, small] = [rig!.children[2]!.textContent, rig!.children[3]!.textContent];
      expect(when).toMatch(/:20.* to .*:20/u);
      expect(when + small).not.toMatch(/[{}]|2027-01/u);
      expect(small).not.toContain(":20");
      expect(words(nothing!)).toEqual(["Nothing yet", "None on the calendar."]);
      const [, hat, more] = changed!.children;
      expect(words(hat!.children[0]!)).toEqual(["Card", "By May 1"]);
      expect(words(hat!).slice(1)).toEqual(["<b>Hat</b>", "Lasts longer."]);
      expect(more!.href).toBe("https://events.example/changes");
      expect(status.textContent).toBe("No notices have been posted yet.");

      expect((await renderFeedInShell(shell, base)).sections.hidden).toBe(true);
    });

    it.each([
      [false, [], "Settlement news is unavailable right now."],
      [true, [], "No notices have been posted yet."],
      [
        true,
        [
          {
            releaseVersion: "0.1.19",
            title: "Earlier notice",
            body: "An earlier release remains readable.",
            publishedAt: "2026-08-12T00:00:00.000Z",
          },
        ],
        "",
      ],
    ])(
      "renders the live release independently when notesAvailable=%s and notes=%s",
      async (notesAvailable, notes, expectedStatus) => {
        const response = await app.inject({ method: "GET", url: "/kiosk/news" });
        const { fetchOptions, fetchUrl, list, status } = await renderFeedInShell(response.body, {
          notesAvailable,
          notes,
          live: { releaseVersion: "0.1.20" },
        });

        expect(list.children[0]?.className).toBe("kiosk-news-live");
        expect(list.children[0]?.children.map((child) => child.textContent)).toEqual([
          "Live now",
          "0.1.20",
        ]);
        expect(status.hidden).toBe(expectedStatus === "");
        expect(status.textContent).toBe(expectedStatus);
        expect(fetchUrl).toBe("/chat/news.json");
        expect(fetchOptions).toEqual({
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          headers: { "X-Room-Token": "room-token" },
        });
      },
    );

    it("renders release-note fields as inert text", async () => {
      const response = await app.inject({ method: "GET", url: "/kiosk/news" });
      const title = '</script><img src=x onerror="globalThis.kioskXss=true">';
      const body = "<script>globalThis.kioskXss=true</script>";
      const { list } = await renderFeedInShell(response.body, {
        notesAvailable: true,
        notes: [{ releaseVersion: "0.1.20", title, body }],
        live: null,
      });

      const card = list.children[0];
      expect(card?.className).toBe("kiosk-news-card");
      expect(card?.children[1]?.textContent).toBe(title);
      expect(card?.children[2]?.textContent).toBe(body);
    });

    it("serves the small public News Board icon from the api", async () => {
      const response = await app.inject({ method: "GET", url: "/kiosk/news.svg" });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("image/svg+xml");
      expect(response.headers["cache-control"]).toBe("public, max-age=86400");
      expect(response.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.body).toContain('aria-label="News board"');
    });
  });
}
