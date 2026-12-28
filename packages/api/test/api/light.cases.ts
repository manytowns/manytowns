import { describe, expect, it } from "vitest";
import { app } from "../support/api-harness.ts";

export function registerLightCases() {
  describe("time and lights screen", () => {
    it("serves the page, its icon and its script without a login", async () => {
      const page = await app.inject("/chat/light");
      expect(page.statusCode).toBe(200);
      expect(page.headers["content-type"]).toContain("text/html");
      expect(page.body).toContain("Time and lights");
      expect(page.body).toContain("/chat/mod/rp-light.js");
      expect(page.body).toContain("Pitch dark");

      const icon = await app.inject("/chat/light/lamp.png");
      expect(icon.statusCode).toBe(200);
      expect(icon.headers["content-type"]).toBe("image/png");

      const script = await app.inject("/chat/mod/rp-light.js");
      expect(script.statusCode).toBe(200);
    });
  });
}
