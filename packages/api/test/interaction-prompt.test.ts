import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import {
  resolveInteractionPromptLayout,
  type InteractionPromptLayout,
} from "../src/interaction-prompt.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const ENV = {
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv;

describe("the world's touch action layout", () => {
  it("inherits the game when the host leaves it empty", () => {
    for (const value of [undefined, "", "   "]) {
      expect(loadConfig({ ...ENV, MOBILE_INTERACTION_LAYOUT: value }).interactionPromptLayout).toBe(
        undefined,
      );
    }
  });

  it("loads either host choice and refuses an unknown choice", () => {
    for (const value of ["bottom", "thumb"] as const) {
      expect(
        loadConfig({ ...ENV, MOBILE_INTERACTION_LAYOUT: ` ${value} ` }).interactionPromptLayout,
      ).toBe(value);
    }
    for (const value of ["center", "Thumb", "false"]) {
      expect(() => loadConfig({ ...ENV, MOBILE_INTERACTION_LAYOUT: value })).toThrow(
        "MOBILE_INTERACTION_LAYOUT",
      );
    }
  });

  it("uses the host before the game and a bottom prompt when neither chooses", () => {
    const game = { ui: { interactionPrompt: { touchLayout: "thumb" as const } } };
    expect(resolveInteractionPromptLayout({})).toBe("bottom");
    expect(resolveInteractionPromptLayout({}, game)).toBe("thumb");
    expect(resolveInteractionPromptLayout({ interactionPromptLayout: "bottom" }, game)).toBe(
      "bottom",
    );
    expect(resolveInteractionPromptLayout({ interactionPromptLayout: "thumb" })).toBe("thumb");
    expect(resolveInteractionPromptLayout({}, { ui: { interactionPrompt: {} } })).toBe("bottom");
  });

  it("refuses an invalid game default even when a host choice overrides it", () => {
    for (const value of ["", "center", null, 4]) {
      const game = {
        ui: { interactionPrompt: { touchLayout: value as InteractionPromptLayout } },
      };
      expect(() => resolveInteractionPromptLayout({}, game)).toThrow(
        "ui.interactionPrompt.touchLayout",
      );
      expect(() =>
        resolveInteractionPromptLayout({ interactionPromptLayout: "bottom" }, game),
      ).toThrow("ui.interactionPrompt.touchLayout");
    }
  });

  it("validates a host configuration supplied directly by a game server", () => {
    expect(() =>
      resolveInteractionPromptLayout({
        interactionPromptLayout: "center" as InteractionPromptLayout,
      }),
    ).toThrow("interactionPromptLayout");
  });
});
