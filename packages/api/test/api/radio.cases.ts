import { randomUUID } from "node:crypto";
import { schema } from "@manytowns/db";
import { beforeAll, describe, expect, it } from "vitest";
import { signRoomToken } from "../../src/room-token.ts";
import { TEST_PROXY_ASSERTION_HEADERS } from "../internal-secret-fixture.ts";
import { app, config, db } from "../support/api-harness.ts";

export function registerRadioCases() {
  describe("radio", () => {
    const email = "radio-listener@example.test";
    const mp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(200, 7)]);
    const news = {
      kind: "news",
      title: "Bakers <seen>",
      seconds: 20,
      mp3: mp3.toString("base64"),
    };
    // One admin, so one login: the same as in doors.cases.ts.
    const staff = {
      ...TEST_PROXY_ASSERTION_HEADERS,
      "x-authentik-uid": "door-keeper",
      "x-authentik-email": "platform-admin@example.com",
      "x-authentik-username": "door-keeper",
      origin: config.appExternalUrl,
    };

    const listen = (
      path: string,
      token = signRoomToken(email, config.roomTokenSecret, Date.now()),
    ) =>
      app.inject({
        method: "GET",
        url: `/editor-assets/radio${path}`,
        headers: token ? { "x-room-token": token } : {},
      });
    const playing = async () =>
      (await listen(".json")).json<{ playing: { id: string }[] }>().playing;
    const loadPiece = (clips: object[], load: string, sent: number, total: number) =>
      app.inject({
        method: "POST",
        url: "/manager/radio",
        headers: staff,
        payload: { format: "manytowns-radio@1", station: "Test FM", clips, load, sent, total },
      });
    const load = (...clips: object[]) => loadPiece(clips, randomUUID(), 0, clips.length);
    const press = (path: string, form = "") =>
      app.inject({
        method: "POST",
        url: `/manager/radio${path}`,
        headers: { ...staff, "content-type": "application/x-www-form-urlencoded" },
        payload: form,
      });
    const page = async () =>
      (await app.inject({ method: "GET", url: "/manager/radio", headers: staff })).body;

    beforeAll(async () => {
      await db.insert(schema.players).values({
        authentikSub: "radio-listener",
        email,
        displayName: "Listener",
        gameUserUuid: email,
      });
    });

    it("is silent until staff load a programme", async () => {
      expect(await playing()).toEqual([]);
      expect(await page()).toContain("No program yet");
    });

    it("plays what staff loaded, to people in the game only", async () => {
      expect((await load(news)).statusCode).toBe(204);
      const [now] = await playing();
      expect(now).toMatchObject({ kind: "news", title: "Bakers <seen>", seconds: 20 });
      const sound = await listen(`/${now!.id}`);
      expect(sound.headers["content-type"]).toBe("audio/mpeg");
      expect(sound.rawPayload).toEqual(mp3);
      expect((await listen(".json", "")).statusCode).toBe(401);
      expect((await listen(`/${now!.id}`, "")).statusCode).toBe(401);
      expect((await listen("/nothing")).statusCode).toBe(404);
      expect(await page()).toContain("Bakers &lt;seen&gt;");
    });

    it("keeps the old programme when a new one has a song nobody may play online", async () => {
      const refused = await load(
        { ...news, title: "New" },
        { ...news, kind: "song", title: "Hit" },
      );
      expect(refused.statusCode).toBe(400);
      expect(refused.json<{ error: string }>().error).toContain('"Hit" is a song with no license');
      expect(await playing()).toMatchObject([{ title: "Bakers <seen>" }, {}]);
    });

    it("changes nothing until the last piece of a programme is in", async () => {
      const [ours, theirs] = [randomUUID(), randomUUID()];
      const clip = (title: string) => ({ ...news, title });
      expect((await loadPiece([clip("One"), clip("Two")], ours, 0, 3)).statusCode).toBe(204);
      expect(await playing()).toMatchObject([{ title: "Bakers <seen>" }, {}]);
      expect(await page()).not.toContain("Two");
      expect((await loadPiece([clip("Three")], ours, 2, 3)).statusCode).toBe(204);
      const shown = await page();
      expect(["One", "Two", "Three"].every((title) => shown.includes(title))).toBe(true);
      expect(shown).not.toContain("Bakers");

      // Two at once: the one that began first is told, and never plays half.
      await loadPiece([clip("Ours")], ours, 0, 2);
      expect((await loadPiece([clip("Theirs"), news], theirs, 0, 2)).statusCode).toBe(204);
      const late = await loadPiece([clip("Ours too")], ours, 1, 2);
      expect(late.statusCode).toBe(400);
      expect(late.json<{ error: string }>().error).toContain("Somebody else");
      expect(await page()).toContain("Theirs");
      expect((await loadPiece([news], "nonsense", 0, 1)).statusCode).toBe(400);
      expect((await loadPiece([news], ours, 0, 501)).statusCode).toBe(400);
      await load(news);
    });

    it("goes off the air and back on, and stays off when a programme is loaded", async () => {
      expect((await press("/air", "onAir=no")).headers.location).toBe("/manager/radio?done=off");
      expect(await playing()).toEqual([]);
      await load(news);
      expect(await playing()).toEqual([]);
      expect(await page()).toContain("Put it on the air");
      await press("/air", "onAir=yes");
      expect(await playing()).toHaveLength(2);
    });

    it("has as much static as staff pick, also after another programme is loaded", async () => {
      const heard = async () => (await listen(".json")).json<{ static: string }>().static;
      expect(await heard()).toBe("some");
      expect((await press("/static", "static=heavy")).headers.location).toContain("done=static");
      expect((await press("/static", "static=loud")).statusCode).toBe(400);
      await load(news);
      expect(await heard()).toBe("heavy");
      expect(await page()).toMatch(/value="heavy" aria-pressed="true"/u);
    });

    it("plays a program's blocks at their hours, and drops them with the next program", async () => {
      const song = { ...news, kind: "song", license: "CC0", credit: "A Band", seconds: 200 };
      const load = randomUUID();
      const program = {
        format: "manytowns-radio@1",
        station: "Test FM",
        zone: "America/New_York",
        blocks: [{ name: "All <jazz>", from: "00:00", to: "00:00", styles: ["jazz"] }],
        clips: [
          { ...song, title: "Jazz", style: "jazz" },
          { ...song, title: "Polka", style: "polka" },
          { ...news, title: "Hello", kind: "opening", block: "All <jazz>" },
        ],
      };
      const send = (payload: object) =>
        app.inject({ method: "POST", url: "/manager/radio", headers: staff, payload });
      const piece = { ...program, load, sent: 0, total: 3 };
      expect((await send({ ...piece, blocks: [] })).json<{ error: string }>().error).toContain(
        '"Hello" opens a block that is not in the program.',
      );
      expect((await send(piece)).statusCode).toBe(204);
      const titles = (await playing()).map((clip) => (clip as { title?: string }).title);
      expect(titles).not.toContain("Polka");
      const shown = await page();
      expect(shown).toContain("On the air. All &lt;jazz&gt;, until midnight.");
      expect(shown).toMatch(/Eastern Time[\s\S]*Every day[\s\S]*midnight to midnight/u);

      await loadPiece([news], randomUUID(), 0, 1);
      expect(await page()).not.toContain("jazz");
    });

    it("no longer plays a clip staff removed", async () => {
      const [now] = await playing();
      expect((await press(`/clips/${now!.id}/remove`)).statusCode).toBe(303);
      expect(await playing()).toEqual([]);
      expect((await listen(`/${now!.id}`)).statusCode).toBe(404);
    });
  });
}
