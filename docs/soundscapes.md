# Room soundscapes

An optional `soundscape` game part supplies reviewed recordings for the map editor, a
`forRoom(session)` hook for sounds chosen in code, or both. Without either, the engine keeps its
existing room sounds. No database migration or new setting is required, and existing maps need no
rebuild. Types are exported from `@manytowns/api/src/game/soundscape.ts`.

## Sound library in the map editor

A game registers its approved public recordings in `soundscape.recordings`:

```ts
soundscape: {
  recordings: [{
    id: "room-air",
    label: "Room air",
    description: "A quiet room tone.",
    url: "/chat/audio/room-air.1234.ogg",
    channel: "ambience",
    volume: 0.06,
    modes: ["loop"],
    loopStart: 1,
    loopEnd: 20,
    credits: "CC0",
  }],
},
```

Each recording has a stable `id`, label, description, reviewed audio route, channel, intended default
gain, supported playback `modes` and credits. The modes are `loop`, `occasional` and `event`.
Optional loop bounds are seconds within the recording, at most 180. Keep the same recording ID when
replacing its content-hashed file: saved maps resolve the ID to the game's current approved URL.
The game keeps its audio files, approvals and full credits. There is no editor upload or external-URL
field.

On the staff **Maps** page:

1. Open a map and choose the outdoors or a room. In **Zones and sound**, open **Sound library**.
2. Choose a recording and press **Preview**. **Add sound for this room** makes a room bed. Click the
   map for a positioned source, or drag out a rectangular sound area.
3. Use **Heard from** and the position, size and hearing-range fields to adjust it. These fields
   also allow placement entirely from the keyboard. Distances are in tiles.
4. Set **Volume trim (%)** and **Playback**. Occasional sounds need minimum and maximum intervals;
   event sounds need a game-declared event. Turn **Sound is on** off to keep a source silent.
5. Save and put the map in the game through the usual draft and publish controls. Reopening the
   editor keeps the settings. Publication builds the edited map as usual.

The default trim is 100 percent. Preview and runtime apply `min(1, recording.volume * source.trim)`
once; there is no loudness normalization. A quiet room tone therefore stays quieter than music.
Point and area positions stay in authored room tiles in saved plans and game condition hooks.
The server adds the same offset as interior compilation when resolving native pixel coordinates,
so small rooms' screen padding does not move their sounds away from their floor. Outdoor sources
use no offset. Area sizes and hearing ranges keep their usual tile-to-pixel conversion.
The player's Music/Ambience levels, master mute, spatial attenuation and dialogue ducking apply
separately during play. Positioned sources and areas use the existing distance, wall and door hearing
model and browser autoplay handling.

Assignments are saved by stable recording ID in the map plan. Playback reads only its published
`builtPlan` snapshot on the server, never an unpublished draft. Recording IDs, source assignments and
event bindings are not added to public map files. Staff permissions and the existing map save and
publish checks apply. Built-in sound areas work as before when no catalogue is supplied.

A room allows at most 18 saved sources, with up to 6 enabled loops, 8 occasional sounds and 4 event
sounds. The combined native profile has those same playback limits. Tracks from `forRoom` take
priority; editor assignments fill the remaining slots. When native events and editor-bound events
are fresh together, the native events also take playback priority.

Games with a valid recording library refresh soundscapes every five seconds while the player stays
in a room. Disabling or deleting a published source fades its playback on that next refresh.
`manytowns-game` events also refresh the profile. Games without a library keep their existing
event-driven refresh behavior and do not poll. Unchanged loops keep running through ordinary profile
refreshes.

## Conditions and game events

The optional `sourceForSession(session, source)` hook receives each enabled published `PlanSound`.
Return the source, a revised source, or `null` to silence it for that session. The engine validates
the answer again and resolves only approved recording IDs and modes. Use this hook to read
authoritative audience, weather or ending conditions. Returning `null` from the separate
`forRoom(session)` hook alone does not disable editor assignments.

Games declare event choices separately in `soundscape.bindings`. Each has an `id`, label, optional
description, and a read-only `forRoom(session)` callback. Only descriptive metadata reaches the editor.
The callback returns a saved occurrence's `{ key, remainingMs }`, or `null` when nothing fresh may
play. A recording must allow the `event` mode before staff can bind it to a declared event.

Calculate the remaining delivery window from authoritative saved state; do not create an occurrence,
renew its expiry or advance player story progress when these hooks are read. Bound sources preserve
the native event expiry and replay protection described below. The same binding, recording and
occurrence key is consumed across room copies, even when their local source IDs differ. Use a new
key for a new occurrence or playthrough. A client-local random interval is not a shared clock event.
Real-time and game-clock scheduling remain a separate follow-up; editor bindings do not schedule
hourly bells or replay missed hours.

## Sounds chosen in code

The optional `soundscape.forRoom(session)` hook continues to supply native profiles directly:

```ts
soundscape: {
  forRoom: async (session) => ({
    id: "workroom",
    loops: [{
      id: "room-air", url: "/chat/audio/room-air.v1.mp3", channel: "ambience", volume: 0.06,
    }],
    cues: [{
      id: "clock", url: "/chat/audio/clock.v1.mp3", channel: "ambience", volume: 0.08,
      interval: { min: 50, max: 130 },
    }],
    fire: { minimumRadius: 100 },
  }),
},
```

The server asks with the room token's session. It ignores client-selected rooms. Read state here;
opening an audio endpoint must not move figures, advance a story or make a choice. The game owns
which audio is appropriate for this player, including anything that could reveal a future scene.
Responses are private and not cached. An unavailable hook or recording must not interrupt play.

Serve reviewed audio through exact allowlisted public `/chat/audio/<filename>.mp3`, `.ogg` or `.wav`
routes. The engine rejects external URLs, query strings, traversal and arbitrary paths. Public audio
should allow cross-origin GET without cookies (`Access-Control-Allow-Origin: *`). Keep private source
files, continuations and credentials outside those routes. Credit audio with the game's other assets.

Each loop or cue has a unique `id`, a channel (`music` or `ambience`), and a volume from zero to one.
An optional `at` localizes it using room pixel coordinates and `nearRadius`/`farRadius`. A rectangular
source can instead use `area: { x, y, w, h, nearRadius, farRadius }`, also in pixels. Use one placement,
or neither for a room bed. Loop points are optional seconds within the recording. Occasional cues
use a fresh interval between `min` and
`max` seconds (8–600), with no call immediately on entry or burst after a pause. Give short sounds
long gaps. Repeated state refreshes keep unchanged beds running, while room changes fade them.

The existing world-sound mute and browser autoplay policy apply. Music and ambience also have their
own saved levels; voices keep their existing controls. Music quietens while a modal is open, and
occasional cues wait. For an ending, a game can return quieter loop volumes and remove music/cues
without changing the profile ID. Refreshes after `manytowns-game` events pick up the new answer.

## Short events

A game can also supply an optional `events` array for a sound associated with a just-completed
action. This is separate from random `cues` and does not schedule a clock or advance game state:

```ts
events: [{
  id: "notice", key: "opaque-occurrence-key", remainingMs: 10_000,
  url: "/chat/audio/notice.v1.mp3", channel: "ambience", volume: 0.04,
  at: { x: 320, y: 160, nearRadius: 32, farRadius: 960 },
}],
```

The game supplies an opaque, distinct `key` for each occurrence and the remaining delivery window
in milliseconds, from zero to 15,000. Calculate the remaining window from saved authoritative state;
do not renew it when a profile is requested. An event's identity is `(id, key)`, so a recording can be
used for distinct occurrences. A profile allows up to four distinct identities, ordered oldest to
newest. The player consumes all new identities and considers only the newest one: events do not queue.

Delivery time is counted conservatively from the start of the profile request. An expired response
or decode stays silent. The first fresh response on entering a room may play, but subsequent reads,
room changes and reloads do not repeat the event. The browser keeps the last 128 consumed identities,
scoped to the game's pages origin and path, in memory and best-effort session storage. Keys must
therefore identify the occurrence across its room copies; a new playthrough needs new occurrence
keys. This is a delivery convenience, not an authoritative record of whether a person heard a sound.

Events use the existing sound output, channel level and distance/wall/door hearing model. An event
received while muted, locked by autoplay or outside hearing is consumed silently and does not play
on unlock or when someone walks closer. A conversation does not suppress a fresh event; its gain
is reduced to 35 percent while the modal is open. An event takes priority over an ordinary random
cue, which fades away or aborts its pending load. Only the newest fresh event can wait for that
occupied slot; expiry, room departure or removal from the next profile discards it. Removing an
active event also fades its source. Include events only for the audience and scene that may hear
them, and remove them at endings where they no longer belong.

When a game supplies its own rain bed, `weatherRain: "replace"` suppresses the engine's rain sound
without suppressing native wind or thunder. Omit it to keep the ordinary weather mix. Remove the
flag along with the custom rain loop when the story or scene becomes dry.

The optional `fire` policy controls existing implicit fire audio independently of light and flicker.
`minimumRadius` uses the light pool's radius in pixels. `sources`, when supplied, allows only those
runtime source IDs (`tile:column,row` or `prop:placed-id`); an empty list silences all implicit fires.
Both conditions apply when supplied together. Omit `fire` to preserve existing behavior. A source
still needs to be lit, so putting a fire out also stops its sound. Large visible fires can remain
audible while small flames stay quiet. Explicit `sound-fire` areas remain explicit sound sources.
