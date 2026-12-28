import { currentEntityCollections } from "../src/spec/validate-inputs.ts";

export const TEST_PLAY_BASE_URL = "https://play.wa-maps-fixture.invalid";
export const TEST_MAPS_BASE_URL = "https://maps.wa-maps-fixture.invalid";
export const TEST_ENTITY_COLLECTIONS = currentEntityCollections(
  TEST_PLAY_BASE_URL,
  TEST_MAPS_BASE_URL,
);
