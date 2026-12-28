/**
 * PACK CATALOG — the license/provenance source of truth for assets/. One entry per asset FOLDER. Consumed by:
 *   1. build.ts shippable lint (assertSourceAllowed);
 *   2. src/attribution.ts — the ATTRIBUTION.md served with the maps;
 *   3. the importer — wang: "wangset" entries are the tsx-import queue.
 *
 * Split into schema (types) / data (the table) / lints; this barrel preserves
 * the `packs/catalog.ts` import path for all consumers.
 */
export * from "./catalog/schema.ts";
export * from "./catalog/data.ts";
export * from "./catalog/lints.ts";
