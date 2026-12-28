/**
 * Areas that make a sound or an echo, by name. They can be drawn in the map file, on the
 * Maps page or in the game's map editor, and need nothing else. A second one of the same
 * sound can be called "sound-fire-2" and so on. What each does is in
 * rpgjs/src/shared/sounds.ts; the names must agree:
 * test/room-sounds.test.ts.
 */
export const SOUND_AREAS = ["sound-fire", "sound-generator", "sound-tavern"] as const;
/** A radio set, where nobody can place the drawn one. What it plays, staff load on the Radio page. */
export const RADIO_AREA = "sound-radio";
/** Voices ring for whoever stands in one. */
export const ECHO_AREAS = ["echo-hall", "echo-chapel", "echo-mine"] as const;

const NAMES: ReadonlySet<string> = new Set([...SOUND_AREAS, ...ECHO_AREAS, RADIO_AREA]);

export const isSoundArea = (name: string): boolean => NAMES.has(name.replace(/-\d+$/u, ""));
