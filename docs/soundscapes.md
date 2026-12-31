# Room soundscapes

An optional `soundscape.forRoom(session)` game hook supplies music, room ambience and occasional sounds.
Without it, or when it returns `null`, the engine keeps its existing room sounds. No map rebuild,
database migration or setting is required. Types are exported from `@manytowns/api/src/game/soundscape.ts`.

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
An optional `at` localizes it using room pixel coordinates and `nearRadius`/`farRadius`. Loop points
are optional seconds within the recording. Occasional cues use a fresh interval between `min` and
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
