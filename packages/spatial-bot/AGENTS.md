# Spatial Bot Package Notes

- This package stands the NPCs in the game (`src/supervisor-main.ts`). They join it directly
  (`src/room-*.ts`), with no browser and no login.
- `src/npc-words.ts` is what the NPCs and the game say to each other. The game
  (`rpgjs/src/server/npc-line.ts`) reads the same file, so change both sides together.
- NPC scenarios stay on `/~/maps/test/*.wam` by default. Rooms players use need
  `SPATIAL_BOT_ALLOW_NON_TEST_NPC=true`.
- Keep scenario actions deterministic and bounded. World-authoritative state, permissions,
  inventory, and moderation do not belong in NPC scenarios.
- Add pure tests for every scenario primitive.
- Test players for voice, groups and crowds are with the game that plays them, not here.
