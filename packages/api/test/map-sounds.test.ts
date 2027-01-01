import { describe, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import { builtMapPath, builtPlacePath } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import { townSlug, type MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { PlanSound, SoundRecording } from "@manytowns/wa-maps/src/plan/sounds.ts";
import {
  editorSoundscape,
  mapSoundProblem,
  publishedMapSounds,
  soundBindings,
} from "../src/map-sounds.ts";
import type { SoundscapeRules } from "../src/game/soundscape.ts";
import type { Session } from "../src/game/game.ts";

const session: Session = {
  player: { id: "one", authentikSub: "visitor", isStaff: false, isGm: false },
  roomId: "built/mill/mill.wam",
  roomUrl: "https://play.example.com/~/built/mill/mill.wam",
};
const recording: SoundRecording = {
  id: "air",
  label: "Room air",
  description: "Quiet room tone",
  credits: "CC0",
  url: "/chat/audio/air.1234.mp3",
  channel: "ambience",
  volume: 0.06,
  modes: ["loop", "occasional", "event"],
  loopStart: 1,
  loopEnd: 20,
};
const source: PlanSound = {
  id: "one",
  recordingId: "air",
  enabled: true,
  mode: "loop",
  trim: 0.5,
  placement: "room",
};
const room = (...sounds: PlanSound[]) => ({ width: 30, height: 20, sounds });
const rules: NonNullable<SoundscapeRules["soundscape"]> = { recordings: [recording] };

describe("published map sound resolution", () => {
  it("resolves the current recording URL by stable ID and applies its default and trim once", async () => {
    const before = await editorSoundscape(session, rules, room(source), null);
    expect(before?.loops).toEqual([
      {
        id: "editor:one",
        url: recording.url,
        channel: "ambience",
        volume: 0.03,
        loopStart: 1,
        loopEnd: 20,
      },
    ]);
    const after = await editorSoundscape(
      session,
      { recordings: [{ ...recording, url: "/chat/audio/air.5678.mp3" }] },
      room(source),
      null,
    );
    expect(after?.loops[0]).toMatchObject({ url: "/chat/audio/air.5678.mp3", volume: 0.03 });
    expect(source.recordingId).toBe("air");
  });

  it("passes point and rectangular hearing bounds in pixels to the native player", async () => {
    const result = await editorSoundscape(
      session,
      rules,
      room(
        { ...source, placement: "point", x: 4, y: 5, nearRadius: 1, farRadius: 12 },
        {
          ...source,
          id: "two",
          placement: "area",
          x: 3,
          y: 2,
          w: 4,
          h: 3,
          nearRadius: 0,
          farRadius: 8,
        },
      ),
      null,
    );
    expect(result?.loops[0]).toMatchObject({
      at: { x: 128, y: 160, nearRadius: 32, farRadius: 384 },
    });
    expect(result?.loops[1]).toMatchObject({
      area: { x: 96, y: 64, w: 128, h: 96, nearRadius: 0, farRadius: 256 },
    });
  });

  it("leaves built-in and game sounds intact without a catalogue and skips retired or disabled sources", async () => {
    const game = {
      id: "weather",
      loops: [],
      cues: [],
      fire: { minimumRadius: 100 },
      weatherRain: "replace" as const,
    };
    expect(await editorSoundscape(session, {}, room(source), game)).toBe(game);
    const result = await editorSoundscape(
      session,
      rules,
      room({ ...source, enabled: false }, { ...source, id: "two", recordingId: "missing" }),
      game,
    );
    expect(result).toEqual(game);
  });

  it("lets the game filter and revise sources for this session without exposing its rules", async () => {
    const sourceForSession = vi.fn(async (_session, one: PlanSound) =>
      one.id === "one" ? null : { ...one, trim: 0.25 },
    );
    const result = await editorSoundscape(
      session,
      { ...rules, sourceForSession },
      room(source, { ...source, id: "two" }),
      null,
    );
    expect(result?.loops.map(({ id, volume }) => ({ id, volume }))).toEqual([
      { id: "editor:two", volume: 0.015 },
    ]);
    expect(sourceForSession).toHaveBeenCalledWith(session, source);
    const malformed = await editorSoundscape(
      session,
      { ...rules, sourceForSession: async () => ({ ...source, trim: -1 }) },
      room(source),
      null,
    );
    expect(malformed?.loops).toEqual([]);
  });

  it("uses only declared read-only event bindings and keeps occurrence identity across room copies", async () => {
    const forRoom = vi.fn(async () => ({ key: "occurrence-1", remainingMs: 9000 }));
    const boundRules = { ...rules, bindings: [{ id: "notice", label: "A notice", forRoom }] };
    const eventSource = { ...source, mode: "event" as const, event: "notice" };
    const first = await editorSoundscape(session, boundRules, room(eventSource), null);
    const copy = await editorSoundscape(
      { ...session, roomId: `maps/visits/00000000-0000-4000-8000-000000000000/${session.roomId}` },
      boundRules,
      room({ ...eventSource, id: "another" }),
      null,
    );
    expect(first?.events).toEqual([
      {
        id: "editor-event:notice:air",
        url: recording.url,
        channel: "ambience",
        volume: 0.03,
        key: "occurrence-1",
        remainingMs: 9000,
      },
    ]);
    expect(copy?.events).toEqual(first?.events);
    expect(soundBindings(boundRules)).toEqual([{ id: "notice", label: "A notice" }]);
    expect(
      (await editorSoundscape(session, rules, room(eventSource), null))?.events,
    ).toBeUndefined();
  });

  it("preserves native budgets and random intervals while prioritizing existing game tracks", async () => {
    const game = {
      id: "game",
      loops: Array.from({ length: 6 }, (_, i) => ({
        id: `game-${i}`,
        url: recording.url,
        channel: "ambience" as const,
        volume: 0.01,
      })),
      cues: [],
    };
    const result = await editorSoundscape(
      session,
      rules,
      room(source, { ...source, id: "cue", mode: "occasional", interval: { min: 50, max: 130 } }),
      game,
    );
    expect(result?.loops).toEqual(game.loops);
    expect(result?.cues[0]).toMatchObject({
      id: "editor:cue",
      interval: { min: 50, max: 130 },
      volume: 0.03,
    });
  });

  it("keeps native game events last so they retain the native player's priority", async () => {
    const event = {
      id: "game-event",
      url: recording.url,
      channel: "ambience" as const,
      volume: 0.02,
      key: "fresh",
      remainingMs: 8000,
    };
    const game = { id: "game", loops: [], cues: [], events: [event] };
    const result = await editorSoundscape(
      session,
      {
        ...rules,
        bindings: [
          {
            id: "notice",
            label: "Notice",
            forRoom: async () => ({ key: "editor-occurrence", remainingMs: 9000 }),
          },
        ],
      },
      room({ ...source, mode: "event", event: "notice" }),
      game,
    );
    expect(result?.events?.map(({ id }) => id)).toEqual(["editor-event:notice:air", "game-event"]);
    expect(result?.events?.at(-1)).toEqual(event);
  });

  it("ignores a malformed binding answer while retaining game beds and policy", async () => {
    const game = {
      id: "weather",
      loops: [{ id: "native", url: recording.url, channel: "ambience" as const, volume: 0.02 }],
      cues: [],
      weatherRain: "replace" as const,
    };
    const result = await editorSoundscape(
      session,
      {
        ...rules,
        bindings: [
          {
            id: "notice",
            label: "Notice",
            forRoom: async () => ({ key: "event", remainingMs: 99_000 }),
          },
        ],
      },
      room({ ...source, mode: "event", event: "notice" }),
      game,
    );
    expect(result).toEqual(game);
  });

  it("reads only the published snapshot and resolves locked interiors and visitors' copies", async () => {
    const interior = {
      ...room({ ...source, id: "inside" }),
      key: "workroom",
      address: "a".repeat(32),
    };
    const plan = { ...room(source), rooms: [interior] } as unknown as MapPlan;
    const findFirst = vi.fn(async (_query: unknown) => ({ builtPlan: plan }));
    const load = publishedMapSounds({ query: { mapPlans: { findFirst } } } as unknown as Db);
    const path = builtPlacePath("mill", interior.address);
    expect(await load({ ...session, roomId: path })).toBe(interior);
    expect(
      await load({
        ...session,
        roomId: `maps/visits/00000000-0000-4000-8000-000000000000/${path}`,
      }),
    ).toBe(interior);
    expect(await load(session)).toBe(plan);
    expect(await load({ ...session, roomId: "built/mill/interiors/mill/workroom.wam" })).toBeNull();
    expect(await load({ ...session, roomId: builtMapPath(townSlug()) })).toBe(plan);
    expect(findFirst.mock.calls[0]?.[0]).toMatchObject({ columns: { builtPlan: true } });
  });

  it("rejects unapproved or unsupported assignments before saving or publishing", () => {
    const plan = (sounds: PlanSound[]) => ({ ...room(...sounds), rooms: [] }) as unknown as MapPlan;
    expect(mapSoundProblem(plan([source]), rules)).toBeUndefined();
    expect(mapSoundProblem(plan([{ ...source, recordingId: "missing" }]), rules)).toContain(
      "approved",
    );
    expect(
      mapSoundProblem(plan([{ ...source, mode: "event", event: "missing" }]), rules),
    ).toContain("game event");
    expect(
      mapSoundProblem(plan([{ ...source, mode: "occasional", interval: { min: 10, max: 20 } }]), {
        recordings: [{ ...recording, modes: ["loop"] }],
      }),
    ).toContain("approved");
    expect(
      mapSoundProblem(plan([{ ...source, enabled: false, recordingId: "missing" }]), rules),
    ).toBeUndefined();
  });
});
