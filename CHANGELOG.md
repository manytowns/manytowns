# Changelog

What changed for people who play or run a game, newest first.

## [Unreleased] (follows 0.4.2)

### Changed

- **Town plans belong to the game.** The engine no longer supplies a starter town or street. Games
  that imported those factories must keep their plans locally and set their arrival address.
  `maps.templates` supplies repeatable editor starts; without it the editor offers empty ground.
  Saved maps and their rooms stay as they are. See [the game map contract](docs/a-game.md#maps-and-editor-templates).
- **Before updating a copied Anytown:** copy its game-owned `src/maps`, `src/towns.ts` and `src/game.ts`
  changes, and check that the game builds before migrating its database. Imports of the removed engine
  starter factories must be changed first. Games using compiler sandbox, settlement, outpost or Shelter
  recipes keep their own copies and canonical room paths; saved claims and placements must stay.
- Normal compiler builds no longer emit proof rooms or the art gallery. Those require an explicit
  diagnostic build. A build without a game-owned town or rooms emits no room maps.
- Existing towns keep absent or retired greeters absent on restart. Fresh setup records a retryable
  receipt with its first map. API images check game imports before they can run database startup.
- **To update:** the database stays as it is, and no map has to be built again. A game with Anytown's `start.sh` and
  `docker-compose.blank.yml`, or with the light world, has nothing to do for sign-in.
- **A game that leaves `docker-compose.blank.yml` out** makes its sign-in containers anew, so that they read the new list
  of addresses: `docker compose up -d --force-recreate authentik-worker authentik-server`.
- **A game with its own copy of `app-forward-auth.yaml`, or its own sign-in,** lets these through: `/chat/npc/report`,
  `/chat/npc/place`, `/chat/npc/figures`, `/chat/npc/figures.json` and `/chat/npc/figure/in`. Without them staff can't
  place figures.
- **A game that sends people in with `POST /walk-ons`:** they now walk around walls, furniture and shut doors, and stay
  where they are when there is no way. Check where yours start and where they go.
- **A game that answers `npcs.whyNotPlay`:** it is now asked about cast members and ready-made kinds too. Answer `null`
  for an id you don't know.

### Added

- Staff can place several NPC figures in a room, select and direct them on the map, and step in or out where
  they stand. Walking goes around walls and shut doors. Games can place and direct figures too; reports name
  who placed and last moved them. Map controls keep phone and keyboard alternatives.
- A game can ask `figures.canSee` about somebody by their `id`, and a placed figure keeps its `id` while it is played or
  taken over.

## [0.4.2] - 2026-12-31

### Changed

- **To update:** a game has to change nothing. The database stays as it is, and no map has to be built again.
- A setting's page for group organizers speaks of games and groups instead of only chapters, and links to the setting's
  website at its foot too.

### Added

- A game's navigation map can show its published streets, buildings and placed props behind the
  place markers. Only approved public outdoor rooms are drawn. Pictures refresh when published maps
  or art change; missing art keeps the simple map and place list available.
- Props can declare a measured supporting surface in world pixels. Small things placed on it keep
  that height and follow the carrier without adding ground blocking, even on one-row tables.
- The home page demonstrates several conversations happening in one place. Walk a character by click, tap or keyboard
  to hear distance and direction, open or close the pictured door, and pause beside it to listen through it. Recorded
  speakers have captions and speaking marks; a fire and light wind complete the scene. It is set in a furnished hall
  in the evening, with a meeting round a map, and a courtyard with a bench under an apple tree.

### Fixed

- Explicit item fits retain their proportions and pad their frames upward to whole tiles. Untouched
  import definitions keep their existing sizes.

## [0.4.1] - 2026-12-31

### Changed

- **To update:** a game has to change nothing.

### Added

- The room builder can use a game's configured plain or joining floors and paired wall/ceiling sets.
  Saved rooms keep stable finish IDs. If a pack is removed, the editor keeps the room's shape and
  offers built-in finishes in its place.
- Organizer pages can link a detail image to a separate full-screen capture.

### Fixed

- Homepage cards link to each setting with "Explore setting", including settings without a public world-list address.
- An organizer image without a separate full view uses the label "View image".

## [0.4.0] - 2026-12-31

### Changed

- **To update:** back up before applying engine migration 0013, which adds organizer profiles and a private inquiry inbox.
  A game with its own migration history must add the matching migration. Existing directory entries keep working;
  enabling an organizer profile is a separate staff action. No map needs to be rebuilt.
- The public world list leaves what counts in the wider game to the setting’s staff.

### Added

- **Published settings have pages for group organizers.** A setting can supply its intended audience, actual product
  images, implemented staff workflows, adoption questions and a demo or pilot offer. Player links stay separate.
- **Private demo and pilot requests.** Enabled pages offer an on-site form and a protected directory staff inbox.
  Organization evaluations use a separate path. Requests expose no team address and do not send automatic email.
- Maps has a sound library for a game's approved recordings. Staff can preview and place room beds, localized sources,
  sound areas and occasional cues, adjust their levels, and bind them to events declared by the game. Assignments
  follow the map's draft and publish workflow; games retain control of who hears them.
- Staff can browse props by family, origin and pack, see what is included and who may place it, and keep using the table
  for bulk changes. Add art separates personal uploads from pack preparation; importing does not activate a pack.
- Hosts can supply checked origin and pack metadata for the prop browser and open the matching pack preparation.
  Review bundles retain omission and source-baseline evidence; a preparation-only import makes art outputs without
  approving them for use.

## [0.3.1] - 2026-12-31

### Changed

- **To update:** a game has to change nothing.

### Fixed

- Setting-card credits can use named HTTPS links to the complete artists' notices. Updated pictures and fonts get new
  filenames, so caches that ignore query strings do not keep showing the old files.

## [0.3.0] - 2026-12-31

### Added

- **A choice of interaction controls on phones.** Settings offers a bottom prompt or a thumb button
  opposite the movement stick. Games can suggest a layout with `ui.interactionPrompt.touchLayout`,
  and worlds can override it with `MOBILE_INTERACTION_LAYOUT`. A player's choice takes precedence.
- **A setting's card can have a second picture in front of the first**, see-through and in the same shape, one for
  computers and one for phones. Each stays a file of its own, so people under one license can stand in a place under
  another. Staff of the world that keeps the directory add and remove it with the card's other pictures.
- **Long credits under a setting's card fold up.** The first line of its notice shows, and "Full credits" opens the lines
  after it. A notice of one line shows as before.
- **A shared Map screen** shows the places a player can reach. A game can supply its own map and objectives.
- **Games can bring room music, ambience and sound cues**, with separate volume controls for players.

### Changed

- **To update:** a game has to change nothing, and no map has to be built again. The database changes by itself (0012 lets
  `listed_setting_files` hold `front` and `phone-front`), so make a backup first.

### Fixed

- On a phone held upright, the interaction prompt stays at the bottom instead of covering the character.
  The prompt, movement stick and small panels leave room for each other.
- On a small tablet, the words on a setting's card no longer cover the middle of its picture.
- Staff handouts and NPC replies keep their drafts in the browser when closed, until saved, mailed or discarded.
- Paper search and type filters stay visible when fewer papers remain, so they can be cleared.
- The Items tab loads an empty bag when a game has no inventory of its own.
- In Props, "In the room" lets keyboard users pick existing furniture, move or remove it, cancel, and undo.

## [0.2.2] - 2026-12-30

### Changed

- **To update:** a game has to change nothing.
- **The Manytowns home page shows what setting authors can build.** Switch between the same square in play and in
  the builder, try a short campfire scene, and see how a setting's rules fit its world. Authors, groups choosing a
  setting and players have separate paths. Published settings keep their own pictures and notices. The page still
  opens when the directory is slow, and Help links open the first steps for players.
- **Better-looking townspeople.** A new NPC, a visitor or a new character in the look editor gets a look by chance. They
  are now dressed with a plan: NPCs like a farmer, a smith, a cook, a clerk or a neighbor, players in everyday clothes in
  calm colors. There are all skins, women and men, teens and old people. Nobody gets hooves or armor any more.
- People who have a look already keep it. A game's own clothes and hair, and what its look guide says, count as before.
- An NPC staff make starts with any body, not always a man's.

### Added

- The greeter of a first town can have a `look` of their own. See "People without a look of their own" in `docs/art.md`.

### Fixed

- On small screens, the look editor keeps section and action names readable, with buttons easier to tap on phones.
- Unsaved home names and shop offers survive changes to access, signs and keys. Saving one field keeps other drafts.
- A look guide with a `defaultTint` and no `allowedTints` starts people with that skin. They got "amber".

- In a fresh copy, `regen-assets.py` stopped halfway for a missing file. It now stops at once and names the command to run
  first.

## [0.2.1] - 2026-12-30

### Added

- **Sloped roofs that turn corners.** "Roof shape" makes the roof of a block slope, with gables or on every side, in ten
  shingles. Set parts of one height against each other for an L, a T, a U or a house round a yard, and the roof joins by
  itself. A higher part rises out of it as a tower.
- **Damaged and collapsed buildings.** In the map maker a flat block can have a corner or the middle of its front fallen
  down, with rubble and dark rooms behind it, and holes in its roof and cracks in its walls. It works with every brick, on
  floors on top, and with your own walls once you run `dropped-art` again. That also gives round and angled corners of your
  own walls the same color as the rest.
- **Roofs people can walk on.** Tick "People can walk on the roof" at a flat block in the map maker, and it is a terrace, a
  rooftop bar or a lookout. A ladder goes up its front, or a door of a floor on top leads out onto it. The edge keeps
  people from falling. Chairs, props, ways out and arrivals can be up there. Whoever is on a roof and whoever is behind the
  building aren't in each other's way.
- People go up and down a ladder by walking against it, with SPACE, by touch, or by pressing the roof they want to be on.
  Voices carry between a roof and the street. Nobody climbs in a wheelchair or while they drag somebody, so give a
  roof that matters a door as well.
- `figures.in` tells your game with `z` who is on a roof. Without such roofs nothing changes, and maps don't have to be
  built again.
- **Things hang on walls and stand on flat roofs in the map maker.** Put a sign on a wall or a tank on a roof, and it
  goes where the building goes, up and down with it too. A wide one moves a tile aside to fit. Anything but trees, cars
  and whole house fronts can stand on a flat roof. Up there nothing is in people's way, except on a roof they walk on.
- **29 new things for walls and roofs**: awnings, sign boards to leave blank, downpipes, wall ladders, vents, a satellite
  dish, solar panels, a billboard, a steel tank and more. Many of them can be dragged to size. The ladders are for show.
- **Balconies and fire escapes on flat blocks**, with walls 8 tiles high or more. On a part that stands on another's roof,
  they hang where its wall can be seen.
- **Ladders, ziplines, ropes and rubble people can cross.** "Ladders and ropes" in the map maker (L): drag from where it
  starts to where it ends. A ladder goes up a cliff, a rope or zipline over water or from a roof to the street, and in one
  column a rope hangs straight down. Rubble is climbed over. One can be for one way only.
- Press the mark at an end, or SPACE beside it, and your figure goes there and over, for everybody to see. Pressing a spot
  on the other side works too. NPCs take crossings on the ground when that is shorter. Nobody crosses in a wheelchair or
  while they drag somebody.
- A game can say why somebody can't cross and hear when they did (`rooms.crossings`), and list the crossings in a room or
  send somebody over one (`figures.crossings`, `figures.cross`). See "Ladders, ropes and other crossings" in
  `docs/a-game.md`. A game that wants none of it does nothing.
- **A game can bring finished sheets**, its own or in place of the engine's, and the build leaves their colors as they are.
  `props/finished.json` in the game's folder names them. See "Finished sheets" in `docs/art.md`.

### Changed

- **To update:** a game has to change nothing. The database stays as it is, and no map has to be built again.
- 29 more names of props are taken: `AWNING_PLAIN_` with `GREEN`, `SLATE`, `WINE`; `AWNING_STRIPED_` with `BLUE`, `GREEN`,
  `MUSTARD`, `RED`; `SIGN_BOARD_` with `BLACK`, `CREAM`, `GREEN`, `RED`; `SIGN_BLADE_` with `BLUE`, `RED`; and those in the
  next line. If a prop of your own has one of them, the start stops and says which: give yours another name.
- `WALL_` with `AIR_CONDITIONER`, `DISH`, `DOWNPIPE_GREY`, `DOWNPIPE_RUST`, `LADDER_STEEL`, `LADDER_WOOD`, `METER_BOX`, `PIPES`,
  `VENT_GRILLE`; `ROOFTOP_` with `ANTENNA`, `BILLBOARD`, `DISH`, `DUCT`, `FAN`, `SOLAR_PANELS`, `STEEL_TANK`.
- **Visitors can say something at the fire on the page about Manytowns.** The box is now at the end of the page, takes real
  words, and somebody at the fire answers with a written line. It says that nobody reads it. The words stay in the
  browser. The page may run this one script and no other. The scene at the top ends on a button into the town.

### Fixed

- On a slow computer or phone, somebody who pressed where to go sometimes stopped on the way.
- A game that prepares a map release from the full art can do so again. Since 0.2.0, `regen-assets.py` stopped with "pack
  definitions changed", because two files disagreed about the sheet of garden pieces. No picture changed.

## [0.2.0] - 2026-12-30

### Added

- **One command backs up a town, and one puts it back**, on the same computer or another: `scripts/backup.sh` and
  `scripts/restore.sh`. People can play while a backup is made. Copies made with the commands that were in the guide lack
  what rooms remember, the pictures sent with reports and who may read the database, so make a new one. See "Looking
  after it" in `docs/running.md`.
- **Darts at the tables**, for two to five, from 101, 301 or 501. Point at the board, press and hold for power, and let go
  to throw. The aim loops around that point. On a phone, where and how long you press is the throw. "Just throw" needs no
  timing.
- **Arm wrestling at the tables**, for two. Holding the button pushes and costs breath, letting go braces and gets it
  back. A tired arm is a weak one, and both can see how tired the other is. A tap works like holding, for people who
  can't hold a button down.
- Both can be played with others or against the computer, for fun, for something you name or for local currency. The look
  of a game can bring a dartboard, `board-darts`, and other names for the two games.
- A game can make some arms stronger or let them last longer, by what it knows of a character: `arm` in its `tables`
  gives each player a `strength` and a `stamina` from 0 to 3. The other player sees them. Without it all arms are the
  same.
- **Werewolf at the tables**, for 5 to 12 people. The table runs it: it deals the roles, keeps the time and counts the
  votes, so that nobody has to sit out. Nothing on a screen gives away who does something at night. Two wolves can
  write to each other then. Their lines are kept as whispers are, and can be reported in the same way. Voice stays on
  at night, and everybody near hears it.
- Werewolf can be filled up with computer players, so that a few people are enough, or one. It is off unless whoever
  starts the table chooses it. They are always marked as computer players and know only what a person in their seat
  would. They hear the ready-made lines that people press at the table, not voice or chat.
- **A game can make another story of it.** Its look can rename werewolf, its roles and both sides, put what is said in
  other words, and bring a picture for each role. See "The game tables" in `packages/theme/README.md`.
- **Raffles at the tables.** Whoever starts one names a prize, or sets what a ticket costs in local currency and the
  tickets make the prize. Up to 60 people take tickets, and they can walk away: the raffle waits for a day. There can be
  one to three winners, and half of the pot can go to whoever runs it.
- **Roulette and slot machines**, for games that have them on their list in `tables.games`. Nobody can play them otherwise,
  because they raise the age a game is rated for in some countries. The bank at the wheel goes round the table, or
  the computer holds it. Each machine says how much it pays back in the long run, and the house rules pick how much.
  For local currency, the machines need a house to pay it.
- A game's look can bring its own pictures and names for the reels: `reel-cherry` and so on.
- **What people play for at the tables can move by itself.** A game that answers `purse.pay` is asked to move local
  currency after each round, instead of staff doing it afterwards. With `purse.house` too, people can play twenty-one
  and crown and anchor against the house for local currency. `over` tells a game who won each round, so it can hand over
  an item. See "Playing at the tables for something of your game's own" in `docs/a-game.md`. All of it is pretend.
- **Tournaments.** Staff set one up at any game table: a game, how many sit together, and a prize in words. People
  sign up, the engine draws who plays whom, and everybody can see the rounds and who is winning. Matches can be played
  at any table in town. The inbox says when somebody has a match to play, and who won.
- **Watching.** Walking up to a table shows who plays there and what. Those who play see who is watching. A win shows over
  the winner's head for a moment, for everybody in the room.
- **Rules for each table.** Staff can give a table a name, a line to read, a color and a dealer's name, and pick its games,
  what can be played for and the highest bet.
- **Hearts, dominoes and backgammon at the tables**, with others or against the computer. Hearts takes three to five:
  computer players fill the empty seats, and play on for whoever leaves. A line of dominoes turns at the edges, so all
  of it fits on a phone. In backgammon a whole throw can be taken back until it is done. Hearts and dominoes can be
  played for local currency too.
- A game can bring its own dominoes, backgammon board and pieces. Hearts uses its cards. See "The game tables" in
  `packages/theme/README.md`.
- **Tarot readings at the tables.** One player reads the cards, another wants to know something, and everybody at the
  table sees what comes up. There are six ways to lay the cards, from one card to a Celtic Cross. The reader sees a few
  words on what each card can mean and can hide them. Nobody wins, and nothing is played for. Cards that come upside
  down are a house rule. The deck is the one Pamela Colman Smith drew in 1909.
- **Staff can set which cards come up**, for a scene. Only staff see that it was done, it is kept with the table's
  record, and "How it works" at the table tells every player that it can happen.
- **A setting can bring its own deck**: other names and hints for some cards, its own pictures, its own ways to lay the
  cards, or a whole deck. See "A tarot deck" in `packages/theme/README.md`.
- **Looking around while held still.** While a script holds a player still, such as in a fight, the arrow keys and WASD
  move the view over the map. It goes back to the player when they may walk again, unless a script had turned it.
- `WA.camera.panBy(dx, dy)` moves the view at once by a distance on the map, so a page can let people drag it. See
  "Looking around" in `docs/a-game.md`.
- **Food, beds and everyday things in every town**, 147 pieces: bread, pies, warm meals, fruit and vegetables loose and in
  crates, meat, fish and cheese; double and single beds, bar stools, a grandfather clock, planters, bouquets, pictures,
  mirrors and what lies on a table. They are out of LPC Revised by Eliza Wyatt and others. Food has a shelf of its own,
  "Food & Meals".
- **Fruit trees, garden crops, chickens, a beehive and a rowing boat in every town**, 20 pieces. The chickens peck. They
  are by bluecarrot16, Daniel Eddeland and others; `ART-CREDITS.md` has every name.
- **Market stalls with cloth roofs**, six of them: bread, fruit and vegetables, cheese, and empty ones in red, green and
  blue to set your own goods out on.
- **Packs of props that a game can turn on**: `castles` (117 pieces), `coast` (82, with a lighthouse that shines), `farms`
  (196, with barns, crops, a windmill that turns and animals that graze), `holidays` (58, for winter, Halloween,
  birthdays and Pride), `offices` (50), `modern-kitchens` (20) and `shops` (32). They are off until a game names them:
  `readGameProps("mytown", { themes: ["offices"] })`. See "Packs of props a game can turn on" in `docs/art.md`.
- **Who made the packs' art**: Eliza Wyatt and others, out of LPC Revised, and for farms and fish bluecarrot16, Daniel
  Eddeland and others. 85 pieces were made for Manytowns with AI tools. Every name is in `ART-CREDITS.md`.
- **Eight more weapons to swing**, for games with fights: longsword, rapier, saber, glow sword, mace, flail, halberd and
  scythe. `swingOf("longsword")` in `packages/api/src/chat/rp-moves.ts` is such an attack. They are drawn by Johannes
  Sjölund, Benjamin K. Smith, bluecarrot16, Daniel Eddeland and others. A site that is already running gets them by
  running `scripts/get-character-parts.sh` again; without them the arm swings and nothing is seen in it.
- **A game's own things can be dragged to size on a map**, such as its rugs, couches, pews and counters. `stretch` in its
  `regions.json` says which ways one stretches, how many tiles at each end stay as they are, and how small and large it
  can be. What is between the ends repeats, and so do its seats. See "Things that are dragged to size" in `docs/art.md`.
- The size of such a thing can be changed after it is put down. In `castles`, two banquet tables and the steps for a
  throne are dragged out this way. Other props and saved maps stay as they are.
- **A door can be put in an opening**, such as the one in a cell's bars, and shuts it. A way drawn there says who gets
  through.
- **A game can give letters, papers and keys its own look.** Its `theme.json` sets the desk's picture and size, the
  colors of buttons, tabs, headings and ink, and the fonts. A `letters` folder in its theme can bring its own papers,
  envelope, seal, marks and icons, and it can swap or rename the handwritings. What it leaves out stays as it was. See
  "Letters, papers and keys" in `packages/theme/README.md`.
- **A game's look reaches the game tables too, and the last few screens.** Its `theme.json` sets the colors of cards,
  dice, dominoes, boards, pieces, the wheel, what is chosen, and the paper that a hosted game hands out. Banners and the
  signs over the lobby's doors follow its colors, and the signs its font. In a light look, the cloths that staff choose
  from are light too. See "The game tables" in `packages/theme/README.md`.
- **Staff can publish all new props at once**, with one button on the staff page for props. Those that staff took back
  stay as they are.
- **A skill that throws a die again works in liar's dice and in crown and anchor.** A game that answers `bend` in its
  `tables` already has to do nothing for it. In liar's dice it changes one of your own dice on your turn, once a round,
  and the others see that you did it but not what came up. In crown and anchor the bets are paid up to 15 seconds later,
  only when somebody who bet can still use it. See "A skill that changes a card or a die" in `docs/a-game.md`.
- **A game can bring several decks of cards**, each with its own faces, back and names for the suits. Whoever starts a game
  of cards picks one, with the plain deck still there. Each deck is a folder in `decks/` in the game's look. A game with
  cards in `table/` has nothing to do and looks as before. See "Decks to pick from" in `packages/theme/README.md`.
- **Furnishing a home is easier on a phone.** While something is picked, Props is a slim bar at the bottom, and the
  back wall is in sight. Drag the thing and it moves as far as your thumb, or move it a little with four arrows. Drag
  the map to look around. The view goes back with "Done", or when you walk. The stick and a game's small pages step aside
  meanwhile. On a computer, the arrow keys and Enter work too, and the mouse drags the map. A game has to do nothing.
- **Your own art sheets become props by themselves.** Put art you bought or downloaded in the `dropped-art` folder, and
  every thing on every sheet is in the map maker, with a shelf for each folder. Ground tiles join up at their edges, with
  a brush under Ground, "Your own", and walls can be as wide and as high as you lay them. The pictures stay on your
  computer and out of git. See "Your own sheets" in `docs/art.md`.
- A page, `dropped-art/look.html`, shows what was found on each sheet. Name things there, and put right what was cut wrong,
  or is too small or too large beside people. In the file beside a sheet, `tile` gives one thing any size.
- **Things that come in several looks and facings are one entry in the map maker**, the engine's own too: the furniture
  shelf goes from 357 pictures to 68. Pick a chair, then its color and which way it faces, also when it is on the map
  already. Props keep their names, so maps stay as they are. One that staff gave another name is listed by itself. For
  your own art, say what belongs together with `group`, `look` and `facing`. See "Looks and facings" in `docs/art.md`.
- **Buildings of your own walls and roofs.** The walls on RPG Maker's `A4` sheets in `dropped-art` can be picked for each
  floor of a building in the map maker, under any roof. A roof can be cut from a picture of a house and is then as long
  as the building. See "Your own sheets" in `docs/art.md`. Other sheets of ground can say the same, with `builds` and
  `roofs`.
- **Your sheets say what could be made larger.** A table, pillar or fence whose middle repeats, or a picture that could be
  ground, is found by itself. `dropped-art/look.html` shows it larger and asks. Nothing is done before you say yes. See
  "Your own sheets" in `docs/art.md`, also for sheets that you put in before.
- **Bunkers and other flat blocks.** A new shape in the map maker's Buildings: a plain box with one wall, 2 to 12 tiles
  high, and its whole flat roof over it. Slits and small windows are in rows. The roof is tar, gravel or clay, or ground of
  your own, such as concrete slabs or planks.
- **Buildings of several parts.** "Add a part" in the map maker sets a wing, an annex or a shed against a building, each
  with its own size, walls, roof, door and windows. Drag one on the map to move only that part. Flat blocks of one height
  share one roof, so they make an L, a U or a ring round a yard. What is nearer covers what is behind it.
- **Floors on top.** "Add a floor on top" puts a smaller, higher block on the roof of a flat one. It moves and rises with
  what it stands on.
- **Angled and round walls.** "Corners" in the map maker cuts off the corners of a flat block or makes them round, up to a
  whole round tower, in every brick and in your own walls and roofs. People can walk close past them. Run `dropped-art`
  again to have them for walls of your own.
- **Another wall higher up.** A flat block can have up to three kinds of wall, one over the other, such as stone below and
  brick above, each as high as you like, with a line of stone between them. It works with angled and round corners, on
  floors on top and with your own walls. Windows get a row in each.
- **Shapes to start a building from.** Buildings in the map maker shows eight as pictures, in the walls and roof you have
  chosen: a round tower, an L, a house round a yard, stepped floors, a bunker with a turret, a keep with four towers, an
  eight-sided hall and a house with an annex. Change them as any other building. "Same walls and roof on every part" does
  all parts at once.
- **Keep your own buildings.** "Save as a shape" on a building keeps it for every map of the town, with what hangs on its
  walls and stands on its roof.
- **Your own doors and windows for buildings.** Say in `dropped-art/look.html` that a thing is a door or a window, or write
  `hangs` in the file beside its sheet, and every building can have it. The map maker shows your own walls, roofs, doors
  and windows as pictures. A game or a setting can list windows as well as doors in `props/pieces.json`.
- A game takes in what was made of `dropped-art` with `droppedArt: true` in `readGameProps`. Anytown does that.
- Props and ground of a game's own can have a `label`, which is what people read, and a sheet of ground a `shelf`. A
  sheet of ground can hold grounds that join up (`joining`).
- **A game's server can see where people stand**: everybody in a room, their place and which way they face, and whether
  two of them could see each other. See "Where people stand" in `docs/a-game.md`.
- **A game's server can turn, seat and hold a player**, and no page or reload gets round a hold. The player can always
  break free, and it ends by itself. A game that holds people with `WA.controls.disablePlayerControls()` can keep that or
  use `figures.hold`.
- **A game's server can hide a player from others.** Whoever can't see them is sent nothing about them and can't hear
  them. They see themself half through, with "Unseen" over their name. Staff always see everybody, and somebody hidden
  can still be reported and muted. It ends by itself. See "Hiding somebody" in `docs/a-game.md`.
- **A new map can start as a small street**, with a road, three houses and trees, or as a copy of the starter town. Empty
  ground is still there. All three have a way out to the town.
- **The map maker saves by itself**, a moment after each change. When it can't, it says why and tries again. Players still
  see nothing until the map is put in the game. "Go back to how it was when you opened it" takes everything back, and
  Ctrl+S saves at once.
- **Copy, paste and an eraser in the map maker.** Ctrl+C, Ctrl+X and Ctrl+V work on buildings, things, walls, fences and
  more, with what hangs on them or stands on them, also from one room to another. The eraser takes away what you click or
  drag over.
- **Moving things in the map maker is easier.** What you just put down can be dragged on right away. The arrow keys move
  what is picked, five tiles at a time with Shift, or the view when nothing is.
- **First steps in the map maker.** A new map shows what is left to do, up to opening it to players and drawing a way
  there from the town. Each step goes to where it is done, and they can be hidden.
- **"Walk around in it"** in the map maker opens the map in the game, once it is there.
- **People of other sizes.** A build in a game's `characters/parts.json` can have a `width` and a `height` from 60 to 150
  percent, and a `head` from 75 to 120: little folk, giants and all between, in the clothes there are. Names, speech
  bubbles, faces, seats and the look editor go by it. Everybody still fits through the same doors. See "People of other
  sizes" in `docs/art.md`. A game that draws figures on a page of its own has to ask `sizeOf` there.

### Changed

- **To update, make a backup first:** change the version in `engine.sh`, run `setup.sh`, then `engine/scripts/backup.sh`,
  and only then `start.sh`. For the next updates, add the line to your `start.sh` that makes one by itself:
  `[[ ! -f scripts/backup.sh ]] || scripts/backup.sh --before-update`, before `docker compose build`.
- **To update, build the maps again.** The database changes by itself, the maps don't: open each one on the Maps page and
  press "Build it again". Older maps still work, but don't say who plays at a table, offer a closed table again only to
  whoever steps away first, and keep our amber on banners and "Go to your room".
- **To update a game with props of its own:** a prop can't have the name of one of the engine's, and there are 173 new
  ones, such as `PIE`, `BOOK` and `PIZZA`. The build says which name is taken; give yours another. The same goes for the
  categories `mt-food` and `mt-settlement-decor`.
- **To update a game with its own copy of `infra/authentik/blueprints/app-forward-auth.yaml`:** add `whisper` and `stack`
  to the line for `/chat/game-table`. Without them two wolves can't write to each other, and staff can't set the tarot
  cards.
- **To update a game that keeps its own list of migrations:** 0010 adds `counted` and `moved` to `live_table_seats`, and
  the tables `live_table_results`, `live_table_payments`, `live_table_places`, `tournaments`, `tournament_people` and
  `tournament_matches`. 0011 adds the table `building_shapes`.
- Nothing else has to change. A game without a list of games gets tarot at every table. Without `purse.pay`, currency is
  moved by staff as before.
- **The Manage pages are in three groups**: Places, People and Running the game, on the first page and in the links above
  every other. The lines on the cards and at the top of the pages say in plain words what each is for. No page is gone,
  and every address is the same.
- **Buildings are put up in the map maker**, so the Buildings page is no longer in the Manage menu. It is still at
  `/manager/buildings`, for a game that builds rooms from its own files.
- **What staff turn off on Props and Materials is no longer offered in the map maker either.** Props have the names and
  shelves there that staff gave them. Things on a map already stay as they are.
- **Finding a thing in the map maker** goes by whole words and by everyday ones, on every shelf: "couch" finds the sofas,
  and "table" no longer finds vegetables.
- **What is still wrong with a map can be clicked**, and leads to the tool that mends it. "Put it in the game" says what
  is in the way, instead of being grey.
- **Every map looks a little softer, to match the figures in it.** The ground, buildings and props are smoothed when they
  are enlarged, as figures always were. Before, figures looked blurry beside them. It goes for a game's own props too.
  Nothing has another size or place, and no map needs building again. A game with map sheets of its own that have no
  room between their tiles keeps those in hard pixels.
- **People have a soft shadow at their feet, and slightly calmer colors**, so that they look as if they stand on the map
  and not over it. Their clothes, hair and skin keep 80% of their color there. It goes for townsfolk and for figures that
  a room's script puts down. Pages keep the full colors: the look editor, and a fight page of a game's own. A game does
  nothing.
- **The Lounge is laid out again.** Seats stand round the stove, straight ahead of the door. The game table is on the right
  as before, and on the left there is a nook for a quiet talk. Its address, its size, the area `game-table` and the wall
  between the stove and the bookshelves are the same. A game that puts something in the left corner by position looks
  whether it still fits. It shows once a game's maps are made and put in place again.
- A map that is in the game already can be built again without changing it first.
- `/api/busy` answers with a list in every game now, never with `null`.
- The page about Manytowns shows game night and tarot readings. All its pictures are new, and show the new market.
- `WA.camera.set` with a part of the map goes there at once when `smooth` is `false`. It glided whatever a script said.
  A script that says nothing about it still gets the glide.
- **Props have names that say what they are.** About 900 went by a letter or a place on a sheet: "Rock R00C00" is now
  "Pale boulder with pebbles", and "Fungus or vine A" is "Water lilies pink". The map maker, the list of props and homes
  find them by these words, and the map maker and the list also by the old ones. Maps stay as they are. A name that staff
  gave a prop stays.
- The new props are drafts in the list of props of a town that runs already, until staff publish them, which one
  button does. The map maker has them at once.
- **The starter town is laid out again.** The post office, the inn and the shop make a street front on a cobbled square
  with a market, and there are a kitchen garden, fruit trees and a pond with a jetty. The inn has a hearth and a bar in
  recesses, and the post office and the cottage are L-shaped. Rooms, homes and named areas keep their names, and both
  empty homes keep their size. Some doors stand elsewhere.
- A town that runs already keeps its map as it is. A new map can start as a copy of the new starter town.
- A game that has its own `card` colors sees them on the paper slips and tickets at the tables as well. A cloth, or
  `tableShade`, the band behind a player's own cards, that the text can't be read on is made lighter or darker.
- The page about Manytowns says that art we make with AI tools ourselves is a placeholder, for when no suitable art
  can be found.
- **Checking and uploading a map release is much quicker** for a game with thousands of pictures. The check opens the
  release once instead of once for every file, and map storage writes many files at a time. The upload waits 15 minutes
  for map storage instead of 3. On a very slow disk, set `WORLD_RELEASE_UPLOAD_MINUTES` to a number from 1 to 120 where
  the release is uploaded.
- A release over the 512 MB that map storage takes is refused when it is made, and the message says why.

### Fixed

- **A small page at the top no longer hides what is said there**: news from the inbox, a banner, or the way to a place
  somebody picked. It now stands below the page, and below the lantern, and moves up again when the page closes.
- **Walls join up where they meet.** Corners and closed boxes had gaps or pieces of the wrong wall. A map gets it once it
  is built again.
- **The Properties page opens in a town whose maps were all drawn by staff.** It failed there.
- The map maker draws the right ends of brick walls and other mirrored pieces the right way round, as the game does.
- "Give a paper" shows when you press somebody while you carry one.
- Names are right over the head of somebody taller or shorter than most. They lay on the heads of tall people.
- **Props in a claimed home are no longer an empty list in a game copied from Anytown.** Starting the game puts the list
  and its pictures in place, the engine's, a setting's and the game's own, and again when they change. A game that sends
  requests for `/maps/collections/props/` somewhere else itself can go on doing so, or take that out.
- **Mail addresses can be read on the public pages of a town behind Cloudflare.** People saw "[email protected]" in their
  place, because Cloudflare hides them and the script that shows them again may not run there.
- Whoever closes a game table can open it again from where they stand.
- On a phone held sideways, the list of props had no room to show. It stands beside the map now.
- A prop that is picked near the edge of a home starts inside it, not in red outside.
- A game table says so when the connection is lost, instead of standing still.
- The game tables call local currency by the name your game gives it, also in the lines about stakes.
- Computer players at the tables show as the dim shape of somebody instead of an empty space.
- A page that opens over the game no longer has square corners in its round frame.
- On a low screen, picking a game far down the list no longer moves the whole page out of sight.
- A rug or a platform lies under all that stands on it, also what stands on its back row. Maps show it once they are built
  again.
- **The hard computer player is better than the easy one at liar's dice.** It lost more often than it won with five dice
  and ones wild. Now it listens to what the others bid, and wins about 8 games in 10 against an easy one, or 7 with three
  dice. It still knows only its own dice.
- The shared cards in Texas hold'em stay in sight on a small phone while you bet.
- On a phone, a game table opens at its top, also after scrolling down to choose computer players. The names of the others
  were out of sight before. "Leave" no longer takes a line of its own there, so the buttons at crown and anchor fit too.
- Two people who use a skill at the same moment at a table each pay for their own.
- A game's own picture on a card is no longer half hidden by the rank and the suit. They stand side by side in the corner
  now, instead of one under the other, and cover only the top 30% of the card at every size.
- **Townsfolk move their legs when they walk.** Whoever comes and goes by a schedule, or walks up for a short scene, slid
  along standing still for everybody who watched.
- **Narrow doorways no longer catch people.** Whoever walks at an opening and is held by its corner is eased up to 12
  pixels to the side and goes through, with the keys, a controller, the stick on a phone or a walk of the figure's own.
  Shut doors and walls stop people as before.
- **In a small room, people behind a desk, a counter or a shelf are drawn behind it.** In a room less than 25 tiles high
  they were drawn on top. Maps show it once they are built again.

## [0.1.16] - 2026-12-29

### Changed

- **To update:** a game has to change nothing. The database stays as it is, and no map has to be built again.
- **A map release is much smaller for a game with many sheets of its own.** Each folder of maps now has only the
  sheets its maps use, and the lobby's folder keeps all of them for the map maker. Before, every folder had every
  sheet, and a release could pass the 512 MB that map storage takes. The next release a game makes is built this way.

## [0.1.15] - 2026-12-29

### Changed

- **To update:** a game has to change nothing. The database stays as it is, and no map has to be built again.

### Fixed

- **A game can bring thousands of new props at once.** With more than about 3,000 new ones, the server stopped as it
  started, with the database error `08P01`. The same goes for a game's own character parts.

## [0.1.14] - 2026-12-28

### Changed

- **To update:** a game has to change nothing. The database stays as it is, and no map has to be built again.

### Fixed

- **Nobody sees people who aren't in their room.** People who came in shortly before could show up at the entrance with
  their names, frozen, also for a visitor who has the town alone. Names of others no longer reach a browser that way.
- **Log out works at any addresses.** It led to the wrong place when a town's addresses don't begin with `app.` and
  `auth.`.

## [0.1.13] - 2026-12-28

### Added

- **A game can choose which games its tables offer**, with a list of ids in `tables.games`. People only see those, and
  the server starts no others. A table where another one is being played can finish it. With a list, games that come
  with a later version stay off until they are on it. Without one, people can play all of them, as before. See "Which
  games are at the tables" in `docs/a-game.md`.

### Changed

- **To update:** a game has to change nothing. The database stays as it is, and no map has to be built again.
  Furniture and other props now show faintly in a pitch-dark room. If one of them was a secret there, leave it as a
  paper, a track or a figure instead: those stay hidden.
- The page about Manytowns says how its art is made, which part of it is made with AI tools, and where an artist can
  write who would like to be paid to replace a piece.

### Fixed

- **Nobody meets a second figure of themselves after losing the connection.** When the page comes back, the figure
  from before goes at once. Somebody who lost the connection and doesn't come back is gone from the room and from
  the lists of who is there after about half a minute. A second tab, and a line that falters for less than that,
  are left alone.
- **People can find their way in a pitch-dark room.** Walls, houses and furniture show faintly away from the light, and
  places somebody has had light in show more clearly than before. NPCs still can't be seen in the dark.
- Papers, tracks and other things that staff leave in a pitch-dark room can't be seen until somebody has had light
  there. A figure left as a clue is out of sight whenever no light reaches it, like an NPC.
- What a visitor without an account said is deleted with them in every case. It stayed for up to 30 days when somebody
  had whispered with them or reported them, or when they were banned. The chat panel now tells visitors that their words
  go a day after they were last here, not after 30 days. Whispers and private messages stay locked for 30 days, as it
  says beside them.
- **The credits page says what was made with AI tools.** It left those props and pictures out.
- The credits of the fallen beams, the broken wall and the rubble name the artist whose stones are in them.
- On narrow phones, the top of one speech bubble was cut off in the scene on the page about Manytowns.

## [0.1.12] - 2026-12-28

### Added

- **Four more games at the tables**: Texas hold'em, liar's dice, crown and anchor, and mancala. All of them can be
  played with others or against the computer, for fun or for something you name. The first three can be played for
  local currency too.
- **A game can bring its own cards, boards, pieces and dice.** They are pictures in the `table/` folder of its look.
  Whatever it leaves out is drawn as before. It can also give the suits, the symbols and the games other names, and
  change the colors of the felt, the cards and the boards. See "The game tables" in `packages/theme/README.md`.
- **A game can style the page visitors start from.** A `try.css` in its look comes after the page's own style, with
  a picture behind the page, a panel or a font. Each thing to pick can have a small `picture`. See "The page visitors
  start from" in `docs/a-game.md`.
- A link to the page about Manytowns shows a picture and a sentence where it is shared, such as in a chat. Links to
  Supported settings and to the list of towns show their title and a sentence.
- `isFree: true` in a game's `site` puts "Free to play" on the page about Manytowns.

### Changed

- **The page about Manytowns** (`hasAboutPage`) opens with people talking at a fire, and then it is the reader's turn.
  It says that players are 18 or older and that there is nothing to install. The first steps come after what there is
  to do, and a new part tells people who run a game how to run a town of their own. Where people can try the game
  without an account, that is the main button.
- **The credits page no longer promises bought art.** Where a game has art on its maps that isn't free to copy, the page
  says that pictures of the map are shared under CC BY-SA 4.0 except for that art. The game's catalog has to
  say `custom-no-redistribution` for it. A game without bought art keeps the sentence it had.
- The list of games on the start screen has two columns, so that all of them fit.
- A game has to change nothing. A skill that swaps a card or throws a die again works in the same games as before,
  not in the new ones.

## [0.1.11] - 2026-12-28

### Added

- **Settings that are coming soon.** In the town that keeps the directory of settings, staff can list one before
  there is a world to visit. The Supported settings page says "Coming soon" for it. Each setting can have a picture,
  lettering, a sentence or two, a link to a website about it and a notice in small print. Staff can keep it
  to themselves until it is ready. Its card can have a panel, a font and colors of its own.
- **People can try a game without an account**, such as in a demo. A game turns it on with `visitors`: nobody has to
  change anything. Visitors get a name and a figure in one press, and are deleted a day after they were last here. The
  same browser finds the same character until then. See "Without an account" in `docs/a-game.md`.
- A game can have its visitors pick something first, such as a people or a trade, and hears what they picked.
- Each visitor can have the town and its rooms alone, as copies of the same maps where nobody else can come:
  `haveTownAlone`.
- A game says how many new visitors may come in an hour, in all and from one internet address, and what the page says
  when it is full. It is 100 and 10 unless a game changes it.
- Staff see visitors on the Players page, marked "visitor", and can ban them.
- **A home that is a room of its own can be locked.** When a room has one spot to claim, and one locked way
  leads to it from outside, that door is the home's. Whoever claims the room gets the door with it: they say who
  may come in, hand out keys, name it, and answer knocks, as with a door inside a building. The name hangs over
  the door outside, and a shop's sign too. The door stands open while nobody lives there.
- A map's plan can say who comes into a claimed place until its owner decides, with `letsIn` beside `claim`:
  `"keys"` or `"owner"`. The map maker asks for it as "Who comes in, until its owner says". Without it, anybody
  may, as before.
- To use both, a game puts a `lock` on the way in to such a room in its plan, and builds the map again. Somebody
  who claimed the room before keeps it, and gets the door.
- **A game that does neither has nothing to do.** One thing can be new to it: a room that already has one spot to
  claim, and one plain locked way in, has a home's door the next time somebody claims it. A door stays with staff
  when it is hidden, when it has something in `opensFor`, or when it is locked and has people on its list.

### Changed

- **The engine's tables change**: `listed_settings` gets `about`, `site`, `site_words`, `notice`, `is_shown` and
  `look`, its `home` may be empty, and `listed_setting_files` is new (0009). A game that keeps a list of its own
  migrations adds the same. No other game has to change anything.
- On Supported settings, the words stand on a panel over the picture. The page says that a setting can hold many towns,
  and one that is open leads to the list of its towns first.
- Staff change a setting in the directory with its own Change button. Adding one with a short name that is taken no
  longer writes over it.
- The `game` service gets `TRUSTED_PROXIES` too, to count visitors by address. A game with a compose file of its own for
  that service adds it when it turns `visitors` on.

### Fixed

- An NPC who speaks while standing still turns to the nearest player within six tiles. The greeter of a new town
  could stand with their back to whoever arrived.
- Whoever sits on a chair inside an area counts as being in it, for map scripts. Somebody who sat down at a game
  table from just outside it wasn't offered the game.

## [0.1.10] - 2026-12-28

### Added

- **Modern streets.** The Maps page and a map's plan have what a city block needs, listed below. Maps that are already drawn
  don't change, and no game has to change anything.
- Dark and light asphalt, and a sidewalk with a curb where it meets them. Lane lines, dashed lines and
  crosswalks can be painted on the asphalt.
- Every storefront window has a lit version, and its light falls on the pavement after dark. Each brick building
  says whether the lights are on in its shop.
- A flat roof with a raised edge in the building's own brick, in tar, gravel or clay, and things to stand on it,
  such as a water tank and vents.
- Iron balconies and fire escapes on the front of a brick building, on the floor you choose. A gallery stands on
  posts. People walk under them, and only the posts are in the way. The stairs, landings, railings and posts are
  pieces too. A game can bring its own railing with `railings`: see `docs/art.md`.
- A building can stand on a paved base, which shows round its foot and goes along when the building is moved. A new
  brick building on the Maps page gets a sidewalk, and "Paved base" changes it. For buildings already on a map, staff
  choose it there.
- Clean versions of all 48 wrecked cars, by MinZinn, under "Cars".
- **New engine art reaches sites that are already running.** A site that never had a world release gets it the next
  time it starts. One that had a release gets it with its next release. Until then, leave the new pieces out of maps
  there: their pictures are missing.
- **A wide piece's light can sit where its lamp or window is.** `across` moves it to the right, beside `drop`, in
  a game's `lights`. See "Props that a whole setting shares" in `docs/art.md`. Maps that are already built don't
  change, and no game has to change anything.
- **A host can turn direct voice calls off**, so that no player can find out another one's internet address:
  `DIRECT_CALLS=off` in `.env`. Voice then needs a voice server. Without one, the microphone and camera buttons are
  gone. Direct calls stay on unless you do this. See "Voice" in `docs/running.md`.
- A game is told when somebody's account is deleted, so it can delete what it keeps about them: `accountDeleted`.
  A game that keeps anything about people and uses the engine's email accounts should add it. See `docs/a-game.md`.
- A game can choose the hour its towns start at, such as `startHour: "22:00"`. Staff can still change it, and what they
  chose before stays. Maps don't have to be built again.
- A page that keeps the player busy, such as a fight, can hold everybody else's messages back:
  `WA.ui.holdActionMessages()`. See "What Space does" in `docs/a-game.md`.

### Changed

- The sign-up page has the Discord and Google buttons too, where a host has turned them on. Until now only the
  log-in page did. No game has to change anything.
- `screens` at the top of a game's answers is marked as out of use. Nothing ever read it, and it may stay. The one
  that works is `maps.inEveryRoom.screens`.
- After connecting or removing Discord or Google, the Account page says that it worked. No game has to change
  anything.

## [0.1.9] - 2026-12-28

### Added

- A page in a room can ask how it looks out of doors in town: `WA.room.sky({ isOutside: true })`, with the hour
  and the weather staff hold the town at. Until now the pages of a room that events are run in couldn't know them.
  `hour` ("day", "dusk" or "night") and `weather` (any kind the game has) show those instead of the town's own.
  The answer is what `sky()` gives, and the `hour`. No game has to change anything.
- For that answer, a room that events are run in goes by the town its lounge is in, or else by the game's main
  town, also when that town has no real weather. A house in such a town isn't told: it gets the real hour and a
  clear sky. All rooms look and sound as they did.
- A page that draws figures over the map can put them in the map's light: `WA.room.lightOn([{ x, y }])` gives
  the color of the light at each spot, in map pixels, as `[red, green, blue]`. It has the room's daylight, its
  weather and its burning lamps in it, but not the dark of a room somebody made pitch dark. Anything that
  isn't a list of spots is refused. No game has to change anything.

### Changed

- The engine's own `/api/weather` says `isElsewhere` for a room that events are run in, which had no answer
  before, and `place` is null there when the town has no real weather. Only a game that calls it itself
  needs to know.
- The pages of settings and towns say "None are listed yet" and "None are open now" while they are empty.
- A game's own part on the trunk, such as wings or a pack, now goes along with the body in moves it has no sheet
  for, when somebody sits, strikes or casts. `docs/art.md` says for which parts to draw those moves, such as what is
  on the arms. Pictures of moves are drawn again by themselves.

### Fixed

- Clothes with no picture of somebody sitting or waving, such as sashes, leather armor, bandages, chainmail and many
  coats, now go along with the body. They stood still before, beside or above it, and left loose bits in the air.
  **Existing characters look different in those moves.** What still hangs beside them, such as the end of a sash, is left out.
- The look editor no longer loses pictures of parts, or says "preview stalled", when many are asked for at once. They
  wait for their turn, and the editor asks again by itself while the drawing service starts.

## [0.1.8] - 2026-12-28

### Added

- **Doors to other worlds.** Staff can list worlds that somebody else hosts, on a new staff page, "Other worlds".
  A door in the map builder can lead to one, and a player walks through it with their character's name and look.
  The other world needs no account for them, only to have yours on its list. The first time, players are told who runs
  the place and that nothing there counts. See "Other worlds" in `docs/running.md`.
- A game can hold a player back at such a door, with `rooms.whyNotLeave`. See "Doors to other worlds" in
  `docs/a-game.md`.
- **Worlds can find each other.** Every world is private until whoever runs it makes it public, on "Other
  worlds". From then on it stands in the list of its setting, or in the one at manytowns.com when it names no
  setting: its name, address, who runs it, how many are in it and what guests need. See "Being found" in
  `docs/running.md`.
- **A lighter world**, for a place of your own beside a bigger game. Only its host logs in, with a password from
  `.env`, and everybody else walks in from another world. It runs without the sign-in server and without mail, in
  less than half the memory. See "A lighter world" in `docs/running.md`.
- The Travel tab has the other worlds of the setting. Players of an official world can go to an unofficial one
  from there with their character. Staff can leave out one world, or the whole list.
- One world can keep the list for its setting (`site.worldLists.keepsList`), with a public page at `/worlds`, and
  a staff page to mark which worlds are official.
- Hosts can ask guests for a password or an invite link, on "Other worlds".
- `/world.json` has more lines: `key`, `runBy`, `isListed`, `lock`, `welcomesOfficial` and `people`. Its `format`
  is still 1.
- **Props that a whole setting shares.** A setting can have props of its own, which every world of the setting
  gets beside the engine's and its own. A copy of Anytown names them in one line of `settings.json`,
  `settingProps`. See "Props that a whole setting shares" in `docs/art.md`. Maps that are already drawn don't
  change, and a game that uses none has nothing to do.
- What a game's props do can be said in `props/pieces.json` instead of in its code.
- New tables: `other_worlds`, `world_crossings` and `world_keys` (engine migration 0007), `world_gate`,
  `world_guests`, `world_finds`, `listed_worlds` and `listed_settings` (0008). A game that keeps a list of
  migrations of its own has to add them. No other table changed.
- **A page about Manytowns.** A town without a setting can have one at `/about` on its `play.` address, with the
  first steps in pictures, and what comes with Manytowns and what a setting adds. Turn it on with
  `site.hasAboutPage`. It is then what people see first on that address, with a button to log in. Help and the page
  for a new character link to it too. Without it, nothing changes.
- The world that keeps the directory of settings shows it at `/settings`. Staff add a setting on the page they
  already have for that, and it stands there at once, with the sign-in picture and logo of its own home.
- `/worlds` has the look of the page where people log in.
- A game with a proxy of its own in front has to let `/worlds`, `/worlds.json`, `/settings` and
  `/settings.json` on the `play.` address through to the API, but only if it keeps a list. The same goes for
  `/about`, if it has that page.
- The sign-in server lets one more address through without a login, `/chat/other-worlds.json`
  (`infra/authentik/blueprints/app-forward-auth.yaml`). Anytown's `start.sh` sees to it. Any other game recreates its
  two `authentik` containers, or the Travel tab leaves the other worlds out.
- A game whose own server changes the props of a room can have the people there see it at once, instead of
  within 20 seconds: `POST /look-again` on the game server. See "Things on the map" in `docs/a-game.md`. No game
  has to change anything.
- **Log in with Discord or Google.** Where people sign up with an email address, a host can turn on either or
  both, with a client ID and secret in `.env`. See "Log in with Discord or Google" in `docs/running.md`.
  Nothing changes until those lines are filled in. A game with a sign-in of its own has nothing to change.
- Players connect and remove Discord and Google on their Account page. An address that already has an account is
  never joined to it by itself.
- A game that has its own `start.sh` and wants this applies `email-accounts/other-services.yaml` after
  `email-accounts/email-accounts.yaml`, each time it starts.
- **Character parts of a game's own.** A game can bring heads, crests, tails, clothes and other parts, in kinds of
  its own too, with its own skin colors, and builds that are taller, shorter or broader. A part needs only a
  walking sheet. Somebody has to approve each one before players get it, as with props. See "Character parts
  of a game's own" in `docs/art.md`. A game without any has nothing to change, and its characters look as before.
- A game can say which parts fit whom, with `fits` and `onlyAllowedTints` in a character's `lookGuide`. They are shown
  only those, start with what they need, and the server takes nothing else.
- To use them, a game with a compose file of its own instead of `docker-compose.blank.yml` adds
  `GAME_CHARACTERS_ROOT` and its folder to the `avatar` service. `docs/art.md` has the two lines.
- The credits page names who drew a game's own parts.
- A page that loads while the connection is lost says so and opens by itself once it is back, with a "Try now"
  button. It used to stay an empty white box.
- The menu on a person has a close button, and closes when a page covers the map or the person leaves.
- Somebody who knocks and gets no answer is told so after 15 seconds, and can knock again.
- Help says how to walk and how to use things, for a keyboard or for a phone.
- A page or script can say where the thing it offers is, and whether it comes first or last. See "What Space
  does" in `docs/a-game.md`. No game has to change anything.

### Changed

- The sign-in server reads its settings in seconds instead of minutes: its database no longer compiles queries
  first (`jit=off`). Docker makes that database's container again on the next start.
- **Somebody muscular ("Power frame") can wear shirts, coats, armor and trousers.** There were 79 such parts nobody had drawn for
  that body. It now wears them as they are drawn for the male one. Characters who are already saved look as before.
- Muscular characters no longer have doubled arms and a hole in the head while they shoot or wave, and they keep
  their pantaloons on. The art has no such pictures of that body, so it is drawn as the male one there. **Existing
  muscular characters look different in those two moves**, a little slimmer. Kept pictures are drawn again by themselves.
- Parts under CC BY-SA 3.0 and CC BY-SA 4.0 can be on one figure. The figure then has the license 4.0.
- **With several things in reach, Space does the nearest**, and always what the button says. It used to do whichever
  came into reach last, so a game table could win over the card in front of somebody.
- On a phone, Back closes what is open over the map, such as the chat, before it leaves the game.
- Names in a crowd stand above each other instead of over each other.
- Whoever a game's server sends in with `POST /walk-ons` no longer has Report, Follow and Block voice in their
  menu, like the townspeople. The rows a game adds stay, and its pages get the same `uuid` as before. They no
  longer light up a pitch-dark room either.
- "Inbox" looks like a button. The staff's list of calls says "Nobody has called a Guide" instead of "Nobody is
  waiting", and the Weather screen no longer says anything about rolls.
- The new knocking, and which thing Space picks, are in the scripts that are written into each map. **A town gets
  them when its maps are built or released again.** Until then it works as before. No table changed for any of this.

## [0.1.7] - 2026-12-27

### Added

- Where people sign up with an email address, a GM can delete a player's account for good, on the player's
  page under Manage. It asks for a reason and for the player's address, and does what "Delete my account"
  does. Accounts of staff, banned players and players with a home stay until that ends. A game with a
  sign-in of its own has no such button, and no game has to change anything.

### Changed

- The license says what its words mean, in a new section called "Definitions". The rules are meant to be the
  same. It now says plainly that a server you rent counts as yours, and that charging isn't only about money.

## [0.1.6] - 2026-12-27

### Added

- Every world says at `/world.json`, on its `play.` address, what it is called, which setting it is played
  in, its address and its engine's version. Anybody can read it, and nothing is sent anywhere. It is the
  first step to worlds of one setting finding each other.
- A game names its setting with `setting` in its `site`, such as `old-mill`. Without one it is a world by
  itself, so no game has to change anything. It can't call itself an official world of a setting: that
  will be for whoever keeps the list of worlds to say.

### Changed

- No table of the engine's changed. For a new version, `version` in `packages/api/package.json` goes up with
  the heading in this file. A test compares the two.
- The license no longer names Up From Ruin, which is a game of its own. What people may do with the engine
  is the same.
- The license says more clearly that charging other organizers for a copy you host isn't allowed, and that you
  may charge them for looking after one on a server of their own. The rules are meant to be the same.
- `ART-CREDITS.md` says that the GPL tileset in the Mountains credits isn't part of what the engine carries,
  why some pictures hold a mark that names Claude, and how far the license on art made with AI goes.

## [0.1.5] - 2026-12-27

### Added

- A game can show a small "Powered by Manytowns" under its own logo, where people log in, sign up and reset
  a password: `SHOW_POWERED_BY=true` in its `.env`. It is off unless a game asks for it, and "false" is
  refused: leave it empty instead. A game with sign-in pages of its own gets it on the page before them.

### Fixed

- A game that releases a world of its own can include its props in the evidence for the release:
  `evidence:v5b-h prepare` and `evidence:v5b-h check` take `--game <game>`, as `emit-entity-collection.py`
  does. Without it they knew only the engine's props, and the release refused what they made. A game without
  props of its own has nothing to change.
- A release no longer stops at `assets/map-sheets`, the finished pictures that come with the engine, and
  the Medieval Village and Victorian Buildings packs, once put in `assets`, no longer make the checkout look
  changed.
- `author_prop_decisions.py` and `promote:prefabs` take the army, medical and science furnishings and the
  marks of ruin again. They stopped with "owner approval is stale", since the props of a game had been
  taken off those two sheets. All 106 that stayed were compared with what was approved, pixel by pixel:
  nothing about them changed. Each keeps its place on its sheet, so maps and approved props stay as they are.
- `regen-assets.py` no longer stops at "pack definitions changed" on an untouched checkout. The list of
  promoted props was kept in another order than the tool writes. Maps list their sheets in the order they
  did, so none of them changes.
- A running site gets the engine's new sign-in settings when it updates. Until now the sign-in server went on
  reading the old files, and `start.sh` applied those. The first update to this version makes its containers
  anew, so nobody can log in for about half a minute.

### Changed

- No table of the engine's changed. A game that uses `docker-compose.blank.yml` and adds blueprints of its own
  under `/blueprints/custom` moves them to `/blueprints/game`, or its sign-in doesn't start:
  [docs/running.md](docs/running.md#adding-to-what-runs). Replacing one of the engine's files by name still works.
- A game that leaves `docker-compose.blank.yml` out has nothing to change. After an update that touches
  `infra/authentik/blueprints`, it makes the sign-in containers anew itself:
  `docker compose up -d --force-recreate authentik-worker authentik-server`.
- A game that releases a world with props of its own names the game when its evidence is made, as said above.

## [0.1.4] - 2026-12-27

### Added

- Anybody can choose a wheelchair for their character, in five colors: Body, then Wheelchair. It rolls
  wherever people walk, leaves the lines of its wheels on soft ground, and they stay in it while they send
  an emote or swing. They can still move over to a bench. No game rule goes with it. It fits every grown-up
  figure; nobody has drawn one for a child yet.
- Emotes show in the face, also while somebody sits or walks. Six are new: crying, angry, surprised,
  embarrassed, rolling eyes and asleep.
- Whoever runs is seen running. Clothes that were never drawn that way walk faster, as all did until now.
- Water moves along shores, beaches and banks, on every map as it is. It stays still for people whose
  device asks for less movement.
- **A site that is already running** gets the wheelchair and the running by deleting
  `assets/universal-lpc-generator` and running `scripts/get-character-parts.sh` again, then
  starting. Faces and water need neither. Without it everything goes on working.
- Props of a game's own can move where staff put them down, such as a fire or a pump. The game names their
  drawings and timing in `flicker` of its `pieces`: [docs/art.md](docs/art.md#props-of-a-games-own). What is
  there already for painted maps now counts for these too. It no longer has to give light.

### Fixed

- After a break in somebody's connection, their own screen could show them up to 30 pixels away from where
  everybody else saw them, for as long as they stood there. They are now eased to the right spot once they
  stand.
- Name tags no longer stay behind in the air when somebody comes in while others do.
- A site whose `PLAY_OIDC_CLIENT_ID` isn't `manytowns-hub` can let people into its town. The game looked for
  the sign-in under that ID, but it is always at `/application/o/manytowns-hub/`. Other sites notice nothing,
  and an `OPENID_CLIENT_ISSUER` of a game's own still counts. Only a site whose own blueprint moved the
  application called `manytowns-hub` to another address has to set `OPENID_CLIENT_ISSUER` to that.

### Changed

- No table of the engine's changed. Engine migration `0006_wheelchair.sql` adds the wheelchair to the parts
  people can choose, open to everybody. A game that keeps its own list of migrations needs it too, or its
  staff publish the wheelchair under Manage, Avatars.
- The art for characters is about 390 MB of pictures now, which take about 920 MB of disk.
- A figure's second sheet (`char-<id>-moves.png`) is longer: running and faces come after what was there,
  and old rows stay where they were. Kept sheets are drawn again by themselves.
- A game that reads `GESTURES` from `rp-moves.ts` finds `null` there for emotes that only show in the face.

## [0.1.3] - 2026-12-27

### Added

- People can sit on chairs, sofas, benches and stools: walk up and press Space, or tap the seat. One person
  to a seat, and a step stands them up. It works on every map as it is, and games have nothing to change. A
  game that brings chairs of its own adds a `seat` line to each: [docs/art.md](docs/art.md#props-of-a-games-own).

### Changed

- No table of the engine's changed.
- After a game of cards for currency, players no longer read about a "production form": the note says that
  staff can move the currency. Games have nothing to change.
- `ART-CREDITS.md` says who made the props drawn for Manytowns, and under which licenses. The credit line of
  the Beach / Desert props says CC BY-SA 3.0, as its artists do. Approved props stay approved.

### Fixed

- People can enter a town at an `https://` address. The game asked the sign-in for its details by that
  address, where nobody answers inside Docker, so "Something is wrong on our side" was all they saw. It
  asks at `INTERNAL_OPENID_URL` now, which `docker-compose.yml` fills in. **A game that signs people in
  somewhere else**, with an `OPENID_CLIENT_ISSUER` of its own, sets `INTERNAL_OPENID_URL` to nothing.
- Other people are seen walking sooner, and no longer fall further and further behind. A short break in
  somebody's connection used to make everybody else see them late from then on, until they came into the
  room again. The server now makes up for it within a few seconds. It also tells where people are 30 times
  a second instead of 20, so it sends more to each player.
- Whoever stops running jumps back on their own screen far less often.

## [0.1.2] - 2026-12-27

### Added

- A game can bring its own props, with its own art, credits, categories and approvals. The map maker, the
  server, new sites and the prop tools see them beside the engine's, and the engine's maps don't change:
  [docs/art.md](docs/art.md#props-of-a-games-own).
- For a game that moves its props over from its own copy of the engine: their pictures are in a new place,
  which counts as a change, so staff have to let them in again. The game's own migration can prevent that
  by setting `current_source_spine_sha256` and `reviewed_source_spine_sha256` of each prop to the new value.
- A game can be made of several packages (`games/*/*`), and the Docker build copies them.
- A game can add containers, settings, addresses, sign-in blueprints and a fact about who is signed in, from
  a Compose file and a blueprint in its own folder: [docs/running.md](docs/running.md#adding-to-what-runs).
- A game that is older than the engine can name what browsers kept under other names
  (`theme/former-names.json`), so nobody loses their block list or settings:
  [docs/a-game.md](docs/a-game.md#a-game-that-is-older-than-the-engine).
- Such a game can also say what its list of props was called (`formerPropCollection`).
- A game can bring its own pictures of ground, and lay them on a map in a plan or on the Maps page:
  [docs/art.md](docs/art.md#ground-of-a-games-own).
- A game can keep the colors of its own map art as they were drawn (`"retone": "none"`).
- How to make walls at an angle from a game's own pieces: [docs/art.md](docs/art.md#walls-at-an-angle).
- A game can keep tables of its own as SQL files, and put them in place each time it starts. To use it, a
  game adds a `migrations` folder, a script that calls `startGameDatabase`, and a step in its `start.sh`:
  [docs/a-game.md](docs/a-game.md#the-database). A game that makes its tables with Drizzle keeps its own way.
- People in a contest have a label over their name, so others in the room see that they are busy. A game
  that answers `contests` gets it without a change, and says "Busy". `says` on a contest gives other words,
  such as "In a race".
- `SIGN_UP_MAILS_A_DAY`: the most sign-ups that send an email in one day. No limit unless you set it.
- `docs/running.md` says how to send mail with Resend, and how to try it.

### Changed

- **To update, rename settings in `.env` first.** `WA_DOMAIN`, `WA_SECRET_KEY`, and every name that starts
  with `WA_OIDC_` or `WA_ADMIN_`, now start with `PLAY_`. Keep what they say. This does it:
  `sed -i.before -E 's/^WA_(DOMAIN|SECRET_KEY|OIDC_|ADMIN_)/PLAY_\1/' .env`. The copy it leaves holds your
  keys too, so delete it once the game runs. Docker says so when a name is missing.
- **To update, change `wa-oidc.yaml` to `play-oidc.yaml`** in a `start.sh` or a Compose file of your own
  that names it. Signing in stays the same.
- **An engine table changed.** In `players`, the column `work_adventure_user_uuid` is `game_user_uuid`, and
  its constraints, triggers and functions have new names. Nothing in it is lost. A game with a migration
  list of its own adds `packages/db/migrations/engine/0005_names_of_our_own.sql` to it.
- **Back up before you update.** The version before this one can't use the database afterwards.
- **In a game's code,** `workAdventureUserUuid` is `gameUserUuid`, and other names with `WorkAdventure` in
  them have `Game` instead. `lowerMapIrToWorkAdventure` is `lowerMapIrToTiled`. In the database,
  `players_authentik_sub_reconciliation_guard` asks for `preserve-game-user-uuid@1`.
- **The list of art has only art the engine comes with.** 32 packs it never had are off it. A map drawn
  from one of them no longer builds.
- The staff history calls putting somebody out of the game `game.player.kick`. What it already says stays.
- Somebody without a name or a character is shown as "Somebody".
- The Properties page says how to add a place to claim. It told staff to use an editor that is gone.
- The map fades out and in when somebody goes through a door or travels, where it used to blink. The
  buttons and the chat stay. "Walking in..." shows only when a room takes a while to load. Games have
  nothing to change.

### Fixed

- Every set of map art names all its artists. Five sets that others are put together from had no
  credit in what a site serves: City inside, City outside, Conifers, Flowers and House interior. A
  running site gets them when its map pictures are copied again. Beach / Desert has its right
  license, CC BY-SA 3.0.
- The Maps page shows the right picture for each thing you can place. Most were a little off.
- A world release keeps the scripts a game puts in every room. They were left out.
- The docs and `scripts/get-character-parts.sh` give the right size of the character art: about 330 MB of
  pictures, which take about 820 MB of disk.
- On a new site, an owner who signed in at the town's own address first was locked out of the character
  pages. A site where that happened is put right when the owner signs in again after the update.
- An account with no name of its own is no longer shown to others by its email address, or the first half
  of it: as the runner of an event, in the credit of a picture, or in what a report says of who sent it.
  A site only has to update. A game that shows an account's `displayName` itself takes it from
  `nameForOthers` in `@manytowns/api/src/identity.ts`.
- Email addresses no longer reach other players. Whoever the game first knew by their email address had it
  as the id that browsers in the same room are sent, and in the map file of a home they took, which anybody
  can read. A site only has to update: saved data stays as it is.
- That was the staff named in `.env` on a site with email sign-up, and on a site with a game's own sign-in
  every player who entered the town before they opened their character page. A player who blocked such a
  person's voice has to block them once more.
- For the same fix, a program of your own that reads owners from the map files has to send
  `MAP_STORAGE_AUTHENTICATION_TOKEN`, as the engine's own do. A game that sends ids to browsers itself takes
  them from `idForOthers` in `@manytowns/api/src/identity.ts`.
- Behind something that does HTTPS, links in emails start with `https://`, and the limits on sign-up and on
  guessing passwords count each player apart. To update a site at a real address, set `TRUSTED_PROXIES` in
  `.env` to where that something reaches Docker from. On the same computer that is
  `127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`.
- Two games can run on one server. Until now the second one stopped both. Give each its own `HTTP_PORT` and
  `PLATFORM_DB_PORT` in `.env`.
- Emails no longer call every game's account a Manytowns account.

### Removed

- The script for `assets/ATTRIBUTION.md`, a file the engine never had. `ART-CREDITS.md` has the credits.
- `FORMER_WORLD_PROP_COLLECTION_NAME`. A game that needs it answers `formerPropCollection` instead.
- `characterStatusLabel` and the `mtStatusRaw` it read. No page of the engine showed it. A game that shows
  a status of its own does so on its own pages.

## [0.1.1] - 2026-12-27

### Fixed

- Figures sit down, gesture and fall in the town. A new site's figures only stood there, because the
  download of their art left those pictures out. A site that is already running gets them by
  deleting `assets/universal-lpc-generator` and running `scripts/get-character-parts.sh` again.
- A site copied under a strict file mask starts.

## [0.1.0] - 2026-12-27

### Added

- The first version of Manytowns in a repository of its own.
