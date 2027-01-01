/// <reference lib="dom" />
/**
 * Draws a built map (its tmj) from the real tilesets, the way the game stacks
 * them. After an edit only the tiles whose stack changed are drawn again.
 */
import { FLIP_D, FLIP_H, FLIP_V, type TmjMap } from "../src/tmj.ts";
import { NO_ROOFS, readRoofs } from "../src/roofs.ts";
import { shutTiles, type Layer } from "./shut-tiles.ts";

export const TILE = 32;

interface Sheet {
  first: number;
  last: number;
  columns: number;
  /** Missing until it has loaded. */
  image?: HTMLImageElement;
}

/** Layers the game uses to steer walkers, never to show anything. */
const HIDDEN = new Set(["collisions", "start"]);
const TILE_OF = ~(FLIP_H | FLIP_V | FLIP_D);
const drawn = (tmj: TmjMap) => tmj.tilesets.filter((set) => !set.name.startsWith("synthetic"));

export class MapView {
  readonly canvas = document.createElement("canvas");
  private sheets: Sheet[] = [];
  private readonly images = new Map<string, Promise<HTMLImageElement>>();
  private stacks: string[] = [];
  private order = "";
  /** Whether the map as drawn keeps walkers off this tile. */
  shut: (x: number, y: number) => boolean = () => false;
  /** Where people walk on roofs. */
  roofs = NO_ROOFS;
  private readonly arrived = new Map<string, HTMLImageElement>();
  /** Called when a sheet the map needed has come in, to draw it again. */
  onSheet: () => void = () => {};

  /** `gutter`: how many pixels each tile in a sheet is bordered by, all round. */
  constructor(
    private readonly sheetUrl: (name: string) => string,
    private readonly gutter = 0,
  ) {}

  /** The picture of a tileset, once it has arrived. */
  sheet(name: string): Promise<HTMLImageElement> {
    let image = this.images.get(name);
    if (!image) {
      image = new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => {
          this.arrived.set(name, el);
          resolve(el);
        };
        el.onerror = () => reject(new Error(`The picture sheet ${name} did not load.`));
        el.src = this.sheetUrl(name);
      });
      this.images.set(name, image);
    }
    return image;
  }

  /** Wait for every sheet this map draws from. */
  async loadSheets(tmj: TmjMap): Promise<void> {
    await Promise.all(drawn(tmj).map((set) => this.sheet(set.name)));
  }

  /**
   * Line the sheets up with this map's tile numbers. A room only lists the
   * sheets it uses, so the first brick house can bring new ones and move the
   * numbers of the rest.
   */
  private arrange(tmj: TmjMap): void {
    const order = drawn(tmj)
      .map((set) => `${set.name}@${set.firstgid}`)
      .join();
    if (order === this.order) return;
    this.order = order;
    this.stacks = [];
    this.sheets = drawn(tmj).map((set) => {
      const sheet: Sheet = {
        first: set.firstgid,
        last: set.firstgid + set.tilecount - 1,
        columns: set.columns,
      };
      const ready = this.arrived.get(set.name);
      if (ready) sheet.image = ready;
      else {
        void this.sheet(set.name).then(() => {
          this.order = "";
          this.onSheet();
        });
      }
      return sheet;
    });
  }

  draw(tmj: TmjMap): void {
    this.arrange(tmj);
    const cells = tmj.width * tmj.height;
    if (this.canvas.width !== tmj.width * TILE || this.canvas.height !== tmj.height * TILE) {
      this.canvas.width = tmj.width * TILE;
      this.canvas.height = tmj.height * TILE;
      this.stacks = [];
    }
    this.shut = shutTiles(tmj);
    this.roofs = readRoofs(tmj);
    const stacks: { raw: number; dy: number }[][] = Array.from({ length: cells }, () => []);
    const walk = (layers: Layer[]) => {
      for (const layer of layers) {
        if (layer.layers) walk(layer.layers);
        else if (layer.data && !HIDDEN.has(layer.name) && layer.visible !== false) {
          const { data } = layer;
          for (let i = 0; i < cells; i++) {
            if (!data[i]) continue;
            const top = Math.floor(i / tmj.width) * TILE + (layer.offsety ?? 0);
            // A shifted tile can cross two destination cells. Each cell clips its own stack,
            // so changing or removing a detail also clears its old pixels above the saved row.
            for (
              let row = Math.floor(top / TILE);
              row <= Math.floor((top + TILE - 1) / TILE);
              row++
            ) {
              if (row < 0 || row >= tmj.height) continue;
              stacks[row * tmj.width + (i % tmj.width)]!.push({
                raw: data[i]!,
                dy: top - row * TILE,
              });
            }
          }
        }
      }
    };
    walk(tmj.layers as unknown as Layer[]);
    const context = this.canvas.getContext("2d")!;
    context.imageSmoothingEnabled = false;
    const pitch = TILE + 2 * this.gutter;
    for (let i = 0; i < cells; i++) {
      const stack = stacks[i]!;
      const key = stack.map(({ raw, dy }) => `${raw}:${dy}`).join();
      if (this.stacks[i] === key) continue;
      this.stacks[i] = key;
      const [x, y] = [(i % tmj.width) * TILE, Math.floor(i / tmj.width) * TILE];
      context.clearRect(x, y, TILE, TILE);
      context.save();
      context.beginPath();
      context.rect(x, y, TILE, TILE);
      context.clip();
      for (const { raw, dy } of stack) {
        const gid = raw & TILE_OF;
        const sheet = this.sheets.find((s) => gid >= s.first && gid <= s.last);
        if (!sheet?.image) continue;
        const id = gid - sheet.first;
        // Turned about its middle: over its diagonal first, then left to right and top to bottom.
        const [h, v] = [raw & FLIP_H ? -1 : 1, raw & FLIP_V ? -1 : 1];
        const [middleX, middleY] = [x + TILE / 2, y + dy + TILE / 2];
        if (raw & FLIP_D) context.setTransform(0, v, h, 0, middleX, middleY);
        else context.setTransform(h, 0, 0, v, middleX, middleY);
        context.drawImage(
          sheet.image,
          (id % sheet.columns) * pitch + this.gutter,
          Math.floor(id / sheet.columns) * pitch + this.gutter,
          TILE,
          TILE,
          -TILE / 2,
          -TILE / 2,
          TILE,
          TILE,
        );
      }
      context.resetTransform();
      context.restore();
    }
  }
}
