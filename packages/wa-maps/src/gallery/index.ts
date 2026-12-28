/**
 * Gallery registry entry point: importing this registers every hall's cases
 * (side effect of each halls/* module calling defineCases at import time).
 * Add a hall by importing it here.
 */
import "./halls/depth.ts";
import "./halls/fences.ts";
import "./halls/buildings.ts";
import "./halls/terrain.ts";
import "./halls/elevation.ts";
import "./halls/props.ts";
import "./halls/composition.ts";
import "./halls/semantic.ts";
import "./halls/roads.ts";

export { CASES, casesInHall, halls } from "./case.ts";
export type { GalleryCase, Origin } from "./case.ts";
