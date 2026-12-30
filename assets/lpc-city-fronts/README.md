# Fronts and roofs of a modern street

Committed, unlike most of `assets/`: it is made from "[LPC] Victorian Buildings" and "[LPC] Streets", which
are CC-BY-SA, so it may be changed and passed on with credit (`CREDITS.txt`) under the same license.

`city-fronts.png` holds shop windows with the lights on, the raised edge of a flat roof in every wall
color and what lies inside it, iron balconies, posts, stairs and fire escapes, and things that stand on a
roof. The sheets called `city-corners-` hold each brick, with its roofs, for corners that are cut off or round.
`city-damage.png` holds what is left of each brick where a building has come down, with its rubble, and then what is seen
inside, holes in roofs and cracks, which go with any wall.
`packages/wa-maps/tools/build_city_art.py` makes them from the finished sheets in `assets/map-sheets`,
with `city-art.generated.ts` and `broken-walls.generated.ts` in `packages/wa-maps/packs` to say where each piece is. Change the recipe there and
run it again; don't paint on this file.
