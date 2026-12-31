/** A played figure keeps its hiding through the connection that wears its look. */
export interface HiddenSource {
  room: string;
  uuid: string;
}
export function playedVisibility<Person extends object>(
  uuidOf: (person: Person) => string | undefined,
) {
  const own = (uuid: string) => uuid.replace(/^npc:/u, "");
  const active = new Map<string, { source: HiddenSource; before: Set<Person> }>();
  const worn = new Map<Person, HiddenSource>();
  function sourceOf(person: Person): HiddenSource | undefined {
    const held = worn.get(person);
    if (held) return held;
    const uuid = uuidOf(person);
    const next = uuid && active.get(own(uuid));
    if (!next || next.before.has(person)) return undefined;
    worn.set(person, next.source);
    return next.source;
  }
  return {
    start(source: HiddenSource, owner: string, present: readonly Person[]): void {
      active.set(own(owner), { source, before: new Set(present) });
    },
    end(source: HiddenSource, owner: string, present: readonly Person[]): void {
      const key = own(owner);
      const held = active.get(key);
      if (!held || held.source.room !== source.room || held.source.uuid !== source.uuid) return;
      // Keep the retiring NPC body hidden until its connection and sprite are gone.
      for (const person of present) sourceOf(person);
      active.delete(key);
    },
    sourceOf,
    left(person: Person): void {
      worn.delete(person);
      for (const held of active.values()) held.before.delete(person);
    },
    has: (present: readonly Person[]) => present.some((person) => !!sourceOf(person)),
  };
}
