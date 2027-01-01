/** Published map audio stays on the server, alongside the plan's private doors. */
import { eq } from "drizzle-orm";
import { schema, type Db } from "@manytowns/db";
import { builtMapPath, builtPlacePath } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import { roomPadding } from "@manytowns/wa-maps/src/interiors/pad-room.ts";
import { townSlug, type MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import {
  parsePlanSounds,
  parseSoundRecordings,
  type PlanSound,
  type SoundBinding,
} from "@manytowns/wa-maps/src/plan/sounds.ts";
import {
  parseSoundscape,
  type Soundscape,
  type SoundscapeEvent,
} from "../../../rpgjs/src/shared/soundscape.ts";
import type { Session } from "./game/game.ts";
import type { SoundscapeRules } from "./game/soundscape.ts";
import { isCanonicalRoomStoragePath } from "./registry/room-path.ts";
import { sharedRoom } from "./visitors/copies.ts";

type Rules = NonNullable<SoundscapeRules["soundscape"]>;
export interface PublishedSoundRoom {
  width: number;
  height: number;
  sounds?: readonly PlanSound[];
}

/** No draft read, no user-selected room, and no catalogue or story rules in a public WAM. */
export function publishedMapSounds(db: Db) {
  return async (session: Session): Promise<PublishedSoundRoom | null> => {
    const path = sharedRoom(session.roomId);
    if (!isCanonicalRoomStoragePath(path)) return null;
    const slug = path.startsWith("built/") ? path.split("/")[1] : townSlug();
    if (!slug) return null;
    const row = await db.query.mapPlans.findFirst({
      columns: { builtPlan: true },
      where: eq(schema.mapPlans.slug, slug),
    });
    if (!row?.builtPlan) return null;
    const plan = row.builtPlan as unknown as MapPlan;
    if (path === builtMapPath(slug)) return plan;
    return (
      plan.rooms?.find((room) => path === builtPlacePath(slug, room.address ?? room.key)) ?? null
    );
  };
}

const stableId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/u.test(value);

/** Export only descriptive event metadata to staff; callbacks stay on the server. */
export function soundBindings(rules?: SoundscapeRules["soundscape"]): SoundBinding[] {
  const seen = new Set<string>();
  return (rules?.bindings ?? []).flatMap(({ id, label, description, forRoom }) => {
    if (
      !stableId(id) ||
      seen.has(id) ||
      typeof label !== "string" ||
      !label ||
      label !== label.trim() ||
      /[\u0000-\u001f\u007f]/u.test(label) ||
      label.length > 120 ||
      typeof forRoom !== "function" ||
      (description !== undefined && (typeof description !== "string" || description.length > 1000))
    )
      return [];
    seen.add(id);
    return [{ id, label, ...(description === undefined ? {} : { description }) }];
  });
}

/** A stale or forged recording/binding cannot become an arbitrary URL on publication. */
export function mapSoundProblem(
  plan: MapPlan,
  rules?: SoundscapeRules["soundscape"],
): string | undefined {
  const recordings = new Map(parseSoundRecordings(rules?.recordings).map((one) => [one.id, one]));
  const bindings = new Set(soundBindings(rules).map(({ id }) => id));
  for (const place of [plan, ...plan.rooms]) {
    const sources = parsePlanSounds(place.sounds, place.width, place.height);
    if (!sources) return "Check this room's sound settings.";
    const counts = { loop: 0, occasional: 0, event: 0 };
    for (const source of sources) {
      if (!source.enabled) continue;
      const recording = recordings.get(source.recordingId);
      if (!recording || !recording.modes.includes(source.mode))
        return "Choose an approved recording and playback mode for each sound.";
      if (source.mode === "event" && !bindings.has(source.event!))
        return "Choose a game event for this sound.";
      counts[source.mode]++;
    }
    if (counts.loop > 6 || counts.occasional > 8 || counts.event > 4)
      return "A room can have up to 6 loops, 8 occasional sounds and 4 event sounds.";
  }
  return undefined;
}

/** Resolve stable IDs only after the game has applied its session-specific conditions. */
export async function editorSoundscape(
  session: Session,
  rules: Rules,
  room: PublishedSoundRoom | null,
  game: Soundscape | null,
): Promise<Soundscape | null> {
  const recordings = new Map(parseSoundRecordings(rules.recordings).map((one) => [one.id, one]));
  const sources = room && parsePlanSounds(room.sounds, room.width, room.height);
  if (!sources?.length || !recordings.size) return game;
  // Saved sources and game conditions use authored tiles; the player uses the padded interior.
  const padding = /^(?:maps\/|built\/[^/]+\/)interiors\//u.test(sharedRoom(session.roomId))
    ? roomPadding(room!.width, room!.height)
    : undefined;
  const result: Soundscape = game
    ? {
        ...game,
        loops: [...game.loops],
        cues: [...game.cues],
        ...(game.events ? { events: [...game.events] } : {}),
      }
    : { id: "editor-room", loops: [], cues: [] };
  const used = new Set([...result.loops, ...result.cues].map(({ id }) => id));
  const allowedBindings = new Set(soundBindings(rules).map(({ id }) => id));
  const occurrences = new Map<string, Promise<{ key: string; remainingMs: number } | null>>();
  const editorEvents: SoundscapeEvent[] = [];
  const eventBudget = 4 - (result.events?.length ?? 0);
  for (const saved of sources) {
    if (!saved.enabled) continue;
    const answer = rules.sourceForSession
      ? await rules.sourceForSession(session, { ...saved })
      : saved;
    const source = answer && parsePlanSounds([answer], room!.width, room!.height)?.[0];
    if (!source || source.id !== saved.id || !source.enabled) continue;
    const recording = recordings.get(source.recordingId);
    if (!recording || !recording.modes.includes(source.mode)) continue;
    const id = `editor:${source.id}`;
    if (used.has(id)) continue;
    const range = { nearRadius: source.nearRadius! * 32, farRadius: source.farRadius! * 32 };
    const base = {
      id,
      url: recording.url,
      channel: recording.channel,
      volume: Math.min(1, recording.volume * source.trim),
      ...(source.placement === "point"
        ? {
            at: {
              x: (source.x! + (padding?.left ?? 0)) * 32,
              y: (source.y! + (padding?.top ?? 0)) * 32,
              ...range,
            },
          }
        : {}),
      ...(source.placement === "area"
        ? {
            area: {
              x: (source.x! + (padding?.left ?? 0)) * 32,
              y: (source.y! + (padding?.top ?? 0)) * 32,
              w: source.w! * 32,
              h: source.h! * 32,
              ...range,
            },
          }
        : {}),
    };
    if (source.mode === "loop" && result.loops.length < 6) {
      result.loops.push({
        ...base,
        ...(recording.loopStart === undefined ? {} : { loopStart: recording.loopStart }),
        ...(recording.loopEnd === undefined ? {} : { loopEnd: recording.loopEnd }),
      });
      used.add(id);
    } else if (source.mode === "occasional" && result.cues.length < 8) {
      result.cues.push({ ...base, interval: source.interval! });
      used.add(id);
    } else if (
      source.mode === "event" &&
      editorEvents.length < eventBudget &&
      allowedBindings.has(source.event!)
    ) {
      const binding = rules.bindings!.find(({ id }) => id === source.event)!;
      if (!occurrences.has(binding.id)) occurrences.set(binding.id, binding.forRoom(session));
      const event = await occurrences.get(binding.id)!;
      if (!event) continue;
      // Copies of a room consume the same occurrence, regardless of local source IDs.
      const eventId = `editor-event:${binding.id}:${recording.id}`;
      const validated = parseSoundscape({
        id: "event",
        loops: [],
        cues: [],
        events: [{ ...base, id: eventId, key: event.key, remainingMs: event.remainingMs }],
      })?.events?.[0];
      if (!validated) continue;
      if (
        [...editorEvents, ...(result.events ?? [])].some(
          ({ id, key }) => id === eventId && key === event.key,
        )
      )
        continue;
      editorEvents.push(validated);
    }
  }
  // Native events are already in the game's authoritative order and take priority.
  if (editorEvents.length) result.events = [...editorEvents, ...(result.events ?? [])];
  return parseSoundscape(result);
}
