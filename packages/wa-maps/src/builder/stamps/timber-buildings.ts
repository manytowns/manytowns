import { PACK_CABIN_PORCH, PORCH_POST, PORCH_SHADE } from "../../../packs/cabin-porch.ts";
import {
  TIMBER_RECIPES,
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
  TIMBER_WING_STEP,
  timberDeck,
  timberDoorMiddle,
  timberGable,
  timberHall,
  timberRecipe,
  timberWindowColumns,
  timberWing,
  type TimberArt,
} from "../../../packs/timber-buildings.ts";
import { ROOF_FADE_OPACITIES, roofFadeAreaName, roofFadeLayerName } from "../../roof-fade.ts";
import { RoomBuilderCore, type Ctor } from "../core.ts";
import type { Prefab } from "../kits.ts";
import type { WithPrefabs } from "./prefabs.ts";

/** A door, with its half-tile-shifted twin for the middle of an even front. */
export interface TimberDoor {
  prefab: Prefab;
  col: number;
  centred?: Prefab;
}
/** A window style, with its lifted twin for two-row walls. */
export interface TimberWindow {
  prefab: Prefab;
  raised?: Prefab;
}

/** A one-tile door in either middle column of an even front hangs under the
 * peak when it has a shifted twin. */
function hangDoor(door: TimberDoor, width: number): { prefab: Prefab; col: number } {
  const middle = timberDoorMiddle(width, door.col);
  if (door.centred && middle !== undefined) return { prefab: door.centred, col: middle };
  return { prefab: door.prefab, col: door.col };
}

const key = (x: number, y: number) => `${x},${y}`;

/**
 * withTimberBuildings: stampTimberBuilding, the log-cabin grammar
 * (packs/timber-buildings.ts). Same layer model as stampBandedBuilding: walls
 * on structures@yBase, roof on above-props@yBase, eave boards and chimneys on
 * above-props-detail@yBase, doors and windows as wall-mount prefabs.
 *
 * A hall with a wing is two parts with their own base rows. The hall leaves
 * out the cells the wing's walls cover: a roof always paints over a wall, so
 * hall roof left there would hide the wing's gable.
 */
export function withTimberBuildings<TBase extends Ctor<RoomBuilderCore & WithPrefabs>>(
  Base: TBase,
) {
  return class extends Base {
    stampTimberBuilding(
      x: number,
      yBase: number,
      w: number,
      options: {
        /** Recipe id from TIMBER_RECIPES. */
        recipe: string;
        roofFamily: string;
        wallFamily: string;
        /** On a hall with a wing this is the hall's door; the wing gets the
         * same door in its middle. */
        door?: TimberDoor;
        /** Window style, placed by timberWindowColumns. */
        window?: TimberWindow;
        /** Drawn on the roof of recipes that have a chimney. */
        chimney?: Prefab;
      },
    ): void {
      const recipe = timberRecipe(options.recipe);
      if (!recipe) throw new Error(`stampTimberBuilding: unknown recipe "${options.recipe}"`);
      const roof = TIMBER_ROOF_FAMILIES.find((f) => f.id === options.roofFamily);
      if (!roof) {
        throw new Error(`stampTimberBuilding: unknown roof family "${options.roofFamily}"`);
      }
      const wall = TIMBER_WALL_FAMILIES.find((f) => f.id === options.wallFamily);
      if (!wall) {
        throw new Error(`stampTimberBuilding: unknown wall family "${options.wallFamily}"`);
      }
      if (w < recipe.minWidth) {
        throw new Error(
          `stampTimberBuilding: recipe "${recipe.id}" needs width ${recipe.minWidth}+ (got ${w})`,
        );
      }
      const { wallRows, roofDepth } = recipe;
      const chimney = recipe.chimney ? options.chimney : undefined;
      const { door, window } = options;

      if (!recipe.hallRows) {
        const pitch = recipe.pitch!;
        const art = timberGable({ width: w, wallRows, pitch, roofDepth, wall, roof });
        const deckRows = recipe.deckRows ?? 0;
        if (deckRows > 0) {
          const hung = door ? hangDoor(door, w) : undefined;
          const opening = hung
            ? { col: hung.col, w: hung.prefab.w }
            : { col: Math.ceil(w / 2) - 1, w: 2 };
          this.stampTimberDeck(x, yBase, w, {
            deckRows,
            postRows: wallRows + deckRows,
            ...(wallRows > 0 ? { opening } : {}),
          });
        }
        // A roof with no walls under it clears for whoever stands beneath
        // (src/roof-fade.ts): its own layers, and an area over the ground it
        // covers, from the ridge to the front of the deck.
        const fade = wallRows === 0 ? `${x}-${yBase}` : undefined;
        if (fade) {
          const top = yBase - deckRows - art.rows + 1;
          this.addAreaObject(this.floorLayer(), roofFadeAreaName(fade), {
            x,
            y: top,
            width: w,
            height: yBase - top + 1,
          });
        }
        this.stampTimberPart(x, yBase - deckRows, art, {
          ...(fade ? { fade } : {}),
          ...(door ? { door } : {}),
          ...(window ? { window } : {}),
          // One tile right of the peak, standing a row above the slope.
          ...(chimney ? { chimney: { prefab: chimney, col: w / 2 + 1, row: 0 } } : {}),
        });
        return;
      }

      const hall = timberHall({ width: w, wallRows, hallRows: recipe.hallRows, wall, roof });
      const hallParts = {
        ...(door ? { door } : {}),
        ...(window ? { window } : {}),
        ...(chimney ? { chimney: { prefab: chimney, col: 1, row: 0 } } : {}),
      };
      // A hall with no gable of its own stands alone.
      if (!recipe.pitch) {
        this.stampTimberPart(x, yBase, hall, hallParts);
        return;
      }

      const wing = timberWing(w);
      const wingArt = timberGable({
        width: wing.width,
        wallRows,
        pitch: recipe.pitch!,
        roofDepth,
        wall,
        roof,
      });
      const wingTop = yBase - wingArt.rows + 1;
      const covered = new Set(
        wingArt.cells
          .filter((c) => c.part === "wall")
          .map((c) => key(x + wing.col + c.x, wingTop + c.y)),
      );
      this.stampTimberPart(x, yBase - TIMBER_WING_STEP, hall, { ...hallParts, covered });
      this.stampTimberPart(x + wing.col, yBase, wingArt, {
        ...(door
          ? {
              door: {
                ...door,
                col: Math.floor((wing.width - door.prefab.w) / 2),
              },
            }
          : {}),
        ...(window ? { window } : {}),
      });
      if (recipe.deckRows) {
        // The porch fills the corner west of the wing, outside the hall's door.
        const hung = door ? hangDoor(door, w) : undefined;
        const opening =
          hung && hung.col + hung.prefab.w <= wing.col
            ? { col: hung.col, w: hung.prefab.w }
            : { col: Math.ceil(wing.col / 2) - 1, w: 2 };
        this.stampTimberDeck(x, yBase, wing.col, {
          deckRows: TIMBER_WING_STEP,
          postRows: wallRows + TIMBER_WING_STEP,
          opening,
        });
      }
    }

    /**
     * A deck with the posts that hold the roof over it. The floor is walkable;
     * the front rail and the feet of the posts are solid. Posts pass in front
     * of whoever stands on the deck.
     */
    stampTimberDeck(
      x: number,
      yBase: number,
      w: number,
      options: {
        deckRows: number;
        /** Height of a post, from the eave to the front of the deck. */
        postRows: number;
        /** The gap in a porch's rail; a pavilion has no rail. */
        opening?: { col: number; w: number };
      },
    ): void {
      const { deckRows, postRows, opening } = options;
      const top = yBase - deckRows + 1;
      const deck = timberDeck(w, deckRows, opening);
      const post = PACK_CABIN_PORCH.pack.name;
      const solid = [...new Set([...deck.rail.map((c) => c.x), ...deck.posts])];
      const lengths = deck.posts.flatMap((col) =>
        Array.from({ length: postRows - 1 }, (_, i) => ({ x: x + col, y: yBase - 1 - i })),
      );
      this.placeExtent({
        label: `timber-deck@(${x},${yBase})`,
        anchorRow: yBase,
        extent: [
          ...solid.map((col) => ({ x: x + col, y: yBase, band: "below" as const })),
          ...lengths.map((c) => ({ ...c, band: "above" as const })),
        ],
        footprint: solid.map((col) => ({ x: x + col, y: yBase })),
      });

      const gid = (pack: string, [col, row]: readonly [number, number]) =>
        this.tileAt(pack, row, col);
      const floor = this.layer("sidewalks");
      for (const c of deck.floor) floor.set(x + c.x, top + c.y, gid(c.pack, c.ref));
      const shade = this.layer("decals");
      const shades = [PORCH_SHADE.deep, PORCH_SHADE.fading];
      // The front row stays in the light.
      const shaded = shades.slice(shades.length - Math.min(shades.length, deckRows - 1));
      shaded.forEach((ref, row) => {
        for (let col = 0; col < w; col++) shade.set(x + col, top + row, gid(post, ref));
      });
      const front = this.layer(`structures@${yBase}`);
      for (const c of deck.rail) this.stampInto(front, x + c.x, top + c.y, gid(c.pack, c.ref));
      const feet = this.layer(`structures-detail@${yBase}`);
      for (const col of deck.posts) {
        this.stampInto(feet, x + col, yBase, gid(post, PORCH_POST.foot));
      }
      const above = this.layer(`above-props@${yBase}`);
      for (const c of lengths) this.stampInto(above, c.x, c.y, gid(post, PORCH_POST.length));
      for (const col of solid) this.collideRect(x + col, yBase, 1, 1);
    }

    /** One gable or hall: art, collision, then its door, windows and chimney. */
    stampTimberPart(
      x: number,
      yBase: number,
      art: TimberArt,
      options: {
        door?: TimberDoor;
        window?: TimberWindow;
        chimney?: { prefab: Prefab; col: number; row: number };
        /** Room cells another part covers: nothing is drawn there. */
        covered?: ReadonlySet<string>;
        /** Id of a roof that goes see-through for a walker under it: the whole
         * part is drawn on layers of its own, with hidden copies at falling
         * opacity. For a part with no walls under its gable. */
        fade?: string;
      },
    ): void {
      const top = yBase - art.rows + 1;
      const covered = options.covered ?? new Set<string>();
      const cells = art.cells
        .map((c) => ({ ...c, x: x + c.x, y: top + c.y }))
        .filter((c) => !covered.has(key(c.x, c.y)));

      const walls = new Map<string, { x: number; y: number }>();
      const roofs = new Map<string, { x: number; y: number }>();
      for (const c of cells) {
        (c.part === "wall" ? walls : roofs).set(key(c.x, c.y), { x: c.x, y: c.y });
      }
      this.placeExtent({
        label: `timber-building@(${x},${yBase})`,
        anchorRow: yBase,
        extent: [
          ...[...walls.values()].map((c) => ({ ...c, band: "below" as const })),
          ...[...roofs.values()].map((c) => ({ ...c, band: "above" as const })),
        ],
        footprint: [...walls.values()],
      });

      const { fade } = options;
      const layers = {
        wall: fade ? roofFadeLayerName(fade, "wall", yBase) : `structures@${yBase}`,
        roof: fade ? roofFadeLayerName(fade, "roof", yBase) : `above-props@${yBase}`,
        "roof-detail": fade
          ? roofFadeLayerName(fade, "roof-detail", yBase)
          : `above-props-detail@${yBase}`,
      };
      const gid = (pack: string, col: number, row: number) => {
        const entry = this.packEntry(pack);
        return entry.firstgid + row * entry.pack.columns + col;
      };
      for (const c of cells) {
        this.stampInto(
          this.layer(layers[c.part]),
          c.x,
          c.y,
          gid(c.pack, c.ref[0], c.ref[1]),
          c.part !== "roof-detail",
        );
      }
      for (const c of walls.values()) this.collideRect(c.x, c.y, 1, 1);
      if (fade) {
        if (options.chimney) throw new Error("stampTimberPart: a fading roof takes no chimney");
        // The face of the gable fades with the slopes: left solid it would
        // stand alone as a stepped block. Roof before detail at every step:
        // layers of one row keep the order they were made in, and the eave
        // boards lie over the slope.
        const parts = (["wall", "roof", "roof-detail"] as const).filter((part) =>
          cells.some((c) => c.part === part),
        );
        ROOF_FADE_OPACITIES.forEach((opacity, index) => {
          for (const part of parts) {
            const name = roofFadeLayerName(fade, part, yBase, index + 1);
            const hidden = { visible: false, opacity };
            const ghost =
              part === "wall" ? this.addTileLayer(name, hidden) : this.addAboveLayer(name, hidden);
            for (const c of cells) {
              if (c.part === part) ghost.set(c.x, c.y, gid(c.pack, c.ref[0], c.ref[1]));
            }
          }
        });
      }

      const { window, chimney } = options;
      const door = options.door && hangDoor(options.door, art.width);
      if (chimney) {
        const { prefab } = chimney;
        for (let row = 0; row < prefab.h; row++) {
          for (let col = 0; col < prefab.w; col++) {
            this.stampInto(
              this.layer(layers["roof-detail"]),
              x + chimney.col + col,
              top + chimney.row + row,
              gid(prefab.pack, prefab.x + col, prefab.y + row),
              false,
            );
          }
        }
      }
      const mounts: { prefab: Prefab; col: number; rowsUp: number }[] = [];
      if (window) {
        const { prefab, raised } = window;
        const spare = Math.max(0, art.wallRows - prefab.h);
        const doorSpan = door ? { col: door.col, w: door.prefab.w } : undefined;
        for (const col of timberWindowColumns(art.width, prefab.w, doorSpan)) {
          mounts.push(
            spare === 0 && raised
              ? { prefab: raised, col, rowsUp: 0 }
              : { prefab, col, rowsUp: spare },
          );
        }
      }
      if (door) mounts.push({ ...door, rowsUp: 0 });
      for (const { prefab, col, rowsUp } of mounts) {
        if (prefab.class !== "wall-mount") {
          throw new Error("stampTimberBuilding: doors and windows must be wall-mount prefabs");
        }
        if (col < 0 || col + prefab.w > art.width || prefab.h + rowsUp > art.wallRows + 1) {
          throw new Error(
            `stampTimberBuilding: ${prefab.w}x${prefab.h} door or window at col ${col} ` +
              `leaves the ${art.width}-wide, ${art.wallRows}-row front`,
          );
        }
        const base = yBase - rowsUp;
        let hidden = false;
        for (let dx = 0; dx < prefab.w; dx++) {
          for (let dy = 0; dy < prefab.h; dy++) {
            if (covered.has(key(x + col + dx, base - dy))) hidden = true;
          }
        }
        if (!hidden) this.stampPrefab(prefab, x + col, base, { anchorRow: yBase });
      }
      if (door) {
        for (let dx = 0; dx < door.prefab.w; dx++) this.clearCollision(x + door.col + dx, yBase);
      }
    }
  };
}
