import { describe, expect, it } from "vitest";
import * as client from "../../../rpgjs/src/shared/stage.ts";
import * as maps from "../../wa-maps/src/stage.ts";
import { type RpWireMessage, toWire } from "../src/chat/rp-events.ts";
import type { Verb } from "../src/chat/rp-grammar.ts";
import {
  applyInboundEvent,
  carriedRadius,
  type EmitProofVerifier,
} from "../src/chat/rp-panel-client.ts";
import {
  isOnStage,
  limitIn,
  type Person,
  peopleToCall,
  STAGE_CROWD_AREA,
  STAGE_LIMIT_MS,
  STAGE_LIVE_VARIABLE,
  STAGE_RULES_VARIABLE,
} from "../src/chat/rp-stage.ts";

const NOW = 1_800_000_000_000;
const ada = { uuid: "ada", name: "Ada" };
const live = { ada: 7, bo: 9 };

describe("who may speak from a stage", () => {
  it("goes by the names and limit the maps use", () => {
    expect(STAGE_CROWD_AREA).toBe(maps.STAGE_CROWD_AREA);
    expect(STAGE_RULES_VARIABLE).toBe(maps.STAGE_RULES_VARIABLE);
    expect(STAGE_LIVE_VARIABLE).toBe(maps.STAGE_LIVE_VARIABLE);
    expect(STAGE_LIMIT_MS).toBe(maps.STAGE_LIMIT_MS);
  });

  it("is the same people by voice and in chat", () => {
    const late = NOW - STAGE_LIMIT_MS;
    for (const [rules, heard] of [
      ["", true],
      [undefined, true],
      [{ at: NOW, called: [ada] }, true],
      [{ at: NOW, called: [] }, false],
      [{ at: late, called: [] }, true],
    ] as const) {
      expect(client.isSpeaking(live, rules, "ada", NOW)).toBe(heard);
      expect(isOnStage({ live, rules }, 7, NOW)).toBe(heard);
    }
    expect(client.isSpeaking(live, "", "cy", NOW)).toBe(false);
    expect(client.isSpeaking("", "", "ada", NOW)).toBe(false);
  });

  it("is anybody until staff call people up, and again after three hours", () => {
    const rules = { at: NOW, called: [ada] };
    expect(limitIn("", NOW)).toBeNull();
    expect(limitIn(undefined, NOW)).toBeNull();
    expect(limitIn(rules, NOW)).toEqual(rules);
    expect(limitIn(rules, NOW + STAGE_LIMIT_MS)).toBeNull();
  });

  it("knows a speaker by the id the room gave them", () => {
    expect(isOnStage({ live, rules: "" }, 7, NOW)).toBe(true);
    expect(isOnStage({ live, rules: "" }, 8, NOW)).toBe(false);
    expect(isOnStage({ live, rules: "" }, undefined, NOW)).toBe(false);
    expect(isOnStage({ live: "", rules: "" }, 7, NOW)).toBe(false);
    const rules = { at: NOW, called: [ada] };
    expect(isOnStage({ live, rules }, 7, NOW)).toBe(true);
    expect(isOnStage({ live, rules }, 9, NOW)).toBe(false);
    expect(isOnStage({ live, rules: { at: NOW, called: [] } }, 7, NOW)).toBe(false);
  });
});

describe("chat from a stage", () => {
  const stage = { live, rules: "" };
  const line = (verb: Verb) => toWire(verb, "Friends, listen.", { name: "Ada" }, { x: 0, y: 0 }, 1);
  // The server vouches for speech; here it vouches for anything.
  const verify = async (data: unknown) => data as RpWireMessage;
  const verifier = { verify } as unknown as EmitProofVerifier;
  const reads = (verb: Verb, senderId: number) => {
    const data = line(verb);
    const radius = carriedRadius(data, senderId, stage, 256, NOW);
    return applyInboundEvent({ data, senderId }, { x: 5000, y: 0 }, radius, undefined, verifier);
  };

  it("carries what a speaker says and does to the whole crowd", async () => {
    for (const verb of ["say", "pose", "yell"] as const) {
      expect(await reads(verb, 7), verb).not.toBeNull();
    }
  });

  it("carries nobody else, and no whisper", async () => {
    expect(await reads("say", 8)).toBeNull();
    expect(await reads("whisper", 7)).toBeNull();
  });
});

describe("the staff's list", () => {
  const person = (name: string, x: number, up = false): Person => ({
    uuid: name.toLowerCase(),
    name,
    x,
    y: 0,
    up,
  });
  const people = [person("Far", 900), person("Near", 10), person("Speaker", 500, true)];
  const names = (called: { uuid: string; name: string }[], find = "") =>
    peopleToCall(people, called, { x: 0, y: 0 }, find).map(({ name }) => name);

  it("puts called people first, then who is on stage, then the nearest", () => {
    expect(names([{ uuid: "far", name: "Far" }])).toEqual(["Far", "Speaker", "Near"]);
  });

  it("keeps somebody who was called up and walked off", () => {
    expect(names([ada])).toEqual(["Ada", "Speaker", "Near", "Far"]);
  });

  it("finds by part of a name", () => {
    expect(names([], " EA")).toEqual(["Speaker", "Near"]);
  });
});
