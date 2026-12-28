import { describe, expect, it } from "vitest";
import { app } from "../support/api-harness.ts";

export function registerStageCases() {
  describe("stage screen", () => {
    it("serves the page, its icon and its script without a login", async () => {
      const page = await app.inject("/chat/stage");
      expect(page.statusCode).toBe(200);
      expect(page.headers["content-type"]).toContain("text/html");
      expect(page.body).toContain("Only who we call up");
      expect(page.body).toContain("/chat/mod/rp-stage.js");

      const icon = await app.inject("/chat/stage/stage.png");
      expect(icon.statusCode).toBe(200);
      expect(icon.headers["content-type"]).toBe("image/png");

      const script = await app.inject("/chat/mod/rp-stage.js");
      expect(script.statusCode).toBe(200);
    });

    it("serves the pictures of how loud a player speaks", async () => {
      for (const level of ["whisper", "normal", "shout"]) {
        const icon = await app.inject(`/chat/voice/${level}.png`);
        expect(icon.statusCode).toBe(200);
        expect(icon.headers["content-type"]).toBe("image/png");
      }
    });
  });
}
