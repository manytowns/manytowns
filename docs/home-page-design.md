# The Manytowns home page

The home page introduces the engine to people who create and control a whole setting. A setting's own
page makes the case to people who want to run a chapter, troupe or campaign in that setting. Players
need a short, welcoming way to try a town or return to their own world.

These are design decisions and reviews of a working prototype. The audience needs below are hypotheses
to check with people, not findings from interviews or conversion experiments.

## The three decisions

| Visitor                                 | The question to answer                              | Evidence on this page                                                                                 | Next step                                                                   |
| --------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| A setting's author or owner             | Can this become our game, with our world and rules? | The same square in the builder and in play; rules that affect the place; worlds run by separate teams | Create a setting: starter project, developer guide and hosting requirements |
| A chapter, troupe or campaign organizer | Is there a setting for the game we want to run?     | Actual published settings, their descriptions, art and availability                                   | Explore that setting; its own page explains running a group there           |
| A player                                | What does it feel like, and how do I get in?        | A small campfire exchange, a temporary visitor trial and a clear login                                | Try the town or use their host's invitation                                 |

"Create a setting" and "run a world" describe different work. A group choosing an existing setting
should not be sent to the engine's blank starter project as its default path. The directory currently
has descriptive cards and links to a setting's worlds and website. It must not promise setup steps
that are not there.

## What an owner should understand

- The setting supplies its identity, character sheets and coded rules. The engine supplies places to
  walk, talk and act together.
- Different teams can host worlds in the same setting. This does not create a shared database or
  automatically share sheets, inventory, progression or campaign outcomes.
- A setting's directory staff decide which worlds are official. Each host controls its listing and
  visiting permissions. Official recognition, public listing and access are separate choices.
- Listed worlds can find one another. A world can be unlisted and still be reachable. Passwords and
  invitations apply to visitors; hiding a listing is not an account admission policy.
- Custom mechanics and integrations require development. Event mechanics are supplied by the setting.
  There is no universal engine switch that turns any ruleset on.
- Players join through a browser. The team running the world needs hosting and someone to maintain it.
  Creating a full setting requires more than drawing a map.

## First adversarial pass

Separate reviews considered setting owners, smaller groups and invited players. A visual designer
reviewed the rendered desktop and phone layouts. A separate visual reviewer received screenshots
before reading the intended positioning. Their common finding was that the page still looked mainly
like a cozy game for a local organizer, with the engine's creative scope explained much later.

The first rendered revision had concrete defects:

- On a 390 by 844 viewport, the creator action began at about 804 pixels and was cut off. On a 320 by
  740 viewport, even the trial action began below the first screen.
- Longer hero text crossed bright terrain. Reviewer samples fell below the required 4.5 to 1 contrast.
- In the three-setting phone fixture, the campfire began more than 6,000 pixels down a page over
  13,000 pixels tall. The builder and creator instructions arrived later still.
- The diagram treated "Official", "Public" and "By invitation" as separate types of world. Those
  labels describe different decisions and can apply to the same world.
- Tall, narrow mobile cards cropped the people out of a community scene. The diagram's connectors
  disappeared, weakening the relationship it was meant to explain.
- A large hypothetical archive example introduced a second story before the mill mystery had paid
  off. The real builder and staff controls were more persuasive evidence than another paragraph.

## The visual idea

Show the same square as its author and as a player. The existing builder and evening images show the
same well, stalls, benches and lamps. A deliberate change between those views connects the work of
building with the social experience it creates.

The warm square is the focal point. Text sits on a readable dark field. The creator path is the main
action; settings are the handoff for local organizers; the player invitation remains easy to find.
The town is part of the explanation, rather than a background underneath long text.

Three approaches were compared:

| Approach                              | Strength                                                         | Limitation                                             | Decision                                                          |
| ------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------- |
| The square in the builder and in play | Uses real engine images to connect authorship with a lived place | Needs clear controls and intentional framing on phones | Main visual idea                                                  |
| An atlas of actual settings           | Demonstrates the range of games already built                    | Depends on published records and available artwork     | Use as a short early proof and handoff                            |
| A small mill mystery                  | Makes social play, persistence and rules concrete                | A long scripted scene could look like the main product | Keep one short campfire and carry its door into the rules example |

The scene does not autoplay, trap scrolling or need sound. Its controls work from the keyboard, have
visible selected states and respect reduced motion. Scripted replies are identified as written lines
that stay on the page. The trial is a separate action, not the scene pretending to be a live game.

## Page order

1. The author promise, three distinct routes, and the square in play and in the builder.
2. Several scenes at once: a meeting in the hall and a conversation in the courtyard, with an optional recording.
3. The mill door: a key works with the engine; a developer can add a setting's skill or resource rule.
4. One setting and separately run worlds, with independent official, listing and visitor labels.
5. Creating a setting: what comes ready, what needs code, the starter project and hosting guidance.
6. Up to three actual published settings, with full notices, honest availability and a link to the directory.
7. A few social details that make people return, with staff and safety visible.
8. Expandable feature inventory, player instructions and art information.

The author guidance must appear before the long feature inventory. The main narrative should have a
small number of substantial visual moments, rather than another row of similarly weighted cards.

## Several conversations

The opening links to a spatial voice example. A meeting about bridge repairs carries on in the hall
while two characters compare a letter in the courtyard. A character walks to a clicked or tapped
place, or moves with arrow keys and WASD while the scene has focus. Furniture, people and walls block
walking. The wooden door starts closed and must be opened to cross. A destination across a closed
door takes the character to their side of it. Moving changes the mix without restarting the scene.
The benefit is that a group can play several scenes at once, with nearby events still part of the place.

Playback starts only after pressing Play and loops until stopped. All speech recordings share one audio
clock so the conversations stay together across loops. The recorded voices use the engine's distance,
direction and wooden-door hearing model. Standing still beside either side for 1.5 seconds improves
hearing through the closed door, as it does in a town. Opening the door or moving resets listening.
Closing is refused while the character
occupies the doorway. This is a staged example with generated voices, not a live conversation. It needs
no microphone.

The hall is laid out around its meeting. The fire, on the back wall, is what people see first. The two
volunteers sit at a map of the repairs, and two stools stand free for whoever joins. The open floor by the
door is for walking and listening. Outside, one lamp lights the way in, and the friends read their letter on
a bench under the apple tree. `packages/theme/tools/voice-scene.py` draws the picture; with `--bounds` it
prints what each thing covers, for the obstacles in `about-voice-world.ts`. Voices and speaking marks both
take their places from `SPEAKER_POINTS` there.

The pictured door is a keyboard-accessible button, at least 24 by 44 pixels. Phones hand a tap near a button
to that button, so the scene goes by where the finger was: a tap beside the door walks there. Door and listening
actions happen in the scene; the duplicate toolbar buttons have been removed. Play and Stop have a
decorative icon before their text label. With sound enabled, opening and closing use the town's existing
wooden-door effects, heard from the door's position. The listener turns toward the door while
listening from either side. Walking faces the direction of travel. Touch scrolling stays available,
and movement stops when focus leaves the scene or the page is hidden.

A visible hearth supplies a quiet, located fire loop. Light wind fills the courtyard and is muffled
indoors by the wall and door. Both start after Play, stop with the voices, and have a shared Fire & wind
switch. An unavailable background recording leaves the conversations playing. The engine's sound-path
model routes voices and the fire through the doorway rather than directly through the wall.

The dialogue uses a common loop with room for both volunteers to answer the hall's question.
Oversized gaps between turns and quiet gaps inside the hall speech
were shortened without changing the original words or voices, including the pauses around “are” in
“What we need are a few willing hands.” The right-hand volunteer uses the selected fourth audition
recording, “I'll bring my tools.” The left-hand volunteer uses the selected first audition's voice for
“I can help tomorrow.” Each has a located source, caption and speaking mark. Earlier rejected takes
remain disabled and excluded from playback, captions, the transcript and audio permissions; their
files and review history are retained.
The versioned recordings and their captions share
`speech-timing.json`, which also records the source edits.

Speaking marks follow each original voice before distance or door muffling, so visitors can identify
someone talking faintly on the other side. They clear during pauses and when sound stops. More than
one person can be marked at once. The marks do not pulse or add motion.

Separate Hall and Courtyard captions and a readable transcript explain the scene without sound. The
art and explanation remain visible without scripts. The first-evening instructions also invite players
to walk closer to join a conversation or step away with someone. The earlier measurements below
describe the page before this addition.

An adversarial review of the first audio example found four problems: too much content before Play
on a phone, overlapping captions that hid which conversation a line belonged to, a listener route
through an unexplained closed door, and a quiet loop tail that could look like distance taking voices
away. The revision puts the controls close to the artwork, separates the captions, shows a traversable
doorway and keeps pauses distinct from changes in hearing. The working closed door now keeps the
listener on their side until opened, making listening from either side part of the example. These are design critiques, not player
research findings.

The rendered revision was checked at 320, 390, 600, 768, 1024 and 1440 pixels, and with text enlarged
to 200%. The adversarial browser pass found inherited page-header spacing inside the caption cards;
the caption headings now reset that spacing. Play is visible about 462 pixels from the section's top
on a 390-pixel phone. These measurements preceded the walking controls.

The browser check also observed three sources starting at the same audio-clock time and continuing
past two loops without being restarted. Moving the listener changes their gains without resetting the
conversation. Stop ends the recordings, replay uses cached recordings, and a failed download offers a
visible retry. No recordings are requested before Play. The final visual review found no remaining
material usability blocker; these checks do not replace listening and playtesting with real people.

The walking revision received fresh movement and browser reviews. Furniture-corner and narrow-gap
findings were fixed, then 12,784 routes completed without missed targets, stalls or invalid positions.
The browser pass checked click, keyboard and real touch input, both listening sides, occupied-door
refusal, independent fire and wind loops, failed downloads, cached replay and hidden-page cleanup.
It found no overflow from 320 to 1440 pixels or at 200% text, and the no-script fallback worked.
Audio validation used browser measurements; subjective listening was unavailable.

## Second adversarial pass

The first visual prototype made the three routes clear and moved the square into the opening, but
reviewers challenged it again against the primary audience. A setting directory aimed at local hosts
still came before the author's concrete example. Longer notices or a larger catalog made that problem
worse. The mill door and author guidance now come first. Homepage previews are limited after publication
filtering, and every displayed notice remains intact.

The square now has a visible caption explaining that both views show the same place. The builder's
five townsperson markers provide a concrete link to the people at the fire. The scripted disclosure
comes before the input, and the end of the exchange offers a link to the mill-door example. Long replies
use ordinary document flow rather than bubbles that can overlap controls.

A separate claims and interaction review found two functional issues:

- The game probes the home page with a short HEAD request before sending a new visitor to it. Reading
  the directory during that probe could cause the game to skip the page. HEAD now answers without a
  directory read. GET gives optional examples one second, then renders the page without them if needed.
- Help links use `#steps`. Putting that target on a closed disclosure left the instructions hidden.
  The target now sits inside it, so the browser reveals the instructions on arrival, with or without
  the scene script.

The review checked the door, letter, visitor and event claims against the implementation. A letter
left on the ground can remain for a week and have its seal broken by another character. The page does
not present its hypothetical lockpicking rule as an existing universal mechanic.

Core audience research, design and implementation used `gpt-6.3-astra` with `max` reasoning. A separate
`gpt-6.1-terra` provided cold visual reviews. These are design critiques, not measured audience reactions.

## Final independent pass and checks

A fresh reviewer received the rendered page without the earlier reviews. It correctly identified the
setting owner as the main audience, the directory as the path for local groups, and the trial and login
as the player paths. It found no remaining major layout or comprehension issue. Its useful refinement
was to connect the mill rule to the chapter and troupe explicitly; the final copy does so while keeping
each world's keys and guest lists separate.

The visual checks used both generic records and a private layout fixture with existing project logos.
That fixture checked visual variety only. Its descriptions and availability were illustrative; it was
not the live public directory. No game art or names were added to the engine.

Measured results for the generic three-setting fixture at 390 by 844:

| Measure                                   | First revision                           | Final revision |
| ----------------------------------------- | ---------------------------------------- | -------------- |
| Bottom of the main creator action         | About 863 pixels, below the first screen | 354 pixels     |
| Start of the campfire                     | About 6,161 pixels                       | 556 pixels     |
| Total page height with disclosures closed | About 13,752 pixels                      | 5,852 pixels   |

The browser checks covered widths of 320, 390, 600, 601, 768, 1024, 1280 and 1440 pixels, then additional
desktop widths around a caption contrast defect. They exercised native view switching, keyboard focus,
long replies, three replies and reset, strict script policy, reduced motion, no scripts, Help fragments
and enlarged text. There was no horizontal overflow or clipped content in the tested layouts.

The caption had one low-contrast glyph over a sky fleck at 1068 pixels wide. A solid dark backing fixed
it. The corrected caption measured 14.97 to 1 at the affected widths. The lowest sampled text elsewhere
was 5.41 to 1 in the book's small headings. The hero heading and introduction measured at least 11.35 to 1
in the main viewport checks.

All package checks passed: workspace formatting and lint, RPGJS types and 227 tests, and 175 API test
files with 2,499 tests. The full API command was
`pnpm --filter ./packages/api exec vitest run --testTimeout=30000`; the longer timeout accommodates the
bulk-file storage test on the review machine. The page and directory tests were checked again after
the final text and caption changes.

## Evidence and limits

Actual setting records are evidence of the engine's range. Names, descriptions, banners and notices
come from the published directory. Hidden records never reach the browser. Directory home pages are
not cached, so a hidden setting is removed on the next request. A record without a home remains marked
as coming soon.

A hypothetical coded door rule is an explanation, not proof that a browser-side demonstration enforces
game mechanics. The same distinction applies to a scripted campfire exchange and a live world.

Existing art is sufficient for the design. No new game-specific art or names belong in the engine.
The setting's own presentation belongs in its files and public directory record.

## What the later passes must challenge

- Can a cold reader tell who creates a setting and who runs a world in an existing one?
- Does the main author action fit in an ordinary narrow phone viewport, with text allowed to grow?
- Can the square communicate authorship and social play before a reader learns the terminology?
- Are all three paths available when appropriate, without links to a directory absent from this site?
- Does the world example avoid implying shared character sheets, inventory or automatic canon?
- Are optional rules and event features described as the setting's work?
- Do short and long campfire replies remain readable without colliding with controls?
- Does every interactive element work with a keyboard, reduced motion and scripts disabled?
- Is text readable at 4.5 to 1, including the hero, diagram labels, controls and quiet text?
- Do the setting cards remain useful without images, with long names, or while coming soon?
- Can a setting be hidden between requests without its old content remaining in the page?

The stopping condition is that independent reviews find no unresolved major audience, truthfulness,
accessibility or layout problem. Smaller aesthetic preferences are recorded rather than driving
endless revisions. Automated reviews do not replace a later walkthrough with real setting owners,
local organizers and players.

## Reference checks

The review also checked how other products distinguish authoring and play. Foundry's
[system development guide](https://foundryvtt.com/article/system-development/) gives creating a game
system its own path, separate from running a world. [Alchemy's home page](https://alchemyrpg.com/)
uses an immersive scene as its central pitch. WorkAdventure documents
[map scripting](https://docs.workadventu.re/developer/map-scripting/) separately from the experience
of joining a place. These are reference points for clear roles and visible product evidence, not
claims of feature equivalence or templates to copy.
