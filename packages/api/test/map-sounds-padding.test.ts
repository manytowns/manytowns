import { describe, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import { builtPlacePath } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import { BOARDS, compileRoomPlan } from "@manytowns/wa-maps/src/plan/compile-room.ts";
import { blankPlan } from "@manytowns/wa-maps/src/plan/edit.ts";
import { blankRoom } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import { townSlug, type MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { PlanSound, SoundRecording } from "@manytowns/wa-maps/src/plan/sounds.ts";
import { shutTiles } from "@manytowns/wa-maps/studio/shut-tiles.ts";
import { NO_DOOR, pathTo, spreadFrom } from "../../../rpgjs/src/shared/sound-paths.ts";
import type { Session } from "../src/game/game.ts";
import { editorSoundscape, publishedMapSounds } from "../src/map-sounds.ts";

const recording: SoundRecording = {
  id: "air",
  label: "Room air",
  description: "Quiet room tone",
  credits: "CC0",
  url: "/chat/audio/air.1234.mp3",
  channel: "ambience",
  volume: 0.06,
  modes: ["loop", "occasional"],
};
const point: PlanSound = {
  id: "point",
  recordingId: recording.id,
  enabled: true,
  mode: "loop",
  trim: 0.5,
  placement: "point",
  x: 8.5,
  y: 4.5,
  nearRadius: 1,
  farRadius: 12,
};
const area: PlanSound = {
  ...point,
  id: "area",
  mode: "occasional",
  placement: "area",
  x: 7,
  y: 4,
  w: 4,
  h: 3,
  interval: { min: 60, max: 120 },
};
const bed: PlanSound = {
  id: "bed",
  recordingId: recording.id,
  enabled: true,
  mode: "loop",
  trim: 0.25,
  placement: "room",
};
const session = (roomId: string): Session => ({
  player: { id: "one", authentikSub: "visitor", isStaff: false, isGm: false },
  roomId,
  roomUrl: `https://play.example.com/~/${roomId}`,
});
const interior = (width = 27, height = 13) => ({
  ...blankRoom({
    key: "workroom",
    name: "Workroom",
    width,
    height,
    walls: "wall.lpc.cabin",
    floor: BOARDS,
    doorWidth: 2,
  }),
  address: "a".repeat(32),
  sounds: [point, area, bed],
  areas: [{ name: "source-marker", x: 8, y: 4, w: 1, h: 1 }],
});
const loader = (plan: MapPlan) =>
  publishedMapSounds({
    query: { mapPlans: { findFirst: vi.fn(async () => ({ builtPlan: plan })) } },
  } as unknown as Db);

describe("editor sources on compiled interior maps", () => {
  it.each(["built", "town", "visitor", "unlocked"] as const)(
    "keeps point and area sounds with the authored floor in a %s interior",
    async (kind) => {
      const inside = interior();
      if (kind === "unlocked") delete (inside as { address?: string }).address;
      const before = structuredClone(inside);
      const slug = kind === "town" ? townSlug() : "mill";
      let path = builtPlacePath(slug, inside.address ?? inside.key);
      if (kind === "visitor") path = `maps/visits/00000000-0000-4000-8000-000000000000/${path}`;
      const plan: MapPlan = { ...blankPlan("Mill", 30, 20), rooms: [inside] };
      const here = session(path);
      const published = await loader(plan)(here);
      expect(published).toBe(inside);
      const compiled = compileRoomPlan(inside, { slug, entityCollections: [] });
      expect([compiled.tmj.width, compiled.tmj.height]).toEqual([40, 26]);
      const marker = compiled.wam.areas.find(({ name }) => name === "source-marker")!;
      const resolved = await editorSoundscape(here, { recordings: [recording] }, published, null);
      const placed = resolved!.loops.find(({ id }) => id === "editor:point")!.at!;
      expect(placed).toEqual({
        x: marker.x + marker.width / 2,
        y: marker.y + marker.height / 2,
        nearRadius: 32,
        farRadius: 384,
      });
      expect(placed).toMatchObject({ x: 464, y: 336 });
      expect(resolved!.cues[0]).toMatchObject({
        area: { x: 416, y: 320, w: 128, h: 96, nearRadius: 32, farRadius: 384 },
        interval: area.interval,
        volume: 0.03,
      });
      const whole = resolved!.loops.find(({ id }) => id === "editor:bed")!;
      expect(whole).toMatchObject({ volume: 0.015 });
      expect(whole.at).toBeUndefined();
      expect(whole.area).toBeUndefined();

      const shut = shutTiles(compiled.tmj);
      const map = {
        width: compiled.tmj.width,
        height: compiled.tmj.height,
        walls: Uint8Array.from({ length: compiled.tmj.width * compiled.tmj.height }, (_, i) =>
          Number(shut(i % compiled.tmj.width, Math.floor(i / compiled.tmj.width))),
        ),
        doors: new Int16Array(compiled.tmj.width * compiled.tmj.height).fill(NO_DOOR),
      };
      const from = [Math.floor(placed.x / 32), Math.floor(placed.y / 32)] as const;
      expect(shut(...from)).toBe(false);
      expect(pathTo(map, spreadFrom(map, ...from), 16, 12)).toBeDefined();
      expect(inside).toEqual(before);
    },
  );

  it("leaves small outdoor maps and already screen-sized interiors unshifted", async () => {
    const inside = interior(44, 30);
    const plan: MapPlan = { ...blankPlan("Mill", 27, 13), sounds: [point, area], rooms: [inside] };
    const load = loader(plan);
    for (const here of [
      session("built/mill/mill.wam"),
      session(builtPlacePath("mill", inside.address)),
    ]) {
      const result = await editorSoundscape(
        here,
        { recordings: [recording] },
        await load(here),
        null,
      );
      expect(result!.loops[0]!.at).toEqual({ x: 272, y: 144, nearRadius: 32, farRadius: 384 });
      expect(result!.cues[0]!.area).toEqual({
        x: 224,
        y: 128,
        w: 128,
        h: 96,
        nearRadius: 32,
        farRadius: 384,
      });
    }
    const compiled = compileRoomPlan(inside, { slug: "mill", entityCollections: [] });
    expect([compiled.tmj.width, compiled.tmj.height]).toEqual([44, 30]);
  });

  it("gives session conditions authored coordinates and offsets a revised source once", async () => {
    const inside = interior();
    const here = session(builtPlacePath("mill", inside.address));
    const read = vi.fn(async (_session: Session, saved: PlanSound) =>
      saved.id === "point" ? { ...saved, x: 9.5, y: 5.5 } : null,
    );
    const result = await editorSoundscape(
      here,
      { recordings: [recording], sourceForSession: read },
      inside,
      null,
    );
    expect(read).toHaveBeenCalledWith(here, point);
    expect(result!.loops[0]!.at).toEqual({ x: 496, y: 368, nearRadius: 32, farRadius: 384 });
    expect(point).toMatchObject({ x: 8.5, y: 4.5 });
  });
});
