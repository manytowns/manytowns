import { describe, expect, it } from "vitest";
import {
  classifyMapStorageRoomPathname,
  isCanonicalRoomStoragePath,
  roomStoragePathFromPathname,
  roomStoragePathFromUrl,
} from "../src/registry/room-path.ts";

describe("room storage path URL boundary", () => {
  it.each([
    "maps/demo/mainstreet.wam",
    "maps/Modules/Wave-1.v2.wam",
    "maps/modules/space room.wam",
    "maps/区域/雪-room.wam",
  ])("round-trips canonical storage path %s", (path) => {
    expect(isCanonicalRoomStoragePath(path)).toBe(true);
    const url = new URL(`http://play.example/~/${path}`);
    expect(roomStoragePathFromPathname(url.pathname)).toBe(path);
    expect(roomStoragePathFromUrl(url.toString(), { playUrl: "http://play.example" })).toBe(path);
  });

  it("maps the canonical local TMJ alias onto its WAM registry key", () => {
    expect(classifyMapStorageRoomPathname("/~/maps/demo/mainstreet.tmj")).toEqual({
      kind: "local",
      roomPath: "maps/demo/mainstreet.wam",
      format: "tmj",
    });
    expect(roomStoragePathFromPathname("/~/maps/demo/mainstreet.tmj")).toBe(
      "maps/demo/mainstreet.wam",
    );
  });

  it("classifies nested local markers as invalid rather than global", () => {
    expect(classifyMapStorageRoomPathname("/_/global/x/~/maps/demo/mainstreet.wam")).toEqual({
      kind: "invalid-local",
    });
  });

  it.each([
    "/~/maps/encoded%2Fseparator.wam",
    "/~/maps/encoded%5Cseparator.wam",
    "/~/maps/bad%escape.wam",
    "/~/maps/percent%25name.wam",
    "/_/global/example.com/map.tmj",
  ])("rejects ambiguous or nonlocal pathname %s", (pathname) => {
    expect(roomStoragePathFromPathname(pathname)).toBeUndefined();
  });
});
