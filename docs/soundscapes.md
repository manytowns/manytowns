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

When a game supplies its own rain bed, `weatherRain: "replace"` suppresses the engine's rain sound
without suppressing native wind or thunder. Omit it to keep the ordinary weather mix. Remove the
flag along with the custom rain loop when the story or scene becomes dry.

The optional `fire` policy controls existing implicit fire audio independently of light and flicker.
`minimumRadius` uses the light pool's radius in pixels. `sources`, when supplied, allows only those
runtime source IDs (`tile:column,row` or `prop:placed-id`); an empty list silences all implicit fires.
Both conditions apply when supplied together. Omit `fire` to preserve existing behavior. A source
still needs to be lit, so putting a fire out also stops its sound. Large visible fires can remain
audible while small flames stay quiet. Explicit `sound-fire` areas remain explicit sound sources.
