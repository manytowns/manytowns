import type { ApiConfig } from "./config.ts";
import type { GameParts } from "./game/game.ts";

/** The two ways a touch screen offers the nearest action. */
export type InteractionPromptLayout = "bottom" | "thumb";

const isLayout = (value: unknown): value is InteractionPromptLayout =>
  value === "bottom" || value === "thumb";

/** Empty host configuration inherits the game's choice. */
export function loadInteractionPromptLayout(
  value: string | undefined,
): InteractionPromptLayout | undefined {
  const picked = value?.trim();
  if (!picked) return undefined;
  if (isLayout(picked)) return picked;
  throw new Error('MOBILE_INTERACTION_LAYOUT must be "bottom", "thumb" or empty');
}

/** The host may change the game's default. A player's own choice is kept in their browser. */
export function resolveInteractionPromptLayout(
  config: Pick<ApiConfig, "interactionPromptLayout">,
  game: Pick<GameParts, "ui"> = {},
): InteractionPromptLayout {
  const host = config.interactionPromptLayout;
  const setting = game.ui?.interactionPrompt?.touchLayout;
  if (host !== undefined && !isLayout(host)) {
    throw new Error('interactionPromptLayout must be "bottom" or "thumb"');
  }
  if (setting !== undefined && !isLayout(setting)) {
    throw new Error('ui.interactionPrompt.touchLayout must be "bottom" or "thumb"');
  }
  return host ?? setting ?? "bottom";
}
