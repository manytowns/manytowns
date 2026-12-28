import type { ApiConfig } from "../../config.ts";
import { esc } from "../_layout.ts";

export function enterWorldLink(config: ApiConfig): string {
  return `<a class="btn btn-primary" href="${esc(enterWorldUrl(config))}">${esc(enterWorldLabel(config))}</a>`;
}

function enterWorldLabel(config: ApiConfig): string {
  return `Enter ${config.worldName}`;
}

export function enterWorldUrl(config: ApiConfig): string {
  const startRoom = new URL(config.startRoomUrl, config.playUrl).toString();
  const login = new URL("/login-screen", config.playUrl);
  login.searchParams.set("playUri", startRoom);
  // They are signed in already, so nobody asks them which way they want in.
  login.searchParams.set("here", "1");
  return login.toString();
}
