/**
 * A page of the game's own holds something out to the people nearby. It opens beside the chat
 * panel, which owns speaking for the character, so it asks the panel over a channel.
 */

export const SHOW_ITEM_CHANNEL = "manytowns-rp-show-item";

export interface ShowItemRequest {
  /** "use": the character uses it up, and the people nearby see that. */
  type: "show" | "use";
  id: string;
  name: string;
}

export interface ShowItemReply {
  type: "shown" | "refused";
  id: string;
  message?: string;
}

/** Validate a request at the panel's end and return the pose to perform. */
export function showItemPose(data: unknown): { id: string; pose: string } | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, id, name } = data as Partial<ShowItemRequest>;
  if ((type !== "show" && type !== "use") || typeof id !== "string" || typeof name !== "string") {
    return null;
  }
  const clean = name.replace(/\s+/gu, " ").trim().slice(0, 120);
  const does = type === "use" ? "uses something" : "holds out something";
  return clean ? { id, pose: `/me ${does}: ${clean}.` } : null;
}
