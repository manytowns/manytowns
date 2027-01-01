# Placed figures trial

Tried locally on 2026-12-31 with the built game server, the API and an isolated Postgres 17 database.
Two Chromium contexts joined the same room: one staff member and one player. The fixture used signed
test accounts, a room with a wall and a gap, test walking sheets, and the standard NPC heartbeat and
arrival flow. No deployment or release was made.

## In the town

- Staff placed four cooks from **Play an NPC**. Each had a distinct id that stayed through movement.
- Sending the group to the far side went through the gap. Movement samples stayed out of wall cells,
  and all four ended on different tiles.
- Sending them to a blocked spot showed a short reason and left every position unchanged.
- The player received 403 when calling the staff controls.
- Pressing a figure opened its report form. The stored private report named the server's placer and
  last mover, and kept the player's report separate from that attribution.
- Stepping in started at the placed figure's position and removed its idle sprite. A hidden source
  stayed hidden from the player in the played body, including the room's people list.
- Stepping out with **Leave figure here** kept its id, look and current position. **Take figure out**
  removed it. The game's optional checks and notices received the acting player's id.
- Placing an NPC already making its rounds paused its original body and speech for both viewers.
  Removing the placed figure released it to resume, with its original hiding intact.
- A game-server restart cleared the placed figures.

## Phone and keyboard

At 390 and 320 CSS pixels wide, the staff screen had no horizontal overflow. The controls scrolled
inside the panel. Choosing a spot set the panel aside, focused the map, and restored the panel on
completion or cancellation. Arrow keys moved the choice; Escape cancelled it. The live player moved
with an arrow key after stepping in.

## UI review

The simplicity review checked the main tasks: add figures, pick a group, direct it, step in and hand it
over. The new-user review checked whether staff could tell what they needed to arrange for a scene and
what needed attention before leaving. Task wording was checked without adding implementation lessons
to the screen. Existing game-side UI refinements informed the review without adding game rules to the
engine.

Adversarial checks used a second staff member, lost replies, stalled reads and competing picker
frames. A placement whose reply was lost appeared once, with recovery wording and no automatic retry.
Taking over a figure invalidated another staff member's pending removal. Drafts, caret and keyboard
focus survived refreshes; adding eight figures kept a focused search in the same place on a phone.
Delivered dialogue cleared, failed dialogue stayed, and cancelled picking cleared its instructions.

## Automated checks

The controller tests cover walls, unreachable spots, a group of four, doors shutting during a walk,
competing staff commands, concurrent step-ins, stopping, limits, expiry, a fresh server, hiding through
handoffs, and private reports after removal. API tests cover staff checks, the optional game hooks,
distinct played bodies, commit failures, and trusted report attribution. Picker tests cover frame
ownership, stale cancellation, replacement and teardown.

## Direct map controls

Repeated on 2027-01-01 with the built engine and real API routes, after the original figure change
merged into `next`. Separate browser contexts represented staff, a player, another staff member and a
game moderator. Signed fixture sessions, an authored wall-and-gap room and test sheets stood in for
external login and deployed map art.

- Click, Shift-click and box selection shared the list's selection. Releasing a selection drag sent
  no movement order. Four figures reached the far side of the wall on separate nearby tiles, without
  stopping in the passage. A blocked destination left them in place and showed the server's reason.
  Repeating orders to the same spot and a nearby spot kept four separate destinations without
  figures blocking each other. Automated regressions also cover eight figures and reversed selections.
- Touch checks at 390 CSS pixels confirmed that tapping toggled selection, a bare map tap sent no
  order, and dragging panned the view. Move followed by a destination tap sent a real order.
  Space-drag, keyboard targeting and Face here worked. Camera controls and figure orders left the
  staff member's own body still.
- At 320 and 390 CSS pixels, there was no horizontal overflow, blocked feedback remained readable,
  and Find selected kept the figures above the toolbar. The primary actions, including Stop, stayed
  visible while the speech controls scrolled.
- Settings kept focus above the old NPC page; closing Settings returned to the list. Props remained
  usable until closed. Stepping in left directing mode, enabled normal character movement and kept
  the figure's identity when stepping out.
- An ordinary player received 403 for staff orders and could not open directing mode. A game
  moderator could place, move and remove a figure through the same checked routes.

The KISS, task-focused new-user and adversarial reviews checked the actual desktop and phone views.
Their fixes include one clear return action, a single named speaker by default, scene-bound drafts,
current movement summaries, safe input cancellation and restoration, and stale-reply protection.

Real delayed-response checks held replies after the server had acted. Stop still completed after
returning to the list; a delayed old roster could not spoil the next order; and a delivered line was
confirmed and cleared after leaving and reopening map controls, with no second speech request.
