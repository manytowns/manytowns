# Sloped roofs that turn corners

Committed, unlike most of `assets/`: it is made from "[LPC] Roofs", which is CC-BY-SA, so it may be changed
and passed on with credit (`CREDITS.txt`) under the same license.

There is a sheet for each shingle roof. All have the same pieces in the same places: slopes, ridges, hips,
valleys and gables, for any building made of straight walls, such as an L, a T, a U or one round a yard.
`packages/wa-maps/tools/sloped_roofs.py` works out which pieces are needed and where they go, and
`packages/wa-maps/tools/build_sloped_roofs.py` draws them with the shingles of the finished sheet in
`assets/map-sheets`. Change the recipe there and run it again; don't paint on these files.
