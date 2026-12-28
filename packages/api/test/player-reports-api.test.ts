import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { registerPlayerReportCases } from "./api/player-reports.cases.ts";
import { startApiHarness, stopApiHarness } from "./support/api-harness.ts";

beforeAll(() => startApiHarness());
afterAll(stopApiHarness);

afterEach(() => {
  vi.unstubAllGlobals();
});

registerPlayerReportCases();
